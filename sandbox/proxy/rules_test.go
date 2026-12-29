package main

import (
	"errors"
	"fmt"
	"net"
	"net/netip"
	"slices"
	"strings"
	"testing"
)

// This is what the gate's rules mean, written a second time and in another way than in sandbox/gate, only for the
// tests. gate_rules_test.go asks both the same random questions. The proof shows that the gate keeps to its
// definitions, such as which addresses are local; that those say what is meant is what this is for.

// Rule allows (or, in Deny, refuses without asking) connections to one host pattern and port.
type Rule struct {
	// Host is an exact name, an IP address, or "*.suffix" for every name below suffix.
	Host string
	// Port is the destination port; 0 means any port.
	Port uint16
	// Private lets this rule reach loopback, private, link-local and similar addresses.
	Private bool
}

// Endpoint is one host and port.
type Endpoint struct {
	Host string
	Port uint16
}

// Upstream is an optional HTTP proxy that outbound connections go through.
type Upstream struct {
	Endpoint
	// Auth is the value of its Proxy-Authorization header; empty sends none.
	Auth string
}

// Rules is everything MDE tells the gate.
type Rules struct {
	Revision uint64
	Allow    []Rule
	Deny     []Rule
	// Models are the endpoints the model helper may reach. The web helper may not, unless Direct is set: a direct
	// connection could carry another key and send the code to a different account.
	Models   []Endpoint
	Upstream *Upstream
	// Bypass lists host patterns reached directly instead of through the upstream proxy.
	Bypass []string
	// AskSeconds is how long an unknown destination waits for an answer; 0 refuses at once.
	AskSeconds uint16
	// UploadLimit is the most bytes the sandbox may send out in total; 0 means no limit.
	UploadLimit uint64
	Direct      bool
}

const (
	maxRules     = 500
	maxModels    = 100
	maxBypass    = 500
	maxAskSecond = 600
)

func validPattern(pattern string) error {
	name, wildcard := strings.CutPrefix(pattern, "*.")
	if wildcard && (net.ParseIP(name) != nil || !strings.Contains(name, ".")) {
		return fmt.Errorf("wildcard %q needs a domain with a dot", pattern)
	}
	if name == "" || NormalizeHost(name) != name {
		return fmt.Errorf("invalid host %q", pattern)
	}
	return nil
}

func validEndpoint(endpoint Endpoint) error {
	if endpoint.Host == "" || NormalizeHost(endpoint.Host) != endpoint.Host {
		return fmt.Errorf("invalid host %q", endpoint.Host)
	}
	if endpoint.Port == 0 {
		return errors.New("a port is missing")
	}
	return nil
}

// Validate checks new rules before they replace the current ones.
func (r *Rules) Validate() error {
	if len(r.Allow) > maxRules || len(r.Deny) > maxRules || len(r.Models) > maxModels || len(r.Bypass) > maxBypass {
		return errors.New("too many rules")
	}
	for _, rule := range slices.Concat(r.Allow, r.Deny) {
		if err := validPattern(rule.Host); err != nil {
			return err
		}
	}
	for _, pattern := range r.Bypass {
		if err := validPattern(pattern); err != nil {
			return err
		}
	}
	for _, endpoint := range r.Models {
		if err := validEndpoint(endpoint); err != nil {
			return err
		}
	}
	if r.Upstream != nil {
		if err := validEndpoint(r.Upstream.Endpoint); err != nil {
			return err
		}
		for _, char := range []byte(r.Upstream.Auth) {
			if char < 0x20 || char > 0x7e {
				return errors.New("invalid upstream credentials")
			}
		}
	}
	if r.AskSeconds > maxAskSecond {
		return errors.New("a question can wait at most 600 seconds")
	}
	return nil
}

// MatchPattern reports whether host (already normalized) matches a rule's host pattern.
func MatchPattern(pattern, host string) bool {
	if strings.HasPrefix(pattern, "*.") {
		return strings.HasSuffix(host, pattern[1:]) && len(host) > len(pattern)-1
	}
	return pattern == host
}

func matching(rules []Rule, host string, port uint16) (Rule, bool) {
	for _, rule := range rules {
		if (rule.Port == 0 || rule.Port == port) && MatchPattern(rule.Host, host) {
			return rule, true
		}
	}
	return Rule{}, false
}

// Source is who asks for a connection. The gate knows it by the socket file the request came through.
type Source uint8

const (
	fromWeb Source = iota
	fromModel
)

type Verdict uint8

const (
	verdictRefuse Verdict = iota
	verdictAllow
	verdictAsk
)

// Decision is what the rules say about one request before any address is looked up.
type Decision struct {
	Verdict Verdict
	// Reason is why a refused request is refused.
	Reason Reason
	// Private permits local addresses.
	Private bool
	// Model marks a direct connection to a model host.
	Model bool
}

// Decide applies the rules. A deny rule wins over everything, for both helpers. answered is set when the person has
// said yes to this very request; it stands in for a missing allow rule and for nothing else.
func (r *Rules) Decide(source Source, host string, port uint16, ask, answered bool) Decision {
	if _, denied := matching(r.Deny, host, port); denied {
		return Decision{Reason: reasonDenyRule}
	}
	if source == fromModel {
		if !slices.Contains(r.Models, Endpoint{host, port}) {
			return Decision{Reason: reasonNotModel}
		}
		if !ask || answered {
			// The endpoints are the person's own settings, so a local or private address is fine here.
			return Decision{Verdict: verdictAllow, Private: true}
		}
		return r.question(reasonNotInference, false)
	}
	if !r.Direct && r.IsModelHost(host) {
		// Even a yes does not open it: MDE turns direct access on first.
		if answered {
			return Decision{Reason: reasonModelHost, Model: true}
		}
		return r.question(reasonModelHost, true)
	}
	if rule, allowed := matching(r.Allow, host, port); allowed {
		return Decision{Verdict: verdictAllow, Private: rule.Private}
	}
	if answered {
		return Decision{Verdict: verdictAllow}
	}
	return r.question(reasonNotAllowed, false)
}

func (r *Rules) question(reason Reason, model bool) Decision {
	if r.AskSeconds == 0 {
		return Decision{Reason: reason, Model: model}
	}
	return Decision{Verdict: verdictAsk, Model: model}
}

// ViaUpstream reports whether connections to host go through the upstream proxy.
func (r *Rules) ViaUpstream(host string) bool {
	return r.Upstream != nil && !slices.ContainsFunc(r.Bypass, func(pattern string) bool { return MatchPattern(pattern, host) })
}

// IsModelHost reports whether host is the host of a model endpoint, on any port.
func (r *Rules) IsModelHost(host string) bool {
	return slices.ContainsFunc(r.Models, func(endpoint Endpoint) bool { return endpoint.Host == host })
}

// onlyAdds reports whether next permits everything old did, so open connections may stay. An answer often adds an
// allow rule while other requests are open or waiting.
func onlyAdds(old, next *Rules) bool {
	if old.Direct && !next.Direct || old.AskSeconds != next.AskSeconds || old.UploadLimit != next.UploadLimit {
		return false
	}
	if !slices.Equal(old.Deny, next.Deny) || !slices.Equal(old.Models, next.Models) || !slices.Equal(old.Bypass, next.Bypass) {
		return false
	}
	if (old.Upstream == nil) != (next.Upstream == nil) || old.Upstream != nil && *old.Upstream != *next.Upstream {
		return false
	}
	for i, rule := range old.Allow {
		// The first matching rule supplies Private. A new pattern before a private rule can shadow it even if the
		// old rule is still in the list.
		if rule.Private && (len(next.Allow) <= i || !slices.Equal(old.Allow[:i+1], next.Allow[:i+1])) {
			return false
		}
		if !slices.Contains(next.Allow, rule) {
			return false
		}
	}
	return true
}

// restricted are address ranges a sandbox may only reach through a rule marked Private.
var restricted = mustPrefixes(
	"0.0.0.0/8",      // "this network"
	"10.0.0.0/8",     // private
	"100.64.0.0/10",  // carrier-grade NAT, also tailnets
	"127.0.0.0/8",    // loopback
	"169.254.0.0/16", // link-local, cloud metadata
	"172.16.0.0/12",  // private, Docker's default networks
	"192.0.0.0/24",   // IETF protocol assignments
	"192.168.0.0/16", // private
	"198.18.0.0/15",  // benchmarking
	"224.0.0.0/4",    // multicast
	"240.0.0.0/4",    // reserved, broadcast
	"::/128",         // unspecified
	"::1/128",        // loopback
	"fc00::/7",       // unique local
	"fe80::/10",      // link-local
	"ff00::/8",       // multicast
	"64:ff9b:1::/48", // local-use NAT64
)

// IPv6 addresses that carry an IPv4 address a translator sends the traffic on to, and where in them it is.
var carriers = []struct {
	prefix netip.Prefix
	offset int
}{
	{netip.MustParsePrefix("64:ff9b::/96"), 12}, // NAT64
	{netip.MustParsePrefix("::/96"), 12},        // IPv4-compatible, long deprecated
	{netip.MustParsePrefix("2002::/16"), 2},     // 6to4
}

func mustPrefixes(values ...string) []netip.Prefix {
	prefixes := make([]netip.Prefix, 0, len(values))
	for _, value := range values {
		prefixes = append(prefixes, netip.MustParsePrefix(value))
	}
	return prefixes
}

// IsRestricted reports whether an address is local, private or otherwise not on the public internet.
func IsRestricted(address netip.Addr) bool {
	address = address.Unmap()
	for _, prefix := range restricted {
		if prefix.Contains(address) {
			return true
		}
	}
	if address.Is6() {
		raw := address.As16()
		for _, carrier := range carriers {
			if carrier.prefix.Contains(address) {
				return IsRestricted(netip.AddrFrom4([4]byte(raw[carrier.offset : carrier.offset+4])))
			}
		}
	}
	return false
}

func TestValidateRejectsBadRules(t *testing.T) {
	for _, host := range []string{"*", "", "*.", "*.com", "a b", "*.1.2.3.4", "Example.org", "[::1]", "x.org."} {
		if (&Rules{Allow: []Rule{{Host: host}}}).Validate() == nil || (&Rules{Deny: []Rule{{Host: host}}}).Validate() == nil || (&Rules{Bypass: []string{host}}).Validate() == nil {
			t.Errorf("host %q was accepted", host)
		}
	}
	for _, bad := range []Rules{
		{Models: []Endpoint{{"llm.example", 0}}},
		{Models: []Endpoint{{"*.llm.example", 443}}},
		{Upstream: &Upstream{Endpoint: Endpoint{"proxy.example", 0}}},
		{Upstream: &Upstream{Endpoint: Endpoint{"proxy.example", 1}, Auth: "Basic x\r\nHost: y"}},
		{AskSeconds: 601},
		{Allow: make([]Rule, maxRules+1)},
	} {
		if bad.Validate() == nil {
			t.Errorf("%+v was accepted", bad)
		}
	}
	good := Rules{
		Allow:  []Rule{{Host: "llm.example.net", Port: 443, Private: true}, {Host: "*.pypi.org"}, {Host: "10.0.0.5", Port: 8080}, {Host: "::1"}},
		Models: []Endpoint{{"llm.example", 443}}, Bypass: []string{"*.example.org"},
	}
	if err := good.Validate(); err != nil {
		t.Fatal(err)
	}
}

func TestMatchPattern(t *testing.T) {
	for _, c := range []struct {
		pattern, host string
		want          bool
	}{
		{"pypi.org", "pypi.org", true},
		{"pypi.org", "files.pypi.org", false},
		{"*.pypi.org", "files.pypi.org", true},
		{"*.pypi.org", "pypi.org", false},
		{"*.pypi.org", ".pypi.org", false},
		{"*.pypi.org", "evilpypi.org", false},
	} {
		if got := MatchPattern(c.pattern, c.host); got != c.want {
			t.Errorf("MatchPattern(%q, %q) = %v", c.pattern, c.host, got)
		}
	}
}

func TestDecide(t *testing.T) {
	rules := Rules{
		Allow:      []Rule{{Host: "*.example.org"}, {Host: "local.example", Private: true}, {Host: "llm.example"}},
		Deny:       []Rule{{Host: "bad.example.org"}, {Host: "off.example"}},
		Models:     []Endpoint{{"llm.example", 443}, {"off.example", 443}},
		AskSeconds: 5,
	}
	direct, silent := rules, rules
	direct.Direct = true
	silent.AskSeconds = 0
	allow, ask := Decision{Verdict: verdictAllow}, Decision{Verdict: verdictAsk}
	refuse := func(reason Reason) Decision { return Decision{Reason: reason} }
	for _, c := range []struct {
		name          string
		rules         *Rules
		source        Source
		host          string
		port          uint16
		ask, answered bool
		want          Decision
	}{
		{"allowed", &rules, fromWeb, "ok.example.org", 443, false, false, allow},
		{"deny beats allow", &rules, fromWeb, "bad.example.org", 443, false, false, refuse(reasonDenyRule)},
		{"deny beats a yes", &rules, fromWeb, "bad.example.org", 443, false, true, refuse(reasonDenyRule)},
		{"private only by its rule", &rules, fromWeb, "local.example", 80, false, false, Decision{Verdict: verdictAllow, Private: true}},
		{"unknown is asked", &rules, fromWeb, "models.dev", 443, false, false, ask},
		{"unknown after a yes", &rules, fromWeb, "models.dev", 443, false, true, allow},
		{"unknown without questions", &silent, fromWeb, "models.dev", 443, false, false, refuse(reasonNotAllowed)},
		{"model host despite a rule", &rules, fromWeb, "llm.example", 443, false, false, Decision{Verdict: verdictAsk, Model: true}},
		{"model host on another port", &rules, fromWeb, "llm.example", 80, false, false, Decision{Verdict: verdictAsk, Model: true}},
		{"model host despite a yes", &rules, fromWeb, "llm.example", 443, false, true, Decision{Reason: reasonModelHost, Model: true}},
		{"model host without questions", &silent, fromWeb, "llm.example", 443, false, false, Decision{Reason: reasonModelHost, Model: true}},
		{"model host with direct access", &direct, fromWeb, "llm.example", 443, false, false, allow},
		{"model helper", &rules, fromModel, "llm.example", 443, false, false, Decision{Verdict: verdictAllow, Private: true}},
		{"model helper, another port", &rules, fromModel, "llm.example", 80, false, false, refuse(reasonNotModel)},
		{"model helper, an allowed host", &rules, fromModel, "ok.example.org", 443, false, true, refuse(reasonNotModel)},
		{"model helper, denied", &rules, fromModel, "off.example", 443, false, false, refuse(reasonDenyRule)},
		{"model helper, other call", &rules, fromModel, "llm.example", 443, true, false, ask},
		{"model helper, other call after a yes", &rules, fromModel, "llm.example", 443, true, true, Decision{Verdict: verdictAllow, Private: true}},
		{"model helper, other call without questions", &silent, fromModel, "llm.example", 443, true, false, refuse(reasonNotInference)},
	} {
		if got := c.rules.Decide(c.source, c.host, c.port, c.ask, c.answered); got != c.want {
			t.Errorf("%s: %+v, want %+v", c.name, got, c.want)
		}
	}
}

func TestOnlyAddsKeepsConnectionsOnlyForMorePermissions(t *testing.T) {
	private := Rule{Host: "pkg.example.org", Private: true}
	base := Rules{Allow: []Rule{{Host: "a.example"}, private}, Deny: []Rule{{Host: "d.example"}}, Models: []Endpoint{{"llm.example", 443}}, AskSeconds: 5}
	change := func(edit func(*Rules)) *Rules {
		next := base
		next.Allow = append([]Rule(nil), base.Allow...)
		edit(&next)
		return &next
	}
	for name, next := range map[string]*Rules{
		"the same":      change(func(r *Rules) { r.Revision = 9 }),
		"one more":      change(func(r *Rules) { r.Allow = append(r.Allow, Rule{Host: "b.example"}) }),
		"direct access": change(func(r *Rules) { r.Direct = true }),
	} {
		if !onlyAdds(&base, next) {
			t.Errorf("%s cut the open connections", name)
		}
	}
	for name, next := range map[string]*Rules{
		"a rule less":            change(func(r *Rules) { r.Allow = r.Allow[1:] }),
		"a shadowed local rule":  change(func(r *Rules) { r.Allow = append([]Rule{{Host: "*.example.org"}}, r.Allow...) }),
		"a new deny rule":        change(func(r *Rules) { r.Deny = append([]Rule{{Host: "x.example"}}, r.Deny...) }),
		"another model endpoint": change(func(r *Rules) { r.Models = []Endpoint{{"new.example", 443}} }),
		"an upstream proxy":      change(func(r *Rules) { r.Upstream = &Upstream{Endpoint: Endpoint{"p.example", 1}} }),
		"a limit":                change(func(r *Rules) { r.UploadLimit = 5 }),
	} {
		if onlyAdds(&base, next) {
			t.Errorf("%s kept the open connections", name)
		}
	}
	on := base
	on.Direct = true
	if onlyAdds(&on, &base) {
		t.Error("turning direct model access off kept the open connections")
	}
}

func TestRestrictedAddresses(t *testing.T) {
	for _, value := range []string{
		"127.0.0.1", "10.1.2.3", "172.18.0.1", "192.168.1.1", "169.254.169.254", "100.100.1.1", "0.0.0.0",
		"::1", "::", "fd00::1", "fe80::1", "::ffff:10.0.0.1",
		// IPv4 addresses inside IPv6 ones: NAT64, IPv4-compatible and 6to4.
		"64:ff9b::7f00:1", "64:ff9b::a9fe:a9fe", "::10.0.0.1", "2002:7f00:1::", "2002:c0a8:101::1",
	} {
		if !IsRestricted(netip.MustParseAddr(value)) {
			t.Errorf("%s is not restricted", value)
		}
	}
	for _, value := range []string{"93.184.216.34", "1.1.1.1", "2606:4700::1111", "64:ff9b::101:101", "2002:101:101::1"} {
		if IsRestricted(netip.MustParseAddr(value)) {
			t.Errorf("%s is restricted", value)
		}
	}
}
