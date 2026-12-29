package main

import (
	"context"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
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
	gate     *fakeGate
	broker   *httptest.Server
	helper   *Broker
	endpoint *httptest.Server
	mu       sync.Mutex
	hits     []string
}

func newBrokerHarness(t *testing.T, decide func(OpenRequest) Reason) *brokerHarness {
	t.Helper()
	h := &brokerHarness{gate: newFakeGate(t, decide)}
	h.endpoint = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		h.mu.Lock()
		h.hits = append(h.hits, r.Method+" "+r.URL.RequestURI()+" "+r.Header.Get("Authorization")+r.Header.Get("X-Api-Key")+r.Header.Get("X-Team"))
		h.mu.Unlock()
		w.Write([]byte("ok"))
	}))
	t.Cleanup(h.endpoint.Close)
	h.helper = newBroker(t, h.gate.open, modelConfig{Providers: []Provider{{ID: "models", BaseURL: h.endpoint.URL + "/v1", APIKey: "real-key", Headers: map[string]string{"X-Team": "+team"}}}})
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
	h := newBrokerHarness(t, allowAll)
	calls := [][2]string{{"POST", "chat/completions?x=1"}, {"POST", "completions"}, {"POST", "responses"}, {"POST", "embeddings"}, {"GET", "models"}, {"GET", "models/coder"}}
	for i, call := range calls {
		if status := h.call(t, call[0], call[1]); status != 200 {
			t.Fatalf("%s %s answered %d", call[0], call[1], status)
		}
		if got, want := h.reached()[i], call[0]+" /v1/"+call[1]+" Bearer real-key+team"; got != want {
			t.Fatalf("the endpoint saw %q, not %q", got, want)
		}
		if got := h.gate.asked(); len(got) != 1 || got[0] != (OpenRequest{Via: viaBroker, Host: "127.0.0.1", Port: portOf(h.endpoint.URL), Provider: "models"}) {
			t.Fatalf("the gate was asked %+v", got)
		}
	}
	unknown, _ := http.Get(h.broker.URL + "/other/chat/completions")
	if unknown.StatusCode != http.StatusNotFound {
		t.Fatalf("unknown provider status %d", unknown.StatusCode)
	}
}

func TestBrokerAsksBeforeOtherCallsAndSendsTheKeyOnlyWhenAllowed(t *testing.T) {
	answer := reasonDenied
	h := newBrokerHarness(t, func(request OpenRequest) Reason {
		if request.Ask {
			return answer
		}
		return reasonNone
	})
	// Another path, or an inference path with another method, is not inference.
	for _, call := range [][2]string{{"GET", "files"}, {"POST", "keys"}, {"DELETE", "models"}, {"GET", "chat/completions"}, {"DELETE", "models/coder"}, {"GET", "models/a/b"}, {"POST", ""}} {
		if status := h.call(t, call[0], call[1]); status != 403 {
			t.Fatalf("%s %q answered %d", call[0], call[1], status)
		}
		want := OpenRequest{Via: viaBroker, Ask: true, Host: "127.0.0.1", Port: portOf(h.endpoint.URL), Provider: "models", Method: call[0], Path: "/" + call[1]}
		if got := h.gate.asked(); len(got) != 1 || got[0] != want {
			t.Fatalf("the gate was asked %+v", got)
		}
	}
	if hits := h.reached(); len(hits) != 0 {
		t.Fatalf("the endpoint was reached: %v", hits)
	}
	answer = reasonNone
	if status := h.call(t, "GET", "files"); status != 200 {
		t.Fatalf("allowed call answered %d", status)
	}
	if hits := h.reached(); len(hits) != 1 || !strings.HasPrefix(hits[0], "GET /v1/files Bearer real-key") {
		t.Fatalf("endpoint saw %v", hits)
	}
}

func TestBrokerRefusesPathTricks(t *testing.T) {
	h := newBrokerHarness(t, allowAll)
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
	if asked := h.gate.asked(); len(h.reached()) != 0 || len(asked) != 0 {
		t.Fatalf("the gate was asked: %v", asked)
	}
}

func TestBrokerPassesTheGatesNoOn(t *testing.T) {
	var reason Reason
	h := newBrokerHarness(t, func(OpenRequest) Reason { return reason })
	for want, status := range map[Reason]int{reasonDenyRule: 403, reasonPaused: 403, reasonLookup: 502, reasonConnect: 502} {
		reason = want
		if got := h.call(t, "POST", "chat/completions"); got != status || len(h.reached()) != 0 {
			t.Fatalf("%s answered %d, endpoint saw %v", want.text(0), got, h.reached())
		}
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

func TestBrokerChecksCertificatesAndCredentials(t *testing.T) {
	origin := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer model-key" || r.Header.Get("Proxy-Authorization") != "" {
			t.Error("the endpoint received the wrong credentials")
		}
		io.WriteString(w, strings.Repeat("x", 32000))
	}))
	origin.Config.ErrorLog = log.New(io.Discard, "", 0) // the refused certificate
	origin.StartTLS()
	defer origin.Close()
	gate := newFakeGate(t, allowAll)
	call := func(ca string) *httptest.ResponseRecorder {
		broker := newBroker(t, gate.open, modelConfig{Providers: []Provider{{ID: "models", BaseURL: origin.URL, APIKey: "model-key"}}, CA: ca})
		request := httptest.NewRequest("GET", "/models/models", nil)
		request.Header.Set("Proxy-Authorization", "Basic untrusted")
		w := httptest.NewRecorder()
		broker.ServeHTTP(w, request)
		return w
	}
	ca := string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: origin.Certificate().Raw}))
	if w := call(ca); w.Code != 200 || w.Body.Len() != 32000 {
		t.Fatalf("answered %d with %d bytes", w.Code, w.Body.Len())
	}
	if w := call(""); w.Code != http.StatusBadGateway || !strings.Contains(w.Body.String(), "certificate") {
		t.Fatalf("an unknown certificate: %d %s", w.Code, w.Body)
	}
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
	h := newBrokerHarness(t, allowAll)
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
	// What the gate ends has ended for the agent.
	h.gate.cut()
	if _, err := io.ReadAll(response.Body); err == nil || errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("the stream went on: %v", err)
	}
}
