# ramblings-core module inventory

This is the canonical keep/remove/out-of-scope map for this repository.

## Keep in `ramblings-core`

### Commands

- `plugin/commands/office-hours.ts`
- `plugin/commands/write-brief.ts`
- `plugin/commands/write-plan.ts`
- `plugin/commands/start-work.ts`
- `plugin/commands/handoff.ts`
- `plugin/commands/resume-from-handoff.ts`
- `plugin/commands/archive.ts`
- `plugin/commands/create-integration.ts`

### Agents

- `plugin/agents/conductor.ts` — discussion and planning primary
- `plugin/agents/orchestrator.ts` — execution primary
- `plugin/agents/explorer.ts` — read-only repository and call-flow advisor
- `plugin/agents/librarian.ts` — read-only primary-source documentation advisor
- `plugin/agents/oracle.ts` — read-only high-cost decision and review advisor

### Skills

- `skills/ramblings-brainstorming/SKILL.md`
- `skills/ramblings-brief-writing/SKILL.md`
- `skills/ramblings-writing-plans/SKILL.md`
- `skills/ramblings-implementing-plans/SKILL.md`
- `skills/ramblings-handoff/SKILL.md`
- `skills/ramblings-resume-from-handoff/SKILL.md`
- `skills/ramblings-archive/SKILL.md`
- `skills/ramblings-integration-creator/SKILL.md`

### Runtime / helpers

- `plugin/start-work/*`
- `plugin/tools/start-work.ts`

### Core lifecycle

Default lifecycle for this package:

`brainstorm → brief → plan → execute → handoff/resume → archive`

Verification is part of this core boundary as a policy for completion evidence. Method families such as review, challenge, triage, investigation, testing-strategy, debug, or other specialist styles are intentionally not required by default.

### Execution-core contract

`ramblings-core` execution depends on these minimum elements only:

- a plan
- a checklist / execution-state artifact
- compact handoff/resume continuity
- archive hygiene
- verification evidence policy

This means the core package does **not** require:

- `ready-check`
- review flows
- investigation/debugging helper flows
- posture/method features such as TDD-specific or careful-mode behavior

Core handoff/resume stays minimal:

- restore the current objective quickly
- restore current task / status quickly
- restore the current execution phase quickly
- point back to plan/checklist source-of-truth artifacts

Core archive stays minimal:

- archive safely completed or cancelled work units
- keep archived artifacts out of active discovery
- allow startup cleanup to reduce active-surface noise and token cost

Core completion policy stays strict:

- completion must rely on observable evidence
- code edits alone are not enough to mark work complete

## Removed and out-of-scope surfaces

Historical removed-surface lists and the bounded-core rationale are in [removal notes](removal-notes.md). No removed items are preserved as dormant defaults.
