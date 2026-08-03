---
name: ramblings-integration-creator
description: Draft-only helper for extension pack authors to shape skill artifacts and optional advisory-agent guidance while preserving core ownership and skill-first behavior.
---

# Integration Creator

Use this as an authoring helper for new `ramblings` extension packs. It drafts artifacts; it does not run runtime behavior.

## Scope (authoring-only)

- Help authors decide what to specialize and which core phase(s) to hook into.
- Draft an extension `SKILL.md` when requested.
- Prefer skill-only extensions.
- Draft an advisory subagent prompt only when distinct permissions or context isolation are truly needed.
- Emit compact skill-first guidance while keeping core ownership explicit.
- Emit boundary reminders that core still owns lifecycle, artifacts, and `/start-work` semantics.

## Primary assumptions handling

- Ask for missing assumptions before drafting.
- If assumptions are missing, prefer a concise clarification set instead of guessing.
- Prefer the skill-only extension path by default; only draft an advisory subagent prompt when distinct permissions or context isolation cannot be handled by a skill alone.
- Output is intentionally minimal; do not generate unnecessary pack scaffolding.

## Output rules

1. State the target domain and extension goal.
2. State target phase(s) and extension shape.
   - prefer `ramblings-<domain>-<phase-or-role>` for skill names
   - use kebab-case
   - keep names literal and narrow
   - avoid broad names like `manager`, `system`, or `framework`
3. Provide explicit boundary guidance:
   - skill-first guidance where the match is clear
   - core ownership when extension signal is weak/missing
   - required handoff paths for generic behavior
4. Draft only the artifacts requested:
   - minimal `SKILL.md` section with name, description, and usage guidance
   - optional single advisory-agent draft only for distinct permissions or context isolation
5. End with a short verification checklist against the boundary.

## Extension paths supported

- **Skill-only extension path:** the helper can draft skill artifacts without agent changes.
- **Advisory-agent extension path (optional):** only when distinct permissions or context isolation are needed; state the bounded advisory role and keep it non-owning.
- Do not imply core runtime dependency on advisory agents.

## Required boundaries

- Keep `ramblings-core` ownership of lifecycle and lifecycle semantics unchanged.
- Do not define an extension registry, pack loader, dynamic runtime selector, or execution manager.
- Do not prescribe domain-specific runtime behavior; only draft the integration contract and prompts.

## Re-entry and completion signal

Completion is reached when the author has a minimal draft set matching their requested scope, explicit skill-first guidance, and a clear boundary statement that core remains the runtime owner.
