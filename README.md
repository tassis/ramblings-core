# Ramblings

Ramblings is a portable toolkit for agent roles, working methods, and objective-aligned work tracking.

The standalone Go core will provide shared content and file-backed work items through a CLI. Harness-specific integrations own role activation, collaboration, model configuration, and permissions.

The standalone Linux CLI and initial native role integrations are available on
this rewrite branch. Paseo and macOS/Windows verification are subsequent work. The legacy OpenCode plugin
remains available on `main`.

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

Role definitions use Markdown with YAML frontmatter (`name`, `description`),
followed by responsibilities and behavioral principles. Existing plain Markdown
custom roles are also accepted. Integration presets select roles and skills;
roles themselves do not bind models, tools, or harnesses.

## Work items

```sh
ramblings project resolve --json
ramblings work create "Example" --json
ramblings work list --json
ramblings work show <work-id> --json
```

Use `--project <directory>` to select a project or `--project-id <id>` for
an existing project identity. Linked Git worktrees share an identity; separate
clones do not. Non-Git projects use the selected directory as their root.
Work records live in `~/.local/state/ramblings/projects/<project-id>/<work-id>/work.json`
(or the XDG state directory). Mutations use a per-item lock and revision checks.
If a process crashes leaving `.write.lock`, confirm no writer is running before
removing that empty lock directory manually. Never remove a live writer's lock.

Tracked work uses explicit revisions (from `work show`) for structured updates:

```sh
ramblings mission propose <work-id> '{"objective":"Deliver feature","acceptance":[{"id":"A1","text":"Tests pass"}]}' --revision 1
ramblings mission confirm <work-id> --revision 2
ramblings checklist add <work-id> '{"id":"T1","title":"Implement","status":"pending"}' --revision 3
ramblings checklist update <work-id> '{"id":"T1","title":"Implement","status":"completed","evidence":"Tests passed"}' --revision 4
ramblings acceptance record <work-id> A1 "Tests passed" --revision 5
ramblings work complete <work-id> --revision 6
```

`mission confirm` records confirmation; only the user or an authorized caller
should confirm agreed objectives. A new confirmed revision clears prior acceptance
evidence. Checklist updates replace the specified task. Optional `artifact write
<work-id> brief|plan <markdown>` writes a separate document under the item lock;
documents do not advance the structured snapshot revision.
`work export <work-id> --json` returns a copy of the snapshot and existing documents.

See [CLI contract](docs/cli.md) and [storage semantics](docs/storage.md).

For contributors, see [architecture](docs/architecture.md) and
[development and maintenance policy](docs/policy.md).

Initial integrations: [OpenCode](integrations/opencode/README.md) and
[OMP](integrations/omp/README.md).
