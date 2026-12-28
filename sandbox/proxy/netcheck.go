package main

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"time"
)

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

// Resolver looks up a host's addresses; tests replace it.
type Resolver func(ctx context.Context, host string) ([]netip.Addr, error)

func systemResolver(ctx context.Context, host string) ([]netip.Addr, error) {
	return net.DefaultResolver.LookupNetIP(ctx, "ip", host)
}

// Dialer connects to a checked address; tests replace it.
type Dialer func(ctx context.Context, network, address string) (net.Conn, error)

// lookup finds the addresses of a host the rules permit, and refuses all of them when one is local and local
// addresses were not permitted, so a mixed answer cannot be used for rebinding.
func lookup(ctx context.Context, resolve Resolver, host string, allowPrivate bool) ([]netip.Addr, *Refused) {
	var addresses []netip.Addr
	if literal, err := netip.ParseAddr(host); err == nil {
		addresses = []netip.Addr{literal}
	} else {
		lookupCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		found, err := resolve(lookupCtx, host)
		if err != nil || len(found) == 0 {
			return nil, &Refused{Reason: reasonLookup}
		}
		addresses = found
	}
	if !allowPrivate {
		for _, address := range addresses {
			if IsRestricted(address) {
				return nil, &Refused{Reason: reasonLocalAddress}
			}
		}
	}
	return addresses, nil
}

// connectTo connects to the first of the checked addresses that answers, so no second lookup can swap one.
func connectTo(ctx context.Context, dial Dialer, addresses []netip.Addr, port uint16) (net.Conn, error) {
	err := errors.New("no address")
	for _, address := range addresses {
		var conn net.Conn
		if conn, err = dial(ctx, "tcp", netip.AddrPortFrom(address.Unmap(), port).String()); err == nil {
			return conn, nil
		}
	}
	return nil, err
}
