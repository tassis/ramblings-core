package main

import (
	"fmt"
	"os"

	"github.com/spf13/cobra"
	"github.com/tassis/ramblings-core/internal/paths"
	"github.com/tassis/ramblings-core/internal/project"
	"github.com/tassis/ramblings-core/internal/store"
	"github.com/tassis/ramblings-core/internal/work"
)

func resolveProject(dir string) (project.Project, error) {
	if dir == "" {
		var err error
		dir, err = os.Getwd()
		if err != nil {
			return project.Project{}, err
		}
	}
	return project.Resolve(dir)
}

func newProjectCommand() *cobra.Command {
	group := &cobra.Command{Use: "project", Short: "Resolve project identity", Args: cobra.NoArgs, RunE: showHelp}
	var dir string
	resolve := &cobra.Command{Use: "resolve", Short: "Resolve the selected project", Args: cobra.NoArgs, RunE: func(cmd *cobra.Command, args []string) error {
		p, err := resolveProject(dir)
		if err != nil {
			return err
		}
		if jsonOutput(cmd) {
			return output(cmd, p)
		}
		_, err = fmt.Fprintf(cmd.OutOrStdout(), "%s\t%s\n", p.ID, p.Root)
		return err
	}}
	group.PersistentFlags().StringVar(&dir, "project", "", "Project directory")
	group.AddCommand(resolve)
	return group
}

type workContext struct {
	store    store.Store
	project  string
	revision uint64
}

func workGroup(name, short string) *cobra.Command {
	group := &cobra.Command{Use: name, Short: short, Args: cobra.NoArgs, RunE: showHelp}
	group.PersistentFlags().String("project", "", "Project directory")
	group.PersistentFlags().String("project-id", "", "Explicit project ID")
	group.MarkFlagsMutuallyExclusive("project", "project-id")
	return group
}

func resolveWork(cmd *cobra.Command) (workContext, error) {
	dir, _ := cmd.Flags().GetString("project")
	id, _ := cmd.Flags().GetString("project-id")
	if id == "" {
		p, err := resolveProject(dir)
		if err != nil {
			return workContext{}, err
		}
		id = p.ID
	}
	if !work.ValidProjectID(id) {
		return workContext{}, fmt.Errorf("invalid project ID")
	}
	roots, err := paths.Resolve()
	if err != nil {
		return workContext{}, err
	}
	revision, _ := cmd.Flags().GetUint64("revision")
	if cmd.Flags().Changed("revision") && revision == 0 {
		return workContext{}, fmt.Errorf("invalid revision")
	}
	return workContext{store: store.Store{Root: roots.State}, project: id, revision: revision}, nil
}

func workCommand(use, short string, count int, mutation bool, action func(workContext, []string) (any, error)) *cobra.Command {
	cmd := &cobra.Command{Use: use, Short: short, Args: cobra.ExactArgs(count), RunE: func(cmd *cobra.Command, args []string) error {
		c, err := resolveWork(cmd)
		if err != nil {
			return err
		}
		result, err := action(c, args)
		if err != nil {
			return err
		}
		return output(cmd, result)
	}}
	if mutation {
		cmd.Flags().Uint64("revision", 0, "Expected work item revision")
		_ = cmd.MarkFlagRequired("revision")
	}
	return cmd
}

func newWorkCommand() *cobra.Command {
	group := workGroup("work", "Manage work items")
	group.AddCommand(
		workCommand("create <title>", "Create a work item", 1, false, func(c workContext, a []string) (any, error) { return c.store.Create(c.project, a[0]) }),
		workCommand("list", "List work items", 0, false, func(c workContext, a []string) (any, error) { return c.store.List(c.project) }),
		workCommand("show <work-id>", "Read a work item", 1, false, func(c workContext, a []string) (any, error) { return c.store.Get(c.project, a[0]) }),
		workCommand("complete <work-id>", "Complete verified work", 1, true, func(c workContext, a []string) (any, error) {
			return c.store.Update(c.project, a[0], c.revision, (*work.Item).Complete)
		}),
		workCommand("archive <work-id>", "Archive work", 1, true, func(c workContext, a []string) (any, error) {
			return c.store.Update(c.project, a[0], c.revision, func(i *work.Item) error { i.Status = "archived"; return nil })
		}),
		workCommand("export <work-id>", "Export a copy of work", 1, false, func(c workContext, a []string) (any, error) { return c.store.Export(c.project, a[0]) }),
		workCommand("bind <work-id> <directory>", "Bind work to a project worktree", 2, true, func(c workContext, a []string) (any, error) {
			p, err := project.Resolve(a[1])
			if err != nil {
				return nil, err
			}
			if p.ID != c.project {
				return nil, fmt.Errorf("worktree belongs to a different project")
			}
			return c.store.Update(c.project, a[0], c.revision, func(i *work.Item) error {
				if i.Status == "completed" {
					return fmt.Errorf("completed work is read-only")
				}
				i.Worktree = p.Root
				return nil
			})
		}),
	)
	return group
}
