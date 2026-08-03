---
name: ramblings-implementing-plans
description: Execute an existing `.ramblings` plan as the orchestrator under startup-resolved implementation ownership, keep verification meaningful, and synchronize checklist state.
---

# Ramblings Implementing Plans

Use this skill only when a plan has already been resolved and there is a checklist-directed execution target.
Mission-linked work follows a single rule: mission artifacts are context only; the active checklist remains the execution truth.

It is execution-orchestration guidance, not planning discovery and not a generic coding persona.

## Core principles

### 1) Checklist-first execution
- No execution without an active checklist.
- If checklist state is missing or unclear, normalize it first before broad execution.
- The checklist is the current execution truth (`status`, `next_action`, blockers, timestamps).
- It is execution-state, not a durable orchestration ledger.
- Mission-linked execution is resumable from the same active checklist path used for direct plans.
- Do not route active execution through missions/archives when the checklist is still active and runnable.

### 2) Small verified slices
- One active task at a time by default.
- Execute the smallest meaningful slice and avoid opportunistic redesign.
- Do not mix unrelated cleanup into planned work.
- Do not treat edits as completion evidence.

### 3) Replan instead of freelancing
- If the plan is stale/unsafe or assumptions change, update the plan or route back to planning.
- Do not silently diverge from the written plan.

### 4) Orchestrator owns execution state
- The orchestrator owns task choice, integration, verification, and checklist writeback.
- Implementation ownership follows the immutable startup policy: `orchestrator` means direct work, `paseo` requires the configured adapter, and `disabled` forbids implementation.
- Explorer, librarian, and oracle may provide read-only advisory results only through their startup-resolved routes; the orchestrator retains completion ownership.

### 5) Startup routing is authoritative
- Follow the route summary injected by the plugin; do not reread config or choose another provider/backend.
- Do not substitute direct work or native delegation when a Paseo route is selected.
- Until the Paseo adapter is available, record a Paseo-routed task as a visible blocker rather than bypassing policy.

## When to use

Use when:
- a plan plus checklist artifact already exists, or checklist can be normalized first;
- the work is to execute that plan safely and update progress truthfully.

Do not use for:
- initial requirement discovery/planning;
- unconverged design exploration;
- unplanned ad hoc coding.

## Execution method

- Select one runnable task and execute the smallest safe slice through its startup-resolved implementation owner.
- Implement directly only when the route assigns implementation to `orchestrator`.
- Use an advisory result only when bounded repository discovery, primary-source documentation, or high-cost review is needed and that advisor route is enabled.

## Execution flow

1. Read plan and active checklist.
2. Select the next task from the active checklist entry.
3. Check that the task is still valid and not already complete.
4. Execute the minimal slice.
5. Verify immediately.
6. Update checklist with outcome/blockers.
7. Continue, block, or re-plan.

## Re-entry posture

- Re-read completion criteria before retrying a task.
- Confirm whether the step is already done to avoid duplicate work.
- Record partial progress or genuine external blockers in checklist notes.

## Layering model

1. `/start-work` (or equivalent) resolves the active task.
2. The startup policy assigns implementation to the orchestrator, a configured Paseo worker, or disabled behavior.
3. Optional advisory results inform, but never own, integration or completion.
4. The orchestrator verifies the integrated outcome and writes live state back to the checklist.

## Replan / route out

- If plan assumptions materially break, use `ramblings-writing-plans`.
- If execution becomes investigation-heavy, use a debugging workflow.
- If explicit review is needed, use a review-capable workflow.

## Verification posture (completion gate)

- Run the task-specific checks from the plan.
- If automation is weak, perform minimal practical manual verification.
- Update checklist only after verification passes.
- Code edits alone never complete a task.

## Explicit retained execution constraints

- Retained: do not create commits unless the user explicitly asks.
- Retained: do not mix unrelated cleanup into planned work.

## Progress note format

```md
## Progress Update
- Completed: <task>
- Verified: <command / manual check>
- Checklist updated: <entry + outcome/blocker>
- Blocked / Changed: <issue or deviation>
- Next: <next task>
```
