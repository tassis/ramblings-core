package main

import (
	"fmt"
	"io"
	"os"
)

const version = "0.1.0-dev"

func run(args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 || args[0] == "help" || args[0] == "--help" || args[0] == "-h" {
		fmt.Fprintln(stdout, "Usage: ramblings <command>\n\nCommands:\n  version   Print the core version\n  paths     Show configuration and state paths\n  role      List, show or materialize role definitions\n  skill     List, show or materialize skill bundles\n  help      Show this help")
		return 0
	}
	if len(args) == 1 && (args[0] == "version" || args[0] == "--version") {
		fmt.Fprintln(stdout, version)
		return 0
	}
	if args[0] == "role" || args[0] == "skill" || args[0] == "paths" {
		if err := runAssets(args, stdout); err != nil {
			fmt.Fprintln(stderr, err)
			return 2
		}
		return 0
	}
	fmt.Fprintf(stderr, "Invalid command: %q. Run ramblings help.\n", args[0])
	return 2
}

func main() {
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}
