package main

import (
	"bytes"
	"strings"
	"testing"
)

func TestRun(t *testing.T) {
	for _, tc := range []struct {
		name string
		args []string
		code int
		want string
	}{
		{"default help", nil, 0, "Usage:"},
		{"help", []string{"help"}, 0, "Usage:"},
		{"version", []string{"version"}, 0, version},
		{"unknown", []string{"unknown"}, 2, "unknown command"},
		{"extra arguments", []string{"version", "extra"}, 2, "unknown command"},
		{"nested help", []string{"mission", "propose", "--help"}, 0, "--revision"},
		{"unknown subcommand", []string{"work", "unknown"}, 2, "unknown command"},
		{"missing revision", []string{"mission", "confirm", "id"}, 2, "revision"},
		{"conflicting project flags", []string{"work", "list", "--project", ".", "--project-id", "id"}, 2, "project"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var stdout, stderr bytes.Buffer
			if code := run(tc.args, &stdout, &stderr); code != tc.code {
				t.Fatalf("exit code = %d, want %d", code, tc.code)
			}
			output := stdout.String()
			if tc.code != 0 {
				output = stderr.String()
			}
			if !strings.Contains(output, tc.want) {
				t.Fatalf("output = %q, want %q", output, tc.want)
			}
		})
	}
}
