import { lstat, readFile, readdir, rm } from "node:fs/promises"
import path from "node:path"
import { workUnitPaths } from "./root"
import { readReplanIntent, replanIntentPath, writeReplanIntentPhase } from "./replan"
import { parseWorkUnitState } from "./state"
import {
  mutationIntentPath,
  persistMutationReceipt,
  readMutationIntent,
  readMutationOwner,
  readMutationReceipt,
  releaseMutationLock,
  sha256,
  syncDirectory,
  validatePhysicalTransactionPaths,
  writeSynced,
  type MutationReceipt,
} from "./transaction"
import { validateWorkUnit } from "./validate"

export interface RecoverStateMutationInput {
  projectRoot: string
  id: string
  idempotencyKey: string
  action: "finalize" | "discard"
  confirmDiscard?: () => Promise<boolean>
}

export interface RecoverReplanInput {
  projectRoot: string
  id: string
  idempotencyKey: string
  action: "resume" | "discard"
  confirm?: () => Promise<boolean>
}

export async function recoverStateMutation(input: RecoverStateMutationInput) {
  const paths = workUnitPaths(input.projectRoot, input.id)
  await validatePhysicalTransactionPaths(input.projectRoot, paths)
  const intentPath = mutationIntentPath(paths.transactions, input.idempotencyKey)
  const receiptsDirectory = path.join(paths.transactions, "receipts")
  const [planText, stateText] = await Promise.all([readFile(paths.plan, "utf8"), readFile(paths.state, "utf8")])
  const currentState = parseWorkUnitState(stateText)
  const currentEndpoint = { revision: currentState.revision, stateHash: sha256(stateText), planHash: sha256(planText) }

  if (!await exists(intentPath)) {
    const receipt = await readMutationReceipt(receiptsDirectory, input.idempotencyKey)
    if (!receipt || receipt.outcome !== expectedOutcome(input.action)) throw new Error("No matching recoverable mutation intent or receipt exists.")
    if (receipt.work_unit_id !== input.id) throw new Error("Mutation receipt Work Unit identity does not match.")
    if (await exists(paths.mutation)) {
      const owner = await readMutationOwner(paths.basedir)
      if (owner.operation !== receipt.operation) throw new Error("Orphan mutation lock does not match the recorded receipt.")
      await releaseMutationLock(paths.basedir, owner)
    }
    return { idempotent: true, receipt }
  }

  const owner = await readMutationOwner(paths.basedir)
  const intent = await readMutationIntent(intentPath)
  if (intent.work_unit_id !== input.id || intent.idempotency_key !== input.idempotencyKey || intent.operation !== owner.operation) throw new Error("Mutation recovery identity does not match its lock and intent.")
  if (intent.after_plan_hash !== intent.previous_plan_hash) throw new Error("State-only recovery intent cannot change plan content.")
  await assertClassifiedTransactionEntries(paths.transactions, path.basename(intentPath))

  const existing = await readMutationReceipt(receiptsDirectory, input.idempotencyKey)
  if (existing) {
    assertReceiptMatchesIntent(existing, intent)
    if (existing.outcome !== expectedOutcome(input.action)) throw new Error("Mutation receipt outcome does not match requested recovery action.")
    if (input.action === "discard") await requireDiscardConfirmation(input)
    await removeIntentAndRelease(paths, intentPath, owner)
    return { idempotent: false, receipt: existing }
  }

  let receipt: MutationReceipt
  if (input.action === "discard") {
    if (intent.phase !== "intent_written" || currentEndpoint.revision !== intent.expected_revision || currentEndpoint.stateHash !== intent.previous_state_hash || currentEndpoint.planHash !== intent.previous_plan_hash) {
      throw new Error("Only a classified unpublished state intent can be discarded.")
    }
    await requireDiscardConfirmation(input)
    receipt = await persistMutationReceipt(receiptsDirectory, {
      version: 1,
      operation: intent.operation,
      work_unit_id: intent.work_unit_id,
      idempotency_key: intent.idempotency_key,
      request_digest: intent.request_digest,
      outcome: "discarded",
      previous_revision: intent.expected_revision,
      previous_state_hash: intent.previous_state_hash,
      previous_plan_hash: intent.previous_plan_hash,
      resulting_revision: intent.expected_revision,
      resulting_state_hash: intent.previous_state_hash,
      resulting_plan_hash: intent.previous_plan_hash,
      timestamp: new Date().toISOString(),
    })
  } else {
    if (currentEndpoint.stateHash !== intent.after_state_hash || currentEndpoint.planHash !== intent.after_plan_hash || stateText !== intent.after_state_content) {
      throw new Error("Mutation cannot finalize because canonical artifacts do not match the exact after-state intent.")
    }
    if (currentState.revision !== intent.expected_revision + 1) throw new Error("Mutation after-state revision is invalid for finalization.")
    await validateWorkUnit(planText, currentState, input.projectRoot)
    receipt = await persistMutationReceipt(receiptsDirectory, {
      version: 1,
      operation: intent.operation,
      work_unit_id: intent.work_unit_id,
      idempotency_key: intent.idempotency_key,
      request_digest: intent.request_digest,
      outcome: "committed",
      previous_revision: intent.expected_revision,
      previous_state_hash: intent.previous_state_hash,
      previous_plan_hash: intent.previous_plan_hash,
      resulting_revision: currentState.revision,
      resulting_state_hash: intent.after_state_hash,
      resulting_plan_hash: intent.after_plan_hash,
      timestamp: new Date().toISOString(),
    })
  }
  await removeIntentAndRelease(paths, intentPath, owner)
  return { idempotent: false, receipt }
}

export async function recoverReplan(input: RecoverReplanInput) {
  const paths = workUnitPaths(input.projectRoot, input.id)
  await validatePhysicalTransactionPaths(input.projectRoot, paths)
  const intentPath = replanIntentPath(paths.transactions, input.idempotencyKey)
  const receiptsDirectory = path.join(paths.transactions, "receipts")
  if (!await exists(intentPath)) {
    const receipt = await readMutationReceipt(receiptsDirectory, input.idempotencyKey)
    const outcome = input.action === "resume" ? "committed" : "discarded"
    if (!receipt || receipt.operation !== "replan" || receipt.work_unit_id !== input.id || receipt.outcome !== outcome) throw new Error("No matching recoverable replan intent or receipt exists.")
    if (await exists(paths.mutation)) {
      const owner = await readMutationOwner(paths.basedir)
      if (owner.operation !== "replan") throw new Error("Orphan mutation lock does not match the replan receipt.")
      await releaseMutationLock(paths.basedir, owner)
    }
    return { idempotent: true, receipt }
  }

  const owner = await readMutationOwner(paths.basedir)
  const intent = await readReplanIntent(intentPath)
  if (owner.operation !== "replan" || intent.work_unit_id !== input.id || intent.idempotency_key !== input.idempotencyKey) throw new Error("Replan recovery identity does not match its lock and intent.")
  await assertClassifiedTransactionEntries(paths.transactions, path.basename(intentPath))
  const existing = await readMutationReceipt(receiptsDirectory, input.idempotencyKey)
  if (existing) {
    assertReplanReceipt(existing, intent)
    const expected = input.action === "resume" ? "committed" : "discarded"
    if (existing.outcome !== expected) throw new Error("Replan receipt outcome does not match requested recovery action.")
    await removeIntentAndRelease(paths, intentPath, owner)
    return { idempotent: false, receipt: existing }
  }

  const [planText, stateText] = await Promise.all([readFile(paths.plan, "utf8"), readFile(paths.state, "utf8")])
  const planPosition = classifyHash(sha256(planText), intent.previous_plan_hash, intent.after_plan_hash)
  const statePosition = classifyHash(sha256(stateText), intent.previous_state_hash, intent.after_state_hash)
  if (planPosition === "unknown" || statePosition === "unknown" || (planPosition === "original" && statePosition === "after")) throw new Error("Replan canonical artifacts are ambiguous; discussion and quarantine are required.")

  if (input.action === "discard") {
    if (planPosition !== "original" || statePosition !== "original" || intent.phase !== "intent_written") throw new Error("Only an unpublished original/original replan intent can be discarded.")
    await requireReplanConfirmation(input, "discard")
    const previous = parseWorkUnitState(stateText)
    const receipt = await persistMutationReceipt(receiptsDirectory, {
      version: 1, operation: "replan", work_unit_id: input.id, idempotency_key: input.idempotencyKey, request_digest: intent.request_digest, outcome: "discarded",
      previous_revision: intent.expected_revision, previous_state_hash: intent.previous_state_hash, previous_plan_hash: intent.previous_plan_hash,
      resulting_revision: previous.revision, resulting_state_hash: intent.previous_state_hash, resulting_plan_hash: intent.previous_plan_hash, timestamp: new Date().toISOString(),
    })
    await removeIntentAndRelease(paths, intentPath, owner)
    return { idempotent: false, receipt }
  }

  if (statePosition === "original") await requireReplanConfirmation(input, "resume")
  if (planPosition === "original") {
    await writeSynced(paths.plan, intent.after_plan_content)
    await writeReplanIntentPhase(intentPath, intent, "plan_written")
  }
  if (statePosition === "original") {
    await writeSynced(paths.state, intent.after_state_content)
    await writeReplanIntentPhase(intentPath, intent, "state_written")
  }
  const [afterPlan, afterStateText] = await Promise.all([readFile(paths.plan, "utf8"), readFile(paths.state, "utf8")])
  if (sha256(afterPlan) !== intent.after_plan_hash || sha256(afterStateText) !== intent.after_state_hash) throw new Error("Replan recovery did not reach the exact after-images.")
  const afterState = parseWorkUnitState(afterStateText)
  await validateWorkUnit(afterPlan, afterState, input.projectRoot)
  const receipt = await persistMutationReceipt(receiptsDirectory, {
    version: 1, operation: "replan", work_unit_id: input.id, idempotency_key: input.idempotencyKey, request_digest: intent.request_digest, outcome: "committed",
    previous_revision: intent.expected_revision, previous_state_hash: intent.previous_state_hash, previous_plan_hash: intent.previous_plan_hash,
    resulting_revision: afterState.revision, resulting_state_hash: intent.after_state_hash, resulting_plan_hash: intent.after_plan_hash, timestamp: new Date().toISOString(),
  })
  await removeIntentAndRelease(paths, intentPath, owner)
  return { idempotent: false, receipt }
}

async function removeIntentAndRelease(paths: ReturnType<typeof workUnitPaths>, intentPath: string, owner: Awaited<ReturnType<typeof readMutationOwner>>) {
  await rm(intentPath)
  await syncDirectory(paths.transactions)
  await releaseMutationLock(paths.basedir, owner)
}

async function assertClassifiedTransactionEntries(transactions: string, expectedIntent: string) {
  const entries = await readdir(transactions)
  if (entries.some((entry) => entry !== "receipts" && entry !== expectedIntent)) throw new Error("Mutation recovery found unknown transaction entries; quarantine is required.")
}

function assertReceiptMatchesIntent(receipt: MutationReceipt, intent: Awaited<ReturnType<typeof readMutationIntent>>) {
  if (receipt.operation !== intent.operation || receipt.work_unit_id !== intent.work_unit_id || receipt.request_digest !== intent.request_digest
    || receipt.previous_revision !== intent.expected_revision || receipt.previous_state_hash !== intent.previous_state_hash || receipt.previous_plan_hash !== intent.previous_plan_hash) {
    throw new Error("Mutation receipt conflicts with its forward intent.")
  }
  if (receipt.outcome === "committed" && (receipt.resulting_revision !== intent.expected_revision + 1 || receipt.resulting_state_hash !== intent.after_state_hash || receipt.resulting_plan_hash !== intent.after_plan_hash)) throw new Error("Committed mutation receipt conflicts with its after-state intent.")
}

function assertReplanReceipt(receipt: MutationReceipt, intent: Awaited<ReturnType<typeof readReplanIntent>>) {
  if (receipt.operation !== "replan" || receipt.work_unit_id !== intent.work_unit_id || receipt.idempotency_key !== intent.idempotency_key || receipt.request_digest !== intent.request_digest
    || receipt.previous_revision !== intent.expected_revision || receipt.previous_state_hash !== intent.previous_state_hash || receipt.previous_plan_hash !== intent.previous_plan_hash) throw new Error("Replan receipt conflicts with its forward intent.")
  if (receipt.outcome === "committed" && (receipt.resulting_revision !== intent.expected_revision + 1 || receipt.resulting_state_hash !== intent.after_state_hash || receipt.resulting_plan_hash !== intent.after_plan_hash)) throw new Error("Committed replan receipt conflicts with its after-images.")
}

async function requireDiscardConfirmation(input: RecoverStateMutationInput) {
  if (!input.confirmDiscard || !await input.confirmDiscard()) throw new Error("Discard confirmation was not granted.")
}

function expectedOutcome(action: RecoverStateMutationInput["action"]): MutationReceipt["outcome"] { return action === "finalize" ? "committed" : "discarded" }

function classifyHash(actual: string, original: string, after: string) { return actual === original ? "original" as const : actual === after ? "after" as const : "unknown" as const }

async function requireReplanConfirmation(input: RecoverReplanInput, action: string) {
  if (!input.confirm || !await input.confirm()) throw new Error(`Replan ${action} confirmation was not granted.`)
}

async function exists(file: string) {
  try { await lstat(file); return true } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return false
    throw error
  }
}
