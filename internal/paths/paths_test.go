package paths

import (
	"path/filepath"
	"testing"
)

func TestResolveXDG(t *testing.T) {
	root := t.TempDir()
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(root, "config"))
	t.Setenv("XDG_STATE_HOME", filepath.Join(root, "state"))
	t.Setenv("XDG_CACHE_HOME", filepath.Join(root, "cache"))
	got, err := Resolve()
	if err != nil {
		t.Fatal(err)
	}
	want := Roots{
		Config: filepath.Join(root, "config", "ramblings"),
		State:  filepath.Join(root, "state", "ramblings"),
		Cache:  filepath.Join(root, "cache", "ramblings"),
	}
	if got != want {
		t.Fatalf("roots = %+v, want %+v", got, want)
	}
}
