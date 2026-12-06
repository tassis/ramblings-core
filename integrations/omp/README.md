# OMP integration

Requires OMP and the standalone `ramblings` executable. Activate explicitly
for a launch using OMP's native extension and model flags:

For a release installation or update, follow the
[verified installer](../../README.md#install-from-a-release) with
`--integration omp` (Bash) or `-Integration omp` (PowerShell).
It extracts the matching versioned extension and prints its entry path.
Select that path explicitly for future OMP launches; it does not alter
existing launch configuration or session history. The Core executable must
be on the OMP host's PATH or selected with `RAMBLINGS_BIN`.

```sh
RAMBLINGS_OWNER=omp \
RAMBLINGS_PRESET='{"role":"conductor","skills":["brainstorming","brief-writing","objective-alignment"]}' \
omp --model provider/model -e /absolute/path/to/integrations/omp/index.ts
```

Use `RAMBLINGS_BIN` for an explicit Core executable path. The preset may
include `workId` for an existing item in the current project. Use
`/ramblings-work <id>` to bind the current session independently, or
`/ramblings-work none` to clear it. The reference is validated against the
session's project and stored as a native session entry. Without the owner
flag and preset, the extension registers no prompt hook.

For reusable presets, copy `presets.example.json` to
`~/.config/ramblings/presets/omp/config.json` (or `XDG_CONFIG_HOME`), then use
`RAMBLINGS_PRESET=conductor`. `RAMBLINGS_OMP_CONFIG` selects a separate file.
For a trusted project-specific configuration, explicitly point that variable
at the project's `.ramblings/presets/omp/config.json` when launching OMP.
The extension never discovers repository preset files automatically.
Native subagent sessions do not receive this extension's primary role context.

Set the model with the native launch configuration. Optional `allowedTools`
and `denyTools` arrays narrow the currently active tool list on each prompt;
no tools are granted by this extension. For discussion-only use, prefer a
read-only allowlist (for example `["read","grep"]`) over denying only a few
write tools, because other tools may expose similar capabilities. This is
tool exposure control rather than a filesystem sandbox. Optional
`collaborators` entries (`name`, `responsibility`) describe existing native
collaborators without launching or managing them.

The hook reads shared role content and materialized skill entry paths on
each ordinary user prompt, along with the selected work reference. It does
not register globally available skills or manage subagents. Resume with the
same role launch configuration to retain role activation; the selected Work
Item reference is recovered from the session even after compaction. Set `trustedProject` to
the canonical root from `ramblings project resolve --json` in the selected
preset to include that project's trusted assets.
Role changes currently use an explicit new launch configuration.
Conductor can use `ramblings_draft_work` without shell access. It lists,
creates and reads local project Work Items, reads/writes Brief and Plan
documents and proposes Mission revisions. It cannot confirm a mission,
change execution tasks or mark work complete. Include it in `allowedTools`
if an allowlist is configured (as in the example). Native write approval
still applies, and subagent contexts cannot execute the tool.
