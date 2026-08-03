import assert from "node:assert/strict"
import { mkdtemp, mkdir, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "bun:test"
import { hashWorkUnitPlan, renderWorkUnitPlan } from "./plan"
import { createInitialWorkUnitState, withWorkUnitChecksum } from "./state"
import { rejectSymlinkPath, validatePlanInput, validateState, validateStateTransition, validateWorkUnit } from "./validate"

test("validates matching canonical plan and state", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ramblings-validate-"))
  const plan = planInput("valid-unit", "Deliver behavior")
  const text = renderWorkUnitPlan(plan)
  const state = createInitialWorkUnitState(plan, hashWorkUnitPlan(text), root)
  assert.equal((await validateWorkUnit(text, state, root)).plan.id, "valid-unit")
})

test("reports exact plan, checksum, parity, blocker, and terminal failures", () => {
  assert.throws(() => validatePlanInput({ ...planInput("unit", "Valid goal"), goal: "TBD" }), /placeholder/)
  assert.throws(() => validatePlanInput({ ...planInput("unit", "Valid goal"), tasks: [{ ...planInput("unit", "Valid goal").tasks[0]!, steps: [] }] }), /steps must contain/)
  const root = "/tmp/project"
  const plan = planInput("valid-unit", "Deliver")
  const text = renderWorkUnitPlan(plan)
  const initial = createInitialWorkUnitState(plan, hashWorkUnitPlan(text), root)
  assert.throws(() => validateState(plan, text, { ...initial, checksum: "bad" }, root), /checksum/)
  const blocked = withWorkUnitChecksum({ ...initial, tasks: [{ ...initial.tasks[0]!, status: "blocked" }] })
  assert.throws(() => validateState(plan, text, blocked, root), /blocked metadata/)
  const done = withWorkUnitChecksum({ ...initial, revision: 2, status: "done", tasks: [{ ...initial.tasks[0]!, status: "complete" }] })
  assert.throws(() => validateState(plan, text, done, root), /passed verification/)
  const unknown = withWorkUnitChecksum({ ...initial, legacy: true } as typeof initial)
  assert.throws(() => validateState(plan, text, unknown, root), /unknown field: legacy/)
})

test("enforces revisioned lifecycle and verification invalidation", () => {
  const root = "/tmp/project"
  const plan = planInput("transition-unit", "Transition safely")
  const text = renderWorkUnitPlan(plan)
  const initial = createInitialWorkUnitState(plan, hashWorkUnitPlan(text), root)
  const pending = withWorkUnitChecksum({
    ...initial,
    revision: 2,
    status: "paused",
    verification: { ...initial.verification, subject_revision: 2 },
    goal: { ...initial.goal, activation: "pending" },
  })
  const active = withWorkUnitChecksum({
    ...pending,
    revision: 3,
    status: "active",
    tasks: [{ ...initial.tasks[0]!, status: "in_progress" }],
    verification: { ...initial.verification, subject_revision: 3 },
    goal: { ...initial.goal, activation: "active" },
  })
  assert.doesNotThrow(() => validateStateTransition(initial, pending))
  assert.doesNotThrow(() => validateStateTransition(pending, active))
  assert.throws(() => validateStateTransition(pending, { ...active, revision: 4 }), /increment revision/)
  const regressed = withWorkUnitChecksum({
    ...active,
    revision: 4,
    tasks: [{ ...active.tasks[0]!, status: "not_started" }],
    verification: { ...active.verification, subject_revision: 4, status: "passed" },
  })
  assert.throws(() => validateStateTransition(active, regressed), /Invalid task|invalidate verification/)
})

test("requires worker ownership until validated collection", () => {
  const root = "/tmp/project"
  const plan = planInput("worker-unit", "Bind worker")
  const text = renderWorkUnitPlan(plan)
  const initial = createInitialWorkUnitState(plan, hashWorkUnitPlan(text), root)
  const worker = withWorkUnitChecksum({
    ...initial,
    revision: 2,
    status: "active",
    editor_owner: "worker:pi-1",
    tasks: [{ ...initial.tasks[0]!, status: "in_progress" }],
    verification: { ...initial.verification, subject_revision: 2 },
    goal: { ...initial.goal, activation: "not_required", objective_sync: "not_required", closure: "not_required" },
    implementation_worker: {
      backend: "task",
      status: "result_ready" as const,
      task_id: "task-1",
      external_agent_id: "pi-1",
      external_workspace_id: "workspace-1",
      allowed_paths: ["plugin/example.ts"],
      updated_at: new Date().toISOString(),
      result: "success",
      editor_owner: "worker:pi-1",
    },
  })
  validateState(plan, text, worker, root)
  const unsafeWorker = withWorkUnitChecksum({ ...worker, implementation_worker: { ...worker.implementation_worker!, allowed_paths: [""] } })
  assert.throws(() => validateState(plan, text, unsafeWorker, root), /allowed path is invalid/)
  for (const unsafePath of ["./.ramblings/work", ".ramblings\\work", "C:/project/file.ts"]) {
    const unsafe = withWorkUnitChecksum({ ...worker, implementation_worker: { ...worker.implementation_worker!, allowed_paths: [unsafePath] } })
    assert.throws(() => validateState(plan, text, unsafe, root), /allowed path is invalid/)
  }
  const removed = withWorkUnitChecksum({ ...worker, revision: 3, editor_owner: "session", implementation_worker: undefined, verification: { ...worker.verification, subject_revision: 3 } })
  assert.throws(() => validateStateTransition(worker, removed), /validated worker collection/)
  assert.throws(() => validateStateTransition(initial, worker), /start dispatch_pending/)
})

test("rejects inconsistent command evidence and malformed nested state", () => {
  const root = "/tmp/project"
  const plan = planInput("evidence-unit", "Verify strictly")
  const text = renderWorkUnitPlan(plan)
  const initial = createInitialWorkUnitState(plan, hashWorkUnitPlan(text), root)
  const invalidEvidence = withWorkUnitChecksum({
    ...initial,
    verification: {
      ...initial.verification,
      status: "passed" as const,
      evidence_summary: "command output",
      checks: [{ type: "command" as const, procedure: "bun test", exit_status: 1, outcome: "passed" as const, summary: "bad" }],
    },
  })
  assert.throws(() => validateState(plan, text, invalidEvidence, root), /outcome does not match exit_status/)
  const malformed = withWorkUnitChecksum({ ...initial, receipts: [null] } as unknown as typeof initial)
  assert.throws(() => validateState(plan, text, malformed, root), /receipt 0 must be an object/)
  const prematureClosure = withWorkUnitChecksum({ ...initial, status: "active", goal: { ...initial.goal, activation: "active", objective_sync: "confirmed", closure: "confirmed" } })
  assert.throws(() => validateState(plan, text, prematureClosure, root), /cannot have confirmed Goal closure/)
})

test("requires typed Goal receipts for reconciled lifecycle states", () => {
  const root = "/tmp/project"
  const plan = planInput("goal-unit", "Coordinate Goal")
  const text = renderWorkUnitPlan(plan)
  const initial = createInitialWorkUnitState(plan, hashWorkUnitPlan(text), root)
  const withoutReceipt = withWorkUnitChecksum({
    ...initial,
    revision: 2,
    status: "active",
    verification: { ...initial.verification, subject_revision: 2 },
    goal: { ...initial.goal, activation: "active" },
  })
  assert.throws(() => validateState(plan, text, withoutReceipt, root), /activation receipt/)
  const withReceipt = withWorkUnitChecksum({
    ...withoutReceipt,
    receipts: [{
      kind: "goal_activation" as const,
      timestamp: new Date().toISOString(),
      reference: "goal-history-1",
      goal_session_id: "session-1",
      objective: initial.goal.objective!,
      agent: "session",
      observed_status: "active" as const,
      history_reference: "goal-history-1",
    }],
  })
  assert.doesNotThrow(() => validateState(plan, text, withReceipt, root))
  const unknownReceipt = withWorkUnitChecksum({ ...initial, receipts: [{ kind: "unknown", timestamp: new Date().toISOString(), reference: "x" }] } as unknown as typeof initial)
  assert.throws(() => validateState(plan, text, unknownReceipt, root), /receipt kind is invalid/)
  const invalidPausedClosure = withWorkUnitChecksum({
    ...initial,
    status: "paused",
    goal: { ...initial.goal, activation: "active", closure: "confirmed" },
    receipts: [{
      kind: "goal_activation" as const,
      timestamp: new Date().toISOString(),
      reference: "goal-history-activation",
      goal_session_id: "session-2",
      objective: initial.goal.objective!,
      agent: "session",
      observed_status: "active" as const,
      history_reference: "goal-history-activation",
    }, {
      kind: "goal_closure" as const,
      timestamp: new Date().toISOString(),
      reference: "goal-history-2",
      goal_session_id: "session-2",
      objective: initial.goal.objective!,
      agent: "session",
      observed_status: "complete" as const,
      history_reference: "goal-history-2",
      closure_reason: "completion" as const,
      reason: "incorrect early completion",
    }],
  })
  assert.throws(() => validateState(plan, text, invalidPausedClosure, root), /Paused state cannot use a completion/)
})

test("permits revisioned done closure receipt bookkeeping without rebinding evidence", () => {
  const root = "/tmp/project"
  const plan = planInput("done-unit", "Close Goal")
  const text = renderWorkUnitPlan(plan)
  const initial = createInitialWorkUnitState(plan, hashWorkUnitPlan(text), root)
  const activation = {
    kind: "goal_activation" as const, timestamp: new Date().toISOString(), reference: "activation", goal_session_id: "session-done",
    objective: initial.goal.objective!, agent: "session", observed_status: "active" as const, history_reference: "activation",
  }
  const donePending = withWorkUnitChecksum({
    ...initial,
    revision: 2,
    status: "done" as const,
    tasks: [{ ...initial.tasks[0]!, status: "complete" as const }],
    verification: {
      status: "passed" as const, verified_plan_hash: initial.plan_hash, subject_revision: 1, physical_project_root: root,
      timestamp: new Date().toISOString(), evidence_summary: "tests passed",
      checks: [{ type: "command" as const, procedure: "bun test", exit_status: 0, outcome: "passed" as const, summary: "passed" }],
    },
    goal: { ...initial.goal, activation: "active" as const, closure: "pending" as const },
    receipts: [activation],
  })
  validateState(plan, text, donePending, root)
  const doneConfirmed = withWorkUnitChecksum({
    ...donePending,
    revision: 3,
    goal: { ...donePending.goal, closure: "confirmed" as const },
    receipts: [...donePending.receipts!, {
      kind: "goal_closure" as const, timestamp: new Date().toISOString(), reference: "closure", goal_session_id: "session-done",
      objective: initial.goal.objective!, agent: "session", observed_status: "complete" as const, history_reference: "closure",
      closure_reason: "completion" as const, reason: "verified complete",
    }],
  })
  validateState(plan, text, doneConfirmed, root)
  assert.doesNotThrow(() => validateStateTransition(donePending, doneConfirmed))
})

test("rejects symlinks inside a protected path", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ramblings-symlink-"))
  const outside = await mkdtemp(path.join(tmpdir(), "ramblings-outside-"))
  await mkdir(path.join(root, ".ramblings"))
  await symlink(outside, path.join(root, ".ramblings", "work"))
  await assert.rejects(rejectSymlinkPath(root, path.join(root, ".ramblings", "work", "unit")), /Symlink paths/)
})

test("full validation rejects symlinked canonical files", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ramblings-file-symlink-"))
  const plan = planInput("symlink-unit", "Reject links")
  const text = renderWorkUnitPlan(plan)
  const state = createInitialWorkUnitState(plan, hashWorkUnitPlan(text), root)
  const basedir = path.join(root, ".ramblings", "work", plan.id)
  await mkdir(basedir, { recursive: true })
  await symlink(path.join(root, "outside-plan.md"), path.join(basedir, "plan.md"))
  await assert.rejects(validateWorkUnit(text, state, root), /Symlink paths/)
})

function planInput(id: string, goal: string) {
  return {
    id,
    goal,
    risk: "Contract drift",
    approach: "Validate canonical state",
    verification: ["Run focused tests"],
    completion_criteria: ["Validation passes"],
    tasks: [{ id: "task-1", title: "Implement", steps: ["Implement behavior"], verification: ["Run tests"], completion_criteria: ["Behavior passes"] }],
  }
}
