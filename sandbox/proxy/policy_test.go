package main

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"testing"
)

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

func TestLookupRefusesMixedAnswers(t *testing.T) {
	answer := func(values ...string) Resolver {
		return func(context.Context, string) ([]netip.Addr, error) {
			var out []netip.Addr
			for _, value := range values {
				out = append(out, netip.MustParseAddr(value))
			}
			return out, nil
		}
	}
	if _, refused := lookup(context.Background(), answer("93.184.216.34", "127.0.0.1"), "rebind.example", false); refused == nil || refused.Reason != reasonLocalAddress {
		t.Fatalf("refused = %v", refused)
	}
	if _, refused := lookup(context.Background(), answer(), "nowhere.example", true); refused == nil || refused.Reason != reasonLookup {
		t.Fatalf("refused = %v", refused)
	}
	found, refused := lookup(context.Background(), answer("93.184.216.34", "127.0.0.1"), "local.example", true)
	if refused != nil || len(found) != 2 {
		t.Fatalf("found %v, refused %v", found, refused)
	}
	var tried []string
	_, err := connectTo(context.Background(), func(_ context.Context, _, address string) (net.Conn, error) {
		tried = append(tried, address)
		return nil, errors.New("no")
	}, found, 443)
	if err == nil || len(tried) != 2 || tried[0] != "93.184.216.34:443" || tried[1] != "127.0.0.1:443" {
		t.Fatalf("tried %v", tried)
	}
}
