# OpenCode integration

Requires OpenCode V2 and the standalone `ramblings` executable on the server
host (`RAMBLINGS_BIN` may specify an absolute executable path).

For a release installation or update, follow the
[verified installer](../../README.md#install-from-a-release) with
`--integration opencode` (Bash) or `-Integration opencode` (PowerShell).
It places the matching versioned package and locked runtime dependencies in
the user-local integration directory and prints the file URI to configure.
Explicitly replace only the Ramblings plugin entry with that versioned
path; configuration, other plugins and session history remain untouched.
Run the installer on the OpenCode server host and check that its PATH or
`RAMBLINGS_BIN` points to the matching Core executable. Source development
continues to support the local package path below.

Install this local package using OpenCode's normal plugin configuration
(`plugins: ["file:///absolute/path/to/integrations/opencode"]`).
Copy `presets.example.json` to
`~/.config/ramblings/presets/opencode/config.json` (respecting `XDG_CONFIG_HOME`)
and set explicit native model IDs. An empty or missing configuration registers
no roles. `RAMBLINGS_OPENCODE_CONFIG` can select a separate configuration file.
For a trusted project-specific configuration, explicitly point that variable
at the project's `.ramblings/presets/opencode/config.json` before starting
OpenCode. Repository preset files are never loaded automatically.
An explicitly different `RAMBLINGS_OWNER` disables this integration at load.

Select `ramblings-conductor` or `ramblings-orchestrator` in the native agent
picker. A preset can optionally specify a default `workId`. Use
`/ramblings-work <id>` to bind the current session independently, or
`/ramblings-work none` to clear it. The command validates the item against
the session's project and stores the reference in native session metadata.
The context hook resolves the role, skill bundle paths and current work
reference through Core on each request. Other agents are unaffected.

Optional `allowedActions` and `denyActions` arrays narrow native OpenCode
permission decisions for that role, without granting permissions. An omitted
allowlist leaves existing permissions intact. For discussion-only use, an
explicit read-only allowlist is preferable to a denylist of individual write
tools. Configure further permissions through OpenCode's native configuration.
Optional `collaborators` entries (`name`, `responsibility`) describe existing
native collaborators; they neither register nor launch agents. Skill references
are exposed only in the selected role's prompt;
they are not added to the global native skill catalog. A preset can opt into
trusted project assets with `trustedProject` set to its canonical root from
`ramblings project resolve --json`; other project roots do not inherit trust.
The metadata reference survives resume and compaction; the role context is
resolved again on the next request.

Conductor can use `ramblings_draft_work` without shell access. It lists,
creates and reads local project Work Items, reads/writes Brief and Plan
documents and proposes Mission revisions. It cannot confirm a mission,
change execution tasks or mark work complete. Include the tool name in
the role's `allowedActions` if an allowlist is configured (as in the example).
Other roles cannot execute this tool. Normal native permissions still apply.

## Replacing the legacy integration

Before switching, preserve the existing OpenCode configuration, legacy
Ramblings configuration and project `.ramblings` records. The new Core
does not automatically import those records. Keep existing native session
history and user-installed roles/skills.

After installing the Core binary and local integration package, prepare the
new preset configuration with the models you intend to use. Replace only
the legacy Ramblings plugin entry in OpenCode's configuration with the
new package path; keep all unrelated plugins and settings. Refresh the
configuration and check `opencode debug agents` for the two configured
Ramblings roles. Verify a disposable Conductor can create a draft Work Item
and propose a Mission before starting tracked implementation work.

If the new integration fails to load, restore the previous plugin entry and
configuration. The legacy records and new Core state remain separate.
