package main

import (
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"testing"
)

// fakeGate stands in for the gate where a test is about the helpers. It says what decide says and connects every host
// to this computer. The gate itself is tested in gate_test.go.
type fakeGate struct {
	open   Open
	decide func(OpenRequest) Reason
	left   chan struct{} // gets one when a helper leaves a request that is on hold

	mu       sync.Mutex
	requests []OpenRequest
	conns    []net.Conn
}

const hold Reason = 255 // the gate waits, as it does for the person's answer

func newFakeGate(t *testing.T, decide func(OpenRequest) Reason) *fakeGate {
	t.Helper()
	// Not t.TempDir: a socket file's path has to be short.
	dir, err := os.MkdirTemp("", "gate")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	path := filepath.Join(dir, "gate.sock")
	listener, err := listenUnix(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { listener.Close() })
	g := &fakeGate{open: gateAt(path), decide: decide, left: make(chan struct{}, 10)}
	go func() { _ = acceptAll(listener, g.serve) }()
	return g
}

func allowAll(OpenRequest) Reason { return reasonNone }

func (g *fakeGate) serve(helper net.Conn) {
	defer helper.Close()
	request, err := readOpen(helper)
	if err != nil {
		return
	}
	g.mu.Lock()
	g.requests = append(g.requests, request)
	g.mu.Unlock()
	reason := g.decide(request)
	if reason == hold {
		_, _ = helper.Read(make([]byte, 1))
		g.left <- struct{}{}
		return
	}
	var remote net.Conn
	if reason == reasonNone {
		if remote, err = net.Dial("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(int(request.Port)))); err != nil {
			reason = reasonConnect
		}
	}
	if reason != reasonNone {
		_ = message(msgRefused).u8(uint8(reason)).u16(0).send(helper)
		return
	}
	g.mu.Lock()
	g.conns = append(g.conns, remote)
	g.mu.Unlock()
	if message(msgOpened).send(helper) == nil {
		pipe(helper, helper, remote)
	}
	remote.Close()
}

// asked returns the requests since the last call.
func (g *fakeGate) asked() []OpenRequest {
	g.mu.Lock()
	defer g.mu.Unlock()
	requests := g.requests
	g.requests = nil
	return requests
}

// cut ends every connection, as the gate does when a permission is taken away.
func (g *fakeGate) cut() {
	g.mu.Lock()
	defer g.mu.Unlock()
	for _, conn := range g.conns {
		conn.Close()
	}
}

func portOf(raw string) uint16 {
	parsed, _ := url.Parse(raw)
	port, _ := strconv.ParseUint(parsed.Port(), 10, 16)
	return uint16(port)
}

// through is a client that uses a web helper as its proxy.
func through(proxy string) *http.Client {
	proxyURL, _ := url.Parse(proxy)
	return &http.Client{Transport: &http.Transport{Proxy: http.ProxyURL(proxyURL), DisableKeepAlives: true}}
}
