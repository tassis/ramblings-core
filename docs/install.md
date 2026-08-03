# Install

## Recommended install

This entrypoint requires OpenCode V2 (tested on 2.4.2). Add this to `opencode.json` once the V2 revision is available from Git:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    "ramblings-core@git+https://github.com/tassis/ramblings.git"
  ]
}
```

On first startup, the plugin creates
`~/.config/opencode/ramblings.config.json` (or
`$XDG_CONFIG_HOME/opencode/ramblings.config.json`) when it does not exist.
It never overwrites an existing file.

The file is strict and versioned. It must define direct model entries for all
five built-in agents and a route for each delegable role. There is no model or
routing fallback. Missing fields, unknown fields, invalid route combinations,
or a Paseo route without a matching worker cause plugin configuration to fail.

The generated native-only configuration is:

```json
{
  "version": 1,
  "agents": {
    "conductor": { "model": "openai/gpt-5.6-sol" },
    "orchestrator": { "model": "openai/gpt-5.6-sol" },
    "explorer": { "model": "openai/gpt-5.6-luna" },
    "librarian": { "model": "openai/gpt-5.6-luna" },
    "oracle": { "model": "openai/gpt-5.6-sol" }
  },
  "delegation": {
    "explorer": "native",
    "librarian": "native",
    "oracle": "native",
    "implementation": "orchestrator"
  },
  "goal": {
    "enabled": false
  }
}
```

Goal coordination is opt-in. Existing version-1 files that omit `goal` continue
to resolve it as disabled without being rewritten. To enable it, install
the V2 server version of `@prevalentware/opencode-goal-plugin` (e.g. `0.1.104`) alongside Ramblings; the native `/goal` command alone does not supply its tool contract. Then set:

```json
{
  "goal": { "enabled": true }
}
```

When enabled, the approved Goal tools are exposed only to Orchestrator. Missing
or malformed Goal capability fails closed during Goal preflight; Ramblings does
not continue without Goal coordination or read the Goal plugin's private state.

Advisor routes accept `native`, `paseo`, or `disabled`. The implementation
route accepts `orchestrator`, `paseo`, or `disabled`; `native` is invalid for
implementation because Ramblings does not register a native implementation
subagent.

The schema also accepts mixed routing and retains inactive Paseo profiles. For
example, this fragment declares future Paseo ownership for explorer and a
Pi/Qwen implementation worker once the adapter is available:

```json
{
  "delegation": {
    "explorer": "paseo",
    "librarian": "native",
    "oracle": "native",
    "implementation": "paseo"
  },
  "paseo": {
    "workers": {
      "explorer": {
        "provider": "opencode",
        "model": "openai/gpt-5.6-sol",
        "mode": "plan",
        "thinking": "high"
      },
      "implementation": {
        "provider": "pi",
        "model": "omlx/Qwen3.8-27B-oQ4e-mtp",
        "thinking": "medium",
        "workspace": "shared"
      }
    }
  }
}
```

At startup the plugin compiles these routes into an immutable service policy.
Native advisor routes are allowed through OpenCode `task`; disabled routes and
native task access for Paseo-routed advisors are denied. Primary prompts receive
one authoritative route summary and do not query configuration repeatedly.

The mixed fragment is still planning input for the optional Paseo adapter.
Before Phase 3, Paseo-routed advisors cannot use native `task`, and
Paseo/disabled implementation denies mutation-capable bash and product edits
while allowing `.ramblings` state writeback. The primary is instructed to
record a blocker; no adapter call is attempted yet. The runtime does not create,
monitor, resume, or silently replace Paseo agents. Keep the native-only example
for usable execution until the adapter phase lands.

## Local clone install

For an unpublished checkout, run `npm ci` in the repository and point `plugins` at the absolute package directory:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    "/absolute/path/to/ramblings"
  ]
}
```

This package is `ramblings-core` and exposes only the core surface:

- register `/skills` from this repo
- register core commands: `office-hours`, `write-brief`, `write-plan`, `start-work`, `handoff`, `resume-from-handoff`, `archive`, `create-integration`
- register `conductor` for discussion/planning, `orchestrator` for execution, and optional read-only advisors
- expose `ramblings-integration-creator` for extension-pack authoring guidance

## Notes

- If you already define a command with the same name in your own config, this plugin leaves your command untouched.
- If you define a same-name built-in agent, V2 applies user configuration after plugin transforms. Keep `model` in `ramblings.config.json` and leave `mode` unset in same-name OpenCode agent overrides. Descriptions, colors, and custom system prompts can still be customized. A permission hook rejects actions outside the role boundary even if later config grants them. Conductor artifact writes are restricted by the OpenCode permission map rather than prompt prohibitions, advisors remain read-only/non-delegating, and primaries receive compiled routing permissions plus one current immutable routing reminder.
- Use `/reload` after changing the separate `ramblings.config.json` file.
- `create-integration` is optional documentation-authoring help; it does not require extension packs to be installed for core workflows.
- The plugin creates a missing `ramblings.config.json` with the documented defaults, but never modifies an existing file or other global OpenCode configuration.
- See [single-agent-first migration](migration-single-agent-first.md) for upgrade notes.

Note: since this is a focused core package, this refactor does not provide compatibility aliases or compatibility shims for removed command surfaces.

## Verify a checkout

Run `npm run typecheck` and `npm test`. The optional `smoke:work-unit-protection` and `smoke:goal-capability` scripts run isolated V2 sessions against a real model. They need provider credentials in the environment (for example `OPENAI_API_KEY`) and do not copy credentials from your normal OpenCode session. Set `RAMBLINGS_PROTECTION_SMOKE_MODEL` or `RAMBLINGS_GOAL_SMOKE_MODEL` to a model your account can use.
