package main

import (
	"bufio"
	"context"
	"encoding/binary"
	"fmt"
	"io"
	"math/rand/v2"
	"net"
	"net/netip"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

const (
	typeA     = 1
	typeCNAME = 5
	typeAAAA  = 28
)

// fakeDNS is a DNS server that knows a few names and remembers every question.
type fakeDNS struct {
	port uint16

	mu    sync.Mutex
	names map[string][]string // the addresses of a name; one that is missing does not exist
	asked []string
	// answer, when set, sends what it likes instead: nothing, something wrong first, or noise.
	answer func(name string, kind uint16, right []byte) [][]byte
}

func newFakeDNS(t *testing.T) *fakeDNS {
	t.Helper()
	conn, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	d := &fakeDNS{port: uint16(conn.LocalAddr().(*net.UDPAddr).Port), names: map[string][]string{}}
	go func() {
		buffer := make([]byte, 2048)
		for {
			n, from, err := conn.ReadFrom(buffer)
			if err != nil {
				return
			}
			for _, raw := range d.reply(buffer[:n]) {
				_, _ = conn.WriteTo(raw, from)
			}
		}
	}()
	return d
}

func (d *fakeDNS) reply(question []byte) [][]byte {
	if len(question) < 17 || binary.BigEndian.Uint16(question[4:]) != 1 {
		return nil
	}
	var labels []string
	at := 12
	for question[at] != 0 {
		size := int(question[at])
		labels = append(labels, string(question[at+1:at+1+size]))
		at += 1 + size
	}
	name, kind := strings.Join(labels, "."), binary.BigEndian.Uint16(question[at+1:])
	end := at + 5
	d.mu.Lock()
	defer d.mu.Unlock()
	d.asked = append(d.asked, fmt.Sprintf("%s %d", name, kind))

	addresses, known := d.names[name]
	raw := append([]byte(nil), question[:end]...)
	raw[2], raw[3] = 0x81, 0x80
	copy(raw[6:12], make([]byte, 6))
	if !known {
		raw[3] |= 3
	}
	count := 0
	record := func(kind uint16, data []byte) {
		raw = append(raw, 0xc0, 12)
		raw = binary.BigEndian.AppendUint16(raw, kind)
		raw = append(raw, 0, 1, 0, 0, 0, 60)
		raw = append(binary.BigEndian.AppendUint16(raw, uint16(len(data))), data...)
		count++
	}
	if known {
		record(typeCNAME, []byte{5, 'o', 't', 'h', 'e', 'r', 0xc0, 12})
	}
	for _, text := range addresses {
		address := netip.MustParseAddr(text)
		if address.Is4() == (kind == typeA) {
			record(kind, address.AsSlice())
		}
	}
	binary.BigEndian.PutUint16(raw[6:], uint16(count))
	if d.answer != nil {
		return d.answer(name, kind, raw)
	}
	return [][]byte{raw}
}

// resolve is how the Go gate asks this server.
func (d *fakeDNS) resolve(ctx context.Context, host string) ([]netip.Addr, error) {
	if host == "host.docker.internal" { // Docker writes it into the hosts file
		return []netip.Addr{netip.MustParseAddr("127.0.0.1")}, nil
	}
	resolver := net.Resolver{PreferGo: true, Dial: func(ctx context.Context, _, _ string) (net.Conn, error) {
		var dialer net.Dialer
		return dialer.DialContext(ctx, "udp", fmt.Sprintf("127.0.0.1:%d", d.port))
	}}
	return resolver.LookupNetIP(ctx, "ip", host+".")
}

func (d *fakeDNS) set(name string, addresses ...string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.names[name] = addresses
}

func (d *fakeDNS) misbehave(answer func(name string, kind uint16, right []byte) [][]byte) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.answer = answer
}

// questions returns the names that were asked for since the last call, each once.
func (d *fakeDNS) questions() string {
	d.mu.Lock()
	defer d.mu.Unlock()
	asked := d.asked
	d.asked = nil
	slices.Sort(asked)
	return strings.Join(slices.Compact(asked), ", ")
}

func TestBothNames(t *testing.T) {
	eachGate(t, func(t *testing.T, g *runningGate) {
		server := newEcho(t)
		m := g.link(t)
		at := func(host string) OpenRequest { return OpenRequest{Host: host, Port: server.port} }
		long := strings.Repeat("a", 63) + "." + strings.Repeat("b.", 60) + "example"
		g.dns.set("pkg.example", "127.0.0.1")
		g.dns.set("six.example", "::1")
		g.dns.set("wiki", "127.0.0.1")
		g.dns.set(long, "127.0.0.1")
		g.dns.set("mixed.example", "93.184.216.34", "127.0.0.1")
		g.dns.set("mixed-six.example", "93.184.216.34", "fd00::1")
		g.dns.set("empty.example")
		var many []string
		for i := range 40 {
			many = append(many, fmt.Sprintf("93.184.216.%d", i))
		}
		g.dns.set("many.example", append(many, "10.0.0.1")...)

		// Before there is a permission no name leaves the gate.
		g.refused(t, g.web, at("pkg.example"), reasonPaused)
		rules := &Rules{Revision: 1, AskSeconds: 1, Models: []Endpoint{{"llm.example", 443}}, Deny: []Rule{{Host: "bad.example"}}}
		m.rules(rules)
		g.refused(t, g.web, at("bad.example"), reasonDenyRule)
		g.refused(t, g.web, at("secret.example"), reasonNoAnswer)
		done := make(chan error, 1)
		go func() { _, err := g.web(context.Background(), at("no.example")); done <- err }()
		m.send("answer 1", message(msgAnswer).u64(m.question("no.example", 0)).u8(0))
		<-done
		if asked := g.dns.questions(); asked != "" {
			t.Fatalf("looked up without permission: %s", asked)
		}

		// A yes looks up exactly this name, and does not make a local address public.
		go func() { _, err := g.web(context.Background(), at("mixed.example")); done <- err }()
		m.send("answer 1", message(msgAnswer).u64(m.question("mixed.example", 0)).u8(1))
		if err := <-done; reason(err) != reasonLocalAddress.text(0) {
			t.Fatal(err)
		}
		if asked := g.dns.questions(); asked != "mixed.example 1, mixed.example 28" {
			t.Fatalf("looked up %s", asked)
		}

		rules.Revision = 2
		rules.Allow = []Rule{{Host: "pkg.example", Private: true}, {Host: "six.example", Private: true}, {Host: "wiki", Private: true}, {Host: long, Private: true}, {Host: "*.example"}}
		rules.Allow[4].Host = "mixed-six.example"
		for _, host := range []string{"many.example", "empty.example", "nowhere.example"} {
			rules.Allow = append(rules.Allow, Rule{Host: host})
		}
		m.rules(rules)
		for _, host := range []string{"pkg.example", "six.example", "wiki", long} {
			conn, err := g.web(context.Background(), at(host))
			if err != nil {
				t.Fatalf("%s: %v", host, err)
			}
			pingPong(t, conn, host)
			conn.Close()
			if asked := g.dns.questions(); asked != host+" 1, "+host+" 28" {
				t.Fatalf("looked up %s", asked)
			}
		}
		g.refused(t, g.web, at("mixed-six.example"), reasonLocalAddress)
		g.refused(t, g.web, at("many.example"), reasonLocalAddress)
		g.refused(t, g.web, at("empty.example"), reasonLookup)
		g.refused(t, g.web, at("nowhere.example"), reasonLookup)
		if _, conns := server.got(); conns != 4 {
			t.Fatalf("%d connections arrived", conns)
		}
	})
}

func TestBothTheNextAddressIsTried(t *testing.T) {
	eachGate(t, func(t *testing.T, g *runningGate) {
		listener, err := net.Listen("tcp", "127.0.0.77:0")
		if err != nil {
			t.Fatal(err)
		}
		defer listener.Close()
		port := uint16(listener.Addr().(*net.TCPAddr).Port)
		count := make(chan net.Conn, 10)
		go func() { _ = acceptAll(listener, func(conn net.Conn) { count <- conn }) }()
		g.dns.set("two.example", "127.0.0.78", "127.0.0.77", "::1", "127.0.0.79")
		g.dns.set("none.example", "127.0.0.78", "::1")
		m := g.link(t)
		m.rules(&Rules{Revision: 1, Allow: []Rule{{Host: "*.two.example"}, {Host: "two.example", Private: true}, {Host: "none.example", Private: true}}})
		conn, err := g.web(context.Background(), OpenRequest{Host: "two.example", Port: port})
		if err != nil {
			t.Fatal(err)
		}
		(<-count).Close()
		mustEnd(t, conn)
		conn.Close()
		g.refused(t, g.web, OpenRequest{Host: "none.example", Port: port}, reasonConnect)
		// One line for the request, however many addresses it took.
		m.log("allow:two.example", "end:two.example 0/0", "allow:none.example", "end:none.example:the destination could not be reached 0/0")
		if len(count) != 0 {
			t.Fatal("more than one connection")
		}
	})
}

func TestBothLookupsEnd(t *testing.T) {
	eachGate(t, func(t *testing.T, g *runningGate) {
		g.dns.misbehave(func(string, uint16, []byte) [][]byte { return nil })
		m := g.link(t)
		rules := &Rules{Revision: 1, Allow: []Rule{{Host: "slow.example"}, {Host: "gone.example"}}}
		m.rules(rules)
		start := func(ctx context.Context, host string) <-chan error {
			done := make(chan error, 1)
			go func() { _, err := g.web(ctx, OpenRequest{Host: host, Port: 443}); done <- err }()
			for deadline := time.Now().Add(3 * time.Second); !strings.Contains(g.dns.questions(), host); {
				if time.Now().After(deadline) {
					t.Fatalf("%s was not looked up", host)
				}
				time.Sleep(5 * time.Millisecond)
			}
			return done
		}
		// Block, and the helper leaving, end a lookup at once.
		done := start(context.Background(), "slow.example")
		m.send("state 0", message(msgBlock))
		select {
		case err := <-done:
			if got := reason(err); got != reasonRulesChanged.text(0) && (g.spark || got != reasonLookup.text(0)) {
				t.Fatal(err)
			}
		case <-time.After(12 * time.Second): // the Go gate only notices when its lookup is over
			t.Fatal("the lookup outlived the block")
		}
		m.rules(rules)
		ctx, cancel := context.WithCancel(context.Background())
		start(ctx, "gone.example")
		cancel()
		m.until("the helper to be gone", func() bool {
			last := m.lines[len(m.lines)-1]
			return strings.HasPrefix(last, "block:gone.example")
		})
		// No answer at all.
		began := time.Now()
		if err := <-start(context.Background(), "slow.example"); reason(err) != reasonLookup.text(0) || time.Since(began) > 12*time.Second {
			t.Fatalf("%v after %v", err, time.Since(began))
		}
	})
}

// Answers that belong to another question count for nothing; the right one after them does.
func TestBothWrongAnswers(t *testing.T) {
	eachGate(t, func(t *testing.T, g *runningGate) {
		server := newEcho(t)
		g.dns.set("pkg.example", "127.0.0.1")
		change := func(raw []byte, edit func([]byte)) []byte {
			raw = append([]byte(nil), raw...)
			edit(raw)
			return raw
		}
		g.dns.misbehave(func(name string, kind uint16, right []byte) [][]byte {
			bad := change(right, func(raw []byte) { raw[len(raw)-1] = 99 }) // another address
			return [][]byte{
				change(bad, func(raw []byte) { raw[0]++ }),                         // another number
				change(bad, func(raw []byte) { raw[13] = 'q' }),                    // another name
				change(bad, func(raw []byte) { raw[2] = 0x01 }),                    // a question
				change(bad, func(raw []byte) { raw[12+len(name)+3] ^= 1 + 28 })[:], // another kind
				bad[:20], bad[:1], right,
			}
		})
		m := g.link(t)
		m.rules(&Rules{Revision: 1, Allow: []Rule{{Host: "pkg.example", Private: true}}})
		conn, err := g.web(context.Background(), OpenRequest{Host: "pkg.example", Port: server.port})
		if err != nil {
			t.Fatal(err)
		}
		pingPong(t, conn, "right")
		if got := conn; got != nil {
			got.Close()
		}
		// The first question of each kind gets lost.
		seen := map[string]bool{}
		g.dns.misbehave(func(name string, kind uint16, right []byte) [][]byte {
			key := fmt.Sprint(name, kind)
			if !seen[key] {
				seen[key] = true
				return nil
			}
			return [][]byte{right}
		})
		if conn, err = g.web(context.Background(), OpenRequest{Host: "pkg.example", Port: server.port}); err != nil {
			t.Fatal(err)
		}
		conn.Close()
		if !g.spark {
			return
		}
		// A server that never says anything about IPv6 addresses does not make a name unusable.
		g.dns.misbehave(func(_ string, kind uint16, right []byte) [][]byte {
			if kind == typeAAAA {
				return nil
			}
			return [][]byte{right}
		})
		if conn, err = g.web(context.Background(), OpenRequest{Host: "pkg.example", Port: server.port}); err != nil {
			t.Fatal(err)
		}
		conn.Close()
	})
}

// Damaged answers must not end the gate, nor lead it to an address that is local.
func TestBothSurviveNoiseFromDNS(t *testing.T) {
	eachGate(t, func(t *testing.T, g *runningGate) {
		if !g.spark {
			return // that one uses Go's own resolver
		}
		server := newEcho(t)
		random := rand.New(rand.NewPCG(uint64(time.Now().UnixNano()), 2))
		g.dns.set("noise.example", "127.0.0.1", "::1", "10.0.0.1", "127.0.0.2")
		g.dns.misbehave(func(_ string, _ uint16, right []byte) [][]byte {
			var all [][]byte
			for range 20 {
				raw := append([]byte(nil), right...)
				for range 1 + random.IntN(4) {
					raw[2+random.IntN(len(raw)-2)] = byte(random.Uint32())
				}
				all = append(all, raw[:random.IntN(len(raw)+1)])
			}
			right[3] |= 2 // and in the end: the server cannot say
			return append(all, right)
		})
		m := g.link(t)
		m.rules(&Rules{Revision: 1, Allow: []Rule{{Host: "noise.example"}}})
		reasons := map[string]int{}
		var mu sync.Mutex
		var all sync.WaitGroup
		for range 16 {
			all.Add(1)
			go func() {
				defer all.Done()
				for end := time.Now().Add(4 * time.Second); time.Now().Before(end); {
					ctx, cancel := context.WithTimeout(context.Background(), time.Second) // a changed byte can make an address public
					conn, err := g.web(ctx, OpenRequest{Host: "noise.example", Port: server.port})
					cancel()
					if conn != nil {
						conn.Close()
					}
					mu.Lock()
					reasons[reason(err)]++
					mu.Unlock()
				}
			}()
		}
		all.Wait()
		t.Logf("%v", reasons)
		if _, conns := server.got(); conns != 0 || reasons[reasonLocalAddress.text(0)] == 0 || reasons[reasonLookup.text(0)] == 0 {
			t.Fatalf("%d connections arrived, %v", conns, reasons)
		}
		m.send("state 1", message(msgAlive).u64(1))
	})
}

func TestBothUpstreamProxy(t *testing.T) {
	eachGate(t, func(t *testing.T, g *runningGate) {
		direct := newEcho(t)
		listener, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		defer listener.Close()
		port := uint16(listener.Addr().(*net.TCPAddr).Port)
		requests := make(chan string, 10)
		answers := make(chan string, 10)
		go func() {
			_ = acceptAll(listener, func(conn net.Conn) {
				defer conn.Close()
				reader := bufio.NewReader(conn)
				var text strings.Builder
				for {
					line, err := reader.ReadString('\n')
					text.WriteString(line)
					if err != nil || line == "\r\n" {
						break
					}
				}
				requests <- text.String()
				for _, piece := range strings.SplitAfter(<-answers, "|") {
					_, _ = io.WriteString(conn, strings.TrimSuffix(piece, "|"))
					time.Sleep(5 * time.Millisecond)
				}
				_, _ = io.Copy(conn, reader)
			})
		}()
		g.dns.set("proxy.example", "127.0.0.1")
		g.dns.set("near.example", "127.0.0.1")
		m := g.link(t)
		rules := &Rules{Revision: 1, AskSeconds: 1,
			Allow:    []Rule{{Host: "pkg.example"}, {Host: "2606:4700::1111"}, {Host: "near.example", Private: true}},
			Deny:     []Rule{{Host: "bad.example"}},
			Models:   []Endpoint{{"llm.example", 8443}},
			Upstream: &Upstream{Endpoint{"proxy.example", port}, "Basic dTpw"}, Bypass: []string{"near.example"}}
		m.rules(rules)

		// The proxy's own name is looked up and not the host's; the proxy is asked for exactly that host.
		for _, c := range []struct {
			open    Open
			request OpenRequest
			target  string
		}{
			{g.web, OpenRequest{Host: "pkg.example", Port: 80, Via: viaHTTP}, "pkg.example:80"},
			{g.web, OpenRequest{Host: "2606:4700::1111", Port: 65535}, "[2606:4700::1111]:65535"},
			{g.model, OpenRequest{Host: "llm.example", Port: 8443, Via: viaBroker}, "llm.example:8443"},
		} {
			answers <- "HTTP/1.1 200 |Connection established\r\nVia: x\r\n|\r|\n"
			conn, err := c.open(context.Background(), c.request)
			if err != nil {
				t.Fatalf("%s: %v", c.target, err)
			}
			want := fmt.Sprintf("CONNECT %s HTTP/1.1\r\nHost: %s\r\nProxy-Authorization: Basic dTpw\r\n\r\n", c.target, c.target)
			if got := <-requests; got != want {
				t.Fatalf("the proxy was asked %q, want %q", got, want)
			}
			if asked := g.dns.questions(); asked != "proxy.example 1, proxy.example 28" {
				t.Fatalf("looked up %s", asked)
			}
			pingPong(t, conn, "through")
			conn.Close()
		}
		// Hosts on the bypass list go directly.
		conn, err := g.web(context.Background(), OpenRequest{Host: "near.example", Port: direct.port})
		if err != nil {
			t.Fatal(err)
		}
		pingPong(t, conn, "direct")
		conn.Close()
		g.refused(t, g.web, OpenRequest{Host: "bad.example", Port: 443}, reasonDenyRule)
		if len(requests) != 0 {
			t.Fatalf("the proxy was asked %q", <-requests)
		}

		// Anything but a plain yes opens no tunnel, and the helper's bytes never reach the proxy.
		for _, c := range []struct {
			answer string
			detail uint16
		}{
			{"HTTP/1.1 403 Forbidden\r\n\r\n", 403},
			{"HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 4\r\n\r\nnope", 407},
			{"HTTP/1.1 201 Created\r\n\r\n", 201},
			{"HTTP/1.1 200 OK\r\n\r\nearly", 200},
		} {
			answers <- c.answer
			_, err := g.web(context.Background(), OpenRequest{Host: "pkg.example", Port: 443})
			if want := (&Refused{Reason: reasonUpstream, Detail: c.detail}).Error(); err == nil || err.Error() != want {
				t.Fatalf("%q: %v, want %s", c.answer, err, want)
			}
			<-requests
		}
		wrong := []string{"nonsense\r\n\r\n", "HTTP/1.1 2000 OK\r\n\r\n", "\r\n\r\n"}
		if g.spark { // the Go gate waits 30 seconds for the end of an answer that has none
			wrong = append(wrong, strings.Repeat("x", 20_000))
		}
		for _, answer := range wrong {
			answers <- answer
			_, err := g.web(context.Background(), OpenRequest{Host: "pkg.example", Port: 443})
			if err == nil || !strings.HasPrefix(err.Error(), reasonUpstream.text(0)) {
				t.Fatalf("%.20q: %v", answer, err)
			}
			<-requests
		}

		// The request for the tunnel counts for the upload limit too.
		before := 0
		m.until("every connection to end", func() bool {
			before = len(m.lines)
			text := strings.Join(m.lines, "\n")
			opened := 8 + len(wrong)
			return strings.Count(text, "allow:") == opened && strings.Count(text, "end:") == opened
		})
		rules.Revision, rules.Upstream = 2, &Upstream{Endpoint{"host.docker.internal", port}, ""}
		m.rules(rules)
		answers <- "HTTP/1.1 200 OK\r\n\r\n"
		if conn, err = g.web(context.Background(), OpenRequest{Host: "pkg.example", Port: 443}); err != nil {
			t.Fatal(err)
		}
		if got := <-requests; got != "CONNECT pkg.example:443 HTTP/1.1\r\nHost: pkg.example:443\r\n\r\n" {
			t.Fatalf("the proxy was asked %q", got)
		}
		pingPong(t, conn, "ping")
		conn.Close()
		m.until("the last end", func() bool { return len(m.lines) == before+2 })
		size := len("CONNECT pkg.example:443 HTTP/1.1\r\nHost: pkg.example:443\r\n\r\n") + 4
		if got, want := m.lines[before+1], fmt.Sprintf("end:pkg.example %d/%d", size, len("HTTP/1.1 200 OK\r\n\r\n")+4); got != want {
			t.Fatalf("the log says %q, want %q", got, want)
		}
	})
}

func TestBothTunnelRequestStopsAtTheLimit(t *testing.T) {
	eachGate(t, func(t *testing.T, g *runningGate) {
		sink := newEcho(t)
		sink.mute.Store(true)
		m := g.link(t)
		m.rules(&Rules{Revision: 1, Allow: []Rule{{Host: "pkg.example"}}, UploadLimit: 10, Upstream: &Upstream{Endpoint{"127.0.0.1", sink.port}, ""}})
		g.refused(t, g.web, OpenRequest{Host: "pkg.example", Port: 443}, reasonUploadLimit)
		<-sink.ended
		if bytes, conns := sink.got(); bytes != 10 || conns != 1 {
			t.Fatalf("%d bytes in %d connections", bytes, conns)
		}
	})
}
