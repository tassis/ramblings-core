# Ramblings

Ramblings is a portable toolkit for agent roles, working methods, and objective-aligned work tracking.

The standalone Go core provides shared content and file-backed work items through a CLI. Harness-specific integrations own role activation, collaboration, model configuration, and permissions.

The standalone Linux CLI and native role integrations are available from
this checkout. Linux amd64 is the currently verified native platform.
Release builds target Linux, macOS and Windows on amd64 and arm64. Native
installer smoke checks on macOS and Windows are configured in release CI;
cross-compilation alone is not a claim of native support. The legacy
OpenCode plugin remains available on `main`.

## Install from a release

Use the [GitHub Releases](https://github.com/tassis/ramblings-core/releases)
page. The Core binary and native integration source share a release tag
such as `v0.1.0`. No Go installation is needed. A tag becomes usable here
after its release assets have been published by the maintainer.

On Linux or macOS, download `install.sh` and `SHA256SUMS` from the same
release into an empty directory. In Bash, verify the installer before
executing it:

```sh
grep -E '^[a-fA-F0-9]{64}  install\.sh$' SHA256SUMS > installer.sha256
test "$(wc -l < installer.sha256)" -eq 1 &&
  { if command -v sha256sum >/dev/null; then sha256sum -c installer.sha256; else shasum -a 256 -c installer.sha256; fi; } &&
  bash install.sh --version v0.1.0
```

On Windows, download `install.ps1` and `SHA256SUMS` from the same release
into an empty directory. In PowerShell:

```powershell
$line = @(Get-Content SHA256SUMS | Where-Object { $_ -cmatch '^[a-fA-F0-9]{64}  install\.ps1$' })
if ($line.Count -ne 1 -or (Get-FileHash install.ps1).Hash -ne $line[0].Substring(0,64)) { throw 'Installer checksum mismatch' }
.\install.ps1 -Version v0.1.0
```

Follow your existing PowerShell execution policy; the installer does not
change it. Both installers verify the selected platform's binary against
the release checksum and run its version check before replacing the user-local
executable. Use `latest` (the default) for the latest stable release or
specify a release tag explicitly. Re-run the same installer with the
desired tag to update. The default install location is `~/.local/bin`
on Linux/macOS or `%LOCALAPPDATA%\Ramblings\bin` on Windows; override with
`--bin-dir` or `-BinDir`. Set PATH manually or point `RAMBLINGS_BIN` at the
absolute executable on the host that runs each integration. The installer
does not change PATH, shell profiles, permissions or user configuration.

Core-only is the default. To select integrations explicitly, add, for example:

| Host | Bash arguments | PowerShell arguments |
|---|---|---|
| Paseo | `--integration paseo` | `-Integration paseo` |
| OpenCode | `--integration opencode` | `-Integration opencode` |
| OMP | `--integration omp` | `-Integration omp` |

Repeat `--integration` on Bash, or pass an array (`-Integration paseo,omp`)
in PowerShell to select more than one. Only select installed hosts. Paseo
requires a running local daemon, the Paseo CLI, Git and globally enabled plugins;
Bash additionally needs `jq` for Paseo. OpenCode requires npm for its locked
runtime dependencies. Bash needs `unzip` for OpenCode/OMP. The installers
do not install harnesses or enable trusted-code plugins. OpenCode and OMP
receive versioned local packages and explicit activation instructions;
Paseo installs or updates the matching Git tag and preserves installation ID.
It verifies the plugin is running at the commit resolved from that tag.
When upgrading, select your existing integration again to keep it compatible.
Existing user configuration, Work Items and native sessions remain in place.
If a selected integration fails after the Core was installed, the installer
reports that partial result. Resolve the stated host prerequisite and retry;
the Paseo Setup panel blocks dependent functions until versions match.

See [release preparation](docs/release.md) for verification and publication.

## Install from this checkout

Build and install the standalone binary:

```sh
go install ./cmd/ramblings
ramblings version
```

Ensure `GOBIN` (or `$(go env GOPATH)/bin` when unset) is on your PATH.
The binary contains the default roles and skills and needs no source checkout.
Install only the native integration you use, following its README below.
The integrations can be packed using `npm pack` in their respective directories.
Keep the complete integration package together when installing it locally.

Existing legacy Ramblings records are not automatically migrated. Keep them
as historical records and disable the legacy integration before activating
the new role configuration.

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

Integrations: [OpenCode](integrations/opencode/README.md),
[OMP](integrations/omp/README.md) and [Paseo](integrations/paseo/README.md).
