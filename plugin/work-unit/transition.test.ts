import assert from "node:assert/strict"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "bun:test"
import { createWorkUnit } from "./create"
import { getWorkUnit } from "./get"
import { hashWorkUnitPlan, renderWorkUnitPlan } from "./plan"
import { createInitialWorkUnitState, withWorkUnitChecksum } from "./state"
import { deriveNonTerminalTransition, transitionWorkUnit, type NonTerminalTransitionAction } from "./transition"
import { validateState } from "./validate"

test("executes the closed task lifecycle and derives unit outcomes", async () => {
  const fixture = await unit("lifecycle-unit", 1)
  const actions: NonTerminalTransitionAction[] = [
    { type: "activate" },
    { type: "task_start", task_id: "task-1" },
    { type: "task_block", task_id: "task-1", blocked_by: "Missing input", unblock_when: "Input arrives", next_action: "Ask user" },
    { type: "task_unblock", task_id: "task-1" },
    { type: "task_start", task_id: "task-1" },
    { type: "task_complete", task_id: "task-1", next_action: "Verify plan" },
    { type: "verification_record", checks: [{ type: "command", procedure: "bun test", exit_status: 0, outcome: "passed", summary: "tests passed" }], evidence_summary: "Focused tests pass" },
    { type: "done" },
  ]
  let revision = 1
  for (const [index, action] of actions.entries()) {
    const result = await transitionWorkUnit({ projectRoot: fixture.root, id: fixture.id, sessionId: "session", idempotencyKey: `action-${index}`, expectedRevision: revision, action, now: () => new Date(`2026-08-24T00:00:0${index}.000Z`) })
    assert.equal(result.receipt.resulting_revision, ++revision)
  }
  const resolved = await getWorkUnit(fixture.root, fixture.id)
  assert.equal(resolved.kind, "resolved")
  if (resolved.kind !== "resolved") return
  assert.equal(resolved.state.status, "done")
  assert.equal(resolved.state.tasks[0]?.status, "complete")
  assert.equal(resolved.state.tasks[0]?.next_action, "Verify plan")
  assert.equal(resolved.state.tasks[0]?.blocked_by, undefined)
  assert.equal(resolved.state.verification.status, "passed")
  assert.equal(resolved.state.verification.subject_revision + 1, resolved.state.revision)
})

test("blocked work remains active when another task is runnable", () => {
  const initial = initialState("two-task-unit", 2)
  const active = deriveNonTerminalTransition(initial, { type: "activate" }, "2026-08-24T00:00:00.000Z")
  const started = deriveNonTerminalTransition(active, { type: "task_start", task_id: "task-1" }, "2026-08-24T00:00:01.000Z")
  const blocked = deriveNonTerminalTransition(started, { type: "task_block", task_id: "task-1", blocked_by: "Dependency", unblock_when: "Ready", next_action: "Start task 2" }, "2026-08-24T00:00:02.000Z")
  assert.equal(blocked.status, "active")
  assert.equal(blocked.tasks[1]?.status, "not_started")
})

test("pause is explicit and cannot hide an in-progress task", () => {
  const initial = initialState("pause-unit", 1)
  const active = deriveNonTerminalTransition(initial, { type: "activate" }, "2026-08-24T00:00:00.000Z")
  const paused = deriveNonTerminalTransition(active, { type: "pause" }, "2026-08-24T00:00:01.000Z")
  assert.equal(paused.status, "paused")
  const started = deriveNonTerminalTransition(active, { type: "task_start", task_id: "task-1" }, "2026-08-24T00:00:01.000Z")
  assert.throws(() => deriveNonTerminalTransition(started, { type: "pause" }, "2026-08-24T00:00:02.000Z"), /block or complete/)
})

test("rejects invalid action preconditions and pending Goal sagas", () => {
  const initial = initialState("invalid-unit", 1)
  assert.throws(() => deriveNonTerminalTransition(initial, { type: "task_start", task_id: "task-1" }, "2026-08-24T00:00:00.000Z"), /requires active or paused/)
  assert.throws(() => deriveNonTerminalTransition(initial, { type: "task_complete", task_id: "task-1" }, "2026-08-24T00:00:00.000Z"), /requires in_progress/)
  assert.throws(() => deriveNonTerminalTransition(initial, { type: "task_block", task_id: "task-1", blocked_by: "", unblock_when: "Ready", next_action: "Retry" }, "2026-08-24T00:00:00.000Z"), /blocked_by/)
  assert.throws(() => deriveNonTerminalTransition({ ...initial, goal: { ...initial.goal, objective_sync: "pending" } }, { type: "activate" }, "2026-08-24T00:00:00.000Z"), /pending Goal objective-sync saga/)
})

test("repeated action key returns its original receipt and mismatched action conflicts", async () => {
  const fixture = await unit("idempotent-action-unit", 1)
  const input = { projectRoot: fixture.root, id: fixture.id, sessionId: "session", idempotencyKey: "activate-1", expectedRevision: 1, action: { type: "activate" } as const }
  const first = await transitionWorkUnit(input)
  const repeated = await transitionWorkUnit(input)
  assert.equal(repeated.idempotent, true)
  assert.deepEqual(repeated.receipt, first.receipt)
  await assert.rejects(transitionWorkUnit({ ...input, action: { type: "pause" } }), /different request/)
})

test("preserves verification only through adjacent done and Goal closure revisions", () => {
  const input = plan("goal-terminal-unit", 1)
  const root = "/tmp/goal-terminal-unit"
  const text = renderWorkUnitPlan(input)
  const initial = createInitialWorkUnitState(input, hashWorkUnitPlan(text), root)
  const activation = {
    kind: "goal_activation" as const,
    timestamp: "2026-08-24T00:00:00.000Z",
    reference: "activation-history",
    goal_session_id: "goal-session",
    objective: initial.goal.objective!,
    agent: "session",
    observed_status: "active" as const,
    history_reference: "activation-history",
  }
  const verified = withWorkUnitChecksum({
    ...initial,
    revision: 2,
    status: "verifying" as const,
    tasks: initial.tasks.map((task) => ({ ...task, status: "complete" as const })),
    verification: {
      status: "passed" as const,
      verified_plan_hash: initial.plan_hash,
      subject_revision: 2,
      physical_project_root: root,
      timestamp: "2026-08-24T00:00:01.000Z",
      checks: [{ type: "manual" as const, procedure: "Inspect output", outcome: "passed" as const, summary: "Output is correct" }],
      evidence_summary: "Manual verification passed",
    },
    goal: { ...initial.goal, activation: "active" as const },
    receipts: [activation],
  })
  const done = deriveNonTerminalTransition(verified, { type: "done" }, "2026-08-24T00:00:02.000Z")
  assert.equal(done.revision, 3)
  assert.equal(done.verification, verified.verification)
  assert.equal(done.goal.closure, "pending")
  validateState(input, text, done, root)
  const closed = deriveNonTerminalTransition(done, { type: "goal_closure_confirm", goal_session_id: "goal-session", objective: initial.goal.objective!, agent: "session", history_reference: "closure-history", reason: "Verified complete" }, "2026-08-24T00:00:03.000Z")
  assert.equal(closed.revision, 4)
  assert.equal(closed.verification, verified.verification)
  assert.equal(closed.verification.subject_revision, closed.revision - 2)
  validateState(input, text, closed, root)
})

test("verification invalidation clears stale checks and rebinds revision", () => {
  const initial = initialState("invalidate-unit", 1)
  const active = deriveNonTerminalTransition(initial, { type: "activate" }, "2026-08-24T00:00:00.000Z")
  const started = deriveNonTerminalTransition(active, { type: "task_start", task_id: "task-1" }, "2026-08-24T00:00:01.000Z")
  const verifying = deriveNonTerminalTransition(started, { type: "task_complete", task_id: "task-1" }, "2026-08-24T00:00:02.000Z")
  const passed = deriveNonTerminalTransition(verifying, { type: "verification_record", checks: [{ type: "manual", procedure: "Inspect", outcome: "passed", summary: "Correct" }], evidence_summary: "Passed" }, "2026-08-24T00:00:03.000Z")
  const invalidated = deriveNonTerminalTransition(passed, { type: "verification_invalidate" }, "2026-08-24T00:00:04.000Z")
  assert.equal(invalidated.verification.status, "pending")
  assert.deepEqual(invalidated.verification.checks, [])
  assert.equal(invalidated.verification.subject_revision, invalidated.revision)
  assert.throws(() => deriveNonTerminalTransition(invalidated, { type: "done" }, "2026-08-24T00:00:05.000Z"), /passed verification/)
  const paused = deriveNonTerminalTransition(passed, { type: "pause" }, "2026-08-24T00:00:04.000Z")
  assert.equal(paused.verification.status, "pending")
})

test("records Goal activation and blocker closure through pending-confirmed sagas", () => {
  const input = plan("blocker-goal-unit", 1)
  const root = "/tmp/blocker-goal-unit"
  const text = renderWorkUnitPlan(input)
  const initial = createInitialWorkUnitState(input, hashWorkUnitPlan(text), root)
  const pending = deriveNonTerminalTransition(initial, { type: "goal_activation_pending" }, "2026-08-24T00:00:00.000Z")
  assert.equal(pending.status, "paused")
  assert.equal(pending.goal.activation, "pending")
  const active = deriveNonTerminalTransition(pending, { type: "goal_activation_confirm", goal_session_id: "goal-blocker", objective: initial.goal.objective!, agent: "session", history_reference: "activation-history" }, "2026-08-24T00:00:01.000Z")
  validateState(input, text, active, root)
  const started = deriveNonTerminalTransition(active, { type: "task_start", task_id: "task-1" }, "2026-08-24T00:00:02.000Z")
  const blocked = deriveNonTerminalTransition(started, { type: "task_block", task_id: "task-1", blocked_by: "External dependency", unblock_when: "Dependency is available", next_action: "Wait for dependency" }, "2026-08-24T00:00:03.000Z")
  const closurePending = deriveNonTerminalTransition(blocked, { type: "blocker_closure_pending" }, "2026-08-24T00:00:04.000Z")
  assert.equal(closurePending.goal.closure, "pending")
  const closed = deriveNonTerminalTransition(closurePending, { type: "blocker_closure_confirm", goal_session_id: "goal-blocker", objective: initial.goal.objective!, agent: "session", history_reference: "closure-history", reason: "External dependency unavailable" }, "2026-08-24T00:00:05.000Z")
  assert.equal(closed.goal.closure, "confirmed")
  assert.equal(closed.status, "paused")
  validateState(input, text, closed, root)
})

test("prepares, closes, and finalizes enabled cancellation", () => {
  const input = plan("cancel-goal-unit", 1)
  const root = "/tmp/cancel-goal-unit"
  const text = renderWorkUnitPlan(input)
  const initial = createInitialWorkUnitState(input, hashWorkUnitPlan(text), root)
  const pending = deriveNonTerminalTransition(initial, { type: "goal_activation_pending" }, "2026-08-24T00:00:00.000Z")
  const active = deriveNonTerminalTransition(pending, { type: "goal_activation_confirm", goal_session_id: "goal-cancel", objective: initial.goal.objective!, agent: "session", history_reference: "activation" }, "2026-08-24T00:00:01.000Z")
  const prepared = deriveNonTerminalTransition(active, { type: "cancellation_prepare", reason: "User cancelled", actor: "user" }, "2026-08-24T00:00:02.000Z")
  assert.equal(prepared.tasks[0]?.status, "cancelled")
  assert.equal(prepared.goal.closure, "pending")
  const closed = deriveNonTerminalTransition(prepared, { type: "cancellation_closure_confirm", goal_session_id: "goal-cancel", objective: initial.goal.objective!, agent: "session", history_reference: "cancel-closure" }, "2026-08-24T00:00:03.000Z")
  const cancelled = deriveNonTerminalTransition(closed, { type: "cancellation_finalize" }, "2026-08-24T00:00:04.000Z")
  assert.equal(cancelled.status, "cancelled")
  assert.equal(cancelled.cancellation?.reason, "User cancelled")
  validateState(input, text, cancelled, root)
})

test("finalizes disabled-mode cancellation without Goal receipts", () => {
  const input = plan("cancel-disabled-unit", 1)
  const root = "/tmp/cancel-disabled-unit"
  const text = renderWorkUnitPlan(input)
  const initial = createWorkUnitStateForTest(input, root)
  const prepared = deriveNonTerminalTransition(initial, { type: "cancellation_prepare", reason: "No longer needed", actor: "user" }, "2026-08-24T00:00:00.000Z")
  assert.equal(prepared.goal.closure, "not_required")
  const cancelled = deriveNonTerminalTransition(prepared, { type: "cancellation_finalize" }, "2026-08-24T00:00:01.000Z")
  assert.equal(cancelled.receipts, undefined)
  validateState(input, text, cancelled, root)
})

test("confirms replanned Goal objective and exits replanning", () => {
  const input = plan("sync-goal-unit", 1)
  const root = "/tmp/sync-goal-unit"
  const text = renderWorkUnitPlan(input)
  const initial = createInitialWorkUnitState(input, hashWorkUnitPlan(text), root)
  const activation = {
    kind: "goal_activation" as const, timestamp: "2026-08-24T00:00:00.000Z", reference: "activation", goal_session_id: "goal-sync",
    objective: initial.goal.objective!, agent: "session", observed_status: "active" as const, history_reference: "activation",
  }
  const replanning = withWorkUnitChecksum({ ...initial, revision: 2, status: "replanning" as const, verification: { ...initial.verification, subject_revision: 2 }, goal: { ...initial.goal, activation: "active" as const, objective_sync: "pending" as const }, receipts: [activation] })
  const synced = deriveNonTerminalTransition(replanning, { type: "goal_objective_sync_confirm", goal_session_id: "goal-sync", objective: initial.goal.objective!, agent: "session", observed_status: "active", history_reference: "sync-history" }, "2026-08-24T00:00:01.000Z")
  assert.equal(synced.status, "active")
  assert.equal(synced.goal.objective_sync, "confirmed")
  validateState(input, text, synced, root)
})

async function unit(id: string, taskCount: number) {
  const root = await mkdtemp(path.join(tmpdir(), "ramblings-transition-"))
  await createWorkUnit({ projectRoot: root, goalEnabled: false, plan: plan(id, taskCount) })
  return { root, id }
}

function initialState(id: string, taskCount: number) {
  return createWorkUnitStateForTest(plan(id, taskCount), `/tmp/${id}`)
}

function createWorkUnitStateForTest(input: ReturnType<typeof plan>, root: string) {
  const text = renderWorkUnitPlan(input)
  const state = createInitialWorkUnitState(input, hashWorkUnitPlan(text), root)
  return { ...state, goal: { ...state.goal, activation: "not_required" as const, objective_sync: "not_required" as const, closure: "not_required" as const } }
}

function plan(id: string, taskCount: number) {
  return { id, goal: "Apply closed transitions", risk: "Invalid actions may corrupt state", approach: "Derive state from discriminated actions", verification: ["Run transition tests"], completion_criteria: ["Only valid actions commit"], tasks: Array.from({ length: taskCount }, (_, index) => ({ id: `task-${index + 1}`, title: `Task ${index + 1}`, steps: ["Change state"], verification: ["Read state"], completion_criteria: ["State validates"] })) }
}
