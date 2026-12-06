package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestAssetCLI(t *testing.T) {
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	t.Setenv("XDG_CACHE_HOME", t.TempDir())
	var stdout, stderr bytes.Buffer
	if code := run([]string{"skill", "path", "brainstorming", "--json"}, &stdout, &stderr); code != 0 {
		t.Fatalf("exit %d: %s", code, stderr.String())
	}
	var result struct {
		Path  string `json:"path"`
		Entry string `json:"entry"`
	}
	if err := json.Unmarshal(stdout.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if result.Entry != filepath.Join(result.Path, "SKILL.md") {
		t.Fatalf("unexpected result: %+v", result)
	}
	if _, err := os.ReadFile(result.Entry); err != nil {
		t.Fatal(err)
	}
	stdout.Reset()
	stderr.Reset()
	if code := run([]string{"role", "show", "missing"}, &stdout, &stderr); code == 0 || stdout.Len() != 0 || stderr.Len() == 0 {
		t.Fatalf("missing role exit=%d stdout=%q stderr=%q", code, stdout.String(), stderr.String())
	}
}
