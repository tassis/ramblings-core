package project

import (
	"crypto/sha256"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

type Project struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Root     string `json:"root"`
	Identity string `json:"identity"`
	Git      bool   `json:"git"`
}

func canonical(dir string) (string, error) {
	absolute, err := filepath.Abs(dir)
	if err != nil {
		return "", err
	}
	resolved, err := filepath.EvalSymlinks(absolute)
	if err != nil {
		return "", err
	}
	info, err := os.Stat(resolved)
	if err != nil {
		return "", err
	}
	if !info.IsDir() {
		return "", fmt.Errorf("not a directory: %s", resolved)
	}
	return resolved, nil
}

func git(dir string, args ...string) (string, error) {
	cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
	// Resolve the supplied directory rather than a caller's overridden checkout.
	for _, env := range os.Environ() {
		if strings.HasPrefix(env, "GIT_DIR=") || strings.HasPrefix(env, "GIT_WORK_TREE=") || strings.HasPrefix(env, "GIT_COMMON_DIR=") {
			continue
		}
		cmd.Env = append(cmd.Env, env)
	}
	out, err := cmd.Output()
	return strings.TrimRight(string(out), "\r\n"), err
}

// Resolve identifies linked worktrees by their shared Git directory.
// For non-Git projects the supplied directory is the project root.
func Resolve(dir string) (Project, error) {
	root, err := canonical(dir)
	if err != nil {
		return Project{}, err
	}
	p := Project{Root: root, Name: filepath.Base(root), Identity: root}
	top, err := git(root, "rev-parse", "--show-toplevel")
	if err == nil {
		common, err := git(root, "rev-parse", "--path-format=absolute", "--git-common-dir")
		if err != nil {
			return Project{}, fmt.Errorf("resolve Git common directory: %w", err)
		}
		p.Root, err = canonical(top)
		if err != nil {
			return Project{}, err
		}
		p.Identity, err = canonical(common)
		if err != nil {
			return Project{}, err
		}
		p.Git = true
		p.Name = filepath.Base(p.Root)
	} else {
		// Do not silently assign a different identity to a broken Git checkout.
		for current := root; ; current = filepath.Dir(current) {
			if _, statErr := os.Lstat(filepath.Join(current, ".git")); !os.IsNotExist(statErr) {
				return Project{}, fmt.Errorf("resolve Git project at %s: %w", current, err)
			}
			if filepath.Dir(current) == current {
				break
			}
		}
	}
	kind := "directory"
	if p.Git {
		kind = "git"
	}
	p.ID = fmt.Sprintf("%x", sha256.Sum256([]byte(kind+"\x00"+p.Identity)))
	return p, nil
}
