package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
)

// These tests see the gate (sandbox/gate) only from outside, through its three socket files, the way MDE and the
// helpers do. `npm run gate` builds it and sets GATE_MAIN to it. Names are looked up at a server of the test's own
// (gate_names_test.go).

// What the gate has room for, see sandbox/gate/src.
const (
	maxUnread      = 1024
	maxConnections = 256
	lease          = 30 * time.Second // how long rules hold without a sign of life from MDE
)

type runningGate struct {
	root       string
	web, model Open
	dns        *fakeDNS
	pid        int
}

func startGate(t *testing.T) *runningGate {
	t.Helper()
	t.Parallel()
	path := os.Getenv("GATE_MAIN")
	if path == "" {
		t.Skip("GATE_MAIN is not set")
	}
	root, err := os.MkdirTemp("", "gate") // not t.TempDir: a socket file's path has to be short
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(root) })
	g := &runningGate{root: root, dns: newFakeDNS(t), web: gateAt(root + "/web/gate.sock"), model: gateAt(root + "/model/gate.sock")}
	for name, text := range map[string]string{
		"resolv.conf": "# a comment\nsearch wrong.example\noptions ndots:0\nnameserver 127.0.0.1\nnameserver 127.0.0.99\n",
		"hosts":       "127.0.0.1 localhost\n::1 ip6-localhost\n127.0.0.1\tother host.docker.internal # this computer\n",
	} {
		if err := os.WriteFile(filepath.Join(g.root, name), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	command := exec.Command(path, g.root, g.root+"/resolv.conf", fmt.Sprint(g.dns.port), g.root+"/hosts")
	var output bytes.Buffer
	command.Stdout, command.Stderr = &output, &output
	if err := command.Start(); err != nil {
		t.Fatal(err)
	}
	g.pid = command.Process.Pid
	ended := make(chan error, 1)
	go func() { ended <- command.Wait() }()
	t.Cleanup(func() {
		select {
		case err := <-ended:
			t.Errorf("the gate ended by itself: %v\n%s", err, output.String())
		default:
			_ = command.Process.Kill()
			<-ended
		}
	})
	for range 200 {
		if conn, err := net.Dial("unix", g.root+"/model/gate.sock"); err == nil { // the last one it makes
			conn.Close()
			return g
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("the gate did not start\n%s", output.String())
	return nil
}

var kindNames = map[uint8]string{eventAllow: "allow", eventBlock: "block", eventAsk: "ask", eventEnd: "end", eventLimit: "limit"}

// mde is MDE's end of a control link. It keeps everything the gate sends.
type mde struct {
	t    *testing.T
	conn net.Conn

	mu      sync.Mutex
	changed chan struct{}
	lines   []string // events, in words
	seqs    []uint64
	ids     map[string]uint64 // the newest question about a host
	asked   map[uint64]question
	gone    map[uint64]bool
	replies []string
	sent    uint64 // in total, as the newest event says
	closed  bool
	run     uint64
}

func (g *runningGate) link(t *testing.T) *mde {
	t.Helper()
	conn, err := net.Dial("unix", g.root+"/control/gate.sock")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	m := &mde{t: t, conn: conn, changed: make(chan struct{}), ids: map[string]uint64{}, asked: map[uint64]question{}, gone: map[uint64]bool{}}
	kind, r, err := receive(conn)
	if err != nil || kind != msgHello || r.u8() != protocolVersion {
		t.Fatalf("no hello: %#x %v", kind, err)
	}
	m.run = r.u64()
	go m.read()
	return m
}

func (m *mde) read() {
	for {
		kind, r, err := receive(m.conn)
		m.mu.Lock()
		switch {
		case err != nil:
			m.closed = true
		case kind == msgEvent:
			event := readEvent(r)
			line := kindNames[event.Kind] + ":" + event.Host
			if event.Reason != reasonNone {
				line += ":" + event.Reason.text(event.Detail)
			}
			if event.Kind == eventEnd || event.Kind == eventLimit {
				line += fmt.Sprintf(" %d/%d", event.Sent, event.Received)
			}
			if event.Model {
				line += " model"
			}
			if event.Provider != "" {
				line += fmt.Sprintf(" %s %s %s", event.Provider, event.Method, event.Path)
			}
			if !r.end() {
				line = "a malformed event"
			}
			m.lines, m.seqs = append(m.lines, line), append(m.seqs, event.Seq)
			m.sent = event.Uploaded
		case kind == msgQuestion:
			q := readQuestion(r)
			if !r.end() {
				m.lines = append(m.lines, "a malformed question")
			}
			m.ids[q.Host], m.asked[q.ID] = q.ID, q
		case kind == msgQuestionGone:
			m.gone[r.u64()] = true
		case kind == msgState:
			m.replies = append(m.replies, fmt.Sprintf("state %d", r.u64()))
		case kind == msgRejected:
			m.replies = append(m.replies, fmt.Sprintf("rejected %d", r.u64()))
		case kind == msgAnswerResult:
			r.u64()
			m.replies = append(m.replies, fmt.Sprintf("answer %d", r.u8()))
		case kind == msgExternalResult:
			r.u32()
			m.replies = append(m.replies, fmt.Sprintf("external %d", r.u8()))
		default:
			m.replies = append(m.replies, fmt.Sprintf("unknown %#x", kind))
		}
		close(m.changed)
		m.changed = make(chan struct{})
		m.mu.Unlock()
		if err != nil {
			return
		}
	}
}

func (m *mde) until(what string, done func() bool) {
	m.t.Helper()
	deadline := time.After(8 * time.Second)
	for {
		m.mu.Lock()
		ok, changed := done(), m.changed
		m.mu.Unlock()
		if ok {
			return
		}
		select {
		case <-changed:
		case <-deadline:
			m.mu.Lock()
			defer m.mu.Unlock()
			m.t.Fatalf("waited for %s; %d events, the last %q; replies %q, closed %v", what, len(m.lines), m.lines[max(0, len(m.lines)-12):], m.replies, m.closed)
		}
	}
}

// send passes messages on and waits for the one reply that belongs to them.
func (m *mde) send(want string, messages ...*writer) {
	m.t.Helper()
	m.mu.Lock()
	before := len(m.replies)
	m.mu.Unlock()
	for _, w := range messages {
		if err := w.send(m.conn); err != nil {
			m.t.Fatal(err)
		}
	}
	m.until(want, func() bool { return len(m.replies) > before })
	if got := m.replies[before]; got != want {
		m.t.Fatalf("answered %q, want %q", got, want)
	}
}

func (m *mde) rules(r *Rules) {
	m.t.Helper()
	m.send(fmt.Sprintf("state %d", r.Revision), ruleMessages(r)...)
}

func (m *mde) log(want ...string) {
	m.t.Helper()
	m.until(fmt.Sprintf("%d events", len(want)), func() bool { return len(m.lines) >= len(want) })
	time.Sleep(20 * time.Millisecond) // one too many would come now
	m.mu.Lock()
	defer m.mu.Unlock()
	if strings.Join(m.lines, "\n") != strings.Join(want, "\n") {
		m.t.Fatalf("log\n%s\nwant\n%s", strings.Join(m.lines, "\n"), strings.Join(want, "\n"))
	}
	for i, seq := range m.seqs {
		if seq != uint64(i+1) {
			m.t.Fatalf("event %d has number %d", i+1, seq)
		}
	}
}

func (m *mde) question(host string, other uint64) uint64 {
	m.t.Helper()
	m.until("a question about "+host, func() bool { return m.ids[host] != 0 && m.ids[host] != other })
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.ids[host]
}

// echo is a server on every local address that counts what it gets and, unless it is mute, sends it back.
type echo struct {
	port  uint16
	mute  atomic.Bool
	mu    sync.Mutex
	bytes int
	conns int
	last  time.Time
	ended chan struct{}
}

func newEcho(t *testing.T) *echo {
	t.Helper()
	listener, err := net.Listen("tcp", ":0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { listener.Close() })
	e := &echo{port: uint16(listener.Addr().(*net.TCPAddr).Port), ended: make(chan struct{}, 1000)}
	go func() {
		_ = acceptAll(listener, func(conn net.Conn) {
			defer func() { conn.Close(); e.ended <- struct{}{} }()
			e.mu.Lock()
			e.conns++
			e.mu.Unlock()
			buffer := make([]byte, 32<<10)
			for {
				n, err := conn.Read(buffer)
				e.mu.Lock()
				e.bytes += n
				if n > 0 {
					e.last = time.Now()
				}
				e.mu.Unlock()
				if err != nil {
					return
				}
				if e.mute.Load() {
					continue
				}
				if _, err := conn.Write(buffer[:n]); err != nil {
					return
				}
			}
		})
	}()
	return e
}

func (e *echo) got() (int, int) {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.bytes, e.conns
}

func reason(err error) string {
	var refused *Refused
	if errors.As(err, &refused) {
		return refused.Reason.text(0)
	}
	return fmt.Sprint(err)
}

func (g *runningGate) refused(t *testing.T, open Open, request OpenRequest, want Reason) {
	t.Helper()
	conn, err := open(context.Background(), request)
	if conn != nil {
		conn.Close()
	}
	if reason(err) != want.text(0) {
		t.Fatalf("%s:%d: %v, want %q", request.Host, request.Port, err, want.text(0))
	}
}

func pingPong(t *testing.T, conn net.Conn, text string) {
	t.Helper()
	conn.SetDeadline(time.Now().Add(5 * time.Second))
	defer conn.SetDeadline(time.Time{})
	if _, err := io.WriteString(conn, text); err != nil {
		t.Fatal(err)
	}
	got := make([]byte, len(text))
	if _, err := io.ReadFull(conn, got); err != nil || string(got) != text {
		t.Fatalf("got %q, %v", got, err)
	}
}

func mustEnd(t *testing.T, conn net.Conn) {
	t.Helper()
	conn.SetDeadline(time.Now().Add(5 * time.Second))
	if _, err := conn.Read(make([]byte, 1)); err == nil || errors.Is(err, os.ErrDeadlineExceeded) {
		t.Fatalf("the connection stayed open: %v", err)
	}
}

func TestGateKeepsToItsRules(t *testing.T) {
	g := startGate(t)
	server := newEcho(t)
	m := g.link(t)
	at := func(host string) OpenRequest { return OpenRequest{Host: host, Port: server.port} }
	g.refused(t, g.web, at("127.0.0.1"), reasonPaused)
	m.rules(&Rules{Revision: 3,
		Allow:  []Rule{{Host: "127.0.0.1", Private: true}, {Host: "127.0.0.2"}, {Host: "127.0.0.3", Private: true}, {Host: "127.0.0.4", Private: true}},
		Deny:   []Rule{{Host: "127.0.0.3"}, {Host: "127.0.0.5"}},
		Models: []Endpoint{{"127.0.0.4", server.port}, {"127.0.0.5", server.port}}})
	conn, err := g.web(context.Background(), at("127.0.0.1"))
	if err != nil {
		t.Fatal(err)
	}
	pingPong(t, conn, "hello")
	conn.Close()
	m.until("the end", func() bool { return len(m.lines) == 3 })
	g.refused(t, g.web, at("127.0.0.2"), reasonLocalAddress)
	g.refused(t, g.web, at("127.0.0.3"), reasonDenyRule)
	g.refused(t, g.web, at("127.0.0.4"), reasonModelHost)
	g.refused(t, g.web, at("127.0.0.9"), reasonNotAllowed)
	broker := func(host string, ask bool) OpenRequest {
		return OpenRequest{Via: viaBroker, Ask: ask, Host: host, Port: server.port, Provider: "models", Method: "POST", Path: "/files"}
	}
	g.refused(t, g.model, broker("127.0.0.1", false), reasonNotModel)
	g.refused(t, g.model, broker("127.0.0.5", false), reasonDenyRule)
	g.refused(t, g.model, broker("127.0.0.4", true), reasonNotInference)
	if conn, err = g.model(context.Background(), broker("127.0.0.4", false)); err != nil {
		t.Fatal(err)
	}
	pingPong(t, conn, "model")
	conn.Close()
	m.log("block:127.0.0.1:network access is paused until MDE confirms the rules",
		"allow:127.0.0.1", "end:127.0.0.1 5/5",
		"block:127.0.0.2:the destination resolves to a local or private address",
		"block:127.0.0.3:denied by a rule",
		"block:127.0.0.4:model host: only through the broker model",
		"block:127.0.0.9:not allowed",
		"block:127.0.0.1:not a model endpoint of this sandbox models POST /files",
		"block:127.0.0.5:denied by a rule models POST /files",
		"block:127.0.0.4:not an inference request models POST /files",
		"allow:127.0.0.4 models POST /files", "end:127.0.0.4 5/5 models POST /files")
	if _, conns := server.got(); conns != 2 {
		t.Fatalf("%d connections arrived", conns)
	}
}

func TestGateRefusesInvalidRequests(t *testing.T) {
	g := startGate(t)
	m := g.link(t)
	m.rules(&Rules{Revision: 1, Allow: []Rule{{Host: "127.0.0.1", Private: true}}, Models: []Endpoint{{"127.0.0.1", 9}}, Direct: true})
	for _, request := range []OpenRequest{
		{Host: "PKG.example", Port: 443}, {Host: "a\r\nX: y", Port: 443}, {Host: "", Port: 443}, {Host: "127.0.0.1", Port: 0},
		{Host: "127.0.0.1", Port: 9, Via: viaBroker}, {Host: "127.0.0.1", Port: 9, Via: viaReviewer}, {Host: "127.0.0.1", Port: 9, Via: 77},
		{Host: "127.0.0.1", Port: 9, Ask: true}, {Host: strings.Repeat("a", 254), Port: 9},
	} {
		g.refused(t, g.web, request, reasonInvalid)
	}
	g.refused(t, g.model, OpenRequest{Host: "127.0.0.1", Port: 9}, reasonInvalid)
	for _, raw := range []*writer{message(msgRefused), message(msgOpen), message(msgOpen).u8(0).u8(2).u16(9).str("a").str("").str("").str(""),
		OpenRequest{Host: "127.0.0.1", Port: 9}.message().u8(0), message(msgBlock)} {
		conn, err := net.Dial("unix", g.root+"/web/gate.sock")
		if err != nil {
			t.Fatal(err)
		}
		if err := raw.send(conn); err != nil {
			t.Fatal(err)
		}
		mustEnd(t, conn)
		conn.Close()
	}
	m.until("ten events", func() bool { return len(m.lines) == 10 })
}

func TestGateAsks(t *testing.T) {
	g := startGate(t)
	server := newEcho(t)
	m := g.link(t)
	m.rules(&Rules{Revision: 1, AskSeconds: 1, Models: []Endpoint{{"127.0.0.4", server.port}}})
	model := OpenRequest{Via: viaBroker, Ask: true, Host: "127.0.0.4", Port: server.port, Provider: "models", Method: "GET", Path: "/x"}
	type answer struct {
		conn net.Conn
		err  error
	}
	ask := func(ctx context.Context, open Open, request OpenRequest) <-chan answer {
		done := make(chan answer, 1)
		go func() { conn, err := open(ctx, request); done <- answer{conn, err} }()
		return done
	}
	background := context.Background()

	// A yes opens this one request; the next one is asked about again.
	done := ask(background, g.model, model)
	first := m.question("127.0.0.4", 0)
	m.mu.Lock()
	if q := m.asked[first]; q.OpenRequest != (OpenRequest{Via: viaBroker, Host: model.Host, Port: model.Port, Provider: "models", Method: "GET", Path: "/x"}) || q.Model || q.Left < 500 || q.Left > 1000 {
		t.Errorf("the question says %+v", q)
	}
	m.mu.Unlock()
	m.send("answer 1", message(msgAnswer).u64(first).u8(1))
	got := <-done
	if got.err != nil {
		t.Fatal(got.err)
	}
	pingPong(t, got.conn, "yes")
	m.send("answer 0", message(msgAnswer).u64(first).u8(1))
	done = ask(background, g.model, model)
	second := m.question("127.0.0.4", first)
	m.send("answer 0", message(msgAnswer).u64(second+100).u8(1))
	m.send("answer 1", message(msgAnswer).u64(second).u8(0))
	if got := <-done; reason(got.err) != "denied" {
		t.Fatal(got.err)
	}
	got.conn.Close()

	// A yes does not make a local address public.
	done = ask(background, g.web, OpenRequest{Host: "127.0.0.1", Port: server.port})
	m.send("answer 1", message(msgAnswer).u64(m.question("127.0.0.1", 0)).u8(1))
	if got := <-done; reason(got.err) != reasonLocalAddress.text(0) {
		t.Fatal(got.err)
	}
	// Nobody answers.
	start := time.Now()
	if got := <-ask(background, g.web, OpenRequest{Host: "127.0.0.2", Port: 9}); reason(got.err) != "no answer" || time.Since(start) < 900*time.Millisecond {
		t.Fatal(got.err)
	}
	late := m.question("127.0.0.2", 0)
	m.send("answer 0", message(msgAnswer).u64(late).u8(1))
	// The helper leaves.
	ctx, cancel := context.WithCancel(background)
	ask(ctx, g.web, OpenRequest{Host: "127.0.0.3", Port: 9})
	left := m.question("127.0.0.3", 0)
	cancel()
	m.until("the question to go", func() bool { return m.gone[left] })
	m.send("answer 0", message(msgAnswer).u64(left).u8(1))
	// A model host stays closed until MDE turns direct access on, which leaves the question open.
	done = ask(background, g.web, OpenRequest{Host: "127.0.0.4", Port: server.port})
	id := m.question("127.0.0.4", second)
	m.send("answer 1", message(msgAnswer).u64(id).u8(1))
	if got := <-done; reason(got.err) != reasonModelHost.text(0) {
		t.Fatal(got.err)
	}
	done = ask(background, g.web, OpenRequest{Host: "127.0.0.4", Port: server.port})
	id = m.question("127.0.0.4", id)
	m.rules(&Rules{Revision: 2, AskSeconds: 1, Allow: []Rule{{Host: "127.0.0.4", Private: true}}, Models: []Endpoint{{"127.0.0.4", server.port}}, Direct: true})
	m.send("answer 1", message(msgAnswer).u64(id).u8(1))
	if got := <-done; got.err != nil {
		t.Fatal(got.err)
	} else {
		pingPong(t, got.conn, "direct")
		got.conn.Close()
	}
	m.until("every question to go", func() bool { return len(m.gone) == 7 })
	if _, conns := server.got(); conns != 2 {
		t.Fatalf("%d connections arrived", conns)
	}
}

func TestGateBlocks(t *testing.T) {
	g := startGate(t)
	server := newEcho(t)
	m := g.link(t)
	allow := []Rule{{Host: "127.0.0.1", Private: true}}
	for name, stop := range map[string]func(){
		"block":           func() { m.send("state 0", message(msgBlock)) },
		"a rule less":     func() { m.rules(&Rules{Revision: 8, AskSeconds: 30}) },
		"a new deny rule": func() { m.rules(&Rules{Revision: 8, AskSeconds: 30, Allow: allow, Deny: []Rule{{Host: "127.0.0.1"}}}) },
		"an upstream": func() {
			m.rules(&Rules{Revision: 8, AskSeconds: 30, Allow: allow, Upstream: &Upstream{Endpoint{"127.0.0.1", 9}, ""}})
		},
		"rejected rules": func() {
			m.send("rejected 9", ruleMessages(&Rules{Revision: 9, AskSeconds: 30, Allow: []Rule{{Host: "*"}}})...)
		},
		"a question's end": func() { m.rules(&Rules{Revision: 8, AskSeconds: 31, Allow: allow}) },
	} {
		m.rules(&Rules{Revision: 7, AskSeconds: 30, Allow: allow})
		conn, err := g.web(context.Background(), OpenRequest{Host: "127.0.0.1", Port: server.port})
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		pingPong(t, conn, "before")
		// More permission leaves it alone.
		m.rules(&Rules{Revision: 8, AskSeconds: 30, Allow: append(allow[:1:1], Rule{Host: "127.0.0.8"})})
		pingPong(t, conn, "still")
		waiting := make(chan error, 1)
		m.mu.Lock()
		before := m.ids["127.0.0.7"]
		m.mu.Unlock()
		go func() {
			_, err := g.web(context.Background(), OpenRequest{Host: "127.0.0.7", Port: server.port})
			waiting <- err
		}()
		m.question("127.0.0.7", before)
		bytes, _ := server.got()
		stop()
		_, _ = conn.Write([]byte("after"))
		mustEnd(t, conn)
		conn.Close()
		if err := <-waiting; reason(err) != reasonRulesChanged.text(0) {
			t.Fatalf("%s: the question ended with %v", name, err)
		}
		<-server.ended
		if after, _ := server.got(); after != bytes {
			t.Fatalf("%s: %d bytes were sent after it", name, after-bytes)
		}
	}
}

func TestGateStopsAtTheUploadLimit(t *testing.T) {
	g := startGate(t)
	server := newEcho(t)
	server.mute.Store(true) // what it sent back would be unread when the gate closes, which cuts off its reading
	m := g.link(t)
	const limit = 300_000
	rules := &Rules{Revision: 1, Allow: []Rule{{Host: "127.0.0.1", Private: true}}, Models: []Endpoint{{"llm.example", 443}}, UploadLimit: limit}
	m.rules(rules)
	reviewer := func(host string, size uint64) *writer {
		return message(msgExternal).u32(1).u16(443).u64(size).str(host)
	}
	m.send("external 0", reviewer("llm.example", 1000))
	m.send("external 13", reviewer("other.example", 1))
	m.send("external 4", reviewer("llm.example", limit-999))
	m.send("external 15", reviewer("Bad Host", 1))
	var conns []net.Conn
	for range 4 {
		conn, err := g.web(context.Background(), OpenRequest{Host: "127.0.0.1", Port: server.port})
		if err != nil {
			t.Fatal(err)
		}
		conns = append(conns, conn)
	}
	var all sync.WaitGroup
	for _, conn := range conns {
		all.Add(1)
		go func() {
			defer all.Done()
			defer conn.Close()
			go func() { _, _ = io.Copy(io.Discard, conn) }()
			for {
				if _, err := conn.Write(make([]byte, 7001)); err != nil {
					return
				}
			}
		}()
	}
	all.Wait()
	for range 4 {
		<-server.ended
	}
	if bytes, _ := server.got(); bytes != limit-1000 {
		t.Fatalf("%d bytes arrived, want exactly %d", bytes, limit-1000)
	}
	g.refused(t, g.web, OpenRequest{Host: "127.0.0.1", Port: server.port}, reasonUploadLimit)
	m.until("one limit event", func() bool {
		return strings.Count(strings.Join(m.lines, "\n"), "limit:") == 1 && m.sent == limit
	})
	// A higher limit goes on from there.
	rules.Revision, rules.UploadLimit = 2, limit+5
	m.rules(rules)
	conn, err := g.web(context.Background(), OpenRequest{Host: "127.0.0.1", Port: server.port})
	if err != nil {
		t.Fatal(err)
	}
	_, _ = conn.Write([]byte("0123456789"))
	mustEndAfter(t, conn, 5)
	<-server.ended
	if bytes, _ := server.got(); bytes != limit-1000+5 {
		t.Fatalf("%d bytes arrived in the end", bytes)
	}
}

// mustEndAfter reads until the end and allows at most count bytes before it.
func mustEndAfter(t *testing.T, conn net.Conn, count int) {
	t.Helper()
	conn.SetDeadline(time.Now().Add(5 * time.Second))
	rest, err := io.ReadAll(conn)
	if len(rest) > count || errors.Is(err, os.ErrDeadlineExceeded) {
		t.Fatalf("read %d bytes, %v", len(rest), err)
	}
	conn.Close()
}

func TestGateTakesNewLinks(t *testing.T) {
	g := startGate(t)
	server := newEcho(t)
	first := g.link(t)
	first.rules(&Rules{Revision: 4, AskSeconds: 20, Allow: []Rule{{Host: "127.0.0.1", Private: true}}})
	conn, err := g.web(context.Background(), OpenRequest{Host: "127.0.0.1", Port: server.port})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _, _ = g.web(ctx, OpenRequest{Host: "127.0.0.2", Port: 9}) }()
	first.question("127.0.0.2", 0)
	// Each new link gets the whole log and the open question, and ends the one before. What is open goes on.
	for range 2 {
		next := g.link(t)
		next.question("127.0.0.2", 0)
		next.log("allow:127.0.0.1", "ask:127.0.0.2")
		if next.run != first.run {
			t.Fatal("another run")
		}
		first.until("the old link to end", func() bool { return first.closed })
		next.send("state 4", message(msgAlive).u64(4))
		first = next
	}
	pingPong(t, conn, "still there")
	// Nonsense ends the link and changes nothing.
	for _, raw := range []*writer{message(0x70), rule(listAllow, 0, "a.example", 1), message(msgRulesEnd).u64(1).u16(0).u8(0).u64(0),
		message(msgExternal).u32(1).u16(1).u64(1).u8(200), OpenRequest{Host: "a", Port: 1}.message()} {
		next := g.link(t)
		if err := raw.send(next.conn); err != nil {
			t.Fatal(err)
		}
		next.until("the end of the link", func() bool { return next.closed })
	}
	last := g.link(t)
	last.send("state 4", message(msgAlive).u64(4))
	pingPong(t, conn, "and still")
	conn.Close()
}

func TestGateSaysWhatFailed(t *testing.T) {
	g := startGate(t)
	m := g.link(t)
	m.rules(&Rules{Revision: 1, AskSeconds: 20, Allow: []Rule{{Host: "127.0.0.1", Private: true}}})
	g.refused(t, g.web, OpenRequest{Host: "127.0.0.1", Port: 1}, reasonConnect) // nothing listens there
	// Bytes before the permission end the request.
	conn, err := net.Dial("unix", g.root+"/web/gate.sock")
	if err != nil {
		t.Fatal(err)
	}
	if err := (OpenRequest{Host: "127.0.0.2", Port: 9}).message().send(conn); err != nil {
		t.Fatal(err)
	}
	m.question("127.0.0.2", 0)
	_, _ = conn.Write([]byte("early"))
	if kind, r, err := receive(conn); err != nil || kind != msgRefused || Reason(r.u8()) != reasonClientLeft {
		t.Fatalf("%#x, %v", kind, err)
	}
	conn.Close()
	m.log("allow:127.0.0.1", "end:127.0.0.1:the destination could not be reached 0/0", "ask:127.0.0.2", "block:127.0.0.2:client left")
}

func TestGateRefusesTooManyConnections(t *testing.T) {
	g := startGate(t)
	m := g.link(t)
	m.rules(&Rules{Revision: 1, AskSeconds: 30})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	for range maxConnections {
		go func() { _, _ = g.web(ctx, OpenRequest{Host: "127.0.0.1", Port: 9}) }()
	}
	m.until("all questions", func() bool { return len(m.lines) == maxConnections })
	g.refused(t, g.web, OpenRequest{Host: "127.0.0.1", Port: 9}, reasonBusy)
	cancel()
	m.until("all to leave", func() bool { return len(m.lines) == 2*maxConnections+1 && len(m.gone) == maxConnections })
	waiting := make(chan error, 1)
	go func() {
		_, err := g.web(context.Background(), OpenRequest{Host: "127.0.0.3", Port: 9})
		waiting <- err
	}()
	m.send("answer 1", message(msgAnswer).u64(m.question("127.0.0.3", 0)).u8(0))
	<-waiting
}

// While MDE does not read the log, nothing new is opened, and nothing that was opened is missing from it later.
func TestGateOpensNothingWithAFullLog(t *testing.T) {
	g := startGate(t)
	server := newEcho(t)
	m := g.link(t)
	m.rules(&Rules{Revision: 1, Allow: []Rule{{Host: "127.0.0.1", Private: true}}})
	conn, err := g.web(context.Background(), OpenRequest{Host: "127.0.0.1", Port: server.port})
	if err != nil {
		t.Fatal(err)
	}
	m.until("the first event", func() bool { return len(m.lines) == 1 })
	m.conn.Close()
	time.Sleep(50 * time.Millisecond)
	for range maxUnread {
		g.refused(t, g.web, OpenRequest{Host: "127.0.0.2", Port: 9}, reasonNotAllowed)
	}
	g.refused(t, g.web, OpenRequest{Host: "127.0.0.1", Port: server.port}, reasonLogFull)
	pingPong(t, conn, "open ones go on")
	conn.Close()
	<-server.ended
	next := g.link(t)
	next.until("the whole log", func() bool { return len(next.lines) == maxUnread+2 })
	if got := next.lines[maxUnread+1]; got != "end:127.0.0.1 15/15" {
		t.Fatalf("the last event is %q", got)
	}
	time.Sleep(50 * time.Millisecond)
	if conn, err = g.web(context.Background(), OpenRequest{Host: "127.0.0.1", Port: server.port}); err != nil {
		t.Fatal(err)
	}
	conn.Close()
}

// 30 seconds after the last sign of life nothing more is sent, whatever is still open.
func TestGateEndsPermissionsAfterSilence(t *testing.T) {
	g := startGate(t)
	server := newEcho(t)
	m := g.link(t)
	m.rules(&Rules{Revision: 1, Allow: []Rule{{Host: "127.0.0.1", Private: true}}})
	conn, err := g.web(context.Background(), OpenRequest{Host: "127.0.0.1", Port: server.port})
	if err != nil {
		t.Fatal(err)
	}
	go func() { _, _ = io.Copy(io.Discard, conn) }()
	time.Sleep(2 * time.Second)
	m.send("state 1", message(msgAlive).u64(1))
	heard := time.Now()
	time.AfterFunc(3*time.Second, func() { _ = message(msgAlive).u64(2).send(m.conn) }) // other rules' sign of life
	for {
		if _, err := conn.Write([]byte("x")); err != nil {
			break
		}
		if time.Since(heard) > 35*time.Second {
			t.Fatal("the connection outlived the silence")
		}
		time.Sleep(5 * time.Millisecond)
	}
	<-server.ended
	server.mu.Lock()
	last := server.last.Sub(heard)
	server.mu.Unlock()
	t.Logf("the last byte arrived %v after the last sign of life", last)
	if last < 29*time.Second || last > lease+100*time.Millisecond {
		t.Fatal("not 30 seconds")
	}
	g.refused(t, g.web, OpenRequest{Host: "127.0.0.1", Port: server.port}, reasonPaused)
}

func TestGatePassesBytesUnchanged(t *testing.T) {
	g := startGate(t)
	server := newEcho(t)
	m := g.link(t)
	m.rules(&Rules{Revision: 1, Allow: []Rule{{Host: "127.0.0.1", Private: true}, {Host: "::1", Private: true}}})
	var all sync.WaitGroup
	start := time.Now()
	const size = 16 << 20
	for i, host := range []string{"127.0.0.1", "::1", "127.0.0.1", "::1"} {
		all.Add(1)
		go func() {
			defer all.Done()
			conn, err := g.web(context.Background(), OpenRequest{Host: host, Port: server.port})
			if err != nil {
				t.Error(host, err)
				return
			}
			defer conn.Close()
			random := rand.NewChaCha8([32]byte{byte(i)})
			sent, received := sha256.New(), sha256.New()
			written := make(chan struct{})
			go func() { _, _ = io.CopyN(io.MultiWriter(conn, sent), random, size); close(written) }()
			if _, err := io.CopyN(received, conn, size); err != nil {
				t.Error(host, err)
				return
			}
			<-written
			if !bytes.Equal(sent.Sum(nil), received.Sum(nil)) {
				t.Error("the bytes came back different")
			}
		}()
	}
	all.Wait()
	t.Logf("%d MiB there and back in %v", 4*size>>20, time.Since(start))
}

// What an agent that installs packages while it talks to its model looks like: many short requests at once, through the
// real helpers and the real gate.
func TestGateWithItsHelpers(t *testing.T) {
	g := startGate(t)
	streaming := make(chan struct{}, 2)
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/models/stream") || r.URL.Path == "/stream" {
			_, _ = io.WriteString(w, "first")
			w.(http.Flusher).Flush()
			streaming <- struct{}{}
			<-r.Context().Done()
			return
		}
		_ = http.NewResponseController(w).EnableFullDuplex() // it answers while the request is still being sent
		_, _ = io.Copy(w, r.Body)
	}))
	defer origin.Close()
	port := portOf(origin.URL)
	web := httptest.NewServer(&Forwarder{Open: g.web})
	defer web.Close()
	model := httptest.NewServer(newBroker(t, g.model, modelConfig{Providers: []Provider{{ID: "llm", BaseURL: fmt.Sprintf("http://llm.example:%d/v1", port)}}}))
	defer model.Close()
	g.dns.set("pkg.example", "127.0.0.1")
	g.dns.set("llm.example", "127.0.0.1")
	m := g.link(t)
	m.rules(&Rules{Revision: 1, Allow: []Rule{{Host: "pkg.example", Private: true}}, Models: []Endpoint{{"llm.example", port}}})

	client := through(web.URL)
	const workers, each = 60, 25
	var all sync.WaitGroup
	for worker := range workers {
		all.Add(1)
		go func() {
			defer all.Done()
			random := rand.NewChaCha8([32]byte{byte(worker)})
			for i := range each {
				body := make([]byte, 1+worker*i*40)
				_, _ = random.Read(body)
				var got []byte
				var err error
				switch i % 3 {
				case 0, 1:
					use, address := client, fmt.Sprintf("http://pkg.example:%d/", port)
					if i%3 == 1 {
						use, address = http.DefaultClient, model.URL+"/llm/chat/completions"
					}
					var response *http.Response
					if response, err = use.Post(address, "", bytes.NewReader(body)); err == nil {
						if got, err = io.ReadAll(response.Body); response.StatusCode != 200 {
							err = fmt.Errorf("answered %d %s", response.StatusCode, got)
						}
						response.Body.Close()
					}
				case 2:
					conn, reader, answer, text := connect(t, web.URL, fmt.Sprintf("pkg.example:%d", port))
					if answer.StatusCode != 200 {
						t.Errorf("CONNECT: %s %s", answer.Status, text)
						return
					}
					fmt.Fprintf(conn, "POST / HTTP/1.1\r\nHost: x\r\nContent-Length: %d\r\nConnection: close\r\n\r\n", len(body))
					go func() { _, _ = conn.Write(body) }()
					var inner *http.Response
					if inner, err = http.ReadResponse(reader, nil); err == nil {
						got, err = io.ReadAll(inner.Body)
					}
					conn.Close()
				}
				if err != nil || !bytes.Equal(got, body) {
					t.Errorf("request %d of %d: %v, %d of %d bytes", i, worker, err, len(got), len(body))
					return
				}
			}
		}()
	}
	all.Wait()
	m.until("every request in the log", func() bool { return len(m.lines) == 2*workers*each })

	// Block ends what still streams.
	var ends []io.ReadCloser
	for _, start := range []func() (*http.Response, error){
		func() (*http.Response, error) { return client.Get(fmt.Sprintf("http://pkg.example:%d/stream", port)) },
		func() (*http.Response, error) { return http.Get(model.URL + "/llm/models/stream") },
	} {
		response, err := start()
		if err != nil {
			t.Fatal(err)
		}
		<-streaming
		ends = append(ends, response.Body)
	}
	m.send("state 0", message(msgBlock))
	for _, body := range ends {
		done := make(chan struct{})
		go func() { _, _ = io.ReadAll(body); body.Close(); close(done) }()
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			t.Fatal("a stream outlived the block")
		}
	}
}

// Random bytes on every socket file must not end the gate, open anything or change the rules.
func TestGateSurvivesNoise(t *testing.T) {
	g := startGate(t)
	server := newEcho(t)
	m := newMaker(t)
	control := g.link(t)
	control.rules(&Rules{Revision: 9, Allow: []Rule{{Host: "127.0.0.1", Private: true}}})
	samples := [][]byte{}
	for _, w := range append(ruleMessages(m.rules()), OpenRequest{Host: "127.0.0.2", Port: server.port}.message(),
		message(msgAlive).u64(9), message(msgAnswer).u64(1).u8(1), message(msgExternal).u32(1).u16(1).u64(1).str("llm.example")) {
		raw, _ := w.done()
		samples = append(samples, raw)
	}
	count := 0
	for end := time.Now().Add(4 * time.Second); time.Now().Before(end); count++ {
		conn, err := net.Dial("unix", g.root+pick(m, []string{"/web/gate.sock", "/model/gate.sock"}))
		if errors.Is(err, syscall.EAGAIN) { // more are waiting than Linux keeps
			time.Sleep(time.Millisecond)
			continue
		}
		if err != nil {
			t.Fatal(err)
		}
		raw := append([]byte(nil), pick(m, samples)...)
		for range m.IntN(4) {
			raw[m.IntN(len(raw))] = byte(m.Uint32())
		}
		raw = raw[:m.IntN(len(raw)+1)]
		_, _ = conn.Write(raw)
		conn.Close()
	}
	t.Logf("%d connections with noise", count)
	if _, conns := server.got(); conns != 0 {
		t.Fatalf("%d connections were opened", conns)
	}
	next := g.link(t)
	next.send("state 9", message(msgAlive).u64(9))
	conn, err := g.web(context.Background(), OpenRequest{Host: "127.0.0.1", Port: server.port})
	if err != nil {
		t.Fatal(err)
	}
	pingPong(t, conn, "fine")
	conn.Close()
}

// Nothing permitted needs the upstream proxy's password, so it does not stay in the gate's memory.
func TestGateForgetsThePassword(t *testing.T) {
	g := startGate(t)
	const password = "Basic c2VjcmV0LXBhc3N3b3Jk"
	m := g.link(t)
	rules := &Rules{Revision: 1, Allow: []Rule{{Host: "pkg.example"}}, Upstream: &Upstream{Endpoint{"127.0.0.1", 1}, password}}
	m.rules(rules)
	g.refused(t, g.web, OpenRequest{Host: "pkg.example", Port: 443}, reasonConnect)
	if countInMemory(t, g.pid, password) == 0 {
		t.Fatal("this test does not see the gate's memory")
	}
	m.send("state 0", message(msgBlock))
	m.send("state 0", message(msgAlive).u64(1)) // the gate has gone round once more
	if count := countInMemory(t, g.pid, password); count != 0 {
		t.Fatalf("the password is in the gate's memory %d times", count)
	}
}

func countInMemory(t *testing.T, pid int, text string) int {
	t.Helper()
	maps, err := os.ReadFile(fmt.Sprintf("/proc/%d/maps", pid))
	if err != nil {
		t.Fatal(err)
	}
	memory, err := os.Open(fmt.Sprintf("/proc/%d/mem", pid))
	if err != nil {
		t.Skip("not allowed to read another process's memory here")
	}
	defer memory.Close()
	count := 0
	for _, line := range strings.Split(string(maps), "\n") {
		var from, to int64
		var access string
		if n, _ := fmt.Sscanf(line, "%x-%x %s", &from, &to, &access); n != 3 || !strings.HasPrefix(access, "rw") {
			continue
		}
		raw := make([]byte, to-from)
		n, _ := memory.ReadAt(raw, from)
		count += bytes.Count(raw[:n], []byte(text))
	}
	return count
}
