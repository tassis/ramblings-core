# Skills

`ramblings-core` keeps only the workflow skills required for the canonical lifecycle.

For command-first entrypoints, see [`docs/commands.md`](commands.md).

## Core skill set

- [`ramblings-brainstorming`](../skills/ramblings-brainstorming/SKILL.md)
- [`ramblings-brief-writing`](../skills/ramblings-brief-writing/SKILL.md)
- [`ramblings-writing-missions`](../skills/ramblings-writing-missions/SKILL.md)
- [`ramblings-writing-plans`](../skills/ramblings-writing-plans/SKILL.md)
- [`ramblings-implementing-plans`](../skills/ramblings-implementing-plans/SKILL.md)
- [`ramblings-handoff`](../skills/ramblings-handoff/SKILL.md)
- [`ramblings-resume-from-handoff`](../skills/ramblings-resume-from-handoff/SKILL.md)
- [`ramblings-archive`](../skills/ramblings-archive/SKILL.md)
- [`ramblings-integration-creator`](../skills/ramblings-integration-creator/SKILL.md)

### Routing guide (core only)

- shape options / discuss → `ramblings-brainstorming`
- shape converged → `ramblings-brief-writing`
- need phased coordination/context contract → `ramblings-writing-missions`
- need implementation tasks → `ramblings-writing-plans`
- execute plan → `ramblings-implementing-plans`
- transfer context → `ramblings-handoff`
- resume context → `ramblings-resume-from-handoff`
- cleanup completed work → `ramblings-archive`
- author extension pack drafts → `ramblings-integration-creator`

## Verification policy in skills

Core completion behavior is evidence-backed. Skills in this package should preserve durable references and execution signals so completion can be validated from the artifacts they help produce.

## Non-core work (out of scope for this package)

The following workflow families are intentionally excluded from this package and are intended only as follow-on workflow packs:

- review/challenge/grill/reviewer orchestration
- readiness/reporting (`ready-check`-style)
- investigation/debugging and testing-strategy workflows
- triage/prototype/careful/posture modes

## Extension-pack integration vocabulary

Future follow-on packs should connect to `ramblings-core` using one of these shapes:

- **phase replacement**: prefer an extension skill instead of the generic core phase when the match is clear;
- **phase overlay**: keep the core phase but add stronger domain-specific posture or structure;
- **advisory input**: provide bounded read-only findings without changing execution ownership;
- **route-out workflow**: become an optional next-skill / external workflow when the work clearly leaves core scope.

`ramblings-integration-creator` is explicitly an authoring helper:

- It can draft extension skills and, only when distinct permissions or context isolation are needed, a single advisory agent.
- Advisory agents are optional and non-owning; core remains the fallback.
- It does not add new runtime lifecycle phases or ownership.

These are follow-on integration types, not changes to core artifact semantics.

See [single-agent-first migration](migration-single-agent-first.md) for upgrade notes.
