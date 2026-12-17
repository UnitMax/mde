package main

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"sync"
	"testing"
)

// brokerHarness runs a broker in front of an endpoint that records every request it gets.
type brokerHarness struct {
	state  *State
	broker *httptest.Server
	mu     sync.Mutex
	hits   []string
}

func newBrokerHarness(t *testing.T, askSeconds int) *brokerHarness {
	t.Helper()
	h := &brokerHarness{state: NewState()}
	endpoint := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h.mu.Lock()
		h.hits = append(h.hits, r.Method+" "+r.URL.Path+" "+r.Header.Get("Authorization"))
		h.mu.Unlock()
		w.Write([]byte("ok"))
	}))
	t.Cleanup(endpoint.Close)
	h.state.SetPolicy(&Policy{AskSeconds: askSeconds, Providers: []Provider{{ID: "models", BaseURL: endpoint.URL + "/v1", APIKey: "real-key"}}})
	resolve := func(context.Context, string) ([]netip.Addr, error) {
		return []netip.Addr{netip.MustParseAddr("127.0.0.1")}, nil
	}
	var dialer net.Dialer
	h.broker = httptest.NewServer(&Broker{State: h.state, Resolve: resolve, Dial: dialer.DialContext})
	t.Cleanup(h.broker.Close)
	return h
}

func (h *brokerHarness) call(t *testing.T, method, path string) int {
	t.Helper()
	request, _ := http.NewRequest(method, h.broker.URL+"/models/"+path, strings.NewReader("{}"))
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

func TestBrokerPassesInferenceWithoutAsking(t *testing.T) {
	h := newBrokerHarness(t, 0)
	calls := [][2]string{{"POST", "chat/completions"}, {"POST", "completions"}, {"POST", "responses"}, {"POST", "embeddings"}, {"GET", "models"}, {"GET", "models/coder"}}
	for _, call := range calls {
		if status := h.call(t, call[0], call[1]); status != 200 {
			t.Fatalf("%s %s answered %d", call[0], call[1], status)
		}
	}
	if got := len(h.reached()); got != len(calls) {
		t.Fatalf("endpoint reached %d times", got)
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
	if block := lastBlock(h.state); block.Reason != "not an inference request" || block.Method != "POST" || block.Path != "/" || block.Provider != "models" {
		t.Fatalf("block event %+v", block)
	}
}

func TestBrokerAsksBeforeOtherCallsAndAddsTheKeyOnlyWhenAllowed(t *testing.T) {
	h := newBrokerHarness(t, 5)
	asked := make(chan Event, 2)
	go func() {
		var seq int64
		for answered := 0; answered < 2; {
			events, changed := h.state.EventsAfter(seq)
			for _, event := range events {
				seq = event.Seq
				if event.Kind == "ask" {
					asked <- event
					h.state.Answer(event.ID, event.Path == "/files")
					answered++
				}
			}
			<-changed
		}
	}()
	if status := h.call(t, "POST", "keys"); status != 403 {
		t.Fatalf("refused call answered %d", status)
	}
	if status := h.call(t, "GET", "files"); status != 200 {
		t.Fatalf("allowed call answered %d", status)
	}
	first, second := <-asked, <-asked
	if first.Method != "POST" || first.Path != "/keys" || first.Via != "broker" || first.Provider != "models" || first.Model {
		t.Fatalf("question %+v", first)
	}
	if second.Path != "/files" {
		t.Fatalf("question %+v", second)
	}
	if hits := h.reached(); len(hits) != 1 || hits[0] != "GET /v1/files Bearer real-key" {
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
		response.Body.Close()
		if response.StatusCode != 403 {
			t.Fatalf("%q answered %d", path, response.StatusCode)
		}
		if block := lastBlock(h.state); block.Reason != "invalid API path" {
			t.Fatalf("%q block event %+v", path, block)
		}
	}
	if hits := h.reached(); len(hits) != 0 {
		t.Fatalf("the endpoint was reached: %v", hits)
	}
}
