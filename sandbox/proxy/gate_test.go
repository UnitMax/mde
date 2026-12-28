package main

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestNothingOpensBeforeMDEHasSentRules(t *testing.T) {
	h := newHarness(t, hello())
	response, err := h.get("models.dev")
	if err != nil {
		t.Fatal(err)
	}
	if response.StatusCode != http.StatusForbidden {
		t.Fatalf("status %d", response.StatusCode)
	}
	if got := h.connect(t, "models.dev"); !strings.HasPrefix(got, "403") {
		t.Fatalf("CONNECT answered %q", got)
	}
	if block := lastBlock(h.state); block.Reason != reasonPaused {
		t.Fatalf("block %+v", block)
	}
}

func TestLocalAddressNeedsAPrivateRule(t *testing.T) {
	h := newHarness(t, hello())
	h.state.SetPolicy(&Rules{Allow: []Rule{{Host: "pkg.example"}}})
	if got := h.connect(t, "pkg.example"); !strings.HasPrefix(got, "502") {
		t.Fatalf("CONNECT answered %q", got)
	}
	h.state.SetPolicy(&Rules{Allow: []Rule{{Host: "pkg.example", Private: true}}})
	if got := h.connect(t, "pkg.example"); got != "hello" {
		t.Fatalf("CONNECT answered %q", got)
	}
	response, err := h.get("pkg.example")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(response.Body)
	if string(body) != "hello" {
		t.Fatalf("plain HTTP answered %q", body)
	}
	if got := summary(h.state.wait(t, 5)); got != "block:pkg.example:the destination resolves to a local or private address, allow:pkg.example, end:pkg.example, allow:pkg.example, end:pkg.example" {
		t.Fatalf("log: %s", got)
	}
}

func TestGateLooksUpNamesOnlyAfterPermission(t *testing.T) {
	var looked atomic.Int64
	state := NewState()
	web, _ := testGate(t, &Gate{State: state, Dial: dialTCP, Resolve: func(context.Context, string) ([]netip.Addr, error) {
		looked.Add(1)
		return nil, errors.New("no such name")
	}})
	ask := func() error {
		conn, err := web(context.Background(), OpenRequest{Host: "secret-data.example", Port: 443})
		if conn != nil {
			conn.Close()
		}
		return err
	}
	_ = ask()
	state.SetPolicy(&Rules{Deny: []Rule{{Host: "secret-data.example"}}, AskSeconds: 5})
	_ = ask()
	state.SetPolicy(&Rules{AskSeconds: 5})
	asked := answerNext(t, state, false)
	_ = ask()
	<-asked
	if looked.Load() != 0 {
		t.Fatal("a name was looked up without permission")
	}
	asked = answerNext(t, state, true)
	var refused *Refused
	if err := ask(); !errors.As(err, &refused) || refused.Reason != reasonLookup || looked.Load() != 1 {
		t.Fatalf("err %v, looked up %d times", err, looked.Load())
	}
	<-asked
}

func TestAnswersDecideOneRequestEach(t *testing.T) {
	h := newHarness(t, hello())
	h.state.SetPolicy(&Rules{AskSeconds: 5})
	asked := answerNext(t, h.state, false)
	if got := h.connect(t, "first.example"); !strings.HasPrefix(got, "403") {
		t.Fatalf("refused question answered %q", got)
	}
	<-asked
	// A yes never lifts the block on local addresses.
	asked = answerNext(t, h.state, true)
	if got := h.connect(t, "second.example"); !strings.HasPrefix(got, "502") {
		t.Fatalf("allowed question answered %q", got)
	}
	<-asked
	// The next request to the same host is asked about again.
	asked = answerNext(t, h.state, false)
	if got := h.connect(t, "second.example"); !strings.HasPrefix(got, "403") {
		t.Fatalf("second request answered %q", got)
	}
	if (<-asked).Host != "second.example" {
		t.Fatal("the second request was not asked about")
	}
	want := "ask:first.example, block:first.example:denied, ask:second.example, block:second.example:the destination resolves to a local or private address, ask:second.example, block:second.example:denied"
	if got := summary(h.state.wait(t, 6)); got != want {
		t.Fatalf("log: %s", got)
	}
}

func TestUnansweredQuestionTimesOut(t *testing.T) {
	h := newHarness(t, hello())
	h.state.SetPolicy(&Rules{AskSeconds: 1})
	start := time.Now()
	if got := h.connect(t, "slow.example"); !strings.HasPrefix(got, "403") {
		t.Fatalf("answered %q", got)
	}
	if time.Since(start) < 900*time.Millisecond {
		t.Fatal("did not wait for an answer")
	}
	if block := lastBlock(h.state); block.Reason != reasonNoAnswer {
		t.Fatalf("block %+v", block)
	}
}

func TestLeavingTakesTheQuestionBack(t *testing.T) {
	h := newHarness(t, hello())
	h.state.SetPolicy(&Rules{AskSeconds: 30})
	conn, err := net.Dial("tcp", strings.TrimPrefix(h.proxy.URL, "http://"))
	if err != nil {
		t.Fatal(err)
	}
	fmt.Fprint(conn, "CONNECT gone.example:443 HTTP/1.1\r\nHost: gone.example:443\r\n\r\n")
	id := h.state.wait(t, 1)[0].ID
	conn.Close()
	h.state.wait(t, 2)
	if block := lastBlock(h.state); block.Reason != reasonClientLeft || h.state.Answer(id, true) {
		t.Fatalf("block %+v", block)
	}
}

// A yes to the question about a model host does not open it; direct model access does.
func TestModelHostNeedsDirectAccess(t *testing.T) {
	h := newHarness(t, hello())
	models := []Endpoint{{"api.model.example", 8443}}
	allow := []Rule{{Host: "api.model.example", Private: true}, {Host: "*.model.example", Private: true}}
	h.state.SetPolicy(&Rules{Allow: allow, Models: models, AskSeconds: 5})
	asked := answerNext(t, h.state, true)
	if got := h.connect(t, "api.model.example"); !strings.HasPrefix(got, "403") {
		t.Fatalf("CONNECT answered %q", got)
	}
	if !(<-asked).Model {
		t.Fatal("not marked as a question about a model host")
	}
	if got := h.connect(t, "pkg.model.example"); got != "hello" {
		t.Fatalf("another host answered %q", got)
	}

	// MDE turns the switch on while the request waits, then passes the yes on.
	done := make(chan string, 1)
	go func() { done <- h.connect(t, "api.model.example") }()
	for {
		_, open, changed := h.state.EventsAfter(0)
		if len(open) == 0 {
			<-changed
			continue
		}
		h.state.SetPolicy(&Rules{Allow: allow, Models: models, AskSeconds: 5, Direct: true})
		if !h.state.Answer(open[0].ID, true) {
			t.Fatal("turning direct access on took the question back")
		}
		break
	}
	if got := <-done; got != "hello" {
		t.Fatalf("CONNECT with direct access answered %q", got)
	}
}

func TestInvalidRequestsAreRefused(t *testing.T) {
	state := NewState()
	state.SetPolicy(&Rules{Allow: []Rule{{Host: "pkg.example", Private: true}}, Models: []Endpoint{{"llm.example", 443}}})
	web, model := testGate(t, &Gate{State: state, Resolve: toLoopback, Dial: func(context.Context, string, string) (net.Conn, error) {
		t.Error("dialed")
		return nil, errors.New("no")
	}})
	for _, c := range []struct {
		open    Open
		request OpenRequest
	}{
		{web, OpenRequest{Host: "PKG.example", Port: 443}},
		{web, OpenRequest{Host: "pkg.example\r\nX: y", Port: 443}},
		{web, OpenRequest{Host: "", Port: 443}},
		{web, OpenRequest{Host: "pkg.example", Port: 0}},
		{web, OpenRequest{Host: "pkg.example", Port: 443, Via: viaReviewer}},
		// Neither helper can pass for the other.
		{web, OpenRequest{Host: "llm.example", Port: 443, Via: viaBroker}},
		{web, OpenRequest{Host: "pkg.example", Port: 443, Ask: true}},
		{model, OpenRequest{Host: "llm.example", Port: 443, Via: viaConnect}},
	} {
		var refused *Refused
		if _, err := c.open(context.Background(), c.request); !errors.As(err, &refused) || refused.Reason != reasonInvalid {
			t.Errorf("%+v: %v", c.request, err)
		}
	}
}

func TestBytesBeforePermissionEndTheRequest(t *testing.T) {
	state := NewState()
	state.SetPolicy(&Rules{AskSeconds: 30})
	gate := &Gate{State: state, Resolve: toLoopback, Dial: dialTCP}
	helper, side := net.Pipe()
	go gate.Serve(side, fromWeb)
	if err := (OpenRequest{Host: "pkg.example", Port: 443}).message().send(helper); err != nil {
		t.Fatal(err)
	}
	state.wait(t, 1)
	go func() { _, _ = helper.Write([]byte("early")) }()
	if kind, r, err := receive(helper); err != nil || kind != msgRefused || Reason(r.u8()) != reasonClientLeft {
		t.Fatalf("kind %d, err %v", kind, err)
	}
}

func TestTooManyConnections(t *testing.T) {
	state := NewState()
	state.SetPolicy(&Rules{AskSeconds: 30})
	web, _ := testGate(t, &Gate{State: state, Resolve: toLoopback, Dial: dialTCP})
	ctx, cancel := context.WithCancel(context.Background())
	var waiting sync.WaitGroup
	for range maxConnections {
		waiting.Add(1)
		go func() { defer waiting.Done(); _, _ = web(ctx, OpenRequest{Host: "pkg.example", Port: 443}) }()
	}
	state.wait(t, maxConnections)
	var refused *Refused
	if _, err := web(ctx, OpenRequest{Host: "pkg.example", Port: 443}); !errors.As(err, &refused) || refused.Reason != reasonBusy {
		t.Fatalf("err %v", err)
	}
	cancel()
	waiting.Wait()
	state.wait(t, 2*maxConnections+1)
	if _, ok := state.enter(); !ok {
		t.Fatal("ended requests still count")
	}
}

func TestTakingAPermissionAwayCutsConnectionsAndQuestions(t *testing.T) {
	h := newHarness(t, hello())
	rule := Rule{Host: "pkg.example", Private: true}
	h.state.SetPolicy(&Rules{Allow: []Rule{rule}, AskSeconds: 30})
	conn, reader, status := h.open(t, "pkg.example")
	if conn == nil {
		t.Fatalf("CONNECT answered %s", status)
	}
	waiting := make(chan string, 1)
	go func() { waiting <- h.connect(t, "other.example") }()
	h.state.wait(t, 2)

	h.state.SetPolicy(&Rules{Allow: []Rule{rule, {Host: "more.example"}}, AskSeconds: 30})
	fmt.Fprint(conn, "GET / HTTP/1.1\r\nHost: pkg.example\r\n\r\n")
	response, err := http.ReadResponse(reader, nil)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(response.Body)
	if string(body) != "hello" {
		t.Fatal("one more permission interrupted a permitted connection")
	}

	h.state.SetPolicy(&Rules{Deny: []Rule{rule}, AskSeconds: 30})
	if got := <-waiting; !strings.HasPrefix(got, "403") {
		t.Fatalf("the open question answered %q", got)
	}
	if _, err := reader.ReadByte(); err == nil {
		t.Fatal("the connection stayed open")
	}
}

func TestBlockInterruptsStreams(t *testing.T) {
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
			h.state.SetPolicy(&Rules{Allow: []Rule{{Host: "pkg.example", Private: true}}, Models: []Endpoint{{"127.0.0.1", h.port}}})
			var response *http.Response
			var err error
			if via == "http" {
				response, err = h.get("pkg.example")
			} else {
				server := httptest.NewServer(newBroker(t, h.model, modelConfig{Providers: []Provider{{ID: "models", BaseURL: h.target.URL}}}))
				defer server.Close()
				response, err = (&http.Client{Timeout: 5 * time.Second}).Get(server.URL + "/models/models")
			}
			if err != nil {
				t.Fatal(err)
			}
			defer response.Body.Close()
			h.state.Block()
			select {
			case <-closed:
			case <-time.After(2 * time.Second):
				t.Fatal("the stream stayed open")
			}
		})
	}
}

func TestBlockDuringDialClosesTheSocket(t *testing.T) {
	state := NewState()
	state.SetPolicy(&Rules{Allow: []Rule{{Host: "pkg.example", Private: true}}})
	a, b := net.Pipe()
	defer b.Close()
	web, _ := testGate(t, &Gate{State: state, Resolve: toLoopback, Dial: func(context.Context, string, string) (net.Conn, error) {
		state.Block()
		return a, nil
	}})
	var refused *Refused
	if _, err := web(context.Background(), OpenRequest{Host: "pkg.example", Port: 443}); !errors.As(err, &refused) || refused.Reason != reasonRulesChanged {
		t.Fatalf("err %v", err)
	}
	b.SetReadDeadline(time.Now().Add(time.Second))
	if _, err := b.Read(make([]byte, 1)); err != io.EOF {
		t.Fatalf("the socket stayed open: %v", err)
	}
}

func TestSilenceEndsThePermissions(t *testing.T) {
	h := newHarness(t, hello())
	now := time.Now()
	var skipped atomic.Int64
	h.state.now = func() time.Time { return now.Add(time.Duration(skipped.Load())) }
	h.state.SetPolicy(&Rules{Revision: 7, Allow: []Rule{{Host: "pkg.example", Private: true}}})
	conn, reader, _ := h.open(t, "pkg.example")
	skipped.Store(int64(29 * time.Second))
	if h.state.Alive(8) != 7 {
		t.Fatal("rules ended early")
	}
	skipped.Store(int64(lease))
	// Another revision's sign of life did not renew these. The clock alone decides, even before the timer runs.
	if h.state.Alive(7) != 0 {
		t.Fatal("rules outlived the silence")
	}
	fmt.Fprint(conn, "GET / HTTP/1.1\r\nHost: pkg.example\r\n\r\n")
	if _, err := http.ReadResponse(reader, nil); err == nil || h.state.sent() != 0 {
		t.Fatalf("sent %d bytes after the silence", h.state.sent())
	}
	if got := h.connect(t, "pkg.example"); !strings.HasPrefix(got, "403") {
		t.Fatalf("CONNECT answered %q", got)
	}
}

func TestUpstreamTunnelIsWrittenByTheGate(t *testing.T) {
	for _, c := range []struct{ auth, status string }{{"Basic dTpw", "200 OK"}, {"", "403 Forbidden"}} {
		requests := make(chan *http.Request, 1)
		upstream, _ := net.Listen("tcp", "127.0.0.1:0")
		go func() {
			conn, err := upstream.Accept()
			if err != nil {
				return
			}
			defer conn.Close()
			reader := bufio.NewReader(conn)
			request, _ := http.ReadRequest(reader)
			requests <- request
			fmt.Fprintf(conn, "HTTP/1.1 %s\r\n\r\n", c.status)
			_, _ = io.Copy(conn, reader)
		}()
		state := NewState()
		proxy := Endpoint{"proxy.example", portOf("http://" + upstream.Addr().String())}
		state.SetPolicy(&Rules{Allow: []Rule{{Host: "pkg.example"}}, Upstream: &Upstream{Endpoint: proxy, Auth: c.auth}, Bypass: []string{"*.local.example"}})
		var looked []string
		web, _ := testGate(t, &Gate{State: state, Dial: dialTCP, Resolve: func(ctx context.Context, host string) ([]netip.Addr, error) {
			looked = append(looked, host)
			return toLoopback(ctx, host)
		}})
		conn, err := web(context.Background(), OpenRequest{Host: "pkg.example", Port: 80, Via: viaHTTP})
		request := <-requests
		if request.Method != "CONNECT" || request.Host != "pkg.example:80" || request.Header.Get("Proxy-Authorization") != c.auth {
			t.Fatalf("the upstream proxy saw %+v", request)
		}
		if len(looked) != 1 || looked[0] != "proxy.example" {
			t.Fatalf("looked up %v", looked)
		}
		if c.auth != "" {
			if err != nil {
				t.Fatal(err)
			}
			fmt.Fprint(conn, "ping")
			got := make([]byte, 4)
			if _, err := io.ReadFull(conn, got); err != nil || string(got) != "ping" {
				t.Fatalf("got %q, %v", got, err)
			}
			conn.Close()
		} else {
			want := uint64(len("CONNECT pkg.example:80 HTTP/1.1\r\nHost: pkg.example:80\r\n\r\n"))
			events := state.wait(t, 2)
			if err == nil || summary(events) != "allow:pkg.example, end:pkg.example:the upstream proxy did not open a tunnel (it answered 403)" || events[1].Sent != want || state.sent() != want {
				t.Fatalf("err %v, log %+v", err, events)
			}
		}
		upstream.Close()
	}
}
