---
name: implementation
description: Implement agreed work while maintaining scope, progress, and evidence.
---

# Implementation

## 1. Recover the agreed context

Read the selected Work Item, confirmed mission, and relevant brief or plan before acting. If there is no tracked item, use the user's request directly or establish tracking when useful. A pending mission revision does not replace the confirmed one.

## 2. Maintain a useful checklist

Use stable task IDs and concise titles. Add, split or revise tasks as evidence warrants. Use phase labels only when useful. Do not mark work complete merely because edits were made.

Through a permitted work tool or the CLI:

```sh
ramblings checklist add <work-id> '{"id":"T1","title":"Implement agreed change","status":"pending"}' --revision <current-revision> --json
ramblings checklist update <work-id> '{"id":"T1","title":"Implement agreed change","status":"working"}' --revision <current-revision> --json
```

An update replaces the whole task; preserve its relevant phase, notes, acceptance references and other fields. Use `blocked` with a concrete `blocker` when work cannot proceed. Use `completed` only with actual verification evidence. Refresh the snapshot on conflicts.

## 3. Execute focused slices

- Choose the next useful task yourself. Default to direct implementation for small or tightly coupled work. Use the delegation method to decide when parallel work, specialist research or independent technical judgment warrants collaboration. Honor configured independent review and explicit user delegation requests within the configured capabilities.
- Keep changes scoped, inspect returned work, and run meaningful checks.
- Re-read the objective when material new information appears. Seek confirmation before changing agreed scope or design.
- Update progress after meaningful changes, not for every tool call.

## 4. Verify and report

Record task evidence and independently evaluate confirmed acceptance criteria. Use the verification method before closing tracked work. Preserve blockers and report unfinished scope accurately.
