# Paseo integration

Requires Paseo daemon and client 0.19.1 or later, with plugins enabled, and
the standalone `ramblings` binary on the daemon's PATH (or `RAMBLINGS_BIN`).
For a release installation, use the [verified installer](../../README.md#install-from-a-release)
with the `paseo` integration selected on the daemon host. The Core and plugin
must use the same release version. The installer preserves the existing
Git plugin ID and settings; it never enables the plugin system.
If Core is missing, incompatible or cannot execute, open Ramblings to see
the daemon platform, required/detected version, checksum-verifying install
command, and **Check again**. Run the command yourself on the daemon host.
The client device's PATH has no effect on a remote daemon.

For local development, use the normal local Paseo plugin installation
mechanism for this directory. A matching `-dev` Core build is accepted.
For Git installation, the manifest installs the locked Dagre runtime
dependency using npm on the daemon host:

```sh
paseo plugin install git:tassis/ramblings-core:integrations/paseo --ref v0.1.0
```

The release command above is usable after the matching public tag and
release assets are published. To update an existing direct Git installation,
use `paseo plugin update <existing-id> --ref v0.1.0`, never remove/reinstall
it to change the version. Use the local directory installation for source
development before the release is published.

## Usage

- Open **Ramblings** from the workspace Command Center or Explorer.
- The Team dashboard shows deployed native agent relationships, actual status,
  model, and mode. An idle agent with native work still pending shows
  **Waiting** with a count. Older Paseo hosts that do not report the native
  waiting count only show reported background work. Conductor is the user's
  primary discussion Session and is excluded from the team member tree. Graph
  uses Dagre for placement and React Native cards with solid native delegation
  edges. Click the live
  Orchestrator card to open its native session; other roles are status cards.
  Drag the canvas to pan, scroll to zoom on web, or use its bottom-right
  zoom controls and Fit to reset the view. The Work button opens a floating drawer without resizing
  the canvas.
  Mission handoff creates a separate native Implementation workspace backed
  by the same checkout, with the Orchestrator as a child of the Conductor.
  **Open implementation** switches to that workspace; **Back to Conductor**
  returns to the discussion workspace. Existing same-workspace handoffs
  retain their pane-based navigation.
- Open **Deploy team** or **Deploy new team** to configure the next team in a
  separate dialog. **Load preset** provides Project, User and Built-in sources;
  **Import / export** exchanges portable JSON. Add roles with **+ Role** and
  select a provider/model using Paseo's live catalog. The editor summarizes
  Read, Edit, Execute and Delegate
  separately. Built-in roles have fixed harness-specific access policies;
  only custom role assets expose the policy picker. New or edited built-in
  entries must use their role's policy when saved:
  managed orchestration for Orchestrator, edit/command approval for
  Implementer, and known-tool read-only for advisory and reviewer roles.
  Existing unchanged entries are preserved. When a built-in role is added
  or edited, Save applies its fixed access automatically, prepares the
  corresponding Paseo provider profile, and retains the selected model.
  The model picker lists supported harnesses only; native permission mode
  and provider setup are not separate choices for built-in roles.
  Primary roles can opt into managed orchestration. See [Role permissions](#role-permissions).
  Built-in Ramblings skills are fixed by role; custom roles can select skills.
  Native harness and user-installed skills remain available.
  Deploy saves changed configuration to the selected Project or User scope
  and creates sessions without requiring a separate save step. **Save preset**
  can update the active configuration or create a reusable named snapshot without
  overwriting an existing name. User copies live under the Ramblings user
  configuration root in `presets/paseo/teams/`, and the active user
  configuration remains `presets/paseo/config.json`.
  Project files live at the selected checkout root:
  `.ramblings/presets/paseo/team.json` (active team) and
  `.ramblings/presets/paseo/teams/<name>.json` (named copies). A linked Git
  worktree reads and writes its own checkout files; a Mission bound to a
  worktree reviews that checkout's project team. Independent clones can
  read the same committed files despite having distinct Core project IDs.
  Repository files take precedence over legacy project-local user-config
  files of the same name; absent project team files inherit the old project
  configuration if present, otherwise the user default.
  In **Load preset → Project**, explicitly copy legacy team or named presets
  into the checkout. A destination that already exists is rejected; enter an
  alternate name to copy a conflicting team or preset as a named preset.
  The old `presets/paseo/projects/<project-id>.json` and
  `presets/paseo/teams/projects/<project-id>/` files are retained.
  Review the portable configuration before committing: store role, fixed
  provider/model, mode, permission policy, skills and instructions only;
  never put credentials or secrets in role instructions. Core Work Items,
  Mission and Queue runtime records remain local state; native session
  identity remains in Paseo metadata.
  The editor and Mission review check each role against the selected daemon's
  provider and model catalog. Missing, disabled, unsupported or unconfirmed
  entries block deployment and execution until resolved. The server checks
  again before deployment, Start/Resume and queue dispatch; it never substitutes
  a model or omits an unavailable role. Existing permission checks still apply.
  Remove unused roles from the team rather than leaving an unconfigured role
  in it. An existing Mission resumes with its recorded execution team; editing
  the current preset affects new Missions, not that saved execution snapshot.
  Saving the active configuration from an idle Conductor refreshes its native
  session instructions and available collaborators.
  A new Conductor automatically uses its actual project's saved team,
  falling back to the shared user team. Direct collaborator selections
  in the composer use the shared user team; project teams are configured
  and deployed through the workbench. Agent creation validates explicit
  team bindings against the actual project. Repository
  files do not automatically activate role or permission settings.
- Select a managed Conductor provider and model in a **new** agent composer;
  Conductor is inferred unless a role was explicitly selected. Switching to
  a native provider clears the inferred role. To start without a role after
  choosing None, select a native provider. Worker profiles never infer a role.
  Selecting Conductor with a native OpenCode or OMP model keeps the draft
  provider and model; creation resolves the managed Primary profile and
  verifies model availability before applying OpenCode Plan or OMP Always Ask.
  Pi Conductor is not yet supported because direct
  Ramblings tool exposure is unverified; Pi remains available for workers.
  Paseo 0.19.1 does not pass Pi's MCP `exposure` or `toolExposure` options
  through its provider configuration. With Pi 1.8.0 the injected server
  defaults to Code Mode exposure; an isolated exact-name tool-search probe
  returned no matching Ramblings tools. Conductor creation remains blocked
  until a supported, restricted tool exposure path is verified.
  Other supported native providers retain their
  provider-specific behavior. Conductor uses its own discussion skills;
  legacy Conductor entries in saved teams are retained but no longer select
  its provider, model or skills. Selecting an execution/collaborator role
  sets the configured provider and model before role metadata is saved. The creation hook
  rejects a mismatch rather than silently changing the selected model.

  Paseo 0.19.1 does not expose a provider profile option that hides it from
  the model menu while retaining launch and history access. Its Paseo tool
  catalog restrictions are provider-scoped, so the shared Primary and Worker
  profiles remain available. Ramblings does not automatically delete profiles:
  the public SDK does not establish that every persisted session, team,
  preset, schedule and in-flight creation has stopped referring to a profile.
  A hidden-but-launchable profile or agent-scoped tool catalog policy would
  allow a future integration to reduce the menu further.
- The role and working methods are appended at session open, without changing
  the visible user prompt. The instruction preview shows the same generated
  content. Ordinary agents without an explicit role remain unaffected.
- The Missions panel reads current Mission acceptance and Checklist state
  through the Go CLI. In **Missions** on an agent, select an item and bind
  it to that agent; clear the binding when needed. The reference is stored in
  native Paseo metadata, not Core state.

## Role permissions

`permissionPolicy` is a per-role preset field:

- `native`: explicitly use the provider's own permissions; Ramblings does
  not enforce independent isolation.
- `managed-orchestration`: primary role only. A dedicated Paseo provider
  disables the enumerated native agent, workspace, terminal, scheduling
  and permission-response mutations while retaining Ramblings tools.
  Conductor or Orchestrator can create configured children and use
  `ramblings_followup_collaborator` only for their own idle collaborators
  in the same workspace. Conductor remains limited to advisory roles.
  This is a provider catalog restriction, not an OS boundary. It does
  not restrict arbitrary tools exposed by the harness or other plugins.
  A new managed OpenCode Conductor is forced to Plan mode with native
  edit and shell denied. Previously created managed Conductors that lack
  these options must use a new session; their history is preserved.
  Managed OMP Conductors use the per-launch discussion guard. It permits
  native reads, Ramblings drafting and advisory collaboration, and selected
  read-only agent status tools. Direct product edits and shell calls are
  denied. OMP additionally uses native per-tool deny rules for edit, write,
  and bash. Existing unguarded OMP Conductors must be recreated for the new policy;
  their historical transcripts remain accessible.
- `approval-gated`: OMP worker profile with Paseo tools disabled and native
  Always Ask mode. Write and exec operations require the provider's approval
  flow. It is not read-only and does not restrict every extension.
- `known-tool-read-only`: OpenCode worker profile with Paseo tools disabled,
  native Plan mode, auto-accept off, explicit denials for known editing,
  shell, delegation and external-directory tools. Native search and
  web retrieval remain available for reference work. The tested SDK
  does not accept a wildcard default-deny rule, so this policy does not
  cover unknown extension tools and must not be treated as full isolation.
- `known-tool-workspace-write`: OpenCode worker profile with Build mode,
  native edit allowed and shell commands requiring approval. Tasks,
  external-directory access and Paseo orchestration are restricted. Shell
  approval is not an OS restriction on where a command can write.
  OMP and Pi workers use the same role policies. OMP uses Always Ask for
  read-only roles and Write mode for implementers, with a managed per-launch
  discussion guard and a native approval configuration overlay to deny
  writes for read-only roles and prompt for bash for writers. Pi has no
  matching native mode and loads no Ramblings guard: native `--tools` and
  `--no-mcp` restrict tool exposure, and bash adjudication belongs to the
  harness once `@gotgenes/pi-permission-system` is installed in the agent
  directory the Pi session uses (procedure below). Vanilla Pi never prompts
  for commands, so an agent directory without the extension leaves Pi bash
  ungated; the operator owns that migration and Ramblings performs none.
  Unknown tools are denied by the worker allowlist (Pi `--tools`, OMP guard).
  These controls apply to the model tool pipeline. Trusted extensions and
  the harness process itself are not sandboxed. The OMP guard and overlay are
  automatically generated under the Ramblings configuration directory; no
  change to the user's global Pi/OMP configuration is required. Skill
  discovery is not disabled. The initial verified versions are OMP 19.4.3
  and Pi 1.8.0 on Linux; both were tested with a local `omlx/inkling` model.
  Other extension-provided tools are not included in the worker allowlist.

  Pi permission extension evaluation: `@gotgenes/pi-permission-system`
  46.1.1 (MIT) was tested with Pi 1.8.0 and Paseo 0.19.1 using a separate
  Pi agent directory. Paseo displayed the extension's one-time approval,
  session approval and denial choices. Session approvals were recorded in
  the extension's permission review log and cleared on agent reload.
  Individual session-rule revocation has not been verified. The extension
  was verified as the sole Pi bash gate: with no Ramblings guard loaded, a
  headless session intercepted every bash call, executed only allowlisted
  commands, denied the rest fail-closed (no side effects, review-log
  records), and managed-session denials blocked execution. Session grants
  persist for the session and are cleared on agent reload.

  To adopt the extension without changing ordinary Pi sessions, use
  a separate Pi agent directory and a disposable project. Install the
  tested version into that directory, for example:

  ```sh
  PI_CODING_AGENT_DIR=/absolute/path/to/managed-pi \
    pi install npm:@gotgenes/pi-permission-system@46.1.1
  ```

  Configure model access for that directory using Pi's normal configuration
  and authentication mechanisms. In the daemon, set `PI_CODING_AGENT_DIR`
  in the existing `ramblings-pi-worker` provider's `env` map, retaining
  `extends: pi` and `paseoTools.enabled: false`. Do not change the native
  `pi` provider. Until the provider points at the managed directory, Pi
  workers run without any command gate. After migration, test a harmless
  command and verify that rejecting the extension's prompt prevents
  execution. Review the decisions in `extensions/pi-permission-system/logs/`
  under the managed directory. Reload the agent to clear temporary session
  grants.
- `restricted-read-only` and `restricted-workspace-write`: use supported
  native provider restrictions with Paseo host tools disabled. No external
  launcher is required. Currently Codex is supported: the creation hook sets
  its sandbox, disables approval escalation and web search, and for write
  mode limits writable roots and disables shell network access. Codex
  read-only is a write restriction, not a guarantee of confidential reads.
  OpenCode's default-deny wildcard was rejected by the tested Paseo 0.19.1
  provider schema; OMP and Pi do not yet have verified strict mappings. These
  providers fail this restricted-policy prerequisite check.
  OpenCode 2.x Code Mode and Automation are not exposed as deny-able fields
  by Paseo 0.19.1's native OpenCode permission schema. Known-tool policies
  therefore describe native edit and direct shell permissions, not a
  blanket prohibition on all forms of execution.
- `isolated-read-only`: require a trusted sandbox that prevents product
  writes.
- `isolated-workspace-write`: require a trusted sandbox that permits writes
  only in the assigned checkout.

The worker policies currently support collaborators, not Conductor or
Orchestrator, which require selected Paseo orchestration tools. Primary
roles are not yet isolated by Ramblings. A restricted collaborator must use a
dedicated Paseo provider profile extending a supported built-in provider,
with its Paseo tool catalog explicitly disabled. Dedicated provider profiles
are prepared automatically for built-in
roles when saving. Custom role editors retain manual provider preparation.
The model remains the user's choice. For an isolated policy, a host
administrator can configure the following entry in `agents.providers` in
the Paseo configuration:

```json
{
  "opencode-worker": {
    "extends": "opencode",
    "label": "OpenCode Worker",
    "paseoTools": { "enabled": false }
  }
}
```

For optional host isolation, the operator must configure `RAMBLINGS_SANDBOX_LAUNCHER` in the plugin
host environment with the absolute path of a trusted executable. Ramblings
 passes `--profile <permissionPolicy> --provider <provider> --workspace <cwd> --agent <agentId> --` followed by the
native provider command and arguments through Paseo's launch-wrap API.
The launcher must enforce the selected filesystem policy, process and
network isolation, prevent access to privileged host services and credentials,
and preserve only the provider resources needed to run. It must fail rather
than launch an unconfined process if isolation cannot be established.
No sandbox backend is bundled or verified by this integration yet.

Deploy checks the complete team before creating the implementation workspace;
direct role creation and on-demand collaboration check the policy as well.
The open hook rechecks and applies the wrap on every launch, including history
opens. Missing prerequisites reject the operation. Editor readiness reports
configuration checks, not proof of isolation. Do not disable the integration
while relying on its launch-wrap policy. Native mode alone, a tool catalog
restriction alone, and Skills/instructions are not a sandbox.

## Mission execution

The graph distinguishes native delegation (solid lines) from the suggested
Implementer/Reviewer pairing (accent dashed lines). A review pair is shown
only for an unambiguous pair of sibling sessions under the same parent.
It indicates the role relationship, not a message or active review transfer.
Currently review and correction assignments still use the Orchestrator.
Direct peer review needs scoped communication tied to the same Work Item
and task, preserving the worker's native permission policy.

The **Missions** drawer separates the project list from the selected Mission
details. Filter by active, draft or closed work, inspect checklist progress,
and select the next ready Mission for review. **Auto execution** is a
persisted project preference, off by default, shared across linked worktrees.
An explicit Start/Resume binds execution to the selected confirmed Work Item.
With the switch off, the current turn can finish but no subsequent turn is
requested. Switching off also pauses running Missions and withdraws their
queued continuations. Switching on does not start a Mission or resume a
paused run. Each new Mission requires review and explicit start.
Within a Paseo daemon, project-scoped start serialization and native
execution snapshots prevent two Ramblings Mission runs from starting
concurrently in the same project, including linked Git worktrees.

For a Conductor-first workflow, open the Conductor's **Missions** drawer,
bind the Work Item discussed in chat, review and confirm the proposal, and
choose **Start Mission with Orchestrator**. This user action creates a native
Orchestrator child with the configured team role, model, skills and the same
Work Item, or reuses the idle Orchestrator created by **Deploy**, and starts
its Mission. Ordinary Mission start creates only the Orchestrator; configured
collaborators are available on demand, with suitable existing sessions reused.
Choose **Deploy team** explicitly if you want all configured roles staged in advance.
Deploy is optional and creates the team in an independent
Implementation workspace without sending prompts. **Deploy new team**
creates a fresh workspace after the old Mission is paused (or settled) and
its team is quiescent. All new roles are created without prompts before
the Conductor link is updated. An unfinished Mission retains its original
Orchestrator and team for resume; a completed or archived execution may be retired. Failed
role creation leaves the previous link intact; a retry reuses staged
native creation IDs. The Core Work Item, previous workspace and sessions are retained.
**Team health** checks the saved explicit deployment roster against native
session snapshots (identity, parent/workspace, model, mode, policy and readiness).
Partial deployments preserve successful sessions and expose per-role recovery;
an archived worker is recreated only through an explicit recovery action or
ordinary authorized delegation. Closed matching workers can be reopened.
Every configured execution role in the reviewed team must be idle and ready
before the first Mission prompt. Deployment does not assign tasks to workers.
Abandoning a partial attempt retains its native sessions and history.
Start explicitly to resume from that evidence.
Archived links are not reused. The Orchestrator can assign work to an idle deployed
collaborator; Conductor advisory requests create native children in its own
discussion workspace as needed. The Conductor panel shows the linked
execution status and supports pause, cancel, recovery and resume. You can also
open the child directly in Paseo and discuss or steer its work. A new Mission
requires explicit confirmation and start. Switch to another Mission after the
previous execution and its descendants are idle with empty queues, no pending
permissions or background work. The Work panel's Current Mission header stays
visible independently of the Work Item being viewed. Select a historical
Mission and start explicitly to resume its original execution session using
the latest confirmed Work Item; no cancellation or archive is required.

Bind an active Work Item with a confirmed Mission to an Orchestrator agent,
then choose **Start / resume Mission** in its Ramblings Work panel.
If the Work Item contains a proposal, review its objective, constraints,
decisions and acceptance criteria in the panel. **Confirm displayed Mission
proposal** confirms exactly the displayed Core revision. The agent must be
idle, execution paused, and the native queue empty. A stale confirmation
fails; refresh the proposal before retrying.
The plugin requests another turn after a successful turn ends while the
Mission remains active. The agent reads current state before proceeding.
The Conductor and Orchestrator receive role instructions at native session
open and use `ramblings_current_context` to read their current binding,
latest confirmed objective, checklist and acceptance state directly from
Core. A continuation asks for this fresh context even when the provider
does not report compaction. When the completed turn's native timeline
reports compaction, the same continuation also identifies that event.
Compaction detection does not send an extra message or reload the session.
It cannot inject instructions into a turn already in progress, and missing
or failed timeline reads fall back to normal continuation recovery.

Observed on an isolated Paseo 0.19.1 host:

| Provider | Manual compaction | Automatic compaction |
| --- | --- | --- |
| OpenCode 2.4.4 | `loading` → `completed` → turn completion, matching turn ID | Same sequence with a project-local low compaction threshold |
| OMP 19.4.3 (`paseo-omp` 5.8.4) | `loading` → `completed`, without a turn ID; a follow-up can start before completion | No automatic event observed in two threshold-controlled probes; use generic recovery |
| Pi 1.8.0 | `loading` → `completed`, without a turn ID; a follow-up can start before completion | `loading` → `completed` → turn completion, matching turn ID |

OMP and Pi also emit a completed item for a manual compaction that fails
because the session is too small. A completed timeline item therefore
indicates a reported lifecycle boundary, not proof that a summary succeeded.
The next Mission continuation always uses live Core context independently
of the compaction notification.

Completion is determined by the Core's recorded acceptance and lifecycle
rules. A pending objective proposal, failed turn, blocked remaining tasks,
or two consecutive turns without recorded progress pauses continuation.
The agent can also explicitly report a blocker using `ramblings_pause_mission`.

**Pause after current turn** stops subsequent automatic turns and withdraws
the pending plugin continuation if still queued. It does not interrupt an
already running native turn.
**Cancel Mission** stops continuation and requests interruption of the
Orchestrator and its execution descendants, including background work.
It withdraws pending messages on the execution team, denies pending
permissions, stops reported background work and interrupts running native
sessions through the public reload API. It preserves their sessions and
the Work Item. If any stop or cleanup
cannot be confirmed, the panel reports cancellation pending and offers a
retry. Paseo currently exposes no atomic queue-hold and team-stop operation;
the integration serializes its own delegation and continuation and checks
native state after stopping. A paused run can be started again
after resolving its reason. Discuss changes in the native composer while paused,
propose a revised Mission, confirm it in the panel, then explicitly resume.
An externally confirmed revision also pauses at the next turn boundary.
Closing a running session records a pause when its close event is delivered.
Run state is stored in agent metadata, separately from the authoritative Work
Item. A paused run survives daemon restart and native agent reload. If a
daemon/plug-in interruption leaves an old run marked running, choose
**Recover interrupted run** after the native agent stops. Recovery reconciles
Core completion or pauses the run, withdrawing its specific queued continuation
if present. Inspect the session, reopen it if required, then explicitly resume.
An old runtime's turn completion never automatically starts another turn.
If native queue cleanup fails, the panel exposes **Retry continuation cleanup**
for a paused run or **Retry cancellation** for a cancelled run;
starting, confirming or rebinding work is disabled until cleanup succeeds.
Cancellation rechecks the final native state of each agent and retries a
failed verification once. Earlier transient errors do not keep cancellation
pending when the final checks verify that all native work has stopped.
Pause, cancel, recovery and cleanup controls remain available from native
execution metadata even if Core work records cannot be loaded.
If another native message or turn is pending at the continuation boundary,
execution pauses for review rather than assuming another completion event.
The server rechecks Core eligibility, native idle state, permissions and the
queue before continuation delivery. The public SDK does not currently expose
an atomic idle-only send; a native message arriving between the final check
and the send can still race with an already authorized queued continuation.
An idle stranded run can also be recovered explicitly.
An already delivered native message cannot be withdrawn; cancellation must
interrupt the active turn and verify the resulting native state.

### Project Queue

Open **Review Mission / Plan** to review the objective, document, checkout and
team. Confirming a proposal does not authorize execution. **Add to Queue**
authorizes the displayed confirmed Mission and Plan, preferring the existing
compatible team. **Queue with New Team** explicitly authorizes an independent
team when the entry reaches the head. An incompatible existing team requires
recovery or explicit new-team authorization. The reviewed execution roster
governs native deployment and subsequent collaborator assignments.
The project queue is persisted outside the repository, with FIFO ordering,
atomic drag reordering (or Move up/down), removal, pause and explicit resume.
Undispatched entries can also be removed from their Mission detail.

Desktop Review opens over the current workspace with a scrolling body and
fixed actions; narrow screens use the full-page review. The default Mission
list separates Execution, Queue and five recent completions. View history
opens paginated completed and archived records.

Before dispatch, the server rechecks the authorization and native execution
state. Changed objectives, plans or team configuration require a fresh review.
Completed, blocked and user-verification boundaries allow the next authorized
Mission only after native work stops. An unfinished Mission retains its team;
choose **Queue with New Team** for a successor in that case. Permission requests wait; denial, manual
pause/cancel and uncertain failures pause the queue. Ordinary tracked, staged
and untracked changes remain in the checkout and do not block dispatch.
Unresolved Git conflicts pause dispatch without modifying Git state. A queue
paused by the former dirty-checkout rule can be resumed without committing.

After a plugin or daemon restart, queued entries remain saved but require
explicit **Resume Queue**. An uncertain dispatch is reconciled against native
run identity and delivery acknowledgement; an unverified entry needs review
before it can be dispatched again. Completed compatible sessions may be reused
with a new run identity; unfinished Missions retain their original sessions.

## Configured collaborators

An activated Orchestrator can use `ramblings_create_collaborator` to create a
native child in the same workspace using the selected user or project Team.
It selects the configured role, exact provider/model and Skills through the
normal Paseo creation and open hooks; no separate collaborator registry exists.
The tool does not select a permission bypass mode, bind the child to the
Work Item, or create another primary role. Subsequent messaging and lifecycle
management use native Paseo capabilities. The Orchestrator retains ownership
of Mission and acceptance evidence.
An activated Conductor can use the same tool for bounded advisory assignments
to Explorer, Librarian or Oracle. Implementation roles are rejected for
Conductor by this tool. OpenCode Plan mode was verified to allow this
plugin-provided advisory tool; native permission settings remain authoritative.
If a collaborator's configuration changes after the parent opened, reopen
the parent to refresh its advertised team before creating that role.
Mission start checks the saved role's provider/model against the native agent
snapshot, and automatic continuation repeats that check. Existing sessions
without saved configuration resolve their selected team explicitly. Child
creation also checks the expected role configuration, including skills.
The session-open API does not expose the model for continuous enforcement.

## Limits

The editor has one active user team, optional project-specific copies and
a library of named portable presets. The composer SDK does not expose
the draft's working directory, so the project team choice is explicit.
Work state is local to the execution host.
Role instructions are guidance; native Paseo/harness permissions remain
authoritative. ACP/custom providers that cannot apply appended system
instructions are outside the supported set. OpenCode and the direct OMP
provider were exercised against real agents; other provider delivery paths require
individual verification. Role/model edits apply to new sessions; sessions
created with the current plugin retain their selected role configuration in metadata.
Older sessions without that metadata resolve the current team configuration.
Reopen an agent to refresh
instructions after changing its configuration or binding if needed.

Conductor sessions receive `ramblings_draft_work`, a dedicated tool for
listing, creating and reading project Work Items, reading/writing Brief and
Plan documents, proposing a Mission, and adding/editing/removing pending
checklist tasks agreed with the user. It does not require shell access,
confirm a Mission, or alter working/completed tasks or acceptance evidence.
Other roles do not receive it.
Native permissions still control product-file access.

The plugin reads Core role and skill assets, user team configuration and
project work records. Role/context instructions are sent to the selected agent
provider via Paseo. No separate agent registry or work database exists.

## Development

```sh
npm ci
npm run typecheck
npm test
```
