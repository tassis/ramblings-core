import assert from "node:assert/strict"
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "bun:test"
import YAML from "yaml"
import { createWorkUnit } from "./create"
import { getWorkUnit } from "./get"
import { recoverStateMutation } from "./recover"
import { withWorkUnitChecksum } from "./state"
import { runMutationTransaction } from "./transaction"

test("finalizes an exact published after-state without restoring old content", async () => {
  const fixture = await interrupted("finalize-unit", "state_written")
  const recovered = await recoverStateMutation({ projectRoot: fixture.root, id: "finalize-unit", idempotencyKey: "operation-1", action: "finalize" })
  assert.equal(recovered.receipt.outcome, "committed")
  assert.equal(recovered.receipt.resulting_revision, 2)
  assert.equal(YAML.parse(await readFile(path.join(fixture.basedir, "state.yaml"), "utf8")).revision, 2)
  assert.deepEqual(await readdir(path.join(fixture.basedir, ".transactions")), ["receipts"])
  assert.equal((await getWorkUnit(fixture.root, "finalize-unit")).kind, "resolved")
})

test("discards only an unpublished classified intent and preserves a permanent outcome", async () => {
  const fixture = await interrupted("discard-unit", "intent_written")
  let confirmations = 0
  const recovered = await recoverStateMutation({ projectRoot: fixture.root, id: "discard-unit", idempotencyKey: "operation-1", action: "discard", confirmDiscard: async () => { confirmations += 1; return true } })
  assert.equal(recovered.receipt.outcome, "discarded")
  assert.equal(recovered.receipt.previous_state_hash, recovered.receipt.resulting_state_hash)
  assert.equal(YAML.parse(await readFile(path.join(fixture.basedir, "state.yaml"), "utf8")).revision, 1)
  assert.equal(confirmations, 1)
  const repeated = await recoverStateMutation({ projectRoot: fixture.root, id: "discard-unit", idempotencyKey: "operation-1", action: "discard", confirmDiscard: async () => true })
  assert.equal(repeated.idempotent, true)
  assert.deepEqual(repeated.receipt, recovered.receipt)
  await runMutationTransaction({ projectRoot: fixture.root, id: "discard-unit", operation: "transition", sessionId: "session", idempotencyKey: "operation-2", expectedRevision: 1, request: { action: "activate" }, nextPlanText: fixture.planText, nextState: activeState(fixture.state) })
  assert.equal((await getWorkUnit(fixture.root, "discard-unit")).kind, "resolved")
})

test("denied discard and unknown transaction content remain visible for recovery", async () => {
  const denied = await interrupted("denied-unit", "intent_written")
  await assert.rejects(recoverStateMutation({ projectRoot: denied.root, id: "denied-unit", idempotencyKey: "operation-1", action: "discard", confirmDiscard: async () => false }), /not granted/)
  assert.equal((await getWorkUnit(denied.root, "denied-unit")).kind, "recovery-required")

  const ambiguous = await interrupted("ambiguous-unit", "intent_written")
  await writeFile(path.join(ambiguous.basedir, ".transactions", "unknown"), "preserve\n")
  await assert.rejects(recoverStateMutation({ projectRoot: ambiguous.root, id: "ambiguous-unit", idempotencyKey: "operation-1", action: "discard", confirmDiscard: async () => true }), /quarantine is required/)
  assert.match(await readFile(path.join(ambiguous.basedir, ".transactions", "unknown"), "utf8"), /preserve/)
})

test("cleans an intent and orphan lock after the committed receipt was published", async () => {
  const fixture = await interrupted("receipt-unit", "receipt_written")
  const recovered = await recoverStateMutation({ projectRoot: fixture.root, id: "receipt-unit", idempotencyKey: "operation-1", action: "finalize" })
  assert.equal(recovered.receipt.outcome, "committed")
  assert.deepEqual(await readdir(path.join(fixture.basedir, ".transactions")), ["receipts"])
  const repeated = await recoverStateMutation({ projectRoot: fixture.root, id: "receipt-unit", idempotencyKey: "operation-1", action: "finalize" })
  assert.equal(repeated.idempotent, true)
})

async function interrupted(id: string, phase: "intent_written" | "state_written" | "receipt_written") {
  const root = await mkdtemp(path.join(tmpdir(), "ramblings-recover-state-"))
  const created = await createWorkUnit({ projectRoot: root, goalEnabled: false, plan: plan(id) })
  await assert.rejects(runMutationTransaction({
    projectRoot: root,
    id,
    operation: "transition",
    sessionId: "session",
    idempotencyKey: "operation-1",
    expectedRevision: 1,
    request: { action: "activate" },
    nextPlanText: created.planText,
    nextState: activeState(created.state),
    faultAfterPhase: phase,
  }), /Injected mutation fault/)
  return { root, basedir: created.basedir, planText: created.planText, state: created.state }
}

function activeState(state: Awaited<ReturnType<typeof createWorkUnit>>["state"]) {
  return withWorkUnitChecksum({ ...state, revision: 2, status: "active", tasks: state.tasks.map((task, index) => ({ ...task, status: index === 0 ? "in_progress" as const : task.status })), verification: { ...state.verification, subject_revision: 2 } })
}

function plan(id: string) {
  return { id, goal: "Recover state safely", risk: "Publication may stop", approach: "Complete only exact forward intent", verification: ["Read state and receipt"], completion_criteria: ["Recovery is classified"], tasks: [{ id: "task-1", title: "Recover", steps: ["Publish state"], verification: ["Validate receipt"], completion_criteria: ["State remains canonical"] }] }
}
