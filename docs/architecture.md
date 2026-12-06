# Architecture

Ramblings consists of an independent Go core and optional host-native integrations.
The core is distributed as a single binary with embedded content. Integrations
consume the CLI and own their own runtime configuration.

## Repository layout

```text
cmd/ramblings/             Cobra entry point and command handlers
internal/
  assets/                  Role and Skill discovery, metadata and materialization
    defaults/              Embedded Markdown content
      roles/
      skills/
  paths/                   Local configuration, state and cache locations
  project/                 Canonical project and worktree identity
  work/                    Work Item domain model and lifecycle rules
  store/                   Filesystem persistence, locking and revisions
integrations/              Host-specific packages
  opencode/                OpenCode plugin
  omp/                     OMP extension
  paseo/                   Paseo plugin
docs/                      Public contracts and maintenance guidance
```

OpenCode and OMP have native role/context integrations; Paseo provides an
initial team editor, role activation and work-state panel.
Create new integration directories when their first implementation is needed.
Keep implementation, tests and host-specific presets together.

## Responsibilities and dependency direction

| Package | Owns | Does not own |
|---|---|---|
| `cmd/ramblings` | Cobra commands, flags, argument decoding, output and wiring | Domain rules, file transactions, host integration |
| `internal/assets` | Embedded content, precedence, metadata and complete bundle cache | Role activation, preset interpretation, model selection |
| `internal/paths` | Config/state/cache root resolution | Project or Work Item identity |
| `internal/project` | Git and non-Git project identity, worktree resolution | Work state, agent sessions |
| `internal/work` | Schema, Mission, Checklist, acceptance and lifecycle invariants | CLI, filesystem, external services |
| `internal/store` | Snapshot and document IO, locks, revision checks, export | Agent policy, workflow scheduling |
| `integrations/<host>` | Presets, fixed model bindings, role activation, native permissions, UI | Independent authoritative Work Item storage |

```text
integrations/<host>
        |
        | CLI + JSON
        v
cmd/ramblings
   |       |       |       |
   v       v       v       v
 assets   paths  project  store
                           |
                           v
                          work
```

The CLI composes packages; core packages never import the CLI. Domain code stays
independent of the filesystem and Cobra. Integrations do not import Go internals
or bypass the CLI for mutations. Keep any provider-specific bridge in the
integration that owns it.

## Public boundaries

- CLI commands and machine-readable output: [CLI contract](cli.md).
- Durable local state and lifecycle semantics: [storage contract](storage.md).
- Roles describe responsibilities; Skills describe working methods. Integration
  presets choose their composition and execution configuration.
- Integrations use native host capabilities. The primary agent owns decisions,
  execution, delegation and verification. Core does not coordinate agents.

Follow [maintenance policy](policy.md) when extending these boundaries.
