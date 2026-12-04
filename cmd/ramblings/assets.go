package main

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/tassis/ramblings-core/internal/assets"
	"github.com/tassis/ramblings-core/internal/paths"
)

func runAssets(args []string, out io.Writer) error {
	roots, err := paths.Resolve()
	if err != nil {
		return err
	}
	r := assets.Resolver{Config: roots.Config, Cache: roots.Cache}
	var pos []string
	asJSON := false
	for i := 1; i < len(args); i++ {
		switch args[i] {
		case "--json":
			asJSON = true
		case "--trust-project":
			r.TrustProject = true
		case "--project":
			i++
			if i == len(args) {
				return fmt.Errorf("--project requires a directory")
			}
			r.Project, err = filepath.Abs(args[i])
			if err != nil {
				return err
			}
		default:
			if strings.HasPrefix(args[i], "-") {
				return fmt.Errorf("unknown option %q", args[i])
			}
			pos = append(pos, args[i])
		}
	}
	if r.TrustProject {
		if r.Project == "" {
			r.Project, err = os.Getwd()
			if err != nil {
				return err
			}
		}
		info, err := os.Stat(r.Project)
		if err != nil || !info.IsDir() {
			return fmt.Errorf("invalid project directory %q", r.Project)
		}
	}
	encode := func(value any) error { return json.NewEncoder(out).Encode(value) }
	if args[0] == "paths" {
		if len(pos) != 0 {
			return fmt.Errorf("usage: ramblings paths [--json]")
		}
		if asJSON {
			return encode(roots)
		}
		_, err := fmt.Fprintf(out, "config: %s\nstate: %s\ncache: %s\n", roots.Config, roots.State, roots.Cache)
		return err
	}
	kind := args[0]
	if len(pos) == 1 && pos[0] == "list" {
		list, err := r.List(kind)
		if err != nil {
			return err
		}
		for i := range list {
			list[i].Content = ""
		}
		if asJSON {
			return encode(list)
		}
		for _, a := range list {
			if _, err := fmt.Fprintf(out, "%s\t%s\t%s\n", a.ID, a.Source, a.Description); err != nil {
				return err
			}
		}
		return nil
	}
	if len(pos) != 2 || (pos[0] != "show" && pos[0] != "path") {
		return fmt.Errorf("usage: ramblings %s list|show <id>|path <id> [--json] [--project <dir> --trust-project]", kind)
	}
	a, err := r.Get(kind, pos[1])
	if err != nil {
		return err
	}
	if pos[0] == "show" {
		if asJSON {
			return encode(a)
		}
		_, err := fmt.Fprint(out, a.Content)
		return err
	}
	dir, err := r.Materialize(a)
	if err != nil {
		return err
	}
	if asJSON {
		return encode(struct {
			ID    string `json:"id"`
			Path  string `json:"path"`
			Entry string `json:"entry"`
		}{a.ID, dir, filepath.Join(dir, a.Entry)})
	}
	_, err = fmt.Fprintln(out, dir)
	return err
}
