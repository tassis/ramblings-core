# Work storage

State is local and outside the repository:

```text
~/.local/state/ramblings/projects/<project-id>/<work-id>/
  work.json
  brief.md (optional)
  plan.md (optional)
```

XDG state, config and cache overrides are supported. Git project identity
derives from the canonical common Git directory; independent clones are distinct.
Non-Git identity derives from the selected canonical directory. Moving a project
does not automatically migrate its records. Work IDs are UUIDs.

`work.json` is the authoritative schema-versioned snapshot. Each structured
mutation increments its revision. An optional worktree binding can be explicitly
changed within the same project. Sessions keep their own item reference.

Mission proposals are separate from confirmed history. Confirmation appends
a revision and clears acceptance evidence; the last confirmed objective is
current. Core records the caller's confirmation assertion, not independent proof
of human approval. Checklist tasks may be revised by the primary agent and
optionally reference current acceptance criteria.

An optional `mission.manual_checks` map records current criterion-specific
requests for user verification (`reason`, `steps`, `expected`, `prior_evidence`,
`status`, and `observation` after submission). Missing maps in prior records
remain valid. Requests and results require an active confirmed objective, no
pending proposal and an exact Work Item revision. Confirmation clears the map
with acceptance evidence. Only a passed result records evidence, prefixed
with `User manual verification:`; a failed result retains the observation
without satisfying the criterion. Ordinary recording cannot overwrite a
manual check; a retry retains the previous failed observation in prior evidence,
and explicit evidence clearing removes its check. Core records the
caller's assertion of a user observation and does not itself authenticate the user.

Completion requires settled tasks and evidence for every confirmed acceptance
criterion, with no pending mission proposal. Checklist-only work may also
complete if all tasks are settled; an empty draft cannot complete.
Evidence is a recorded claim, not a test performed by Core.
Archive closes an item without implying success; previously completed items
retain their completion timestamp. Archived items remain readable and exportable.

Writers use an exclusive `.write.lock` directory, a revision check for structured
state, and same-directory temporary files with sync and rename. Brief and Plan
writes share the lock but have no independent revision history. On Linux this
provides atomic snapshot replacement for local filesystems. Lock contention
fails rather than silently overwriting another writer. After a crash, verify no
writer is running before manually removing an abandoned empty lock directory.
No automatic stale-lock removal, distributed synchronization, or exhaustive
event history is provided. Native macOS and Windows behavior is deferred.
