---
name: delegation
description: Prepare bounded assignments and evaluate collaborator results when delegation is available.
---

# Delegation

Default to direct work if permitted. Use the active environment's configured capabilities only and honor explicit user delegation requests within those limits.

- Handle small features, bug fixes and tightly coupled changes directly, even when a team is configured.
- Consider delegating independent implementation slices with clear interfaces that can progress in parallel.
- Consider specialist collaborators for unfamiliar technology or substantial independent exploration.
- Seek independent technical judgment when it can materially improve a consequential decision, resolve persistent uncertainty about root causes or approaches, or challenge assumptions.
- When an independent review role is configured, require its review of completed implementation before final acceptance; arrange earlier review for high-risk changes when useful. If none is configured, verify directly and raise material review needs with the user.
- For discretionary delegation, compare the expected benefit against context transfer, waiting, rework, merging and verification costs. Avoid duplicate research and overlapping edits.
- Reuse suitable idle collaborators when the native environment supports it and their configuration and context still fit the assignment.

Supply objective, scope, constraints, expected output, and verification criteria. Inspect returned work and evidence, integrate it, and independently verify the outcome yourself. Acceptance responsibility remains with the primary agent. Do not assume a particular collaborator or tool exists.
