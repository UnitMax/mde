package main

import (
	"bufio"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"sync"
	"sync/atomic"
	"time"
)

// Forwarder is the HTTP proxy the agent container uses for everything except inference.
type Forwarder struct {
	State   *State
	Resolve Resolver
	Dial    Dialer
}

// countingConn counts the bytes that pass and stops writes once the upload limit is reached.
type countingConn struct {
	net.Conn
	state    *State
	sent     atomic.Int64
	received atomic.Int64
}

func (c *countingConn) Write(p []byte) (int, error) {
	if !c.state.AddUpload(int64(len(p))) {
		return 0, errors.New("upload limit reached")
	}
	n, err := c.Conn.Write(p)
	c.sent.Add(int64(n))
	return n, err
}

func (c *countingConn) Read(p []byte) (int, error) {
	n, err := c.Conn.Read(p)
	c.received.Add(int64(n))
	return n, err
}

var hopHeaders = []string{"Connection", "Proxy-Connection", "Keep-Alive", "Proxy-Authenticate", "Proxy-Authorization", "Te", "Trailer", "Transfer-Encoding", "Upgrade"}

// splitTarget turns "host:port" into a normalized host and a port.
func splitTarget(target string, defaultPort int) (string, int, error) {
	host, portText, err := net.SplitHostPort(target)
	if err != nil {
		host, portText = target, strconv.Itoa(defaultPort)
	}
	port, err := strconv.Atoi(portText)
	if err != nil || port < 1 || port > 65535 {
		return "", 0, errors.New("invalid port")
	}
	normalized := NormalizeHost(host)
	if normalized == "" {
		return "", 0, errors.New("invalid host")
	}
	return normalized, port, nil
}

// authorize applies the policy, asking the person through MDE when no rule decides.
// It returns the allow rule to use, or an error that explains the refusal.
func (f *Forwarder) authorize(ctx context.Context, policy *Policy, id, host string, port int, via string) (Rule, error) {
	if f.State.OverLimit() {
		f.State.Emit(Event{Kind: "block", ID: id, Host: host, Port: port, Via: via, Reason: "upload limit reached"})
		return Rule{}, errors.New("upload limit reached")
	}
	verdict, rule := policy.Decide(host, port)
	// A provider host skips the broker only with direct model access on; no allow rule stands in for it.
	// Deny rules still win.
	model := !policy.DirectModelAccess && policy.IsProviderHost(host)
	if model && verdict == VerdictAllow {
		verdict = VerdictAsk
	}
	switch verdict {
	case VerdictAllow:
		return rule, nil
	case VerdictDeny:
		f.State.Emit(Event{Kind: "block", ID: id, Host: host, Port: port, Via: via, Model: model, Reason: "denied by a rule"})
		return Rule{}, errors.New("denied by a rule")
	}
	if policy.AskSeconds <= 0 {
		reason := "not allowed"
		if model {
			reason = "model host: only through the broker"
		}
		f.State.Emit(Event{Kind: "block", ID: id, Host: host, Port: port, Via: via, Model: model, Reason: reason})
		return Rule{}, errors.New(reason)
	}
	answer := f.State.Ask(policy, id)
	defer f.State.Forget(id)
	f.State.Emit(Event{Kind: "ask", ID: id, Host: host, Port: port, Via: via, Model: model})
	timer := time.NewTimer(time.Duration(policy.AskSeconds) * time.Second)
	defer timer.Stop()
	select {
	case allow := <-answer:
		if allow {
			return Rule{Host: host, Port: port}, nil
		}
		f.State.Emit(Event{Kind: "block", ID: id, Host: host, Port: port, Via: via, Model: model, Reason: "denied"})
		return Rule{}, errors.New("denied")
	case <-timer.C:
		f.State.Emit(Event{Kind: "block", ID: id, Host: host, Port: port, Via: via, Model: model, Reason: "no answer"})
		return Rule{}, errors.New("no answer")
	case <-ctx.Done():
		f.State.Emit(Event{Kind: "block", ID: id, Host: host, Port: port, Via: via, Reason: "client left"})
		return Rule{}, ctx.Err()
	}
}

// connect opens a TCP connection to host:port, directly or as a tunnel through the upstream proxy.
func (f *Forwarder) connect(ctx context.Context, policy *Policy, host string, port int, allowPrivate bool) (net.Conn, error) {
	dial := f.State.DialFor(policy, f.Dial)
	if !policy.ViaUpstream(host) {
		return safeDial(ctx, f.Resolve, dial, host, port, allowPrivate)
	}
	return dialThroughUpstream(ctx, dial, policy.Upstream, net.JoinHostPort(host, strconv.Itoa(port)))
}

// dialThroughUpstream asks the upstream proxy for a tunnel. The upstream address is the person's
// own setting, so it may be local (a proxy on the host, for example).
func dialThroughUpstream(ctx context.Context, dial Dialer, upstream *Upstream, target string) (net.Conn, error) {
	parsed, err := url.Parse(upstream.URL)
	if err != nil {
		return nil, err
	}
	conn, err := dial(ctx, "tcp", parsed.Host)
	if err != nil {
		return nil, fmt.Errorf("upstream proxy: %w", err)
	}
	_ = conn.SetDeadline(time.Now().Add(30 * time.Second))
	request := "CONNECT " + target + " HTTP/1.1\r\nHost: " + target + "\r\n"
	if auth := upstreamAuthorization(upstream); auth != "" {
		request += "Proxy-Authorization: " + auth + "\r\n"
	}
	if _, err := io.WriteString(conn, request+"\r\n"); err != nil {
		conn.Close()
		return nil, err
	}
	reader := bufio.NewReader(conn)
	response, err := http.ReadResponse(reader, &http.Request{Method: http.MethodConnect})
	if err != nil {
		conn.Close()
		return nil, fmt.Errorf("upstream proxy: %w", err)
	}
	response.Body.Close()
	if response.StatusCode != http.StatusOK {
		conn.Close()
		return nil, fmt.Errorf("upstream proxy answered %d", response.StatusCode)
	}
	_ = conn.SetDeadline(time.Time{})
	if reader.Buffered() > 0 {
		conn.Close()
		return nil, errors.New("upstream proxy sent data early")
	}
	return conn, nil
}

func upstreamAuthorization(upstream *Upstream) string {
	if upstream == nil || upstream.Username == "" {
		return ""
	}
	return "Basic " + base64.StdEncoding.EncodeToString([]byte(upstream.Username+":"+upstream.Password))
}

func (f *Forwarder) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodConnect {
		f.tunnel(w, r)
		return
	}
	if r.URL.IsAbs() && r.URL.Scheme == "http" {
		f.plain(w, r)
		return
	}
	http.Error(w, "This is the sandbox's egress proxy. Use it as an HTTP proxy.", http.StatusBadRequest)
}

func (f *Forwarder) tunnel(w http.ResponseWriter, r *http.Request) {
	id := newID()
	host, port, err := splitTarget(r.Host, 443)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	policy := f.State.Policy()
	rule, err := f.authorize(r.Context(), policy, id, host, port, "connect")
	if err != nil {
		http.Error(w, "Blocked by the MDE sandbox: "+err.Error(), http.StatusForbidden)
		return
	}
	upstream, err := f.connect(r.Context(), policy, host, port, rule.Private)
	if err != nil {
		f.State.Emit(Event{Kind: "block", ID: id, Host: host, Port: port, Via: "connect", Reason: err.Error()})
		http.Error(w, "Blocked by the MDE sandbox: "+err.Error(), http.StatusBadGateway)
		return
	}
	hijacker, ok := w.(http.Hijacker)
	if !ok {
		upstream.Close()
		http.Error(w, "tunnelling unsupported", http.StatusInternalServerError)
		return
	}
	client, buffered, err := hijacker.Hijack()
	if err != nil {
		upstream.Close()
		return
	}
	counted := &countingConn{Conn: upstream, state: f.State}
	f.State.Emit(Event{Kind: "allow", ID: id, Host: host, Port: port, Via: "connect"})
	_, _ = io.WriteString(client, "HTTP/1.1 200 Connection established\r\n\r\n")
	pipe(client, buffered.Reader, counted)
	f.State.Emit(Event{Kind: "end", ID: id, Host: host, Port: port, Via: "connect", Sent: counted.sent.Load(), Received: counted.received.Load()})
}

// pipe copies both ways until either side is done, then closes both.
func pipe(client net.Conn, clientReader io.Reader, remote net.Conn) {
	var once sync.Once
	closeBoth := func() { client.Close(); remote.Close() }
	done := make(chan struct{}, 2)
	go func() { _, _ = io.Copy(remote, clientReader); once.Do(closeBoth); done <- struct{}{} }()
	go func() { _, _ = io.Copy(client, remote); once.Do(closeBoth); done <- struct{}{} }()
	<-done
	<-done
}

func (f *Forwarder) plain(w http.ResponseWriter, r *http.Request) {
	id := newID()
	host, port, err := splitTarget(r.URL.Host, 80)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	policy := f.State.Policy()
	rule, err := f.authorize(r.Context(), policy, id, host, port, "http")
	if err != nil {
		http.Error(w, "Blocked by the MDE sandbox: "+err.Error(), http.StatusForbidden)
		return
	}
	dial := f.State.DialFor(policy, f.Dial)
	viaUpstream := policy.ViaUpstream(host)
	var conn net.Conn
	if viaUpstream {
		parsed, _ := url.Parse(policy.Upstream.URL)
		conn, err = dial(r.Context(), "tcp", parsed.Host)
	} else {
		conn, err = safeDial(r.Context(), f.Resolve, dial, host, port, rule.Private)
	}
	if err != nil {
		f.State.Emit(Event{Kind: "block", ID: id, Host: host, Port: port, Via: "http", Reason: err.Error()})
		http.Error(w, "Blocked by the MDE sandbox: "+err.Error(), http.StatusBadGateway)
		return
	}
	counted := &countingConn{Conn: conn, state: f.State}
	defer counted.Close()
	f.State.Emit(Event{Kind: "allow", ID: id, Host: host, Port: port, Via: "http"})
	outgoing := r.Clone(r.Context())
	outgoing.RequestURI = ""
	outgoing.Close = true
	for _, name := range hopHeaders {
		outgoing.Header.Del(name)
	}
	if viaUpstream {
		if auth := upstreamAuthorization(policy.Upstream); auth != "" {
			outgoing.Header.Set("Proxy-Authorization", auth)
		}
		err = outgoing.WriteProxy(counted)
	} else {
		err = outgoing.Write(counted)
	}
	if err != nil {
		f.State.Emit(Event{Kind: "end", ID: id, Host: host, Port: port, Via: "http", Reason: err.Error(), Sent: counted.sent.Load()})
		http.Error(w, "Upstream write failed", http.StatusBadGateway)
		return
	}
	response, err := http.ReadResponse(bufio.NewReader(counted), outgoing)
	if err != nil {
		f.State.Emit(Event{Kind: "end", ID: id, Host: host, Port: port, Via: "http", Reason: err.Error(), Sent: counted.sent.Load()})
		http.Error(w, "Upstream read failed", http.StatusBadGateway)
		return
	}
	defer response.Body.Close()
	for _, name := range hopHeaders {
		response.Header.Del(name)
	}
	for name, values := range response.Header {
		for _, value := range values {
			w.Header().Add(name, value)
		}
	}
	w.WriteHeader(response.StatusCode)
	_, _ = io.Copy(w, response.Body)
	f.State.Emit(Event{Kind: "end", ID: id, Host: host, Port: port, Via: "http", Sent: counted.sent.Load(), Received: counted.received.Load()})
}
