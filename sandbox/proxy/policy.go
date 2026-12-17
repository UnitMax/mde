package main

import (
	"errors"
	"fmt"
	"net"
	"net/url"
	"regexp"
	"strings"
)

// Rule allows (or, in Deny, refuses without asking) connections to one host pattern and port.
type Rule struct {
	// Host is an exact name, an IP address, or "*.suffix" for every name below suffix.
	Host string `json:"host"`
	// Port is the destination port; 0 means any port.
	Port int `json:"port"`
	// Private lets this rule reach loopback, private, link-local and similar addresses.
	Private bool `json:"private,omitempty"`
}

// Provider is an inference endpoint the broker forwards to, adding the key itself.
type Provider struct {
	ID      string            `json:"id"`
	BaseURL string            `json:"baseURL"`
	APIKey  string            `json:"apiKey,omitempty"`
	Headers map[string]string `json:"headers,omitempty"`
}

// Upstream is an optional HTTP proxy that outbound connections go through.
type Upstream struct {
	URL      string `json:"url"`
	Username string `json:"username,omitempty"`
	Password string `json:"password,omitempty"`
	// Bypass lists host patterns reached directly instead of through the upstream proxy.
	Bypass []string `json:"bypass,omitempty"`
}

// Policy is everything MDE tells the proxy. It only arrives through the control API.
type Policy struct {
	// Requests that began before a revocation cannot open sockets under a later policy.
	epoch     uint64
	Allow     []Rule     `json:"allow"`
	Deny      []Rule     `json:"deny"`
	Providers []Provider `json:"providers"`
	Upstream  *Upstream  `json:"upstream,omitempty"`
	// CA is extra PEM certificates trusted for the broker's and the upstream proxy's TLS.
	CA string `json:"ca,omitempty"`
	// AskSeconds is how long an unknown destination waits for a decision; 0 refuses at once.
	AskSeconds int `json:"askSeconds"`
	// UploadLimit is the most bytes the sandbox may send out in total; 0 means no limit.
	UploadLimit int64 `json:"uploadLimit,omitempty"`
	// DirectModelAccess lets ordinary rules decide connections to provider hosts. Without it they are reached
	// only through the broker, which always sends the person's key: a direct connection could carry another key
	// and send the code to a different account. Such a connection is still asked about, as a model-host question.
	DirectModelAccess bool `json:"directModelAccess,omitempty"`
}

var hostLabel = regexp.MustCompile(`^[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?$`)
var providerID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)

const maxRules = 500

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

func validRule(rule Rule) error {
	if rule.Port < 0 || rule.Port > 65535 {
		return fmt.Errorf("invalid port %d", rule.Port)
	}
	pattern := rule.Host
	if strings.HasPrefix(pattern, "*.") {
		pattern = pattern[2:]
		if net.ParseIP(pattern) != nil || !strings.Contains(pattern, ".") {
			return fmt.Errorf("wildcard %q needs a domain with a dot", rule.Host)
		}
	}
	if pattern == "" || NormalizeHost(pattern) != pattern {
		return fmt.Errorf("invalid host %q", rule.Host)
	}
	return nil
}

// Validate checks the shape of a policy before it replaces the current one.
func (p *Policy) Validate() error {
	if len(p.Allow) > maxRules || len(p.Deny) > maxRules {
		return errors.New("too many rules")
	}
	for _, rule := range append(append([]Rule{}, p.Allow...), p.Deny...) {
		if err := validRule(rule); err != nil {
			return err
		}
	}
	seen := map[string]bool{}
	for _, provider := range p.Providers {
		if !providerID.MatchString(provider.ID) || seen[provider.ID] {
			return fmt.Errorf("invalid provider id %q", provider.ID)
		}
		seen[provider.ID] = true
		parsed, err := url.Parse(provider.BaseURL)
		if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
			return fmt.Errorf("invalid base URL for provider %q", provider.ID)
		}
		if NormalizeHost(parsed.Hostname()) == "" {
			return fmt.Errorf("invalid host for provider %q", provider.ID)
		}
		for name := range provider.Headers {
			if !validHeaderName(name) {
				return fmt.Errorf("invalid header %q for provider %q", name, provider.ID)
			}
		}
	}
	if p.Upstream != nil {
		parsed, err := url.Parse(p.Upstream.URL)
		if err != nil || parsed.Scheme != "http" || parsed.Host == "" || parsed.Port() == "" || parsed.User != nil || (parsed.Path != "" && parsed.Path != "/") {
			return errors.New("the upstream proxy must be http://host:port")
		}
		for _, pattern := range p.Upstream.Bypass {
			if err := validRule(Rule{Host: pattern}); err != nil {
				return err
			}
		}
	}
	if p.AskSeconds < 0 || p.AskSeconds > 600 {
		return errors.New("askSeconds must be between 0 and 600")
	}
	if p.UploadLimit < 0 {
		return errors.New("uploadLimit must not be negative")
	}
	return nil
}

var headerName = regexp.MustCompile(`^[A-Za-z0-9-]{1,64}$`)

func validHeaderName(name string) bool {
	if !headerName.MatchString(name) {
		return false
	}
	switch strings.ToLower(name) {
	case "host", "content-length", "transfer-encoding", "connection", "upgrade", "te", "trailer", "proxy-authorization", "proxy-connection", "keep-alive":
		return false
	}
	return true
}

// MatchPattern reports whether host (already normalized) matches a rule's host pattern.
func MatchPattern(pattern, host string) bool {
	pattern = strings.ToLower(pattern)
	if strings.HasPrefix(pattern, "*.") {
		return strings.HasSuffix(host, pattern[1:]) && len(host) > len(pattern)-1
	}
	return pattern == host
}

func ruleMatches(rule Rule, host string, port int) bool {
	return (rule.Port == 0 || rule.Port == port) && MatchPattern(rule.Host, host)
}

// Verdict is what the policy says about a destination before any address is looked up.
type Verdict int

const (
	VerdictAsk Verdict = iota
	VerdictAllow
	VerdictDeny
)

// Decide applies the policy: a deny rule wins, then an allow rule, else the person is asked.
// The returned rule is the matching allow rule.
func (p *Policy) Decide(host string, port int) (Verdict, Rule) {
	for _, rule := range p.Deny {
		if ruleMatches(rule, host, port) {
			return VerdictDeny, rule
		}
	}
	for _, rule := range p.Allow {
		if ruleMatches(rule, host, port) {
			return VerdictAllow, rule
		}
	}
	return VerdictAsk, Rule{}
}

// ViaUpstream reports whether connections to host go through the upstream proxy.
func (p *Policy) ViaUpstream(host string) bool {
	if p.Upstream == nil {
		return false
	}
	for _, pattern := range p.Upstream.Bypass {
		if MatchPattern(pattern, host) {
			return false
		}
	}
	return true
}

// IsProviderHost reports whether host (already normalized) is the host of a broker provider, on any port.
func (p *Policy) IsProviderHost(host string) bool {
	for _, provider := range p.Providers {
		if parsed, err := url.Parse(provider.BaseURL); err == nil && NormalizeHost(parsed.Hostname()) == host {
			return true
		}
	}
	return false
}

// ProviderByID finds a broker provider.
func (p *Policy) ProviderByID(id string) (Provider, bool) {
	for _, provider := range p.Providers {
		if provider.ID == id {
			return provider, true
		}
	}
	return Provider{}, false
}
