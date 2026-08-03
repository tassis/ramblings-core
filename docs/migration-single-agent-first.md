# Single-Agent-First Migration

Ramblings now defaults to direct, checklist-backed execution by one primary agent.

## Roles and routing

- `conductor` is the discussion and planning primary.
- `orchestrator` is the execution primary.
- `/start-work` routes to `orchestrator`.
- `explorer`, `librarian`, and `oracle` are optional read-only, non-owning advisors.

The default is single-agent-first: the orchestrator implements, integrates, verifies, and updates the checklist. Advisory findings may inform that work but do not own completion.

## Removed runtime dependency

Ramblings no longer depends on lane state or the Background Job Board. Existing checklist truth, verification evidence, handoff/resume, and archive behavior remain the workflow source of truth.

## Configuration and slim

The plugin creates a missing `ramblings.config.json` with native-only defaults but never rewrites an existing file. It preserves same-name user command entries and unrelated same-name agent fields.

This migration does not remove slim itself. If you remove slim, assess unrelated hooks and features that may be affected in your environment.
