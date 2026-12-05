package store

import (
	"fmt"
	"os"
	"path/filepath"
)

func artifactName(kind string) (string, error) {
	if kind != "brief" && kind != "plan" {
		return "", fmt.Errorf("unknown artifact %q", kind)
	}
	return kind + ".md", nil
}

func (s Store) ReadArtifact(project, id, kind string) (string, error) {
	name, err := artifactName(kind)
	if err != nil {
		return "", err
	}
	if _, err := s.Get(project, id); err != nil {
		return "", err
	}
	dir, err := s.directory(project, id)
	if err != nil {
		return "", err
	}
	b, err := os.ReadFile(filepath.Join(dir, name))
	return string(b), err
}

func (s Store) WriteArtifact(project, id, kind, content string) (string, error) {
	name, err := artifactName(kind)
	if err != nil {
		return "", err
	}
	dir, err := s.directory(project, id)
	if err != nil {
		return "", err
	}
	lock := filepath.Join(dir, ".write.lock")
	if err := os.Mkdir(lock, 0700); err != nil {
		if os.IsExist(err) {
			return "", ErrLocked
		}
		return "", err
	}
	defer os.Remove(lock)
	i, err := s.Get(project, id)
	if err != nil {
		return "", err
	}
	if i.Status == "completed" || i.Status == "archived" {
		return "", fmt.Errorf("closed work is read-only")
	}
	f, err := os.CreateTemp(dir, ".artifact-")
	if err != nil {
		return "", err
	}
	defer os.Remove(f.Name())
	defer f.Close()
	if _, err := f.WriteString(content); err != nil {
		return "", err
	}
	if err := f.Sync(); err != nil {
		return "", err
	}
	if err := f.Close(); err != nil {
		return "", err
	}
	if err := os.Rename(f.Name(), filepath.Join(dir, name)); err != nil {
		return "", err
	}
	return content, nil
}

// Export returns a self-contained copy without changing canonical state.
func (s Store) Export(project, id string) (map[string]any, error) {
	dir, err := s.directory(project, id)
	if err != nil {
		return nil, err
	}
	lock := filepath.Join(dir, ".write.lock")
	if err := os.Mkdir(lock, 0700); err != nil {
		if os.IsExist(err) {
			return nil, ErrLocked
		}
		return nil, err
	}
	defer os.Remove(lock)
	i, err := s.Get(project, id)
	if err != nil {
		return nil, err
	}
	result := map[string]any{"work": i}
	for _, kind := range []string{"brief", "plan"} {
		content, err := s.ReadArtifact(project, id, kind)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return nil, err
		}
		result[kind] = content
	}
	return result, nil
}
