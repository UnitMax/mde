package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strings"
	"testing"
	"time"
)

func (s *State) SetPolicy(policy *Policy) {
	s.Apply(s.Revision(), newID(), policy)
}

func TestValidateRejectsBadRules(t *testing.T) {
	for _, rule := range []Rule{{Host: "*"}, {Host: ""}, {Host: "*."}, {Host: "*.com"}, {Host: "a b"}, {Host: "x.org", Port: 70000}, {Host: "*.1.2.3.4"}, {Host: "Example.org"}} {
		policy := Policy{Allow: []Rule{rule}}
		if policy.Validate() == nil {
			t.Errorf("rule %+v was accepted", rule)
		}
	}
	good := Policy{Allow: []Rule{{Host: "llm.example.net", Port: 443, Private: true}, {Host: "*.pypi.org"}, {Host: "10.0.0.5", Port: 8080}}}
	if err := good.Validate(); err != nil {
		t.Fatal(err)
	}
}

func TestValidateProviders(t *testing.T) {
	bad := []Provider{
		{ID: "x", BaseURL: "ftp://a.example/v1"},
		{ID: "x", BaseURL: "https://user:pw@a.example/v1"},
		{ID: "../x", BaseURL: "https://a.example/v1"},
		{ID: "x", BaseURL: "https://a.example/v1", Headers: map[string]string{"Host": "b"}},
	}
	for _, provider := range bad {
		policy := Policy{Providers: []Provider{provider}}
		if policy.Validate() == nil {
			t.Errorf("provider %+v was accepted", provider)
		}
	}
	upstream := Policy{Upstream: &Upstream{URL: "http://proxy.example"}}
	if upstream.Validate() == nil {
		t.Error("an upstream without a port was accepted")
	}
}

func TestMatchPattern(t *testing.T) {
	cases := []struct {
		pattern, host string
		want          bool
	}{
		{"pypi.org", "pypi.org", true},
		{"pypi.org", "files.pypi.org", false},
		{"*.pypi.org", "files.pypi.org", true},
		{"*.pypi.org", "pypi.org", false},
		{"*.pypi.org", "evilpypi.org", false},
	}
	for _, c := range cases {
		if got := MatchPattern(c.pattern, c.host); got != c.want {
			t.Errorf("MatchPattern(%q, %q) = %v", c.pattern, c.host, got)
		}
	}
}

func TestDecideDenyWins(t *testing.T) {
	policy := Policy{Allow: []Rule{{Host: "*.example.org"}}, Deny: []Rule{{Host: "bad.example.org"}}}
	if verdict, _ := policy.Decide("bad.example.org", 443); verdict != VerdictDeny {
		t.Error("deny did not win")
	}
	if verdict, _ := policy.Decide("ok.example.org", 443); verdict != VerdictAllow {
		t.Error("allow did not match")
	}
	if verdict, _ := policy.Decide("models.dev", 443); verdict != VerdictAsk {
		t.Error("an unknown host was not asked about")
	}
}

func TestRestrictedAddresses(t *testing.T) {
	for _, value := range []string{"127.0.0.1", "10.1.2.3", "172.18.0.1", "192.168.1.1", "169.254.169.254", "100.100.1.1", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1", "0.0.0.0"} {
		if !IsRestricted(netip.MustParseAddr(value)) {
			t.Errorf("%s is not restricted", value)
		}
	}
	for _, value := range []string{"93.184.216.34", "1.1.1.1", "2606:4700::1111"} {
		if IsRestricted(netip.MustParseAddr(value)) {
			t.Errorf("%s is restricted", value)
		}
	}
}

func TestSafeDialRefusesMixedAnswers(t *testing.T) {
	resolve := func(context.Context, string) ([]netip.Addr, error) {
		return []netip.Addr{netip.MustParseAddr("93.184.216.34"), netip.MustParseAddr("127.0.0.1")}, nil
	}
	dialed := false
	dial := func(context.Context, string, string) (net.Conn, error) { dialed = true; return nil, errors.New("no") }
	if _, err := safeDial(context.Background(), resolve, dial, "rebind.example", 443, false); !errors.Is(err, ErrRestricted) {
		t.Fatalf("err = %v", err)
	}
	if dialed {
		t.Fatal("dialed a refused name")
	}
}

func TestSafeDialUsesTheCheckedAddress(t *testing.T) {
	resolve := func(context.Context, string) ([]netip.Addr, error) {
		return []netip.Addr{netip.MustParseAddr("93.184.216.34")}, nil
	}
	var got string
	dial := func(_ context.Context, _ string, address string) (net.Conn, error) {
		got = address
		return nil, errors.New("stop")
	}
	_, _ = safeDial(context.Background(), resolve, dial, "example.org", 443, false)
	if got != "93.184.216.34:443" {
		t.Fatalf("dialed %q", got)
	}
}

// harness runs a forwarder whose every name resolves to a local test server.
type harness struct {
	state  *State
	proxy  *httptest.Server
	target *httptest.Server
	port   int
}

func newHarness(t *testing.T, handler http.Handler) *harness {
	t.Helper()
	target := httptest.NewServer(handler)
	t.Cleanup(target.Close)
	parsed, _ := url.Parse(target.URL)
	var port int
	fmt.Sscanf(parsed.Port(), "%d", &port)
	state := NewState()
	resolve := func(context.Context, string) ([]netip.Addr, error) {
		return []netip.Addr{netip.MustParseAddr("127.0.0.1")}, nil
	}
	var dialer net.Dialer
	forwarder := &Forwarder{State: state, Resolve: resolve, Dial: dialer.DialContext}
	proxy := httptest.NewServer(forwarder)
	t.Cleanup(proxy.Close)
	return &harness{state: state, proxy: proxy, target: target, port: port}
}

func (h *harness) client() *http.Client {
	proxyURL, _ := url.Parse(h.proxy.URL)
	return &http.Client{Transport: &http.Transport{Proxy: http.ProxyURL(proxyURL)}, Timeout: 10 * time.Second}
}

func (h *harness) get(host string) (*http.Response, error) {
	return h.client().Get(fmt.Sprintf("http://%s:%d/", host, h.port))
}

func (h *harness) connect(t *testing.T, host string) string {
	t.Helper()
	conn, err := net.Dial("tcp", strings.TrimPrefix(h.proxy.URL, "http://"))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	fmt.Fprintf(conn, "CONNECT %s:%d HTTP/1.1\r\nHost: %s:%d\r\n\r\n", host, h.port, host, h.port)
	reader := bufio.NewReader(conn)
	response, err := http.ReadResponse(reader, &http.Request{Method: http.MethodConnect})
	if err != nil {
		t.Fatal(err)
	}
	if response.StatusCode != http.StatusOK {
		return response.Status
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

func TestForwarderBlocksByDefault(t *testing.T) {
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
}

func TestForwarderRefusesPrivateAddressWithoutPrivateRule(t *testing.T) {
	h := newHarness(t, hello())
	h.state.SetPolicy(&Policy{Allow: []Rule{{Host: "pkg.example"}}})
	if got := h.connect(t, "pkg.example"); !strings.HasPrefix(got, "502") {
		t.Fatalf("CONNECT answered %q", got)
	}
	h.state.SetPolicy(&Policy{Allow: []Rule{{Host: "pkg.example", Private: true}}})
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
}

func TestForwarderAsksAndObeysTheAnswer(t *testing.T) {
	h := newHarness(t, hello())
	h.state.SetPolicy(&Policy{AskSeconds: 5, Allow: []Rule{{Host: "unused.example"}}})
	go func() {
		var seq int64
		for answered := 0; answered < 2; {
			events, changed := h.state.EventsAfter(seq)
			for _, event := range events {
				seq = event.Seq
				// The first question is refused, the second allowed (to a restricted test address,
				// which still fails: allowing once never lifts the private-address block).
				if event.Kind == "ask" && h.state.Answer(event.ID, event.Host == "second.example") {
					answered++
				}
			}
			if answered < 2 {
				select {
				case <-changed:
				case <-time.After(5 * time.Second):
					return
				}
			}
		}
	}()
	if got := h.connect(t, "first.example"); !strings.HasPrefix(got, "403") {
		t.Fatalf("refused question answered %q", got)
	}
	if got := h.connect(t, "second.example"); !strings.HasPrefix(got, "502") {
		t.Fatalf("allowed question answered %q", got)
	}
	events, _ := h.state.EventsAfter(0)
	var kinds []string
	for _, event := range events {
		kinds = append(kinds, event.Kind+":"+event.Host)
	}
	joined := strings.Join(kinds, ",")
	if !strings.Contains(joined, "ask:first.example,block:first.example") || !strings.Contains(joined, "ask:second.example") {
		t.Fatalf("events %s", joined)
	}
}

func TestForwarderTimesOutUnanswered(t *testing.T) {
	h := newHarness(t, hello())
	h.state.SetPolicy(&Policy{AskSeconds: 1})
	start := time.Now()
	if got := h.connect(t, "slow.example"); !strings.HasPrefix(got, "403") {
		t.Fatalf("answered %q", got)
	}
	if time.Since(start) < 900*time.Millisecond {
		t.Fatal("did not wait for an answer")
	}
}

func TestUploadLimit(t *testing.T) {
	h := newHarness(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		fmt.Fprint(w, "ok")
	}))
	h.state.SetPolicy(&Policy{Allow: []Rule{{Host: "up.example", Private: true}}, UploadLimit: 1000})
	_, _ = h.client().Post(fmt.Sprintf("http://up.example:%d/", h.port), "text/plain", strings.NewReader(strings.Repeat("x", 5000)))
	if !h.state.OverLimit() {
		t.Fatal("limit not reached")
	}
	response, err := h.get("up.example")
	if err != nil {
		t.Fatal(err)
	}
	if response.StatusCode != http.StatusForbidden {
		t.Fatalf("status %d after the limit", response.StatusCode)
	}
}

func TestUpstreamTunnel(t *testing.T) {
	var sawAuth, sawTarget string
	upstream, _ := net.Listen("tcp", "127.0.0.1:0")
	defer upstream.Close()
	go func() {
		conn, err := upstream.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		request, err := http.ReadRequest(bufio.NewReader(conn))
		if err != nil {
			return
		}
		sawAuth, sawTarget = request.Header.Get("Proxy-Authorization"), request.Host
		fmt.Fprint(conn, "HTTP/1.1 200 OK\r\n\r\n")
	}()
	var dialer net.Dialer
	conn, err := dialThroughUpstream(context.Background(), dialer.DialContext, &Upstream{URL: "http://" + upstream.Addr().String(), Username: "u", Password: "p"}, "pkg.example:443")
	if err != nil {
		t.Fatal(err)
	}
	conn.Close()
	if sawTarget != "pkg.example:443" || sawAuth != "Basic dTpw" {
		t.Fatalf("target %q auth %q", sawTarget, sawAuth)
	}
}

func TestBrokerReplacesCredentials(t *testing.T) {
	var seen http.Header
	var path string
	endpoint := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen, path = r.Header.Clone(), r.URL.Path+"?"+r.URL.RawQuery
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: pong\n\n")
	}))
	defer endpoint.Close()
	state := NewState()
	state.SetPolicy(&Policy{Providers: []Provider{{ID: "models", BaseURL: endpoint.URL + "/v1", APIKey: "real-key", Headers: map[string]string{"X-Team": "a"}}}})
	resolve := func(context.Context, string) ([]netip.Addr, error) {
		return []netip.Addr{netip.MustParseAddr("127.0.0.1")}, nil
	}
	var dialer net.Dialer
	broker := httptest.NewServer(&Broker{State: state, Resolve: resolve, Dial: dialer.DialContext})
	defer broker.Close()

	request, _ := http.NewRequest(http.MethodPost, broker.URL+"/models/chat/completions?x=1", strings.NewReader(`{}`))
	request.Header.Set("Authorization", "Bearer placeholder")
	request.Header.Set("X-Api-Key", "agent-own-key")
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(response.Body)
	if string(body) != "data: pong\n\n" {
		t.Fatalf("body %q", body)
	}
	if path != "/v1/chat/completions?x=1" || seen.Get("Authorization") != "Bearer real-key" || seen.Get("X-Api-Key") != "" || seen.Get("X-Team") != "a" {
		t.Fatalf("path %q headers %v", path, seen)
	}
	unknown, _ := http.Get(broker.URL + "/other/chat/completions")
	if unknown.StatusCode != http.StatusNotFound {
		t.Fatalf("unknown provider status %d", unknown.StatusCode)
	}
}

func TestControlNeedsTokenAndValidates(t *testing.T) {
	state := NewState()
	control := httptest.NewServer(&Control{State: state, Token: strings.Repeat("t", 40)})
	defer control.Close()
	do := func(method, path, token, body string) int {
		request, _ := http.NewRequest(method, control.URL+path, strings.NewReader(body))
		if token != "" {
			request.Header.Set("Authorization", "Bearer "+token)
		}
		response, err := http.DefaultClient.Do(request)
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		return response.StatusCode
	}
	token := strings.Repeat("t", 40)
	if do("GET", "/health", "", "") != 401 || do("GET", "/health", "wrong", "") != 401 {
		t.Fatal("accepted a missing or wrong token")
	}
	update := func(policy string) string {
		return fmt.Sprintf(`{"previous":%q,"revision":"next","policy":%s}`, state.Revision(), policy)
	}
	if do("PUT", "/policy", token, update(`{"allow":[{"host":"*"}]}`)) != 400 {
		t.Fatal("accepted a bad rule")
	}
	if do("PUT", "/policy", token, update(`{"allow":[],"extra":1}`)) != 400 {
		t.Fatal("accepted an unknown field")
	}
	if do("PUT", "/policy", token, update(`{"allow":[{"host":"*.PyPI.org","port":443}],"askSeconds":30}`)) != 200 {
		t.Fatal("refused a good policy")
	}
	if state.Policy().Allow[0].Host != "*.pypi.org" {
		t.Fatalf("pattern %q", state.Policy().Allow[0].Host)
	}
	if do("POST", "/renew", token, `{"revision":"next"}`) != 200 || do("POST", "/renew", token, `{"revision":"stale"}`) != 409 {
		t.Fatal("renewal must match the installed policy")
	}
	if do("POST", "/block", token, "") != 200 || state.Renew("next") || len(state.Policy().Allow) != 0 {
		t.Fatal("failed to block and invalidate the old revision")
	}
	state.Emit(Event{Kind: "block", ID: "c1", Host: "x.example"})
	request, _ := http.NewRequest("GET", control.URL+"/events?after=0&wait=0", nil)
	request.Header.Set("Authorization", "Bearer "+token)
	response, _ := http.DefaultClient.Do(request)
	var got struct{ Events []Event }
	_ = json.NewDecoder(response.Body).Decode(&got)
	if len(got.Events) != 1 || got.Events[0].Host != "x.example" {
		t.Fatalf("events %+v", got.Events)
	}
}

func TestEventCursorBelongsToOneRun(t *testing.T) {
	state := NewState()
	control := &Control{State: state, Token: "test"}
	read := func(run string) []Event {
		t.Helper()
		req := httptest.NewRequest("GET", "/events?after=6&runId="+run, nil)
		req.Header.Set("Authorization", "Bearer test")
		w := httptest.NewRecorder()
		control.ServeHTTP(w, req)
		var batch struct {
			RunID  string
			Events []Event
		}
		if err := json.Unmarshal(w.Body.Bytes(), &batch); err != nil || batch.RunID != state.runID || batch.RunID == "" {
			t.Fatalf("unexpected event batch: %s", w.Body.String())
		}
		return batch.Events
	}
	run := state.runID
	state.Emit(Event{Kind: "ask"})
	state.SetPolicy(&Policy{})
	if events := read(run); len(events) != 0 {
		t.Fatal("policy change replayed the log")
	}
	state = NewState()
	control.State = state
	state.Emit(Event{Kind: "ask"})
	if events := read(run); len(events) != 1 || events[0].Seq != 1 {
		t.Fatalf("missing first event after restart: %v", events)
	}
}
