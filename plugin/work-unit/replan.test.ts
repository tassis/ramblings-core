import assert from "node:assert/strict"
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "bun:test"
import YAML from "yaml"
import { createWorkUnit } from "./create"
import { getWorkUnit } from "./get"
import { renderWorkUnitPlan } from "./plan"
import { deriveReplannedState, readReplanIntent, replanWorkUnit } from "./replan"
import { recoverReplan } from "./recover"
import { parseWorkUnitState, withWorkUnitChecksum } from "./state"
import { transitionWorkUnit } from "./transition"

test("publishes a confirmed forward-only replan and returns direct idempotent receipt", async () => {
  const fixture = await activeUnit("replan-unit")
  let confirmations = 0
  const input = {
    projectRoot: fixture.root,
    id: fixture.id,
    sessionId: "session",
    idempotencyKey: "replan-1",
    expectedRevision: 2,
    plan: replacementPlan(fixture.id),
    dispositions: [{ task_id: "task-1", disposition: "reset" as const }],
    confirm: async () => { confirmations += 1; return true },
  }
  const result = await replanWorkUnit(input)
  assert.equal(result.receipt.outcome, "committed")
  const state = parseWorkUnitState(await readFile(path.join(fixture.basedir, "state.yaml"), "utf8"))
  assert.equal(state.revision, 3)
  assert.equal(state.status, "replanning")
  assert.deepEqual(state.tasks.map((task) => [task.id, task.status]), [["task-1", "not_started"], ["task-2", "not_started"]])
  assert.equal(state.verification.status, "pending")
  assert.equal(state.goal.objective_sync, "not_required")
  const repeated = await replanWorkUnit(input)
  assert.equal(repeated.idempotent, true)
  assert.equal(confirmations, 1)
  await transitionWorkUnit({ projectRoot: fixture.root, id: fixture.id, sessionId: "session", idempotencyKey: "replan-finalize", expectedRevision: 3, action: { type: "replan_finalize_disabled", status: "active" } })
  assert.equal((await getWorkUnit(fixture.root, fixture.id)).kind, "resolved")
})

test("requires confirmation before creating replan control state", async () => {
  const fixture = await activeUnit("replan-denied-unit")
  await assert.rejects(replanWorkUnit({ projectRoot: fixture.root, id: fixture.id, sessionId: "session", idempotencyKey: "replan-denied", expectedRevision: 2, plan: replacementPlan(fixture.id), dispositions: [{ task_id: "task-1", disposition: "reset" }], confirm: async () => false }), /not granted/)
  assert.deepEqual(await readdir(path.join(fixture.basedir, ".transactions")), ["receipts"])
  assert.equal((await getWorkUnit(fixture.root, fixture.id)).kind, "resolved")
})

test("enforces explicit retain/reset/remove task dispositions", async () => {
  const fixture = await activeUnit("replan-disposition-unit")
  const current = parseWorkUnitState(await readFile(path.join(fixture.basedir, "state.yaml"), "utf8"))
  const completed = withWorkUnitChecksum({ ...current, status: "paused" as const, tasks: current.tasks.map((task) => ({ ...task, status: "complete" as const })) })
  const retained = deriveReplannedState(completed, replacementPlan(fixture.id), renderReplacement(fixture.id), [{ task_id: "task-1", disposition: "retain" }])
  assert.equal(retained.tasks[0]?.status, "complete")
  assert.throws(() => deriveReplannedState(current, replacementPlan(fixture.id), renderReplacement(fixture.id), [{ task_id: "task-1", disposition: "retain" }]), /unchanged completed task/)
  assert.throws(() => deriveReplannedState(current, replacementPlan(fixture.id), renderReplacement(fixture.id), []), /exactly one disposition/)
})

test("leaves phase-classified forward intents for every interrupted publication boundary", async () => {
  for (const phase of ["intent_written", "plan_written", "state_written", "receipt_written"] as const) {
    const fixture = await activeUnit(`replan-${phase.replaceAll("_", "-")}`)
    await assert.rejects(replanWorkUnit({ projectRoot: fixture.root, id: fixture.id, sessionId: "session", idempotencyKey: "replan-fault", expectedRevision: 2, plan: replacementPlan(fixture.id), dispositions: [{ task_id: "task-1", disposition: "reset" }], confirm: async () => true, faultAfterPhase: phase }), /Injected replan fault/)
    assert.equal((await getWorkUnit(fixture.root, fixture.id)).kind, "recovery-required")
    const intentName = (await readdir(path.join(fixture.basedir, ".transactions"))).find((name) => name.startsWith("replan-"))!
    const intent = await readReplanIntent(path.join(fixture.basedir, ".transactions", intentName))
    assert.equal(intent.phase, phase === "receipt_written" ? "state_written" : phase)
    const planText = await readFile(path.join(fixture.basedir, "plan.md"), "utf8")
    const state = parseWorkUnitState(await readFile(path.join(fixture.basedir, "state.yaml"), "utf8"))
    assert.equal(planText.includes("Replacement goal"), phase !== "intent_written")
    assert.equal(state.revision, phase === "state_written" || phase === "receipt_written" ? 3 : 2)
  }
})

test("recovers each classified replan position forward and discards only unpublished intent", async () => {
  const discarded = await interruptedReplan("recover-discard", "intent_written")
  const discardResult = await recoverReplan({ projectRoot: discarded.root, id: discarded.id, idempotencyKey: "replan-fault", action: "discard", confirm: async () => true })
  assert.equal(discardResult.receipt.outcome, "discarded")
  assert.equal(parseWorkUnitState(await readFile(path.join(discarded.basedir, "state.yaml"), "utf8")).revision, 2)

  for (const phase of ["intent_written", "plan_written"] as const) {
    const fixture = await interruptedReplan(`recover-${phase.replaceAll("_", "-")}`, phase)
    let confirmations = 0
    const result = await recoverReplan({ projectRoot: fixture.root, id: fixture.id, idempotencyKey: "replan-fault", action: "resume", confirm: async () => { confirmations += 1; return true } })
    assert.equal(result.receipt.outcome, "committed")
    assert.equal(confirmations, 1)
    assert.equal(parseWorkUnitState(await readFile(path.join(fixture.basedir, "state.yaml"), "utf8")).revision, 3)
  }

  for (const phase of ["state_written", "receipt_written"] as const) {
    const fixture = await interruptedReplan(`recover-${phase.replaceAll("_", "-")}`, phase)
    const result = await recoverReplan({ projectRoot: fixture.root, id: fixture.id, idempotencyKey: "replan-fault", action: "resume" })
    assert.equal(result.receipt.outcome, "committed")
    assert.deepEqual(await readdir(path.join(fixture.basedir, ".transactions")), ["receipts"])
    const repeated = await recoverReplan({ projectRoot: fixture.root, id: fixture.id, idempotencyKey: "replan-fault", action: "resume" })
    assert.equal(repeated.idempotent, true)
  }
})

test("rejects original-plan/after-state replan combinations", async () => {
  const fixture = await activeUnit("recover-mixed")
  const originalPlanText = await readFile(path.join(fixture.basedir, "plan.md"), "utf8")
  await assert.rejects(replanWorkUnit({ projectRoot: fixture.root, id: fixture.id, sessionId: "session", idempotencyKey: "replan-fault", expectedRevision: 2, plan: replacementPlan(fixture.id), dispositions: [{ task_id: "task-1", disposition: "reset" }], confirm: async () => true, faultAfterPhase: "state_written" }), /Injected replan fault/)
  await writeFile(path.join(fixture.basedir, "plan.md"), originalPlanText)
  await assert.rejects(recoverReplan({ projectRoot: fixture.root, id: fixture.id, idempotencyKey: "replan-fault", action: "resume" }), /ambiguous.*quarantine/)
})

async function activeUnit(id: string) {
  const root = await mkdtemp(path.join(tmpdir(), "ramblings-replan-"))
  const created = await createWorkUnit({ projectRoot: root, goalEnabled: false, plan: originalPlan(id) })
  await transitionWorkUnit({ projectRoot: root, id, sessionId: "session", idempotencyKey: "activate", expectedRevision: 1, action: { type: "activate" } })
  return { root, id, basedir: created.basedir }
}

async function interruptedReplan(id: string, phase: "intent_written" | "plan_written" | "state_written" | "receipt_written") {
  const fixture = await activeUnit(id)
  await assert.rejects(replanWorkUnit({ projectRoot: fixture.root, id, sessionId: "session", idempotencyKey: "replan-fault", expectedRevision: 2, plan: replacementPlan(id), dispositions: [{ task_id: "task-1", disposition: "reset" }], confirm: async () => true, faultAfterPhase: phase }), /Injected replan fault/)
  return fixture
}

function originalPlan(id: string) {
  return { id, goal: "Original goal", risk: "Plan may change", approach: "Start with one task", verification: ["Inspect state"], completion_criteria: ["Plan is current"], tasks: [{ id: "task-1", title: "Existing task", steps: ["Work"], verification: ["Check"], completion_criteria: ["Done"] }] }
}

function replacementPlan(id: string) {
  return { id, goal: "Replacement goal", risk: "Task migration may be wrong", approach: "Reset old work and add one task", verification: ["Inspect replacement state"], completion_criteria: ["Replacement plan is current"], tasks: [{ id: "task-1", title: "Existing task", steps: ["Retry work"], verification: ["Check retry"], completion_criteria: ["Retried"] }, { id: "task-2", title: "New task", steps: ["Do new work"], verification: ["Check new work"], completion_criteria: ["New work done"] }] }
}

function renderReplacement(id: string) {
  return renderWorkUnitPlan(replacementPlan(id))
}
