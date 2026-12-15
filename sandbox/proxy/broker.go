package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Broker forwards the agent's inference requests to the configured endpoints. The agent only
// ever holds a placeholder key: the broker drops whatever credentials arrive and adds the real
// ones, so a request can only reach the person's own endpoints with the person's own key.
type Broker struct {
	State   *State
	Resolve Resolver
	Dial    Dialer

	mu        sync.Mutex
	forPolicy *Policy
	transport *http.Transport
}

var credentialHeaders = []string{"Authorization", "Api-Key", "X-Api-Key", "Proxy-Authorization", "Cookie"}

func (b *Broker) transportFor(policy *Policy) *http.Transport {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.forPolicy == policy && b.transport != nil {
		return b.transport
	}
	if b.transport != nil {
		b.transport.CloseIdleConnections()
	}
	pool := x509.NewCertPool()
	if policy.CA != "" {
		pool.AppendCertsFromPEM([]byte(policy.CA))
	}
	transport := &http.Transport{
		TLSClientConfig:       &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12},
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          16,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   15 * time.Second,
		ResponseHeaderTimeout: 10 * time.Minute,
		// The endpoints are the person's own settings, so a local or private address is fine here.
		DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
			host, portText, err := net.SplitHostPort(address)
			if err != nil {
				return nil, err
			}
			port, _ := strconv.Atoi(portText)
			return safeDial(ctx, b.Resolve, b.State.DialFor(policy, b.Dial), NormalizeHost(host), port, true)
		},
	}
	if policy.Upstream != nil {
		upstreamURL, _ := url.Parse(policy.Upstream.URL)
		transport.Proxy = func(request *http.Request) (*url.URL, error) {
			if !policy.ViaUpstream(NormalizeHost(request.URL.Hostname())) {
				return nil, nil
			}
			return upstreamURL, nil
		}
		if auth := upstreamAuthorization(policy.Upstream); auth != "" {
			transport.ProxyConnectHeader = http.Header{"Proxy-Authorization": {auth}}
		}
	}
	b.forPolicy, b.transport = policy, transport
	return transport
}

func (b *Broker) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	rest := strings.TrimPrefix(r.URL.Path, "/")
	id, path, _ := strings.Cut(rest, "/")
	policy := b.State.Policy()
	provider, ok := policy.ProviderByID(id)
	if !ok {
		http.Error(w, "Unknown inference endpoint.", http.StatusNotFound)
		return
	}
	if b.State.OverLimit() {
		http.Error(w, "Blocked by the MDE sandbox: upload limit reached", http.StatusForbidden)
		return
	}
	target, _ := url.Parse(provider.BaseURL)
	eventID := newID()
	host := NormalizeHost(target.Hostname())
	port := target.Port()
	portNumber, _ := strconv.Atoi(port)
	if portNumber == 0 {
		portNumber = map[string]int{"http": 80, "https": 443}[target.Scheme]
	}
	// Only inference passes on its own. Any other use of the person's key (files, batches, key management, admin
	// routes of a gateway) is asked about first, before the key is added, and refused without an answer.
	if problem := brokerPathProblem(path); problem != "" {
		b.State.Emit(Event{Kind: "block", ID: eventID, Host: host, Port: portNumber, Via: "broker", Provider: id, Reason: problem})
		http.Error(w, "Blocked by the MDE sandbox: "+problem, http.StatusForbidden)
		return
	}
	// The log names a non-inference call by method and path, from the question to its end.
	var method, callPath string
	if !isInferenceCall(r.Method, path) {
		method, callPath = r.Method, shortPath(path)
		question := Event{ID: eventID, Host: host, Port: portNumber, Via: "broker", Provider: id, Method: method, Path: callPath}
		if policy.AskSeconds <= 0 {
			question.Kind, question.Reason = "block", "not an inference request"
			b.State.Emit(question)
			http.Error(w, "Blocked by the MDE sandbox: not an inference request", http.StatusForbidden)
			return
		}
		if err := b.State.AskAndWait(r.Context(), policy, question); err != nil {
			http.Error(w, "Blocked by the MDE sandbox: "+err.Error(), http.StatusForbidden)
			return
		}
	}
	sent := &countingBody{body: r.Body, state: b.State}
	r.Body = sent
	var received int64
	proxy := &httputil.ReverseProxy{
		Rewrite: func(request *httputil.ProxyRequest) {
			request.Out.URL.Scheme = target.Scheme
			request.Out.URL.Host = target.Host
			request.Out.URL.Path = strings.TrimSuffix(target.Path, "/") + "/" + path
			request.Out.URL.RawPath = ""
			request.Out.URL.RawQuery = r.URL.RawQuery
			request.Out.Host = target.Host
			for _, name := range credentialHeaders {
				request.Out.Header.Del(name)
			}
			request.Out.Header.Del("X-Forwarded-For")
			for name, value := range provider.Headers {
				request.Out.Header.Set(name, value)
			}
			if provider.APIKey != "" {
				request.Out.Header.Set("Authorization", "Bearer "+provider.APIKey)
			}
		},
		Transport:     b.transportFor(policy),
		FlushInterval: -1,
		ModifyResponse: func(response *http.Response) error {
			response.Body = &countingReader{ReadCloser: response.Body, count: &received}
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, err error) {
			b.State.Emit(Event{Kind: "block", ID: eventID, Host: host, Port: portNumber, Via: "broker", Provider: id, Method: method, Path: callPath, Reason: err.Error()})
			http.Error(w, "The inference endpoint could not be reached.", http.StatusBadGateway)
		},
	}
	b.State.Emit(Event{Kind: "allow", ID: eventID, Host: host, Port: portNumber, Via: "broker", Provider: id, Method: method, Path: callPath})
	proxy.ServeHTTP(w, r)
	b.State.Emit(Event{Kind: "end", ID: eventID, Host: host, Port: portNumber, Via: "broker", Provider: id, Method: method, Path: callPath, Sent: sent.count, Received: received})
}

// inferenceCalls are the requests that pass the broker without a question: everything an OpenAI-compatible
// client sends for model work, so OpenCode is never held up (the live test checks what it really sends).
var inferenceCalls = map[string]string{
	"chat/completions": http.MethodPost,
	"completions":      http.MethodPost,
	"responses":        http.MethodPost,
	"embeddings":       http.MethodPost,
	"models":           http.MethodGet,
}

func isInferenceCall(method, path string) bool {
	if expected, ok := inferenceCalls[path]; ok {
		return method == expected
	}
	// One model's details: models/<id>.
	id, found := strings.CutPrefix(path, "models/")
	return found && method == http.MethodGet && id != "" && !strings.Contains(id, "/")
}

// brokerPathProblem refuses paths that would reach somewhere other than what the question shows: dot segments,
// empty segments, backslashes and control characters. The path is already decoded, and it is sent re-encoded.
func brokerPathProblem(path string) string {
	if strings.ContainsAny(path, "\\") {
		return "invalid API path"
	}
	for _, char := range path {
		if char < 0x20 || char == 0x7f {
			return "invalid API path"
		}
	}
	segments := strings.Split(strings.TrimSuffix(path, "/"), "/")
	for i, segment := range segments {
		if segment == "." || segment == ".." || (segment == "" && !(i == 0 && len(segments) == 1)) {
			return "invalid API path"
		}
	}
	return ""
}

// shortPath is the path as a question shows it, with a leading slash and at most 200 characters.
func shortPath(path string) string {
	if len(path) > 200 {
		path = strings.ToValidUTF8(path[:200], "") + "…"
	}
	return "/" + path
}

// countingBody counts the request body that goes out and stops it at the upload limit.
type countingBody struct {
	body  io.ReadCloser
	state *State
	count int64
}

var errUploadLimit = errors.New("upload limit reached")

func (c *countingBody) Read(p []byte) (int, error) {
	n, err := c.body.Read(p)
	c.count += int64(n)
	if n > 0 && !c.state.AddUpload(int64(n)) {
		return 0, errUploadLimit
	}
	return n, err
}

func (c *countingBody) Close() error { return c.body.Close() }

// countingReader counts the response bytes that come back.
type countingReader struct {
	io.ReadCloser
	count *int64
}

func (c *countingReader) Read(p []byte) (int, error) {
	n, err := c.ReadCloser.Read(p)
	*c.count += int64(n)
	return n, err
}
