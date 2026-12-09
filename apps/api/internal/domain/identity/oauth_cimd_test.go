package identity

import (
	"net/netip"
	"testing"
)

func TestIsPublic(t *testing.T) {
	for addr, want := range map[string]bool{
		"160.79.104.10": true, "2607:6bc0::10": true,
		"127.0.0.1": false, "10.1.2.3": false, "172.16.0.1": false, "192.168.1.1": false,
		"169.254.169.254": false, "100.64.0.1": false, "0.0.0.0": false, "::1": false,
		"fe80::1": false, "fd00::1": false, "::ffff:127.0.0.1": false, "224.0.0.1": false,
	} {
		if got := isPublic(netip.MustParseAddr(addr)); got != want {
			t.Errorf("isPublic(%s) = %v", addr, got)
		}
	}
}

func TestCheckDocumentURL(t *testing.T) {
	for raw, ok := range map[string]bool{
		"https://claude.ai/oauth/claude-code-client-metadata": true,
		"https://claude.ai":             false,
		"https://claude.ai/":            false,
		"http://claude.ai/client.json":  false,
		"https://u:p@claude.ai/c.json":  false,
		"https://claude.ai/c.json#x":    false,
		"https://claude.ai/a/../c.json": false,
		"https://claude.ai/./c.json":    false,
	} {
		if got := checkDocumentURL(raw) == ""; got != ok {
			t.Errorf("checkDocumentURL(%s): ok = %v", raw, got)
		}
	}
}
