import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, readdir, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "bun:test"
import YAML from "yaml"
import { createWorkUnit } from "./create"
import { getWorkUnit } from "./get"
import { withWorkUnitChecksum } from "./state"
import { acquireMutationLock, readMutationReceipt, releaseMutationLock, runMutationTransaction, sha256 } from "./transaction"

test("mutation lock is exclusive, nonce-bound, and fails safe on unexpected entries", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ramblings-lock-"))
  const request = { operation: "transition", session_id: "session" }
  const owner = await acquireMutationLock(root, request)
  assert.match(owner.nonce, /^[0-9a-f-]{36}$/)
  await assert.rejects(acquireMutationLock(root, request), /already locked/)
  await assert.rejects(releaseMutationLock(root, { ...owner, nonce: "stale" }), /does not match/)
  await writeFile(path.join(root, ".mutation", "unexpected"), "preserve\n")
  await assert.rejects(releaseMutationLock(root, owner), /unexpected entries/)
  assert.match(await readFile(path.join(root, ".mutation", "owner.json"), "utf8"), new RegExp(owner.nonce))
})

test("commits state through a forward intent and returns the durable idempotent result", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ramblings-transaction-"))
  const created = await createWorkUnit({ projectRoot: root, goalEnabled: false, plan: plan("transaction-unit") })
  const nextState = revision(created.state, 2)
  const input = { projectRoot: root, id: "transaction-unit", operation: "transition", sessionId: "session-1", idempotencyKey: "advance-1", expectedRevision: 1, request: { action: "activate" }, nextPlanText: created.planText, nextState }
  const first = await runMutationTransaction(input)
  assert.equal(first.idempotent, false)
  assert.equal(first.receipt.outcome, "committed")
  assert.equal(first.receipt.resulting_revision, 2)
  assert.equal(YAML.parse(await readFile(path.join(created.basedir, "state.yaml"), "utf8")).revision, 2)
  assert.deepEqual((await readdir(path.join(created.basedir, ".transactions"))).sort(), ["receipts"])

  const repeated = await runMutationTransaction(input)
  assert.equal(repeated.idempotent, true)
  assert.deepEqual(repeated.receipt, first.receipt)
  assert.equal((await getWorkUnit(root, "transaction-unit")).kind, "resolved")
  await assert.rejects(runMutationTransaction({ ...input, request: { action: "pause" }, nextState: revision(nextState, 3) }), /different request/)
})

test("retains nonce lock and forward intent when interrupted after state publication", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ramblings-transaction-fault-"))
  const created = await createWorkUnit({ projectRoot: root, goalEnabled: false, plan: plan("fault-unit") })
  await assert.rejects(runMutationTransaction({
    projectRoot: root,
    id: "fault-unit",
    operation: "transition",
    sessionId: "session-1",
    idempotencyKey: "fault-1",
    expectedRevision: 1,
    request: { action: "activate" },
    nextPlanText: created.planText,
    nextState: revision(created.state, 2),
    faultAfterPhase: "state_written",
  }), /Injected mutation fault/)
  const transactionEntries = await readdir(path.join(created.basedir, ".transactions"))
  assert.equal(transactionEntries.filter((entry) => entry.startsWith("intent-")).length, 1)
  assert.equal((await readdir(path.join(created.basedir, ".transactions", "receipts"))).length, 0)
  assert.equal(YAML.parse(await readFile(path.join(created.basedir, "state.yaml"), "utf8")).revision, 2)
  const owner = JSON.parse(await readFile(path.join(created.basedir, ".mutation", "owner.json"), "utf8"))
  assert.equal(owner.session_id, "session-1")
  assert.equal(typeof owner.nonce, "string")
  assert.equal((await getWorkUnit(root, "fault-unit")).kind, "recovery-required")
})

test("publishes the immutable receipt before intent removal", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ramblings-receipt-fault-"))
  const created = await createWorkUnit({ projectRoot: root, goalEnabled: false, plan: plan("receipt-unit") })
  await assert.rejects(runMutationTransaction({ projectRoot: root, id: "receipt-unit", operation: "transition", sessionId: "session", idempotencyKey: "receipt-1", expectedRevision: 1, request: { action: "activate" }, nextPlanText: created.planText, nextState: revision(created.state, 2), faultAfterPhase: "receipt_written" }), /Injected mutation fault/)
  const transactions = path.join(created.basedir, ".transactions")
  assert.equal((await readdir(transactions)).filter((entry) => entry.startsWith("intent-")).length, 1)
  const receiptFiles = await readdir(path.join(transactions, "receipts"))
  assert.equal(receiptFiles.length, 1)
  const receipt = await readMutationReceipt(path.join(transactions, "receipts"), "receipt-1")
  assert.equal(receipt?.outcome, "committed")
})

test("rejects stale revisions before intent publication and releases the lock", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ramblings-transaction-conflict-"))
  const created = await createWorkUnit({ projectRoot: root, goalEnabled: false, plan: plan("conflict-unit") })
  await assert.rejects(runMutationTransaction({ projectRoot: root, id: "conflict-unit", operation: "transition", sessionId: "session", idempotencyKey: "stale-1", expectedRevision: 2, request: { action: "activate" }, nextPlanText: created.planText, nextState: revision(created.state, 3) }), /revision conflict/)
  assert.deepEqual(await readdir(path.join(created.basedir, ".transactions")), ["receipts"])
  await assert.rejects(readFile(path.join(created.basedir, ".mutation", "owner.json"), "utf8"), /ENOENT/)
})

test("rejects a symlinked control path before creating a lock", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ramblings-transaction-symlink-"))
  const created = await createWorkUnit({ projectRoot: root, goalEnabled: false, plan: plan("symlink-unit") })
  const outside = await mkdtemp(path.join(tmpdir(), "ramblings-transactions-outside-"))
  const transactions = path.join(created.basedir, ".transactions")
  await import("node:fs/promises").then(({ rm }) => rm(transactions, { recursive: true }))
  await symlink(outside, transactions)
  await assert.rejects(runMutationTransaction({ projectRoot: root, id: "symlink-unit", operation: "transition", sessionId: "session", idempotencyKey: "safe-1", expectedRevision: 1, request: { action: "activate" }, nextPlanText: created.planText, nextState: revision(created.state, 2) }), /Symlink paths/)
  await assert.rejects(readFile(path.join(created.basedir, ".mutation", "owner.json"), "utf8"), /ENOENT/)
})

test("does not scan unrelated receipt history but validates a directly requested key", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ramblings-direct-receipt-"))
  const created = await createWorkUnit({ projectRoot: root, goalEnabled: false, plan: plan("direct-receipt-unit") })
  const receipts = path.join(created.basedir, ".transactions", "receipts")
  await mkdir(receipts)
  await writeFile(path.join(receipts, `receipt-${sha256("unrelated-key")}.yaml`), "malformed\n")
  assert.equal((await getWorkUnit(root, "direct-receipt-unit")).kind, "resolved")
  await assert.rejects(readMutationReceipt(receipts, "unrelated-key"), /receipt contract is invalid/)
})

function revision(state: Awaited<ReturnType<typeof createWorkUnit>>["state"], value: number) {
  return withWorkUnitChecksum({ ...state, revision: value, status: "active", tasks: state.tasks.map((task, index) => ({ ...task, status: index === 0 ? "in_progress" as const : task.status })), verification: { ...state.verification, subject_revision: value } })
}

function plan(id: string) {
  return { id, goal: "Change state safely", risk: "A write may stop", approach: "Persist a forward intent", verification: ["Read state"], completion_criteria: ["State validates"], tasks: [{ id: "task-1", title: "Transition", steps: ["Write state"], verification: ["Read state"], completion_criteria: ["Revision advances"] }] }
}
