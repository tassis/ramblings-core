---
name: brief-writing
description: Record converged discussion, design decisions, rationale, and open questions.
---

# Brief writing

## 1. Capture the discussion

Use a brief when the user wants a durable record of the discussion or design direction. Summarize:

- Goal and context.
- Scope, constraints and non-goals.
- Chosen direction and rationale.
- Alternatives considered and material tradeoffs.
- Open questions and next step.

Distinguish confirmed decisions from proposals. Do not turn uncertain details into commitments.

## 2. Save the draft

If a Work Item is selected, use it. Otherwise create one when the user wants the brief persisted. Use a permitted work tool or the CLI:

```sh
ramblings work create "Discussion title" --json
ramblings artifact write <work-id> brief '<Markdown content>' --json
ramblings artifact show <work-id> brief --json
```

Pass the actual Markdown as one argument. Read back the saved content to establish that it was recorded. Do not create a duplicate repository-local brief unless the user specifically requests an independent project document.

## 3. Stop at the agreed boundary

A brief is not execution authorization. Report the Work Item ID, the main decisions, and any remaining question. Move into planning or implementation only when the user requests it.
