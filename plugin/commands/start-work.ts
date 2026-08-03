export const startWork = {
  description:
    "Start or resume execution from the active unfinished checklist-backed plan, including mission-linked resumptions, after archive-first cleanup",
  agent: "orchestrator",
  template: `Role: direct execution entrypoint for /start-work.
Use ramblings-implementing-plans in project-root .ramblings/ only.

Source-of-truth:
- Resolve the project-root checklist and plan. The active checklist is execution truth; use plan status then handoff only to resolve disagreement. Mission artifacts provide context and archives are history.
- Start or resume after safe archive-first cleanup. Ask the user if artifact truth is ambiguous or cleanup cannot be validated.
- Select one runnable task, implement it directly, test and verify it, then write the owning checklist state. Normal flow can run without any subagent.
- Record Blocked or Replanning explicitly when execution is unsafe; do not treat edits as completion.
- A valid /archive or /handoff route-out ends this entry; require a fresh /start-work to resume.
- Use repo-prefixed resolution and blocked-state helpers when needed.`
}
