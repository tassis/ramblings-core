---
name: mission-writing
description: Turn agreed discussion into a clear, reviewable Mission proposal and prepare it for handoff.
---

# Mission writing

## 1. Decide whether a Mission is needed

Use a Mission when the user wants tracked work with an agreed outcome and
observable acceptance conditions. Continue the explicitly selected Work Item
when one exists. Create a new item only when the user wants separate tracked
work; do not assume the most recent item belongs to this discussion.

## 2. Capture the agreement

Before proposing a Mission, distinguish confirmed requirements and decisions
from assumptions and open questions. Resolve uncertainty that materially
affects scope or acceptance.

Write the proposal with:

- **Objective:** the intended outcome, stated concretely.
- **Constraints:** requirements that must remain true.
- **Non-goals:** consequential exclusions from scope.
- **Decisions:** agreed design choices and rationale where relevant.
- **Acceptance:** observable conditions that establish the outcome, each
  with a stable ID and enough detail for independent verification.

Acceptance conditions describe results rather than merely activities. Include
relevant existing behavior that must be preserved. Avoid prescribing
implementation details that the user has not agreed are necessary.

Keep longer discussion context in a Brief and an agreed technical approach
in a Plan when useful. These documents are optional.

## 3. Persist the proposal

Use the environment's permitted Ramblings work tool or Core CLI. Read the
current Work Item and use its returned revision when proposing a Mission.
Read back the proposal after saving it. If the revision changed, reconcile
the current state before retrying.

An initial checklist may capture agreed milestones. Leave detailed execution
tasks and their evidence to the execution role. Do not mark work complete or
invent acceptance evidence during discussion.

## 4. Prepare the handoff

Present the Work Item ID, proposed objective, constraints, acceptance
conditions, and remaining material questions. A proposal is ready for review
when the execution role can understand the intended outcome without needing
to reconstruct the discussion.

Ask the user to review and explicitly confirm the Mission through the
available interface. A draft or confirmed Mission does not itself authorize
starting execution; follow the integration's explicit handoff mechanism.
