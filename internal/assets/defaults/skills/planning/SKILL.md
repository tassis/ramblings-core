---
name: planning
description: Develop a concrete implementation approach and verification strategy for agreed work.
---

# Planning

## 1. Understand the work

Read the agreed objective, design decisions and relevant brief. Inspect the actual code and dependencies before prescribing changes. Identify assumptions that could materially change the approach.

## 2. Propose a proportionate approach

- Describe the technical strategy, affected files or boundaries, risks, and verification.
- Prefer existing patterns and the smallest viable change.
- Use the checklist for actionable tasks; do not duplicate it in the plan.
- If the user explicitly skips planning, preserve the applicable objective and proceed without a plan document.

## 3. Record when requested

Use the selected Work Item and a permitted work tool or CLI:

```sh
ramblings work show <work-id> --json
ramblings artifact write <work-id> plan '<Markdown content>' --json
ramblings artifact show <work-id> plan --json
```

Verify the saved plan references the current objective and defines observable success. Ask for review when expected. Material departures from a confirmed plan require renewed discussion; routine execution details remain flexible.
