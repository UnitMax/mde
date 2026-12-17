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
	"strings"
	"testing"
	"time"
)

func TestLeaseExpiryRevokesAndRefusesLateRevisions(t *testing.T) {
	s := NewState()
	start := s.Revision()
	if !s.Apply(start, "one", &Policy{AskSeconds: 30}) || !s.Renew("one") {
		t.Fatal("could not install and renew policy")
	}
	if s.Apply(start, "late", &Policy{}) || s.Renew("other") {
		t.Fatal("accepted a stale update or renewal")
	}
	policy := s.Policy()
	answer := s.ask(context.Background(), policy, Event{ID: "q"}).answer
	s.mu.Lock()
	s.armLocked(10 * time.Millisecond)
	s.mu.Unlock()
	select {
	case allowed := <-answer:
		if allowed || s.Answer("q", true) || s.Renew("one") || s.Apply("one", "late", &Policy{}) || s.Policy().AskSeconds != 0 {
			t.Fatal("expired permission remained usable")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("lease expiry did not cancel the question")
	}
	if !s.Apply(s.Revision(), "new", &Policy{AskSeconds: 1}) {
		t.Fatal("could not reconnect")
	}
}

func TestEarlierRuleCanRevokePrivateAccess(t *testing.T) {
	private := Rule{Host: "pkg.example.org", Private: true}
	before := Policy{Allow: []Rule{private}}
	after := Policy{Allow: []Rule{{Host: "*.example.org"}, private}}
	if onlyAddsPermissions(before, after) {
		t.Fatal("shadowed private rule was treated as an additional permission")
	}
}

func TestRevocationDuringDialClosesSocket(t *testing.T) {
	s := NewState()
	s.SetPolicy(&Policy{Allow: []Rule{{Host: "pkg.example"}}})
	a, b := net.Pipe()
	defer b.Close()
	dial := s.DialFor(s.Policy(), func(context.Context, string, string) (net.Conn, error) {
		s.Block()
		return a, nil
	})
	if conn, err := dial(context.Background(), "tcp", "unused"); conn != nil || err == nil {
		t.Fatal("accepted a late connection")
	}
	b.SetReadDeadline(time.Now().Add(time.Second))
	if _, err := b.Read(make([]byte, 1)); err != io.EOF {
		t.Fatalf("socket remained open: %v", err)
	}
}

func TestRuleRemovalClosesTunnelAndCancelsPendingQuestion(t *testing.T) {
	h := newHarness(t, hello())
	rule := Rule{Host: "pkg.example", Private: true}
	h.state.SetPolicy(&Policy{Allow: []Rule{rule}, AskSeconds: 30})
	conn, err := net.Dial("tcp", strings.TrimPrefix(h.proxy.URL, "http://"))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	conn.SetDeadline(time.Now().Add(3 * time.Second))
	fmt.Fprintf(conn, "CONNECT pkg.example:%d HTTP/1.1\r\nHost: pkg.example:%d\r\n\r\n", h.port, h.port)
	reader := bufio.NewReader(conn)
	response, err := http.ReadResponse(reader, &http.Request{Method: http.MethodConnect})
	if err != nil || response.StatusCode != 200 {
		t.Fatalf("CONNECT failed: %v", err)
	}
	answer := h.state.ask(context.Background(), h.state.Policy(), Event{ID: "pending"}).answer
	h.state.SetPolicy(&Policy{Allow: []Rule{rule, {Host: "other.example"}}, AskSeconds: 30})
	fmt.Fprint(conn, "GET / HTTP/1.1\r\nHost: pkg.example\r\n\r\n")
	response, err = http.ReadResponse(reader, nil)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(response.Body)
	response.Body.Close()
	if string(body) != "hello" {
		t.Fatal("adding a grant interrupted a permitted connection")
	}
	h.state.SetPolicy(&Policy{Deny: []Rule{rule}})
	select {
	case allowed := <-answer:
		if allowed || h.state.Answer("pending", true) {
			t.Fatal("accepted an answer after revocation")
		}
	case <-time.After(time.Second):
		t.Fatal("question remained pending")
	}
	if _, err := reader.ReadByte(); err != io.EOF {
		t.Fatalf("CONNECT stayed open: %v", err)
	}
}

func TestRevocationInterruptsHTTPAndBrokerStreams(t *testing.T) {
	for _, via := range []string{"http", "broker"} {
		t.Run(via, func(t *testing.T) {
			closed := make(chan struct{})
			h := newHarness(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(200)
				_, _ = io.WriteString(w, strings.Repeat("x", 8192))
				w.(http.Flusher).Flush()
				<-r.Context().Done()
				close(closed)
			}))
			h.state.SetPolicy(&Policy{
				Allow:     []Rule{{Host: "pkg.example", Private: true}},
				Providers: []Provider{{ID: "models", BaseURL: h.target.URL}},
			})
			var response *http.Response
			var err error
			if via == "http" {
				response, err = h.get("pkg.example")
			} else {
				var dialer net.Dialer
				resolve := func(context.Context, string) ([]netip.Addr, error) { return nil, nil }
				server := httptest.NewServer(&Broker{State: h.state, Dial: dialer.DialContext, Resolve: resolve})
				defer server.Close()
				response, err = (&http.Client{Timeout: 5 * time.Second}).Get(server.URL + "/models/models") // an inference call, so it passes without a question
			}
			if err != nil {
				t.Fatal(err)
			}
			defer response.Body.Close()
			h.state.Block()
			select {
			case <-closed:
			case <-time.After(2 * time.Second):
				t.Fatal("upstream stream remained open")
			}
		})
	}
}

func TestPendingDeadlineSurvivesReplayAndPolicyChanges(t *testing.T) {
	s := NewState()
	now := time.Unix(1000, 0)
	s.now = func() time.Time { return now }
	s.SetPolicy(&Policy{AskSeconds: 60})
	s.ask(context.Background(), s.Policy(), Event{ID: "original"})
	deadline := now.Add(time.Minute)
	now = now.Add(50 * time.Second)
	s.SetPolicy(&Policy{AskSeconds: 60, Allow: []Rule{{Host: "pkg.example"}}})
	for range maxEvents {
		s.Emit(Event{Kind: "end"})
	}
	pending := s.Pending()
	if len(pending) != 1 || pending[0].ID != "original" || pending[0].ExpiresAt != deadline.UnixMilli() {
		t.Fatalf("lost or extended a live request: %+v", pending)
	}
	now = deadline
	if len(s.Pending()) != 0 || s.Answer("original", true) {
		t.Fatal("accepted a late answer before timer cleanup")
	}

	s.ask(context.Background(), s.Policy(), Event{ID: "revoked"})
	s.SetPolicy(&Policy{AskSeconds: 120})
	if len(s.Pending()) != 0 || s.Answer("revoked", true) {
		t.Fatal("policy change kept an old question alive")
	}
}

func TestPendingExcludesAnsweredAndDisconnectedRequests(t *testing.T) {
	s := NewState()
	s.SetPolicy(&Policy{AskSeconds: 30})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	s.ask(ctx, s.Policy(), Event{ID: "gone"})
	s.ask(ctx, s.Policy(), Event{ID: "answered"})
	if !s.Answer("answered", true) || s.Answer("answered", true) || len(s.Pending()) != 1 {
		t.Fatal("decision was not consumed exactly once")
	}
	cancel()
	if len(s.Pending()) != 0 || s.Answer("gone", true) {
		t.Fatal("accepted a decision after the client left")
	}
}
