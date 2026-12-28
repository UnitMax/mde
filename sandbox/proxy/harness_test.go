package main

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

// SetPolicy puts rules in force the way MDE does.
func (s *State) SetPolicy(rules *Rules) {
	if rules.Revision == 0 {
		rules.Revision = 1
	}
	if err := rules.Validate(); err != nil {
		panic(err)
	}
	s.Apply(rules)
}

func toLoopback(context.Context, string) ([]netip.Addr, error) {
	return []netip.Addr{netip.MustParseAddr("127.0.0.1")}, nil
}

func dialTCP(ctx context.Context, network, address string) (net.Conn, error) {
	var dialer net.Dialer
	return dialer.DialContext(ctx, network, address)
}

// testGate runs a gate behind real socket files and returns the two ways in.
func testGate(t *testing.T, gate *Gate) (web, model Open) {
	t.Helper()
	// Not t.TempDir: a socket file's path has to be short.
	dir, err := os.MkdirTemp("", "gate")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	open := func(name string, source Source) Open {
		path := filepath.Join(dir, name, "gate.sock")
		listener, err := listenUnix(path)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { listener.Close() })
		go func() { _ = acceptAll(listener, func(conn net.Conn) { gate.Serve(conn, source) }) }()
		return gateAt(path)
	}
	return open("web", fromWeb), open("model", fromModel)
}

// harness is a web helper and a gate for which every name resolves to a local test server.
type harness struct {
	state  *State
	proxy  *httptest.Server
	target *httptest.Server
	port   uint16
	model  Open
}

func newHarness(t *testing.T, handler http.Handler) *harness {
	t.Helper()
	target := httptest.NewServer(handler)
	t.Cleanup(target.Close)
	state := NewState()
	web, model := testGate(t, &Gate{State: state, Resolve: toLoopback, Dial: dialTCP})
	proxy := httptest.NewServer(&Forwarder{Open: web})
	t.Cleanup(proxy.Close)
	return &harness{state: state, proxy: proxy, target: target, port: portOf(target.URL), model: model}
}

func portOf(raw string) uint16 {
	parsed, _ := url.Parse(raw)
	port, _ := strconv.ParseUint(parsed.Port(), 10, 16)
	return uint16(port)
}

func (h *harness) client() *http.Client {
	proxyURL, _ := url.Parse(h.proxy.URL)
	return &http.Client{Transport: &http.Transport{Proxy: http.ProxyURL(proxyURL), DisableKeepAlives: true}, Timeout: 10 * time.Second}
}

func (h *harness) get(host string) (*http.Response, error) {
	return h.client().Get(fmt.Sprintf("http://%s:%d/", host, h.port))
}

// open makes a CONNECT request and returns the connection when it was allowed, else the status.
func (h *harness) open(t *testing.T, host string) (net.Conn, *bufio.Reader, string) {
	t.Helper()
	conn, err := net.Dial("tcp", strings.TrimPrefix(h.proxy.URL, "http://"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	conn.SetDeadline(time.Now().Add(10 * time.Second))
	fmt.Fprintf(conn, "CONNECT %s:%d HTTP/1.1\r\nHost: %s:%d\r\n\r\n", host, h.port, host, h.port)
	reader := bufio.NewReader(conn)
	response, err := http.ReadResponse(reader, &http.Request{Method: http.MethodConnect})
	if err != nil {
		t.Fatal(err)
	}
	if response.StatusCode != http.StatusOK {
		return nil, nil, response.Status
	}
	return conn, reader, ""
}

func (h *harness) connect(t *testing.T, host string) string {
	t.Helper()
	conn, reader, status := h.open(t, host)
	if conn == nil {
		return status
	}
	fmt.Fprintf(conn, "GET / HTTP/1.1\r\nHost: %s\r\nConnection: close\r\n\r\n", host)
	inner, err := http.ReadResponse(reader, nil)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(inner.Body)
	return string(body)
}

func hello() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, "hello") })
}

// events waits until the log has settled on count events and returns them.
func (s *State) wait(t *testing.T, count int) []Event {
	t.Helper()
	deadline := time.After(5 * time.Second)
	for {
		events, _, changed := s.EventsAfter(0)
		if len(events) >= count {
			return events
		}
		select {
		case <-changed:
		case <-deadline:
			t.Fatalf("only %d of %d events: %+v", len(events), count, events)
		}
	}
}

func (s *State) sent() uint64 {
	_, uploaded := s.status()
	return uploaded
}

var kindNames = map[uint8]string{eventAllow: "allow", eventBlock: "block", eventAsk: "ask", eventEnd: "end", eventLimit: "limit"}

func summary(events []Event) string {
	var parts []string
	for _, event := range events {
		text := kindNames[event.Kind] + ":" + event.Host
		if event.Reason != reasonNone {
			text += ":" + event.Reason.text(event.Detail)
		}
		parts = append(parts, text)
	}
	return strings.Join(parts, ", ")
}

// answerNext answers the next question and passes the question on.
func answerNext(t *testing.T, state *State, allow bool) <-chan question {
	t.Helper()
	asked := make(chan question, 1)
	go func() {
		defer close(asked)
		deadline := time.After(5 * time.Second)
		for {
			_, open, changed := state.EventsAfter(0)
			if len(open) > 0 {
				state.Answer(open[0].ID, allow)
				asked <- open[0]
				return
			}
			select {
			case <-changed:
			case <-deadline:
				return
			}
		}
	}()
	return asked
}

func lastBlock(state *State) Event {
	events, _, _ := state.EventsAfter(0)
	for i := len(events) - 1; i >= 0; i-- {
		if events[i].Kind == eventBlock {
			return events[i]
		}
	}
	return Event{}
}
