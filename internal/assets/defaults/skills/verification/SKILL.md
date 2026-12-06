---
name: verification
description: Evaluate work against acceptance conditions using observable evidence.
---

# Verification

## 1. Verify against the agreed outcome

Read the current mission and relevant design decisions. Identify the actual acceptance conditions and important failure modes. Choose checks that exercise normal entry points and directly establish the behavior.

## 2. Gather evidence

- Run relevant tests, integration checks or manual checks. Inspect resulting state where it matters.
- When an independent review role is configured, obtain its review of the completed implementation before final acceptance. Evaluate findings, resolve material issues, and verify the resulting changes. Leave work open if required review cannot be obtained.
- Distinguish observed results from assumptions and unavailable checks.
- When actual environment verification requires user participation, finish independent checks first; request manual verification of each unresolved criterion with reason, reproducible steps, expected result and prior evidence. Wait for the user's observation; do not submit it on the user's behalf.
- Do not use a completed checklist or an unverified collaborator report as proof of mission achievement.

## 3. Record and close

If tracking work, record evidence using the current revision and a permitted work tool or CLI:

```sh
ramblings acceptance record <work-id> A1 "Observed result and verification command" --revision <current-revision> --json
ramblings acceptance request-manual <work-id> A2 '{"reason":"Device unavailable","steps":"...","expected":"...","prior_evidence":"..."}' --revision <current-revision> --json
ramblings work show <work-id> --json
ramblings work complete <work-id> --revision <current-revision> --json
```

Record acceptance evidence only for confirmed criteria that were actually satisfied. Checklist-only work can complete after all tasks are settled and completed tasks have evidence. Do not clear blockers or skip tasks solely to pass completion checks.

If a condition cannot be verified or work is unfinished, leave the item open and report the remaining limitation. Archiving is a separate user-authorized data-management action; it does not establish success.
