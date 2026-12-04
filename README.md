# Ramblings

Ramblings is a portable toolkit for agent roles, working methods, and objective-aligned work tracking.

The standalone Go core will provide shared content and file-backed work items through a CLI. Harness-specific integrations own role activation, collaboration, model configuration, and permissions.

This branch is an initial rewrite. The legacy OpenCode plugin remains available on `main`.

## Development

Requires Go 1.24 or later.

```sh
go test ./...
go run ./cmd/ramblings help
go run ./cmd/ramblings version
```

## Shared assets

```sh
go run ./cmd/ramblings role list --json
go run ./cmd/ramblings role show conductor
go run ./cmd/ramblings skill list --json
go run ./cmd/ramblings skill path brainstorming --json
```

Built-in Markdown assets are embedded in the binary. User overrides live in
`~/.config/ramblings/roles` and `~/.config/ramblings/skills`; trusted project
overrides live in `.ramblings/roles` and `.ramblings/skills`. Pass
`--project <directory> --trust-project` to opt into project content.
`path` materializes a complete asset in a content-addressed local cache.
