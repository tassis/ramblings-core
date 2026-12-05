package project

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestLinkedWorktrees(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git unavailable")
	}
	base := t.TempDir()
	repo := filepath.Join(base, "repo")
	linked := filepath.Join(base, "linked")
	clone := filepath.Join(base, "clone")
	run := func(args ...string) {
		t.Helper()
		if out, err := exec.Command("git", args...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v: %s", args, err, out)
		}
	}
	run("init", repo)
	run("-C", repo, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "initial")
	run("-C", repo, "worktree", "add", "-b", "linked", linked)
	run("clone", repo, clone)
	a, err := Resolve(repo)
	if err != nil {
		t.Fatal(err)
	}
	b, err := Resolve(linked)
	if err != nil || a.ID != b.ID || a.Root == b.Root {
		t.Fatalf("linked project = %+v, err = %v; original = %+v", b, err, a)
	}
	c, err := Resolve(clone)
	if err != nil || c.ID == a.ID {
		t.Fatalf("clone project = %+v, err = %v", c, err)
	}
	sub := filepath.Join(repo, "sub")
	if err := os.Mkdir(sub, 0700); err != nil {
		t.Fatal(err)
	}
	d, err := Resolve(sub)
	if err != nil || d.ID != a.ID || d.Root != a.Root {
		t.Fatalf("subdirectory project = %+v, err = %v", d, err)
	}
}

func TestDirectory(t *testing.T) {
	dir := t.TempDir()
	a, err := Resolve(dir)
	if err != nil || a.Git || a.ID == "" {
		t.Fatalf("project = %+v, err = %v", a, err)
	}
	alias := filepath.Join(t.TempDir(), "alias")
	if err := os.Symlink(dir, alias); err != nil {
		t.Skipf("symlink unavailable: %v", err)
	}
	b, err := Resolve(alias)
	if err != nil || a.ID != b.ID {
		t.Fatalf("alias = %+v, err = %v", b, err)
	}
}
