package assets

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func put(t *testing.T, root, name, content string) {
	t.Helper()
	p := filepath.Join(root, name)
	if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(content), 0600); err != nil {
		t.Fatal(err)
	}
}

func TestPrecedenceAndTrust(t *testing.T) {
	r := Resolver{Config: t.TempDir(), Cache: t.TempDir(), Project: t.TempDir()}
	put(t, r.Config, "roles/conductor.md", "user")
	put(t, r.Project, ".ramblings/roles/conductor.md", "project")
	for _, tc := range []struct {
		trust bool
		want  string
	}{{false, "user"}, {true, "project"}} {
		r.TrustProject = tc.trust
		a, err := r.Get("role", "conductor")
		if err != nil || a.Content != tc.want || a.Source != tc.want {
			t.Fatalf("asset = %+v, err = %v", a, err)
		}
	}
	a, err := r.Get("role", "orchestrator")
	if err != nil || a.Source != "builtin" {
		t.Fatalf("builtin = %+v, err = %v", a, err)
	}
}

func TestBundleMaterialization(t *testing.T) {
	r := Resolver{Config: t.TempDir(), Cache: t.TempDir()}
	put(t, r.Config, "skills/fixture/SKILL.md", "---\nname: fixture\ndescription: >-\n  A test\n  description\n---\nbody")
	put(t, r.Config, "skills/fixture/references/guide.md", "first")
	a, err := r.Get("skill", "fixture")
	if err != nil || a.Description != "A test description" {
		t.Fatalf("asset = %+v, err = %v", a, err)
	}
	dir, err := r.Materialize(a)
	if err != nil {
		t.Fatal(err)
	}
	if again, err := r.Materialize(a); err != nil || again != dir {
		t.Fatalf("materialize again: %q %v", again, err)
	}
	body, err := os.ReadFile(filepath.Join(dir, "references", "guide.md"))
	if err != nil || string(body) != "first" {
		t.Fatalf("reference = %q, err = %v", body, err)
	}
	put(t, r.Config, "skills/fixture/references/guide.md", "second")
	a, err = r.Get("skill", "fixture")
	if err != nil {
		t.Fatal(err)
	}
	newDir, err := r.Materialize(a)
	if err != nil || newDir == dir {
		t.Fatalf("updated bundle = %q, err = %v", newDir, err)
	}
}

func TestInvalidAssets(t *testing.T) {
	r := Resolver{Config: t.TempDir(), Cache: t.TempDir()}
	if _, err := r.Get("role", "../outside"); err == nil {
		t.Fatal("accepted invalid ID")
	}
	if _, err := r.Get("role", "nonexistent"); err == nil {
		t.Fatal("accepted missing role")
	}
	put(t, r.Config, "skills/bad/SKILL.md", "---\nname: other\ndescription: test\n---\nbody")
	if _, err := r.List("skill"); err == nil || !strings.Contains(err.Error(), "matching name") {
		t.Fatalf("expected name mismatch, got %v", err)
	}
}

func TestRoleMetadata(t *testing.T) {
	r := Resolver{Config: t.TempDir(), Cache: t.TempDir()}
	roles, err := r.List("role")
	if err != nil {
		t.Fatal(err)
	}
	if len(roles) != 7 {
		t.Fatalf("got %d built-in roles", len(roles))
	}
	for _, role := range roles {
		if role.Description == "" || !strings.HasPrefix(role.Content, "---\nname: "+role.ID+"\n") {
			t.Errorf("missing role metadata: %s", role.ID)
		}
	}
	put(t, r.Config, "roles/conductor.md", "---\nname: conductor\ndescription: Custom discussion role\n---\n# Custom")
	role, err := r.Get("role", "conductor")
	if err != nil || role.Description != "Custom discussion role" || role.Source != "user" {
		t.Fatalf("role = %+v, err = %v", role, err)
	}
	put(t, r.Config, "roles/conductor.md", "---\nname: wrong\ndescription: Custom discussion role\n---\n# Custom")
	if _, err := r.Get("role", "conductor"); err == nil || !strings.Contains(err.Error(), "matching name") {
		t.Fatalf("expected role name mismatch, got %v", err)
	}
}
