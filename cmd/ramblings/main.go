package main

import (
	"encoding/json"
	"fmt"
	"io"
	"os"

	"github.com/spf13/cobra"
)

// Release builds replace this value with the immutable release tag version.
var version = "0.1.0-dev"

func newRoot() *cobra.Command {
	root := &cobra.Command{Use: "ramblings", Short: "Portable agent roles, skills and work tracking", Version: version, SilenceUsage: true, SilenceErrors: true, Args: cobra.NoArgs, RunE: showHelp}
	root.SetVersionTemplate("{{.Version}}\n")
	root.PersistentFlags().Bool("json", false, "Output machine-readable JSON")
	root.AddCommand(&cobra.Command{Use: "version", Short: "Print the core version", Args: cobra.NoArgs, RunE: func(cmd *cobra.Command, args []string) error {
		_, err := fmt.Fprintln(cmd.OutOrStdout(), version)
		return err
	}}, newPathsCommand(), newAssetCommand("role"), newAssetCommand("skill"), newProjectCommand(), newWorkCommand(), newMissionCommand(), newChecklistCommand(), newAcceptanceCommand(), newArtifactCommand())
	return root
}

func showHelp(cmd *cobra.Command, args []string) error {
	return cmd.Help()
}

func jsonOutput(cmd *cobra.Command) bool { value, _ := cmd.Flags().GetBool("json"); return value }

func output(cmd *cobra.Command, value any) error {
	encoder := json.NewEncoder(cmd.OutOrStdout())
	if !jsonOutput(cmd) {
		encoder.SetIndent("", "  ")
	}
	return encoder.Encode(value)
}

func run(args []string, stdout, stderr io.Writer) int {
	root := newRoot()
	root.SetArgs(args)
	root.SetOut(stdout)
	root.SetErr(stderr)
	if err := root.Execute(); err != nil {
		fmt.Fprintln(stderr, err)
		return 2
	}
	return 0
}

func main() { os.Exit(run(os.Args[1:], os.Stdout, os.Stderr)) }
