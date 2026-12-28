package main

import (
	"context"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func newBroker(t *testing.T, open Open, config modelConfig) *Broker {
	t.Helper()
	broker := &Broker{Open: open}
	raw, err := json.Marshal(config)
	if err == nil {
		err = broker.Configure(raw)
	}
	if err != nil {
		t.Fatal(err)
	}
	return broker
}

// brokerHarness runs a broker in front of an endpoint that records every request it gets.
type brokerHarness struct {
	state    *State
	broker   *httptest.Server
	helper   *Broker
	endpoint *httptest.Server
	mu       sync.Mutex
	hits     []string
}

func newBrokerHarness(t *testing.T, askSeconds uint16) *brokerHarness {
	t.Helper()
	h := &brokerHarness{state: NewState()}
	h.endpoint = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h.mu.Lock()
		h.hits = append(h.hits, r.Method+" "+r.URL.RequestURI()+" "+r.Header.Get("Authorization")+r.Header.Get("X-Api-Key")+r.Header.Get("X-Team"))
		h.mu.Unlock()
		w.Write([]byte("ok"))
	}))
	t.Cleanup(h.endpoint.Close)
	h.state.SetPolicy(&Rules{AskSeconds: askSeconds, Models: []Endpoint{{"127.0.0.1", portOf(h.endpoint.URL)}}})
	_, model := testGate(t, &Gate{State: h.state, Resolve: toLoopback, Dial: dialTCP})
	h.helper = newBroker(t, model, modelConfig{Providers: []Provider{{ID: "models", BaseURL: h.endpoint.URL + "/v1", APIKey: "real-key", Headers: map[string]string{"X-Team": "+team"}}}})
	h.broker = httptest.NewServer(h.helper)
	t.Cleanup(h.broker.Close)
	return h
}

func (h *brokerHarness) call(t *testing.T, method, path string) int {
	t.Helper()
	request, _ := http.NewRequest(method, h.broker.URL+"/models/"+path, strings.NewReader("{}"))
	request.Header.Set("Authorization", "Bearer placeholder")
	request.Header.Set("X-Api-Key", "agent-own-key")
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	return response.StatusCode
}

func (h *brokerHarness) reached() []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	return append([]string(nil), h.hits...)
}

func TestBrokerPassesInferenceWithoutAskingAndReplacesCredentials(t *testing.T) {
	h := newBrokerHarness(t, 0)
	calls := [][2]string{{"POST", "chat/completions?x=1"}, {"POST", "completions"}, {"POST", "responses"}, {"POST", "embeddings"}, {"GET", "models"}, {"GET", "models/coder"}}
	for i, call := range calls {
		if status := h.call(t, call[0], call[1]); status != 200 {
			t.Fatalf("%s %s answered %d", call[0], call[1], status)
		}
		if got, want := h.reached()[i], call[0]+" /v1/"+call[1]+" Bearer real-key+team"; got != want {
			t.Fatalf("the endpoint saw %q, not %q", got, want)
		}
	}
	unknown, _ := http.Get(h.broker.URL + "/other/chat/completions")
	if unknown.StatusCode != http.StatusNotFound {
		t.Fatalf("unknown provider status %d", unknown.StatusCode)
	}
}

func TestBrokerRefusesOtherCallsWithoutQuestions(t *testing.T) {
	h := newBrokerHarness(t, 0)
	// Another path, or an inference path with another method, is not inference.
	for _, call := range [][2]string{{"GET", "files"}, {"POST", "keys"}, {"DELETE", "models"}, {"GET", "chat/completions"}, {"DELETE", "models/coder"}, {"GET", "models/a/b"}, {"POST", ""}} {
		if status := h.call(t, call[0], call[1]); status != 403 {
			t.Fatalf("%s %q answered %d", call[0], call[1], status)
		}
	}
	if hits := h.reached(); len(hits) != 0 {
		t.Fatalf("the endpoint was reached: %v", hits)
	}
	if block := lastBlock(h.state); block.Reason != reasonNotInference || block.Method != "POST" || block.Path != "/" || block.Provider != "models" {
		t.Fatalf("block event %+v", block)
	}
}

func TestBrokerAsksBeforeOtherCallsAndSendsTheKeyOnlyWhenAllowed(t *testing.T) {
	h := newBrokerHarness(t, 5)
	asked := answerNext(t, h.state, false)
	if status := h.call(t, "POST", "keys"); status != 403 {
		t.Fatalf("refused call answered %d", status)
	}
	if q := <-asked; q.Method != "POST" || q.Path != "/keys" || q.Via != viaBroker || q.Provider != "models" || q.Model {
		t.Fatalf("question %+v", q)
	}
	asked = answerNext(t, h.state, true)
	if status := h.call(t, "GET", "files"); status != 200 {
		t.Fatalf("allowed call answered %d", status)
	}
	if q := <-asked; q.Path != "/files" {
		t.Fatalf("question %+v", q)
	}
	if hits := h.reached(); len(hits) != 1 || !strings.HasPrefix(hits[0], "GET /v1/files Bearer real-key") {
		t.Fatalf("endpoint saw %v", hits)
	}
}

func TestBrokerRefusesPathTricks(t *testing.T) {
	h := newBrokerHarness(t, 5)
	for _, path := range []string{"chat/completions/../../keys", "chat/completions/%2e%2e/%2e%2e/keys", "./chat/completions", "chat//completions", "chat%5ccompletions", "chat/completions%0a"} {
		request, _ := http.NewRequest("POST", h.broker.URL+"/models/"+path, strings.NewReader("{}"))
		request.URL.Opaque = "/models/" + path // keep the client from cleaning the path
		response, err := http.DefaultClient.Do(request)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(response.Body)
		response.Body.Close()
		if response.StatusCode != 403 || !strings.Contains(string(body), "invalid API path") {
			t.Fatalf("%q answered %d %s", path, response.StatusCode, body)
		}
	}
	if events, _, _ := h.state.EventsAfter(0); len(h.reached()) != 0 || len(events) != 0 {
		t.Fatalf("the gate was asked: %v", events)
	}
}

func TestDenyRuleStopsTheModel(t *testing.T) {
	h := newBrokerHarness(t, 0)
	h.state.SetPolicy(&Rules{Models: []Endpoint{{"127.0.0.1", portOf(h.endpoint.URL)}}, Deny: []Rule{{Host: "127.0.0.1"}}})
	if status := h.call(t, "POST", "chat/completions"); status != 403 || len(h.reached()) != 0 {
		t.Fatalf("answered %d, endpoint saw %v", status, h.reached())
	}
	if block := lastBlock(h.state); block.Reason != reasonDenyRule {
		t.Fatalf("block %+v", block)
	}
}

func TestBrokerConfiguration(t *testing.T) {
	broker := &Broker{}
	for _, bad := range []string{
		``, `{}{}`, `{"extra":1}`,
		`{"providers":[{"id":"x","baseURL":"ftp://a.example/v1"}]}`,
		`{"providers":[{"id":"x","baseURL":"https://user:pw@a.example/v1"}]}`,
		`{"providers":[{"id":"../x","baseURL":"https://a.example/v1"}]}`,
		`{"providers":[{"id":"x","baseURL":"https://a.example/v1","headers":{"Host":"b"}}]}`,
		`{"providers":[{"id":"x","baseURL":"https://a.example/v1"},{"id":"x","baseURL":"https://b.example/v1"}]}`,
	} {
		if broker.Configure([]byte(bad)) == nil {
			t.Errorf("%s was accepted", bad)
		}
	}
	if broker.config != nil {
		t.Fatal("a refused configuration was kept")
	}
	good := []byte(`{"providers":[{"id":"x","baseURL":"https://a.example/v1","apiKey":"k"}],"ca":""}`)
	if err := broker.Configure(good); err != nil {
		t.Fatal(err)
	}
	first := broker.config
	if broker.Configure(good) != nil || broker.config != first || first.used.Err() != nil {
		t.Fatal("the same configuration ended requests")
	}
	if broker.Configure([]byte(`{"providers":[]}`)) != nil || first.used.Err() == nil {
		t.Fatal("a removed key's requests went on")
	}
}

func TestConfigSocket(t *testing.T) {
	broker := &Broker{}
	send := func(raw string) string {
		client, server := net.Pipe()
		answer := make(chan string)
		go func() {
			// net.Pipe has no half-close, so the limit ends the read.
			_, _ = io.WriteString(client, raw+strings.Repeat(" ", maxConfigBytes+1-len(raw)))
			got, _ := io.ReadAll(client)
			answer <- string(got)
		}()
		broker.serveConfig(server)
		return <-answer
	}
	if got := send(`{}`); !strings.Contains(got, "too large") || broker.config != nil {
		t.Fatalf("answered %q", got)
	}
}

func TestBrokerThroughUpstreamAndTLS(t *testing.T) {
	for _, tc := range []struct {
		name        string
		tls, bypass bool
	}{
		{"HTTP", false, false}, {"HTTPS", true, false}, {"direct HTTP", false, true}, {"direct HTTPS", true, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			origin := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Authorization") != "Bearer model-key" || r.Header.Get("Proxy-Authorization") != "" {
					t.Error("model endpoint received incorrect credentials")
				}
				io.WriteString(w, strings.Repeat("x", 32000))
			}))
			defer origin.Close()
			var ca string
			if tc.tls {
				origin.StartTLS()
				ca = string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: origin.Certificate().Raw}))
			} else {
				origin.Start()
			}
			target, _ := url.Parse(origin.URL)
			var contacted atomic.Bool
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				contacted.Store(true)
				if r.Method != "CONNECT" || r.Host != target.Host || r.Header.Get("Authorization") != "" || r.Header.Get("Proxy-Authorization") != "Basic dTpw" {
					t.Error("unexpected tunnel request")
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				remote, err := net.Dial("tcp", target.Host)
				if err != nil {
					t.Error(err)
					return
				}
				client, buf, err := w.(http.Hijacker).Hijack()
				if err != nil {
					t.Error(err)
					return
				}
				io.WriteString(client, "HTTP/1.1 200 OK\r\n\r\n")
				pipe(client, buf.Reader, remote)
			}))
			defer upstream.Close()
			rules := &Rules{Models: []Endpoint{{"127.0.0.1", portOf(origin.URL)}}, Upstream: &Upstream{Endpoint: Endpoint{"127.0.0.1", portOf(upstream.URL)}, Auth: "Basic dTpw"}}
			if tc.bypass {
				rules.Bypass = []string{"127.0.0.1"}
			}
			s := NewState()
			s.SetPolicy(rules)
			// Observe the socket independently of the gate's counters, below TLS.
			var written atomic.Uint64
			_, model := testGate(t, &Gate{State: s, Resolve: toLoopback, Dial: func(ctx context.Context, network, address string) (net.Conn, error) {
				conn, err := dialTCP(ctx, network, address)
				return observedConn{conn, &written}, err
			}})
			broker := newBroker(t, model, modelConfig{Providers: []Provider{{ID: "models", BaseURL: origin.URL, APIKey: "model-key"}}, CA: ca})
			req := httptest.NewRequest("GET", "/models/models", nil)
			req.Header.Set("Proxy-Authorization", "Basic untrusted")
			w := httptest.NewRecorder()
			broker.ServeHTTP(w, req)
			if w.Code != 200 || w.Body.Len() != 32000 || contacted.Load() == tc.bypass {
				t.Fatalf("status %d, contacted upstream %v", w.Code, contacted.Load())
			}
			end := s.wait(t, 2)[1]
			if end.Kind != eventEnd || end.Sent != written.Load() || end.Sent != s.sent() || end.Sent < 100 || end.Received < 32000 {
				t.Fatalf("end %+v, socket %d, total %d", end, written.Load(), s.sent())
			}
		})
	}
}

type observedConn struct {
	net.Conn
	written *atomic.Uint64
}

func (c observedConn) Write(p []byte) (int, error) {
	n, err := c.Conn.Write(p)
	c.written.Add(uint64(n))
	return n, err
}

func TestChatPassesRequestsAndSaysWhenHelpersAreReady(t *testing.T) {
	agent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, "%s %s %s", r.Method, r.URL.RequestURI(), r.Header.Get("Authorization"))
	}))
	address := strings.TrimPrefix(agent.URL, "http://")
	do := func(handler http.Handler, path string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", path, nil)
		r.Header.Set("Authorization", "Basic x")
		handler.ServeHTTP(w, r)
		return w
	}
	empty := true
	networkIsEmpty = func() bool { return empty }
	t.Cleanup(func() { networkIsEmpty = onlyLoopback })
	helper, _ := net.Listen("tcp", "127.0.0.1:0")
	chat := chatHandler(address, helper.Addr().String())
	if w := do(chat, "/api/session?a=b"); w.Body.String() != "GET /api/session?a=b Basic x" {
		t.Fatalf("answered %q", w.Body)
	}
	if w := do(chat, readyPath); w.Code != http.StatusNoContent {
		t.Fatalf("ready answered %d", w.Code)
	}
	empty = false
	if w := do(chat, readyPath); w.Code != http.StatusInternalServerError {
		t.Fatalf("a network that leads somewhere answered %d", w.Code)
	}
	empty = true
	helper.Close()
	if w := do(chat, readyPath); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("not ready answered %d", w.Code)
	}
	agent.Close()
	if w := do(chat, "/api/session"); w.Code != http.StatusBadGateway || w.Header().Get(unreachableHeader) == "" {
		t.Fatalf("no agent answered %d", w.Code)
	}
}

func TestStreamsArriveAsTheyAreSent(t *testing.T) {
	release := make(chan struct{})
	h := newBrokerHarness(t, 0)
	h.endpoint.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, "data: first\n\n")
		w.(http.Flusher).Flush()
		<-release
	})
	defer close(release)
	response, err := (&http.Client{Timeout: 5 * time.Second}).Post(h.broker.URL+"/models/chat/completions", "application/json", strings.NewReader("{}"))
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	got := make([]byte, 13)
	if _, err := io.ReadFull(response.Body, got); err != nil || string(got) != "data: first\n\n" {
		t.Fatalf("got %q, %v", got, err)
	}
}
