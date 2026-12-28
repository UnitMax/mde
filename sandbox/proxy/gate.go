package main

import (
	"bufio"
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"time"
)

// Gate is the only part of a sandbox with a network. It opens connections for the helpers, one per request, when the
// rules or the person's answer permit it, and passes their bytes on unread.
//
// This one is written in Go to go with the first version of the empty agent network. The one in SPARK
// (docs/local/sandbox-gate-design.md) takes its place behind the same socket files and messages.
type Gate struct {
	State   *State
	Resolve Resolver
	Dial    Dialer
}

// The socket files, each in a folder of its own that is mounted only into the container that may use it.
const (
	socketRoot    = "/run/mde"
	webSocket     = socketRoot + "/web/gate.sock"
	modelSocket   = socketRoot + "/model/gate.sock"
	controlSocket = socketRoot + "/control/gate.sock"
)

func listenUnix(path string) (net.Listener, error) {
	// One left by an earlier run would be refused; only this process writes in the folder.
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	listener, err := net.Listen("unix", path)
	if err != nil {
		return nil, err
	}
	return listener, os.Chmod(path, 0o600)
}

func runGate() error {
	dialer := &net.Dialer{Timeout: 15 * time.Second, KeepAlive: 30 * time.Second}
	gate := &Gate{State: NewState(), Resolve: systemResolver, Dial: dialer.DialContext}
	errs := make(chan error, 3)
	serve := func(path string, handle func(net.Conn)) error {
		listener, err := listenUnix(path)
		if err != nil {
			return err
		}
		go func() { errs <- acceptAll(listener, handle) }()
		return nil
	}
	control := &Control{State: gate.State}
	for _, start := range []error{
		serve(controlSocket, control.Serve),
		serve(webSocket, func(conn net.Conn) { gate.Serve(conn, fromWeb) }),
		serve(modelSocket, func(conn net.Conn) { gate.Serve(conn, fromModel) }),
	} {
		if start != nil {
			return start
		}
	}
	return <-errs
}

func acceptAll(listener net.Listener, handle func(net.Conn)) error {
	for {
		conn, err := listener.Accept()
		if err != nil {
			return err
		}
		go handle(conn)
	}
}

// Serve handles one helper connection from its request to its end.
func (g *Gate) Serve(helper net.Conn, source Source) {
	defer helper.Close()
	_ = helper.SetReadDeadline(time.Now().Add(10 * time.Second))
	request, err := readOpen(helper)
	if err != nil {
		return
	}
	id, ok := g.State.enter()
	if ok {
		defer g.State.leave()
	}
	event := Event{ID: id, OpenRequest: request}
	refuse := func(refused *Refused) {
		event.Reason, event.Detail = refused.Reason, refused.Detail
		g.State.refused(event)
		_ = message(msgRefused).u8(uint8(refused.Reason)).u16(refused.Detail).send(helper)
	}
	if !ok {
		refuse(&Refused{Reason: reasonBusy})
		return
	}
	viaFits := request.Via == viaConnect || request.Via == viaHTTP
	if source == fromModel {
		viaFits = request.Via == viaBroker
	}
	if !viaFits || request.Port == 0 || request.Host == "" || NormalizeHost(request.Host) != request.Host || source == fromWeb && request.Ask {
		// What was sent is not a destination, so it is not shown as one.
		event.OpenRequest = OpenRequest{Via: request.Via & 3}
		refuse(&Refused{Reason: reasonInvalid})
		return
	}

	ctx, stopWatching := watch(helper)
	remote, refused := g.open(ctx, source, &event)
	if early := stopWatching(); early && remote != nil {
		// The helper left, or sent bytes before it was told that it may.
		remote.Close()
		remote, refused = nil, &Refused{Reason: reasonClientLeft}
	}
	if refused != nil {
		if remote == nil && event.Kind == eventAllow {
			// It was already logged as opened, so its end says why nothing came of it.
			event.Reason, event.Detail = refused.Reason, refused.Detail
			g.State.end(event)
			_ = message(msgRefused).u8(uint8(refused.Reason)).u16(refused.Detail).send(helper)
			return
		}
		refuse(refused)
		return
	}
	if message(msgOpened).send(helper) == nil {
		pipe(helper, helper, remote)
	}
	remote.Close()
	event.Sent, event.Received = remote.counts()
	g.State.end(event)
}

// watch ends the context when the helper leaves while it waits for the gate's answer. The returned function stops
// watching and reports whether the helper left or spoke too early.
func watch(helper net.Conn) (context.Context, func() bool) {
	ctx, cancel := context.WithCancel(context.Background())
	_ = helper.SetReadDeadline(time.Time{})
	early := make(chan bool, 1)
	go func() {
		_, err := helper.Read(make([]byte, 1))
		left := !errors.Is(err, os.ErrDeadlineExceeded)
		if left {
			cancel()
		}
		early <- left
	}()
	return ctx, func() bool {
		_ = helper.SetReadDeadline(time.Now())
		left := <-early
		cancel()
		_ = helper.SetReadDeadline(time.Time{})
		return left
	}
}

// open decides about a request, asks the person when the rules leave it to them, and makes the connection. The event
// becomes an eventAllow once the log says so.
func (g *Gate) open(ctx context.Context, source Source, event *Event) (*outbound, *Refused) {
	request := event.OpenRequest
	rules, epoch, decision := g.State.check(source, request, false)
	event.Model = decision.Model
	if decision.Verdict == verdictAsk {
		if reason := g.askAndWait(ctx, epoch, *event); reason != reasonNone {
			return nil, &Refused{Reason: reason}
		}
		// The rules may have changed while the person thought about it.
		asked := epoch
		rules, epoch, decision = g.State.check(source, request, true)
		if asked != epoch {
			return nil, &Refused{Reason: reasonRulesChanged}
		}
	}
	if decision.Verdict != verdictAllow {
		return nil, &Refused{Reason: decision.Reason}
	}

	// Only now does the name leave the sandbox.
	target, private := Endpoint{request.Host, request.Port}, decision.Private
	upstream := rules.ViaUpstream(request.Host)
	if upstream {
		// The proxy's address is the person's own setting, so it may be local.
		target, private = rules.Upstream.Endpoint, true
	}
	addresses, refused := lookup(ctx, g.Resolve, target.Host, private)
	if refused != nil {
		return nil, refused
	}
	if !g.State.begin(epoch, *event) {
		return nil, &Refused{Reason: reasonRulesChanged}
	}
	event.Kind = eventAllow
	conn, err := connectTo(ctx, g.Dial, addresses, target.Port)
	if err != nil {
		if ctx.Err() != nil {
			return nil, &Refused{Reason: reasonClientLeft}
		}
		return nil, &Refused{Reason: reasonConnect}
	}
	remote := g.State.track(epoch, conn)
	if remote == nil {
		return nil, &Refused{Reason: reasonRulesChanged}
	}
	if upstream {
		if refused := tunnel(remote, rules.Upstream.Auth, request); refused != nil {
			remote.Close()
			event.Sent, event.Received = remote.counts()
			return nil, refused
		}
	}
	return remote, nil
}

// askAndWait holds a request until the person answers, the question's time runs out or the helper leaves.
func (g *Gate) askAndWait(ctx context.Context, epoch uint64, event Event) Reason {
	q := g.State.ask(epoch, event)
	timer := time.NewTimer(q.deadline.Sub(g.State.now()))
	defer timer.Stop()
	select {
	case reason := <-q.answer:
		return reason
	case <-timer.C:
		return g.State.withdraw(q, reasonNoAnswer)
	case <-ctx.Done():
		return g.State.withdraw(q, reasonClientLeft)
	}
}

// tunnel asks the upstream proxy to connect to the request's host. The gate writes this itself, so that a faulty
// helper cannot name another host.
func tunnel(conn net.Conn, auth string, request OpenRequest) *Refused {
	_ = conn.SetDeadline(time.Now().Add(30 * time.Second))
	target := net.JoinHostPort(request.Host, strconv.Itoa(int(request.Port)))
	text := "CONNECT " + target + " HTTP/1.1\r\nHost: " + target + "\r\n"
	if auth != "" {
		text += "Proxy-Authorization: " + auth + "\r\n"
	}
	if _, err := io.WriteString(conn, text+"\r\n"); err != nil {
		var refused *Refused
		if errors.As(err, &refused) {
			return refused
		}
		return &Refused{Reason: reasonUpstream}
	}
	reader := bufio.NewReader(conn)
	response, err := http.ReadResponse(reader, &http.Request{Method: http.MethodConnect})
	if err != nil {
		return &Refused{Reason: reasonUpstream}
	}
	response.Body.Close()
	// Bytes after the answer would belong to the tunnel, which nobody has spoken through yet.
	if response.StatusCode != http.StatusOK || reader.Buffered() > 0 {
		return &Refused{Reason: reasonUpstream, Detail: uint16(response.StatusCode)}
	}
	_ = conn.SetDeadline(time.Time{})
	return nil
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
