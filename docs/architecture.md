# Architecture

`ramblings-core` is the execution-focused bounded core package for OpenCode workflow.

Read this after the README if you want the internal model and runtime boundary.

## Core boundary

`ramblings-core` owns a compact workflow loop and deterministic execution control:

- brainstorm → brief → plan → execute
- handoff/resume continuity
- archive hygiene
- core verification policy (observable success evidence required before completion)

It does **not** own specialized workflow methods such as review/challenge packs, investigation/debugging, triage, readiness/reporting, testing-strategy modes, prototype workflows, or posture/method packs. Those belong to separate follow-on workflow packages.

Those follow-on packages are expected to integrate through compact extension shapes rather than by redefining core lifecycle semantics:

- **phase replacement**
- **phase overlay**
- **delegated posture**
- **route-out workflow**

## Layers

### `skills/`

Contains only the core skills registered by this package:

- `ramblings-brainstorming`
- `ramblings-brief-writing`
- `ramblings-writing-plans`
- `ramblings-implementing-plans`
- `ramblings-handoff`
- `ramblings-resume-from-handoff`
- `ramblings-archive`
- `ramblings-integration-creator`

### `plugin/`

Contains the OpenCode plugin registration and core command/tool wiring:

- injects only core commands
- registers `conductor` for discussion/planning and `orchestrator` for execution
- registers optional read-only, non-owning `explorer`, `librarian`, and `oracle` advisors
- exposes only the repo-prefixed `start-work` helper tools
- includes `create-integration` as an optional authoring helper for extension-pack scaffolding

### Agent configuration and resolved policy

The plugin loads one strict, versioned configuration from
`$RAMBLINGS_CONFIG_PATH` when explicitly set; otherwise it reads
`$XDG_CONFIG_HOME/opencode/ramblings.config.json`, with
`~/.config/opencode/ramblings.config.json` as the XDG fallback.
When that file is missing, the plugin creates its parent directory and a
native-only default configuration. Existing files are never rewritten during
startup.

Configuration has three separate concerns:

- `agents` assigns an explicit authoritative model to each of the five built-in OpenCode agents.
- `delegation` resolves explorer, librarian, oracle, and implementation routes independently.
- optional `paseo.workers` defines provider/model/runtime details for roles routed to Paseo.

The loader rejects unknown fields, missing built-in agents, missing routes,
unsupported versions, invalid route values, and Paseo routes without matching
worker profiles. Valid inactive Paseo profiles may remain configured so users
can switch routes without rewriting the whole file. No model or backend is
selected implicitly.

The plugin compiles the resolved policy once at startup and keeps it immutable
until service restart. Configured models are authoritative for all built-in
agents. For conductor and orchestrator, advisor routes compile into native
`task` permissions: only `native` roles are allowed, while `paseo` and
`disabled` roles are denied. A compact route summary is appended once to each
primary prompt, including same-name user overrides. Conductor artifact-write
permissions are enforced by the OpenCode permission map rather than prompt
prohibitions. Advisor read-only/non-delegating permissions also remain
authoritative; only unrelated non-permission user fields are preserved.

Agents do not reread configuration or use a model-facing policy lookup tool.
Normalized Paseo worker profiles stay in the plugin closure for the later
adapter. During Phase 2, selected Paseo advisor routes deny native `task`, and
Paseo/disabled implementation routes deny mutation-capable bash and product
edits while retaining `.ramblings` artifact writeback. The primary prompt
instructs the agent to record a blocker; there is no Paseo lifecycle attempt or
adapter-generated runtime error yet. This phase does not create, monitor,
resume, cancel, or archive Paseo agents.

## Default lifecycle

Default lifecycle is explicitly:

1. brainstorm
2. brief
3. plan
4. execute
5. handoff/resume
6. archive

This lifecycle is implemented around durable project-root `.ramblings/` artifacts and YAML checklist state.

`handoff`, `resume-from-handoff`, and `archive` are canonical default lifecycle phases, not optional extras.

### Verification policy

- Completion is a checkpoint tied to explicit evidence.
- Code edits alone do not satisfy completion.
- The package does not mandate one implementation ideology (for example, no mandated TDD, no mandatory careful-mode sequencing, no required review posture).

## Runtime surface and guardrails

- `/start-work` routes to `orchestrator`, the execution-state owner, for checklist-backed work under the startup-resolved implementation route.
- `conductor` is the discussion/planning primary and may draft or normalize an initial checklist before execution.
- `explorer`, `librarian`, and `oracle` remain read-only, non-owning advisors; their native availability is fixed by startup policy.
- Ramblings does not depend on lane state or the Background Job Board.
- The plugin only creates a missing `ramblings.config.json`; it does not rewrite existing global OpenCode configuration or override same-name user commands. For built-in same-name agents it preserves unrelated safe user fields while enforcing configured models and mandatory role boundaries; primary agents also receive authoritative task/implementation permissions and one current routing reminder.
- Non-core workflow methods and specialist packs are kept out of this package’s default surface.

Extensions are optional and do not replace `/start-work` ownership.

### Execution-core contract

`start-work` in `ramblings-core` assumes only:

- plan
- checklist / execution-state artifact
- compact handoff/resume continuity
- archive hygiene
- verification evidence policy

Execution requires the checklist artifact to exist before task execution proceeds; the plan itself is the semantic contract and does not carry live execution state. The checklist is therefore the current-state execution contract while execution is active.

Checklist artifacts should stay compact. Optional task fields such as `next_action`, `last_update`, `blocked_by`, and `unblock_when` may be omitted entirely when they do not add current-state value, rather than being serialized as `null` placeholders.

`conductor` drafts or normalizes the initial checklist; the orchestrator updates it as work progresses.

It does not require `ready-check`, review workflows, investigation/debugging helper packs, or method/posture systems to function as core execution.

Core continuity behavior is intentionally compact:

- recover the task objective quickly
- recover current status quickly
- recover execution phase quickly
- route back to the plan/checklist source of truth (plan = intent and risk context, checklist = live current-state)

Core archive behavior is intentionally compact:

- safely package completed/cancelled work units
- keep archived artifacts out of active discovery
- perform safe startup cleanup so discovery remains focused

## Installation and identity

Package identity is `ramblings-core`. Plugin wiring and exposed runtime are intentionally narrow and core-only, whether installed via git spec or local plugin path.

See [single-agent-first migration](migration-single-agent-first.md) for upgrade notes.
