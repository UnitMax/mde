package main

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"strconv"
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
	return false
}

// ErrRestricted is returned when a name resolves to an address the rule may not reach.
var ErrRestricted = errors.New("the destination resolves to a local or private address")

// Resolver looks up a host's addresses; tests replace it.
type Resolver func(ctx context.Context, host string) ([]netip.Addr, error)

func systemResolver(ctx context.Context, host string) ([]netip.Addr, error) {
	return net.DefaultResolver.LookupNetIP(ctx, "ip", host)
}

// Dialer connects to a checked address; tests replace it.
type Dialer func(ctx context.Context, network, address string) (net.Conn, error)

// safeDial resolves host itself, refuses restricted addresses unless allowPrivate is set,
// and connects to exactly an address it checked, so a second lookup cannot swap it.
func safeDial(ctx context.Context, resolve Resolver, dial Dialer, host string, port int, allowPrivate bool) (net.Conn, error) {
	var addresses []netip.Addr
	if literal, err := netip.ParseAddr(host); err == nil {
		addresses = []netip.Addr{literal}
	} else {
		lookupCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		found, err := resolve(lookupCtx, host)
		if err != nil {
			return nil, err
		}
		addresses = found
	}
	if len(addresses) == 0 {
		return nil, errors.New("the destination has no address")
	}
	if !allowPrivate {
		for _, address := range addresses {
			// One restricted answer refuses the name, so a mixed answer cannot be used for rebinding.
			if IsRestricted(address) {
				return nil, ErrRestricted
			}
		}
	}
	var last error
	for _, address := range addresses {
		conn, err := dial(ctx, "tcp", net.JoinHostPort(address.Unmap().String(), strconv.Itoa(port)))
		if err == nil {
			return conn, nil
		}
		last = err
	}
	return nil, last
}
