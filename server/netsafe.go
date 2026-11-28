package main

// Outgoing connections chosen by other people (web push endpoints given by clients, servers named
// by DNS records of remote domains) must not reach this machine or its local network (SSRF).
// The check runs on the address actually dialled, so DNS rebinding cannot get around it.

import (
	"context"
	"errors"
	"net"
	"net/http"
	"sync"
	"syscall"
	"time"
)

var cgnat = &net.IPNet{IP: net.IPv4(100, 64, 0, 0), Mask: net.CIDRMask(10, 32)}

// publicIP: an address of the Internet (not loopback, private, link-local, CGNAT, multicast…).
func publicIP(ip net.IP) bool {
	if ip == nil {
		return false
	}
	if v4 := ip.To4(); v4 != nil {
		ip = v4
		if v4[0] == 0 || cgnat.Contains(v4) || v4.Equal(net.IPv4bcast) {
			return false
		}
	}
	return !(ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() ||
		ip.IsInterfaceLocalMulticast() || ip.IsMulticast() || ip.IsUnspecified())
}

var errInternalAddress = errors.New("adresse interne refusée")

// publicOnlyControl refuses, at connection time, any address that is not public.
func publicOnlyControl(network, address string, _ syscall.RawConn) error {
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		return err
	}
	if !publicIP(net.ParseIP(host)) {
		return errInternalAddress
	}
	return nil
}

func publicDialer(timeout time.Duration) *net.Dialer {
	return &net.Dialer{Timeout: timeout, Control: publicOnlyControl}
}

// publicHTTPClient: an HTTP client that only reaches public addresses and follows no redirect.
func publicHTTPClient(timeout time.Duration) *http.Client {
	d := publicDialer(10 * time.Second)
	tr := &http.Transport{
		Proxy:               nil,
		DialContext:         func(ctx context.Context, n, a string) (net.Conn, error) { return d.DialContext(ctx, n, a) },
		TLSHandshakeTimeout: 10 * time.Second,
		MaxIdleConns:        50,
		IdleConnTimeout:     90 * time.Second,
	}
	return &http.Client{Timeout: timeout, Transport: tr,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
}

// ---------- simultaneous connections per address ----------

// maxConnsPerIP: open XMPP connections (web and apps) allowed from one address. Generous for
// families or offices behind one address, low enough that one machine cannot exhaust the server.
const maxConnsPerIP = 50

var ipConns = struct {
	sync.Mutex
	m map[string]int
}{m: map[string]int{}}

// connAcquire counts a new connection from ip; false when the address already has too many.
// Loopback is not limited (local tests, reverse proxy that does not pass the client address).
func connAcquire(ip string) bool {
	if a := net.ParseIP(ip); a != nil && a.IsLoopback() {
		return true
	}
	ipConns.Lock()
	defer ipConns.Unlock()
	if ipConns.m[ip] >= maxConnsPerIP {
		return false
	}
	ipConns.m[ip]++
	return true
}

func connRelease(ip string) {
	if a := net.ParseIP(ip); a != nil && a.IsLoopback() {
		return
	}
	ipConns.Lock()
	defer ipConns.Unlock()
	if ipConns.m[ip]--; ipConns.m[ip] <= 0 {
		delete(ipConns.m, ip)
	}
}
