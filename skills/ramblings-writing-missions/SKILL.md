---
name: ramblings-writing-missions
description: Author mission context contracts for multi-phase work. Missions define phase intent, decision history, and alignment; plans/checklists define execution.
---

# Ramblings Writing Missions

Use this skill for multi-phase or coordination-heavy work that needs shared intent before writing plans.

## Contract (required)

- Missions are planning context only. 
- The checklist remains execution truth; mission artifacts are for phase alignment and handoff context.
- Keep mission format strict and avoid overlap with brief/plan tasks; this is the canonical mission schema.
- Canonical statuses: `not_started`, `in_progress`, `paused`, `complete`.
- Required sections are fixed.

## Required mission sections

1. `# [Mission Title] Mission`
2. `## Goal`
3. `## Success criteria`
4. `## Non-goals/constraints`
5. `## Current status`
6. `## Phase overview`
7. `## Progress summary`
8. `## Key decisions`
9. `## Related artifacts`
10. `## Resume here`

## Mission template

```markdown
# [Mission Title] Mission

## Goal

One outcome-level goal statement for the entire mission.

## Success criteria

- [ ] [mission-level measurable condition]

## Non-goals/constraints

- Non-goal: [what is explicitly out of scope]
- Constraint: [hard constraint]

## Current status

**Current status:** [not_started | in_progress | paused | complete]

- Phase in progress: [phase name]

## Phase overview

## Phase 1 — [Name]

**Outcome-level goal:**
- [ ] [outcome-level condition]

**Active plans:**
- `.ramblings/plans/...` (or `none`)

**Exit condition:**
- [explicit condition to move out of this phase]

## Phase 2 — [Name]

**Outcome-level goal:**
- [ ] [outcome-level condition]

**Active plans:**
- `.ramblings/plans/...` (or `none`)

**Exit condition:**
- [explicit condition to move out of this phase]

## Progress summary

- Completed phases: [which]
- Blocked: [why]
- Next phase: [next action]

## Key decisions

- [Decision] — [rationale]

## Related artifacts

- Parent / linked mission context: [if any]
- Linked plan(s): [paths]
- Checklist(s): [paths]

## Resume here

- Continue from: [Phase name + condition/action]
```

## Plan linkage (mandatory)

When planning inside a mission, the plan **must include** `Parent Mission` and `Parent Phase`.

These fields are context only. They must not alter checklist truth or completion logic.

## When to use

- Mission: phased alignment, dependency ordering, and shared context needed before detailed plans.
- Plan: execution-ready task sequencing with concrete files and verification.

## Routing

- If planning shape is unclear, route to `ramblings-brief-writing` first.
- If phased alignment is needed, use this skill to set mission structure.
- Once aligned, hand off to `ramblings-writing-plans` for implementation planning.
