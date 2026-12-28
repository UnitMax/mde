package main

import (
	"bufio"
	"fmt"
	"io"
	"math/rand/v2"
	"net/netip"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"
)

// These tests put the same questions to the rules here and to the ones in SPARK (sandbox/gate), which are going to
// replace them, and want the same answers. `npm run gate` builds the SPARK side and sets GATE_CHECK to it.

type sparkGate struct {
	t     *testing.T
	in    *bufio.Writer
	out   *bufio.Reader
	calls int
}

func newSparkGate(t *testing.T) *sparkGate {
	t.Helper()
	t.Parallel()
	path := os.Getenv("GATE_CHECK")
	if path == "" {
		t.Skip("GATE_CHECK is not set")
	}
	command := exec.Command(path)
	command.Stderr = os.Stderr
	in, err := command.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	out, err := command.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := command.Start(); err != nil {
		t.Fatal(err)
	}
	gate := &sparkGate{t: t, in: bufio.NewWriter(in), out: bufio.NewReader(out)}
	t.Cleanup(func() {
		in.Close()
		if err := command.Wait(); err != nil {
			t.Errorf("the SPARK side ended with %v", err)
		}
		t.Logf("%d questions", gate.calls)
	})
	return gate
}

func (g *sparkGate) ask(w *writer) []byte {
	g.t.Helper()
	g.calls++
	raw, err := w.done()
	if err != nil {
		g.t.Fatal(err)
	}
	return g.askRaw(raw)
}

func (g *sparkGate) askRaw(raw []byte) []byte {
	g.t.Helper()
	g.in.Write(raw)
	if err := g.in.Flush(); err != nil {
		g.t.Fatal(err)
	}
	size, err := g.out.ReadByte()
	if err != nil {
		g.t.Fatalf("no answer to %x: %v", raw, err)
	}
	answer := make([]byte, size)
	if _, err := io.ReadFull(g.out, answer); err != nil {
		g.t.Fatal(err)
	}
	return answer
}

const (
	askDecision = 0xf0
	askAddress  = 0xf1
	askHost     = 0xf2
	askOnlyAdds = 0xf3

	progressMore     = 0
	progressComplete = 1
	progressRejected = 2
	progressBroken   = 3
)

func ruleMessages(r *Rules) []*writer {
	item := func(list uint8, private bool, port uint16, host string) *writer {
		return message(msgRule).u8(list).flag(private, flagPrivate).u16(port).str(host)
	}
	all := []*writer{message(msgRulesBegin).u64(r.Revision)}
	for _, rule := range r.Allow {
		all = append(all, item(listAllow, rule.Private, rule.Port, rule.Host))
	}
	for _, rule := range r.Deny {
		all = append(all, item(listDeny, rule.Private, rule.Port, rule.Host))
	}
	for _, model := range r.Models {
		all = append(all, item(listModel, false, model.Port, model.Host))
	}
	for _, pattern := range r.Bypass {
		all = append(all, item(listBypass, false, 0, pattern))
	}
	if r.Upstream != nil {
		all = append(all, message(msgUpstream).u16(r.Upstream.Port).str(r.Upstream.Host).long(r.Upstream.Auth))
	}
	return append(all, message(msgRulesEnd).u64(r.Revision).u16(r.AskSeconds).flag(r.Direct, flagDirect).u64(r.UploadLimit))
}

// send passes rules on and reports whether they were taken.
func (g *sparkGate) send(r *Rules) bool {
	g.t.Helper()
	all := ruleMessages(r)
	for i, w := range all {
		progress := g.ask(w)[0]
		if i < len(all)-1 {
			if progress != progressMore {
				g.t.Fatalf("message %d of %+v: progress %d", i, r, progress)
			}
			continue
		}
		if progress != progressComplete && progress != progressRejected {
			g.t.Fatalf("the end of %+v: progress %d", r, progress)
		}
		return progress == progressComplete
	}
	return false
}

func (g *sparkGate) decide(source Source, host string, port uint16, ask, answered bool) (Decision, bool, bool) {
	flags := uint8(0)
	if ask {
		flags |= 1
	}
	if answered {
		flags |= 2
	}
	w := message(askDecision).u8(uint8(source)).u8(flags).u16(port)
	w.bytes = append(w.bytes, host...)
	a := g.ask(w)
	verdicts := []Verdict{verdictRefuse, verdictAllow, verdictAsk}
	return Decision{Verdict: verdicts[a[0]], Reason: Reason(a[1]), Private: a[2]&1 != 0, Model: a[2]&2 != 0}, a[2]&4 != 0, a[2]&8 != 0
}

// The names are few and alike, so that rules often match and often nearly match.
type maker struct{ *rand.Rand }

func newMaker(t *testing.T) maker {
	seed := uint64(time.Now().UnixNano())
	t.Logf("seed %d", seed)
	return maker{rand.New(rand.NewPCG(seed, 1))}
}

func pick[T any](m maker, from []T) T { return from[m.IntN(len(from))] }

func (m maker) name() string {
	labels := []string{"a", "b", "ab", "a-b", "x_1", "pypi", "evilpypi", "1", "10", "0"}
	parts := make([]string, 1+m.IntN(4))
	for i := range parts {
		parts[i] = pick(m, labels)
	}
	return strings.Join(parts, ".")
}

func (m maker) address() netip.Addr {
	edge := []byte{0, 1, 2, 9, 10, 11, 15, 16, 18, 19, 20, 31, 32, 63, 64, 100, 126, 127, 128, 168, 169, 172, 191, 192, 198, 223, 224, 240, 254, 255}
	four := func() [4]byte { return [4]byte{pick(m, edge), pick(m, edge), pick(m, edge), byte(m.Uint32())} }
	if m.IntN(3) == 0 {
		return netip.AddrFrom4(four())
	}
	var raw [16]byte
	for i := range raw {
		if m.IntN(3) == 0 {
			raw[i] = byte(m.Uint32())
		}
	}
	v4 := four()
	switch m.IntN(9) {
	case 0:
		copy(raw[:], []byte{0, 0x64, 0xff, 0x9b, 0, 0, 0, 0, 0, 0, 0, 0})
		copy(raw[12:], v4[:])
	case 1:
		copy(raw[:], []byte{0, 0x64, 0xff, 0x9b, 0, byte(m.IntN(3)), 0, 0})
	case 2:
		copy(raw[:], make([]byte, 12))
		copy(raw[12:], v4[:])
	case 3:
		copy(raw[:], []byte{0x20, 0x02})
		copy(raw[2:], v4[:])
	case 4:
		raw[0], raw[1] = pick(m, []byte{0xfb, 0xfc, 0xfd, 0xfe, 0xff}), pick(m, []byte{0x7f, 0x80, 0xbf, 0xc0})
	case 5:
		copy(raw[:], make([]byte, 10))
		raw[10], raw[11] = 0xff, pick(m, []byte{0xff, 0xfe})
	}
	return netip.AddrFrom16(raw)
}

func (m maker) host() string {
	if m.IntN(6) == 0 {
		return m.address().Unmap().WithZone("").String()
	}
	return m.name()
}

func (m maker) pattern() string {
	if m.IntN(3) == 0 {
		return "*." + m.name() + pick(m, []string{".a", ".b", ""})
	}
	return m.host()
}

var ports = []uint16{0, 0, 80, 443, 8080}

func (m maker) rules() *Rules {
	r := &Rules{Revision: 1 + m.Uint64N(1<<40), Direct: m.IntN(3) == 0, AskSeconds: pick(m, []uint16{0, 1, 60, 600}), UploadLimit: pick(m, []uint64{0, 1, 1 << 40})}
	for range m.IntN(6) {
		r.Allow = append(r.Allow, Rule{m.pattern(), pick(m, ports), m.IntN(3) == 0})
	}
	for range m.IntN(3) {
		r.Deny = append(r.Deny, Rule{m.pattern(), pick(m, ports), false})
	}
	for range m.IntN(3) {
		r.Models = append(r.Models, Endpoint{m.host(), pick(m, ports[2:])})
	}
	for range m.IntN(3) {
		r.Bypass = append(r.Bypass, m.pattern())
	}
	if m.IntN(3) == 0 {
		r.Upstream = &Upstream{Endpoint{m.host(), pick(m, ports[2:])}, pick(m, []string{"", "Basic dTpw", strings.Repeat("~ ", 2000)})}
	}
	return r
}

// near returns a host that a rule names, or one close to it.
func (m maker) near(r *Rules) string {
	var known []string
	for _, rule := range append(append([]Rule{}, r.Allow...), r.Deny...) {
		known = append(known, rule.Host)
	}
	for _, model := range r.Models {
		known = append(known, model.Host)
	}
	known = append(known, r.Bypass...)
	if len(known) == 0 || m.IntN(5) == 0 {
		return m.host()
	}
	host := strings.TrimPrefix(pick(m, known), "*.")
	if m.IntN(2) == 0 {
		host = pick(m, []string{"a.", "evil", "x.y.", "1."}) + host
	}
	if NormalizeHost(host) != host {
		return m.host()
	}
	return host
}

func (m maker) changed(r *Rules) *Rules {
	next := *r
	next.Revision++
	next.Allow = append([]Rule(nil), r.Allow...)
	next.Deny = append([]Rule(nil), r.Deny...)
	for range 1 + m.IntN(2) {
		at := 0
		if len(next.Allow) > 0 {
			at = m.IntN(len(next.Allow) + 1)
		}
		switch m.IntN(9) {
		case 0, 1, 2:
			added := Rule{m.pattern(), pick(m, ports), m.IntN(2) == 0}
			next.Allow = append(next.Allow[:at], append([]Rule{added}, next.Allow[at:]...)...)
		case 3:
			if at < len(next.Allow) {
				next.Allow = append(next.Allow[:at], next.Allow[at+1:]...)
			}
		case 4:
			m.Shuffle(len(next.Allow), func(i, j int) { next.Allow[i], next.Allow[j] = next.Allow[j], next.Allow[i] })
		case 5:
			next.Direct = !next.Direct
		case 6:
			next.Deny = append(next.Deny, Rule{m.pattern(), 0, false})
		case 7:
			next.Bypass = append(append([]string(nil), r.Bypass...), m.pattern())
		}
	}
	return &next
}

const compareFor = 12 * time.Second

func TestSparkDecidesTheSame(t *testing.T) {
	gate := newSparkGate(t)
	m := newMaker(t)
	seen := map[string]int{}
	var before *Rules
	for end := time.Now().Add(compareFor); time.Now().Before(end); {
		rules := m.rules()
		if before != nil && m.IntN(2) == 0 {
			rules = m.changed(before)
		}
		valid := rules.Validate() == nil
		if got := gate.send(rules); got != valid {
			t.Fatalf("taken %v, want %v: %+v", got, valid, rules)
		}
		seen[fmt.Sprintf("rules taken: %v", valid)]++
		if !valid {
			continue
		}
		if before != nil {
			want := onlyAdds(before, rules)
			if got := gate.ask(message(askOnlyAdds))[0] == 1; got != want {
				t.Fatalf("only adds %v, want %v:\n%+v\n%+v", got, want, before, rules)
			}
			seen[fmt.Sprintf("only adds: %v", want)]++
		}
		before = rules
		for range 20 {
			source, host, port := Source(m.IntN(2)), m.near(rules), pick(m, ports[2:])
			ask, answered := source == fromModel && m.IntN(2) == 0, m.IntN(2) == 0
			want := rules.Decide(source, host, port, ask, answered)
			got, upstream, fits := gate.decide(source, host, port, ask, answered)
			if got != want || upstream != rules.ViaUpstream(host) || !fits {
				t.Fatalf("%v %s:%d ask %v answered %v: %+v (upstream %v, valid %v), want %+v (upstream %v)\n%+v",
					source, host, port, ask, answered, got, upstream, fits, want, rules.ViaUpstream(host), rules)
			}
			seen[fmt.Sprintf("decision: helper %d, verdict %d, reason %d, local %v", source, want.Verdict, want.Reason, want.Private)]++
			seen[fmt.Sprintf("upstream: %v", upstream)]++
		}
	}
	for what, count := range seen {
		t.Logf("%7d  %s", count, what)
	}
	for _, wanted := range []string{"rules taken: false", "only adds: true", "only adds: false", "upstream: true",
		"decision: helper 0, verdict 1, reason 0, local true", "decision: helper 1, verdict 0, reason 1, local false"} {
		if seen[wanted] == 0 {
			t.Errorf("never came up: %s", wanted)
		}
	}
}

func TestSparkAddressesAreTheSame(t *testing.T) {
	gate := newSparkGate(t)
	m := newMaker(t)
	local := 0
	for end := time.Now().Add(compareFor); time.Now().Before(end); {
		address := m.address()
		raw := address.As16()
		w := message(askAddress)
		w.bytes = append(w.bytes, raw[:]...)
		answer := gate.ask(w)
		written := address.Unmap().String()
		if got := answer[0] == 1; got != IsRestricted(address) || string(answer[1:]) != written {
			t.Fatalf("%s: local %v, written %q; want %v, %q", address, got, answer[1:], IsRestricted(address), written)
		}
		if answer[0] == 1 {
			local++
		}
		// The gate must find the address in its own text again.
		w = message(askHost)
		w.bytes = append(w.bytes, written...)
		if back := gate.ask(w); back[0]&3 != 3 || [16]byte(back[1:]) != raw {
			t.Fatalf("%s came back as %x", written, back)
		}
	}
	if local == 0 || local == gate.calls/2 {
		t.Errorf("%d of %d addresses were local", local, gate.calls/2)
	}
}

func TestSparkTakesTheSameHosts(t *testing.T) {
	gate := newSparkGate(t)
	m := newMaker(t)
	check := func(host string) bool {
		if len(host) > 253 {
			return false
		}
		w := message(askHost)
		w.bytes = append(w.bytes, host...)
		answer := gate.ask(w)
		valid := host != "" && NormalizeHost(host) == host
		address, err := netip.ParseAddr(host)
		isAddress := valid && err == nil
		if got := answer[0]&1 != 0; got != valid || (answer[0]&2 != 0) != isAddress || isAddress && netip.AddrFrom16([16]byte(answer[1:])).Unmap() != address {
			t.Fatalf("%q: %x, want host %v, address %v", host, answer, valid, address)
		}
		return valid
	}
	for _, host := range []string{"", ".", "-", "a.", ".a", "a..b", "a-.b", "a.-b", "A.b", "1.2.3.4", "01.2.3.4", "1.2.3", "1.2.3.256", "1.2.3.4.5",
		"::", "::1", "1::", "1::2::3", ":1", "1:", "1:2:3:4:5:6:7:8", "1:2:3:4:5:6:7::", "::2:3:4:5:6:7:8", "1:2:3:4:5:6:7:8:9", "0:0:1::", "::1%eth0",
		"::ffff:1.2.3.4", "::ffff:102:304", "::1.2.3.4", "FE80::1", "fe80::01", "[::1]", "12345::", "a b", "é", "*.a.b", "a\x00",
		strings.Repeat("a", 63), strings.Repeat("a", 64), "b." + strings.Repeat("a", 64), strings.Repeat("a", 64) + ".b",
		strings.Repeat("a.", 126) + "a", strings.Repeat("a.", 125) + "abc"} {
		check(host)
	}
	valid := 0
	for end := time.Now().Add(compareFor); time.Now().Before(end); {
		host := []byte(m.host())
		for range m.IntN(3) { // small damage, so that many stay valid
			at := m.IntN(len(host) + 1)
			if m.IntN(2) == 0 {
				host = append(host[:at], append([]byte{pick(m, []byte("a1f0:.-_*% Zg\x00\xff"))}, host[at:]...)...)
			} else if at < len(host) && len(host) > 1 {
				host = append(host[:at], host[at+1:]...)
			}
		}
		if m.IntN(20) == 0 {
			host = append(host, strings.Repeat(pick(m, []string{"a", "a.", "0"}), m.IntN(120))...)
		}
		if check(string(host)) {
			valid++
		}
	}
	if valid == 0 || valid == gate.calls {
		t.Errorf("%d of %d hosts were valid", valid, gate.calls)
	}
}

// Damaged messages must never end the program. That it reads what they say is proved.
func TestSparkSurvivesDamagedMessages(t *testing.T) {
	gate := newSparkGate(t)
	m := newMaker(t)
	counts := [4]int{}
	for end := time.Now().Add(compareFor); time.Now().Before(end); {
		for _, w := range ruleMessages(m.rules()) {
			raw, err := w.done()
			if err != nil {
				t.Fatal(err)
			}
			body := append([]byte(nil), raw[2:]...)
			if m.IntN(12) == 0 {
				switch at := m.IntN(len(body)); m.IntN(3) {
				case 0:
					body[at] = byte(m.Uint32())
				case 1:
					body = body[:max(at, 1)]
				case 2:
					body = append(body, byte(m.Uint32()))
				}
			}
			if body[0] >= 0xf0 {
				continue // a question of these tests, not a message
			}
			gate.calls++
			counts[gate.askRaw(append([]byte{byte(len(body) >> 8), byte(len(body))}, body...))[0]]++
		}
	}
	t.Logf("more %d, complete %d, rejected %d, malformed %d", counts[0], counts[1], counts[2], counts[3])
	for progress, count := range counts {
		if count == 0 {
			t.Errorf("progress %d never came up", progress)
		}
	}
}

// The most rules there can be are taken, and one more of any kind is not.
func TestSparkHoldsAllTheRules(t *testing.T) {
	gate := newSparkGate(t)
	full := func(allow, deny, models, bypass int) *Rules {
		r := &Rules{Revision: 1}
		long := strings.Repeat("a.", 120)
		for i := range allow {
			r.Allow = append(r.Allow, Rule{Host: fmt.Sprint(long, "x", i)})
		}
		for i := range deny {
			r.Deny = append(r.Deny, Rule{Host: fmt.Sprint(long, "y", i)})
		}
		for i := range models {
			r.Models = append(r.Models, Endpoint{fmt.Sprint(long, "z", i), 1})
		}
		for i := range bypass {
			r.Bypass = append(r.Bypass, fmt.Sprint(long, "w", i))
		}
		return r
	}
	largest := full(maxRules, maxRules, maxModels, maxBypass)
	if !gate.send(largest) || !gate.send(largest) {
		t.Fatal("the largest rules were not taken")
	}
	start := time.Now()
	if gate.ask(message(askOnlyAdds))[0] != 1 {
		t.Error("the same rules do not only add")
	}
	if got, _, _ := gate.decide(fromWeb, largest.Allow[maxRules-1].Host, 443, false, false); got.Verdict != verdictAllow {
		t.Errorf("the last rule: %+v", got)
	}
	t.Logf("with the most rules: %v", time.Since(start))
	for i, r := range []*Rules{full(maxRules+1, 0, 0, 0), full(0, maxRules+1, 0, 0), full(0, 0, maxModels+1, 0), full(0, 0, 0, maxBypass+1)} {
		if gate.send(r) {
			t.Errorf("one too many of list %d was taken", i)
		}
	}
}
