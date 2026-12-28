package main

import (
	"errors"
	"fmt"
	"net"
	"regexp"
	"slices"
	"strings"
)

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

// Rules is everything MDE tells the gate. They only arrive over the control socket.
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

var hostLabel = regexp.MustCompile(`^[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?$`)

// NormalizeHost lowercases a host and strips one trailing dot; it returns "" for something that is not a host.
func NormalizeHost(host string) string {
	host = strings.TrimSuffix(strings.ToLower(strings.TrimSpace(host)), ".")
	if host == "" || len(host) > 253 {
		return ""
	}
	if ip := net.ParseIP(strings.Trim(host, "[]")); ip != nil {
		return ip.String()
	}
	for _, label := range strings.Split(host, ".") {
		if !hostLabel.MatchString(label) {
			return ""
		}
	}
	return host
}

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
