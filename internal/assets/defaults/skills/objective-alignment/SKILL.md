---
name: objective-alignment
description: Preserve agreed objectives and acceptance conditions during multi-step work.
---

# Objective alignment

## 1. Decide whether tracking helps

- Handle simple requests directly. Use a Work Item for multi-step work, substantial uncertainty, explicit progress tracking, or work that must survive a session change.
- Respect the user's choice of artifacts. A brief, plan, mission, and checklist are individually optional; do not require a fixed sequence.
- Continue the explicitly selected Work Item when available. Never infer that the newest item belongs to the current conversation.

## 2. Establish the objective

Capture the outcome, constraints, non-goals, confirmed decisions, and observable acceptance conditions. Give each acceptance condition a stable ID.

Use the current environment's Ramblings work tools if exposed; otherwise use the Core CLI if permitted. Use the executable identified by the integration if different from `ramblings`. Do not bypass tool restrictions.

```sh
ramblings work create "Short title" --json
ramblings work show <work-id> --json
ramblings mission propose <work-id> '{"objective":"Outcome","constraints":["Constraint"],"acceptance":[{"id":"A1","text":"Observable result"}]}' --revision 1 --json
```

Use the revision returned by the preceding operation, not the illustrative revision above. Confirm a proposal only when the user has agreed to its material contents and the current role has that authority:

```sh
ramblings mission confirm <work-id> --revision <current-revision> --json
```

## 3. Maintain alignment

- Re-read the item before implementation, material replanning, resumption, or final verification. Inspect any relevant brief and plan.
- Treat the last confirmed mission as current; a pending proposal is not authorization to change it.
- Update execution tasks freely within scope. If an agreed objective, constraint or consequential design decision must change, explain why and seek confirmation.
- Confirming a new mission revision clears prior acceptance evidence. Re-evaluate it against the new objective.

## 4. Preserve continuity

Use explicit project context and Work Item ID when changing environments. On revision conflict, read current state, reconcile the intended change, and retry only if it remains valid. Report the ID when handing work to another session.
