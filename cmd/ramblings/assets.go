package main

import (
	"fmt"
	"os"
	"path/filepath"

	"github.com/spf13/cobra"
	"github.com/tassis/ramblings-core/internal/assets"
	"github.com/tassis/ramblings-core/internal/paths"
)

func newPathsCommand() *cobra.Command {
	return &cobra.Command{Use: "paths", Short: "Show configuration and state paths", Args: cobra.NoArgs, RunE: func(cmd *cobra.Command, args []string) error {
		roots, err := paths.Resolve()
		if err != nil {
			return err
		}
		if jsonOutput(cmd) {
			return output(cmd, roots)
		}
		_, err = fmt.Fprintf(cmd.OutOrStdout(), "config: %s\nstate: %s\ncache: %s\n", roots.Config, roots.State, roots.Cache)
		return err
	}}
}

func newAssetCommand(kind string) *cobra.Command {
	group := &cobra.Command{Use: kind, Short: "Manage " + kind + " assets", Args: cobra.NoArgs, RunE: showHelp}
	var projectDir string
	var trust bool
	group.PersistentFlags().StringVar(&projectDir, "project", "", "Project directory")
	group.PersistentFlags().BoolVar(&trust, "trust-project", false, "Include trusted project assets")
	resolve := func() (assets.Resolver, error) {
		roots, err := paths.Resolve()
		if err != nil {
			return assets.Resolver{}, err
		}
		r := assets.Resolver{Config: roots.Config, Cache: roots.Cache, TrustProject: trust}
		if trust {
			dir := projectDir
			if dir == "" {
				dir, err = os.Getwd()
				if err != nil {
					return r, err
				}
			}
			r.Project, err = filepath.Abs(dir)
			if err != nil {
				return r, err
			}
			info, err := os.Stat(r.Project)
			if err != nil || !info.IsDir() {
				return r, fmt.Errorf("invalid project directory %q", r.Project)
			}
		}
		return r, nil
	}
	group.AddCommand(&cobra.Command{Use: "list", Short: "List resolved assets", Args: cobra.NoArgs, RunE: func(cmd *cobra.Command, args []string) error {
		r, err := resolve()
		if err != nil {
			return err
		}
		list, err := r.List(kind)
		if err != nil {
			return err
		}
		for i := range list {
			list[i].Content = ""
		}
		if jsonOutput(cmd) {
			return output(cmd, list)
		}
		for _, a := range list {
			if _, err := fmt.Fprintf(cmd.OutOrStdout(), "%s\t%s\t%s\n", a.ID, a.Source, a.Description); err != nil {
				return err
			}
		}
		return nil
	}}, &cobra.Command{Use: "show <id>", Short: "Read asset content", Args: cobra.ExactArgs(1), RunE: func(cmd *cobra.Command, args []string) error {
		r, err := resolve()
		if err != nil {
			return err
		}
		a, err := r.Get(kind, args[0])
		if err != nil {
			return err
		}
		if jsonOutput(cmd) {
			return output(cmd, a)
		}
		_, err = fmt.Fprint(cmd.OutOrStdout(), a.Content)
		return err
	}}, &cobra.Command{Use: "path <id>", Short: "Materialize a complete asset bundle", Args: cobra.ExactArgs(1), RunE: func(cmd *cobra.Command, args []string) error {
		r, err := resolve()
		if err != nil {
			return err
		}
		a, err := r.Get(kind, args[0])
		if err != nil {
			return err
		}
		dir, err := r.Materialize(a)
		if err != nil {
			return err
		}
		if jsonOutput(cmd) {
			return output(cmd, struct {
				ID    string `json:"id"`
				Path  string `json:"path"`
				Entry string `json:"entry"`
			}{a.ID, dir, filepath.Join(dir, a.Entry)})
		}
		_, err = fmt.Fprintln(cmd.OutOrStdout(), dir)
		return err
	}})
	return group
}
