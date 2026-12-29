package main

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"
)

// connect sends a CONNECT request and returns the connection when it was allowed, and the answer.
func connect(t *testing.T, proxy, target string) (net.Conn, *bufio.Reader, *http.Response, string) {
	t.Helper()
	conn, err := net.Dial("tcp", strings.TrimPrefix(proxy, "http://"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	conn.SetDeadline(time.Now().Add(10 * time.Second))
	fmt.Fprintf(conn, "CONNECT %s HTTP/1.1\r\nHost: %s\r\n\r\n", target, target)
	reader := bufio.NewReader(conn)
	response, err := http.ReadResponse(reader, &http.Request{Method: http.MethodConnect})
	if err != nil {
		t.Fatal(err)
	}
	var text string
	if response.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(response.Body)
		text = string(body)
	}
	return conn, reader, response, text
}

func TestForwarderConnectsThroughTheGate(t *testing.T) {
	var headers http.Header
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		headers = r.Header
		w.Header().Set("Keep-Alive", "x")
		body, _ := io.ReadAll(r.Body)
		fmt.Fprintf(w, "%s %s %s", r.Method, r.Host, body)
	}))
	defer target.Close()
	port := portOf(target.URL)
	gate := newFakeGate(t, allowAll)
	proxy := httptest.NewServer(&Forwarder{Open: gate.open})
	defer proxy.Close()

	request, _ := http.NewRequest("POST", fmt.Sprintf("http://PKG.example.:%d/", port), strings.NewReader("text"))
	request.Header.Set("Proxy-Authorization", "Basic secret")
	request.Header.Set("X-Own", "kept")
	response, err := through(proxy.URL).Do(request)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(response.Body)
	response.Body.Close()
	if string(body) != fmt.Sprintf("POST PKG.example.:%d text", port) || response.Header.Get("Keep-Alive") != "" {
		t.Fatalf("answered %q %v", body, response.Header)
	}
	if headers.Get("Proxy-Authorization") != "" || headers.Get("X-Own") != "kept" {
		t.Fatalf("the server saw %v", headers)
	}

	conn, reader, answer, _ := connect(t, proxy.URL, fmt.Sprintf("Pkg.Example:%d", port))
	if answer.StatusCode != http.StatusOK {
		t.Fatalf("CONNECT answered %s", answer.Status)
	}
	fmt.Fprint(conn, "GET / HTTP/1.1\r\nHost: inner\r\n\r\n")
	inner, err := http.ReadResponse(reader, nil)
	if err != nil {
		t.Fatal(err)
	}
	if body, _ = io.ReadAll(inner.Body); string(body) != "GET inner " {
		t.Fatalf("the tunnel answered %q", body)
	}

	want := []OpenRequest{{Via: viaHTTP, Host: "pkg.example", Port: port}, {Via: viaConnect, Host: "pkg.example", Port: port}}
	if got := gate.asked(); !slices.Equal(got, want) {
		t.Fatalf("the gate was asked %+v", got)
	}

	// What the gate ends has ended for the agent.
	gate.cut()
	if _, err := reader.ReadByte(); err != io.EOF {
		t.Fatalf("the tunnel stayed open: %v", err)
	}
}

func TestForwarderPassesTheGatesNoOn(t *testing.T) {
	var reason Reason
	gate := newFakeGate(t, func(OpenRequest) Reason { return reason })
	proxy := httptest.NewServer(&Forwarder{Open: gate.open})
	defer proxy.Close()
	for _, c := range []struct {
		reason Reason
		status int
	}{{reasonDenied, 403}, {reasonPaused, 403}, {reasonUploadLimit, 403}, {reasonLocalAddress, 502}, {reasonLookup, 502}, {reasonConnect, 502}} {
		reason = c.reason
		want := "Blocked by the MDE sandbox: " + c.reason.text(0) + "\n"
		if _, _, answer, text := connect(t, proxy.URL, "pkg.example:443"); answer.StatusCode != c.status || text != want {
			t.Errorf("CONNECT: %s %q, want %d %q", answer.Status, text, c.status, want)
		}
		response, err := through(proxy.URL).Get("http://pkg.example/")
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(response.Body)
		response.Body.Close()
		if response.StatusCode != c.status || string(body) != want {
			t.Errorf("plain: %d %q, want %d %q", response.StatusCode, body, c.status, want)
		}
	}
	gate.asked()

	// What is no destination never reaches the gate.
	for _, target := range []string{"a_b!:443", "pkg.example:0", "pkg.example:99999", strings.Repeat("a", 64) + ".example:443"} {
		if _, _, answer, _ := connect(t, proxy.URL, target); answer.StatusCode != http.StatusBadRequest {
			t.Errorf("%s: %s", target, answer.Status)
		}
	}
	if response, err := http.Get(proxy.URL + "/"); err != nil || response.StatusCode != http.StatusBadRequest {
		t.Errorf("a request to the proxy itself: %v %v", response, err)
	}
	if got := gate.asked(); len(got) != 0 {
		t.Errorf("the gate was asked %+v", got)
	}

	// Without a gate nothing is open.
	alone := httptest.NewServer(&Forwarder{Open: gateAt("/nowhere/gate.sock")})
	defer alone.Close()
	if _, _, answer, text := connect(t, alone.URL, "pkg.example:443"); answer.StatusCode != http.StatusBadGateway || !strings.Contains(text, "not running") {
		t.Errorf("without a gate: %s %q", answer.Status, text)
	}
}

func TestLeavingTakesTheRequestBack(t *testing.T) {
	gate := newFakeGate(t, func(OpenRequest) Reason { return hold })
	proxy := httptest.NewServer(&Forwarder{Open: gate.open})
	defer proxy.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	request, _ := http.NewRequestWithContext(ctx, "GET", "http://pkg.example/", nil)
	if _, err := through(proxy.URL).Do(request); err == nil {
		t.Fatal("answered")
	}
	select {
	case <-gate.left:
	case <-time.After(5 * time.Second):
		t.Fatal("the gate still waits")
	}
}

// A server that says little and slowly, over plain HTTP: the agent sees every piece when it comes.
func TestForwarderPassesStreamsOn(t *testing.T) {
	next := make(chan string)
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.(http.Flusher).Flush()
		for text := range next {
			_, _ = io.WriteString(w, text)
			w.(http.Flusher).Flush()
		}
	}))
	defer target.Close()
	proxy := httptest.NewServer(&Forwarder{Open: newFakeGate(t, allowAll).open})
	defer proxy.Close()
	client := through(proxy.URL)
	client.Timeout = 5 * time.Second
	defer close(next)
	response, err := client.Get(fmt.Sprintf("http://pkg.example:%d/", portOf(target.URL)))
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	for _, text := range []string{"one", "two"} {
		next <- text
		got := make([]byte, len(text))
		if _, err := io.ReadFull(response.Body, got); err != nil || string(got) != text {
			t.Fatalf("got %q, %v", got, err)
		}
	}
}
