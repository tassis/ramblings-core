package assets

import (
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"gopkg.in/yaml.v3"
)

//go:embed defaults
var defaults embed.FS

var identifier = regexp.MustCompile(`^[a-z0-9]+(?:-[a-z0-9]+)*$`)

type Asset struct {
	ID          string `json:"id"`
	Kind        string `json:"kind"`
	Description string `json:"description,omitempty"`
	Source      string `json:"source"`
	Content     string `json:"content,omitempty"`
	Entry       string `json:"entry"`
	files       map[string][]byte
	modes       map[string]fs.FileMode
}

type Resolver struct {
	Config, Cache, Project string
	TrustProject           bool
}

type layer struct {
	name string
	fs   fs.FS
}

func (r Resolver) List(kind string) ([]Asset, error) {
	if kind != "role" && kind != "skill" {
		return nil, fmt.Errorf("unknown asset kind %q", kind)
	}
	builtin, err := fs.Sub(defaults, "defaults")
	if err != nil {
		return nil, err
	}
	layers := []layer{{"builtin", builtin}, {"user", os.DirFS(r.Config)}}
	if r.TrustProject {
		if r.Project == "" {
			return nil, errors.New("trusted project requires a project directory")
		}
		layers = append(layers, layer{"project", os.DirFS(filepath.Join(r.Project, ".ramblings"))})
	}
	effective := map[string]Asset{}
	for _, l := range layers {
		entries, err := scan(l, kind)
		if err != nil {
			return nil, fmt.Errorf("%s assets: %w", l.name, err)
		}
		for _, asset := range entries {
			effective[asset.ID] = asset
		}
	}
	result := make([]Asset, 0, len(effective))
	for _, asset := range effective {
		result = append(result, asset)
	}
	sort.Slice(result, func(i, j int) bool { return result[i].ID < result[j].ID })
	return result, nil
}

func (r Resolver) Get(kind, id string) (Asset, error) {
	if !identifier.MatchString(id) {
		return Asset{}, fmt.Errorf("invalid asset ID %q", id)
	}
	assets, err := r.List(kind)
	if err != nil {
		return Asset{}, err
	}
	for _, asset := range assets {
		if asset.ID == id {
			return asset, nil
		}
	}
	return Asset{}, fmt.Errorf("%s %q not found", kind, id)
}

func scan(l layer, kind string) ([]Asset, error) {
	dir := kind + "s"
	entries, err := fs.ReadDir(l.fs, dir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var result []Asset
	seen := map[string]bool{}
	for _, entry := range entries {
		name := entry.Name()
		if strings.HasPrefix(name, ".") {
			continue
		}
		if entry.Type()&fs.ModeSymlink != 0 {
			return nil, fmt.Errorf("symbolic link not supported: %s/%s", dir, name)
		}
		id := name
		if kind == "role" {
			if entry.IsDir() || !strings.HasSuffix(name, ".md") {
				continue
			}
			id = strings.TrimSuffix(name, ".md")
			if !entry.Type().IsRegular() {
				return nil, fmt.Errorf("non-regular role: %s", name)
			}
		} else if !entry.IsDir() {
			continue
		}
		if !identifier.MatchString(id) || seen[id] {
			return nil, fmt.Errorf("invalid or duplicate asset ID %q", id)
		}
		seen[id] = true
		a := Asset{ID: id, Kind: kind, Source: l.name, files: map[string][]byte{}, modes: map[string]fs.FileMode{}}
		if kind == "role" {
			a.Entry = name
			data, err := fs.ReadFile(l.fs, path.Join(dir, name))
			if err != nil {
				return nil, err
			}
			a.files[name], a.Content = data, string(data)
			a.modes[name] = 0600
			a.Description, err = assetDescription(kind, id, a.Content)
			if err != nil {
				return nil, err
			}
		} else {
			a.Entry = "SKILL.md"
			root := path.Join(dir, name)
			err = fs.WalkDir(l.fs, root, func(p string, d fs.DirEntry, err error) error {
				if err != nil {
					return err
				}
				if d.IsDir() {
					return nil
				}
				if !d.Type().IsRegular() {
					return fmt.Errorf("non-regular bundle entry: %s", p)
				}
				data, err := fs.ReadFile(l.fs, p)
				if err == nil {
					info, infoErr := d.Info()
					if infoErr != nil {
						return infoErr
					}
					key := strings.TrimPrefix(p, root+"/")
					a.files[key] = data
					a.modes[key] = 0600 | (info.Mode().Perm() & 0100)
				}
				return err
			})
			if err != nil {
				return nil, err
			}
			data, ok := a.files[a.Entry]
			if !ok {
				return nil, fmt.Errorf("skill %q has no SKILL.md", id)
			}
			a.Content = string(data)
			a.Description, err = assetDescription(kind, id, a.Content)
			if err != nil {
				return nil, err
			}
		}
		result = append(result, a)
	}
	return result, nil
}

func assetDescription(kind, id, content string) (string, error) {
	lines := strings.Split(strings.ReplaceAll(content, "\r\n", "\n"), "\n")
	if len(lines) == 0 || lines[0] != "---" {
		// Existing custom roles can still be plain Markdown.
		if kind == "role" {
			return "", nil
		}
		return "", fmt.Errorf("%s %q requires YAML frontmatter", kind, id)
	}
	for i := 1; i < len(lines); i++ {
		if lines[i] != "---" {
			continue
		}
		var meta struct {
			Name        string `yaml:"name"`
			Description string `yaml:"description"`
		}
		if err := yaml.Unmarshal([]byte(strings.Join(lines[1:i], "\n")), &meta); err != nil {
			return "", fmt.Errorf("%s %q: %w", kind, id, err)
		}
		if meta.Name != id || strings.TrimSpace(meta.Description) == "" {
			return "", fmt.Errorf("%s %q requires matching name and nonempty description", kind, id)
		}
		return meta.Description, nil
	}
	return "", fmt.Errorf("%s %q has unterminated frontmatter", kind, id)
}

// Materialize returns a content-addressed, complete bundle directory.
// Publish via rename so readers never observe a partially written bundle.
func (r Resolver) Materialize(a Asset) (string, error) {
	keys := make([]string, 0, len(a.files))
	for key := range a.files {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	hash := sha256.New()
	for _, key := range keys {
		fmt.Fprintf(hash, "%d:%s:%d:%o:", len(key), key, len(a.files[key]), a.modes[key])
		hash.Write(a.files[key])
	}
	parent := filepath.Join(r.Cache, "assets", a.Kind, hex.EncodeToString(hash.Sum(nil)))
	target := filepath.Join(parent, a.ID)
	if err := os.MkdirAll(parent, 0700); err != nil {
		return "", err
	}
	if info, err := os.Stat(target); err == nil && info.IsDir() {
		return target, nil
	}
	tmp, err := os.MkdirTemp(parent, ".bundle-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(tmp)
	for _, key := range keys {
		if !filepath.IsLocal(filepath.FromSlash(key)) {
			return "", fmt.Errorf("unsafe bundle path %q", key)
		}
		dest := filepath.Join(tmp, filepath.FromSlash(key))
		if err := os.MkdirAll(filepath.Dir(dest), 0700); err != nil {
			return "", err
		}
		if err := os.WriteFile(dest, a.files[key], a.modes[key]); err != nil {
			return "", err
		}
	}
	if err := os.Rename(tmp, target); err != nil {
		if info, statErr := os.Stat(target); statErr != nil || !info.IsDir() {
			return "", err
		}
	}
	return target, nil
}
