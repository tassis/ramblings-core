import { createHash, randomUUID } from "node:crypto"
import { link, lstat, mkdir, open, readFile, readdir, rename, rm, rmdir, unlink } from "node:fs/promises"
import path from "node:path"
import YAML from "yaml"
import { workUnitPaths } from "./root"
import { parseWorkUnitState, serializeWorkUnitState } from "./state"
import type { WorkUnitState } from "./types"
import { rejectSymlinkPath, validateStateTransition, validateWorkUnit } from "./validate"

export interface MutationOwnerRequest {
  operation: string
  session_id: string
}

export interface MutationOwner extends MutationOwnerRequest {
  nonce: string
  acquired_at: string
}

export type MutationTransactionPhase = "intent_written" | "state_written" | "receipt_written"

export interface MutationTransactionInput {
  projectRoot: string
  id: string
  operation: string
  sessionId: string
  idempotencyKey: string
  expectedRevision: number
  request: unknown
  nextPlanText: string
  nextState: WorkUnitState
  faultAfterPhase?: MutationTransactionPhase
}

export interface MutationReceipt {
  version: 1
  operation: string
  work_unit_id: string
  idempotency_key: string
  request_digest: string
  outcome: "committed" | "discarded"
  previous_revision: number
  previous_state_hash: string
  previous_plan_hash: string
  resulting_revision: number
  resulting_state_hash: string
  resulting_plan_hash: string
  timestamp: string
  checksum: string
}

export interface MutationIntent {
  version: 1
  operation: string
  work_unit_id: string
  idempotency_key: string
  request_digest: string
  expected_revision: number
  phase: "intent_written" | "state_written"
  previous_state_hash: string
  previous_plan_hash: string
  after_state_hash: string
  after_plan_hash: string
  after_state_content: string
  checksum: string
}

const SAFE_IDEMPOTENCY_KEY = /^[A-Za-z0-9](?:[A-Za-z0-9._:-]{0,126}[A-Za-z0-9])?$/
const HASH = /^[a-f0-9]{64}$/

export async function acquireMutationLock(basedir: string, request: MutationOwnerRequest): Promise<MutationOwner> {
  validateOwnerRequest(request)
  const lock = path.join(basedir, ".mutation")
  const owner: MutationOwner = { ...request, nonce: randomUUID(), acquired_at: new Date().toISOString() }
  try {
    await mkdir(lock)
    await syncDirectory(basedir)
  } catch (error) {
    if (hasCode(error, "EEXIST")) throw new Error(`Work Unit mutation is already locked: ${await readOwnerForMessage(lock)}`)
    throw error
  }
  // A crash before or during owner publication intentionally leaves an
  // ownerless/malformed lock for explicit recovery.
  await writeSyncedExclusive(path.join(lock, "owner.json"), `${JSON.stringify(owner, null, 2)}\n`)
  await syncDirectory(lock)
  return owner
}

export async function releaseMutationLock(basedir: string, expected: MutationOwner) {
  const lock = path.join(basedir, ".mutation")
  const actual = parseOwner(await readFile(path.join(lock, "owner.json"), "utf8"))
  if (!sameOwner(actual, expected)) throw new Error("Mutation lock owner does not match release request.")
  const entries = await readdir(lock)
  if (entries.length !== 1 || entries[0] !== "owner.json") throw new Error("Mutation lock contains unexpected entries and was not removed.")
  await unlink(path.join(lock, "owner.json"))
  await syncDirectory(lock)
  try {
    await rmdir(lock)
  } catch (error) {
    throw new Error(`Mutation lock contains unexpected entries and was not removed: ${error instanceof Error ? error.message : String(error)}`)
  }
  await syncDirectory(basedir)
}

/** Persist one validated state-only lifecycle transition. */
export async function runMutationTransaction(input: MutationTransactionInput) {
  validateTransactionInput(input)
  const paths = workUnitPaths(input.projectRoot, input.id)
  await validatePhysicalTransactionPaths(input.projectRoot, paths)
  const owner = await acquireMutationLock(paths.basedir, { operation: input.operation, session_id: input.sessionId })
  let intentWritten = false
  try {
    await validatePhysicalTransactionPaths(input.projectRoot, paths)
    const receipts = await ensureReceiptDirectory(paths.transactions)
    const [beforePlan, beforeStateText] = await Promise.all([readFile(paths.plan, "utf8"), readFile(paths.state, "utf8")])
    const beforeState = parseWorkUnitState(beforeStateText)
    await validateWorkUnit(beforePlan, beforeState, input.projectRoot)
    const afterStateText = serializeWorkUnitState(input.nextState)
    const requestDigest = mutationRequestDigest(input)
    const existing = await readMutationReceipt(receipts, input.idempotencyKey)
    if (existing) {
      if (existing.operation !== input.operation || existing.request_digest !== requestDigest) throw new Error("Mutation idempotency key was already used with a different request.")
      await releaseMutationLock(paths.basedir, owner)
      return { idempotent: true, receipt: existing }
    }
    if (beforeState.revision !== input.expectedRevision) throw new Error(`Work Unit revision conflict: expected ${input.expectedRevision}, found ${beforeState.revision}.`)
    if (input.nextPlanText !== beforePlan) throw new Error("State-only mutation cannot change plan content.")
    validateStateTransition(beforeState, input.nextState)
    await validateWorkUnit(input.nextPlanText, parseWorkUnitState(afterStateText), input.projectRoot)

    const intentPath = mutationIntentPath(paths.transactions, input.idempotencyKey)
    const intent = withChecksum<MutationIntent>({
      version: 1,
      operation: input.operation,
      work_unit_id: input.id,
      idempotency_key: input.idempotencyKey,
      request_digest: requestDigest,
      expected_revision: input.expectedRevision,
      phase: "intent_written",
      previous_state_hash: sha256(beforeStateText),
      previous_plan_hash: sha256(beforePlan),
      after_state_hash: sha256(afterStateText),
      after_plan_hash: sha256(input.nextPlanText),
      after_state_content: afterStateText,
    })
    await writeSyncedExclusive(intentPath, serialize(intent))
    intentWritten = true
    injectFault(input, "intent_written")

    await assertArtifactHash(paths.plan, intent.previous_plan_hash, "plan.md")
    await assertArtifactHash(paths.state, intent.previous_state_hash, "state.yaml")
    await writeSynced(paths.state, afterStateText)
    await writeSynced(intentPath, serialize(withChecksum<MutationIntent>({ ...withoutChecksum(intent), phase: "state_written" })))
    injectFault(input, "state_written")

    const persistedStateText = await readFile(paths.state, "utf8")
    if (sha256(persistedStateText) !== intent.after_state_hash) throw new Error("Persisted mutation state does not match its forward intent.")
    await validateWorkUnit(await readFile(paths.plan, "utf8"), parseWorkUnitState(persistedStateText), input.projectRoot)
    const receipt = await persistMutationReceipt(receipts, {
      version: 1,
      operation: input.operation,
      work_unit_id: input.id,
      idempotency_key: input.idempotencyKey,
      request_digest: requestDigest,
      outcome: "committed",
      previous_revision: beforeState.revision,
      previous_state_hash: intent.previous_state_hash,
      previous_plan_hash: intent.previous_plan_hash,
      resulting_revision: input.nextState.revision,
      resulting_state_hash: intent.after_state_hash,
      resulting_plan_hash: intent.after_plan_hash,
      timestamp: new Date().toISOString(),
    })
    injectFault(input, "receipt_written")
    await rm(intentPath)
    await syncDirectory(paths.transactions)
    await releaseMutationLock(paths.basedir, owner)
    return { idempotent: false, receipt }
  } catch (error) {
    if (!intentWritten) await releaseMutationLock(paths.basedir, owner)
    throw error
  }
}

export async function findMutationReceipt(input: Pick<MutationTransactionInput, "projectRoot" | "id" | "operation" | "idempotencyKey" | "expectedRevision" | "request">) {
  const paths = workUnitPaths(input.projectRoot, input.id)
  await validatePhysicalTransactionPaths(input.projectRoot, paths)
  try {
    await lstat(paths.mutation)
    throw new Error("Work Unit has an outstanding mutation lock and requires recovery.")
  } catch (error) {
    if (!hasCode(error, "ENOENT")) throw error
  }
  const existing = await readMutationReceipt(path.join(paths.transactions, "receipts"), input.idempotencyKey)
  if (!existing) return undefined
  if (existing.work_unit_id !== input.id) throw new Error("Mutation receipt Work Unit identity does not match.")
  const requestDigest = computeMutationRequestDigest(input)
  if (existing.operation !== input.operation || existing.request_digest !== requestDigest) throw new Error("Mutation idempotency key was already used with a different request.")
  return existing
}

export async function readMutationReceipt(receiptsDirectory: string, idempotencyKey: string) {
  if (!SAFE_IDEMPOTENCY_KEY.test(idempotencyKey)) throw new Error("Mutation idempotency key is invalid.")
  const file = receiptPath(receiptsDirectory, idempotencyKey)
  try {
    const receipt = parseReceipt(await readFile(file, "utf8"))
    if (receipt.idempotency_key !== idempotencyKey) throw new Error("Mutation receipt idempotency key does not match its filename lookup.")
    return receipt
  } catch (error) {
    if (hasCode(error, "ENOENT")) return undefined
    throw error
  }
}

export async function persistMutationReceipt(receiptsDirectory: string, input: Omit<MutationReceipt, "checksum">) {
  const receipt = withChecksum<MutationReceipt>(input)
  await writeSyncedExclusive(receiptPath(receiptsDirectory, receipt.idempotency_key), serialize(receipt))
  return receipt
}

export async function readMutationIntent(file: string): Promise<MutationIntent> {
  const value = YAML.parse(await readFile(file, "utf8")) as MutationIntent
  const keys = ["version", "operation", "work_unit_id", "idempotency_key", "request_digest", "expected_revision", "phase", "previous_state_hash", "previous_plan_hash", "after_state_hash", "after_plan_hash", "after_state_content", "checksum"]
  if (!value || Object.keys(value).some((key) => !keys.includes(key)) || value.version !== 1 || !value.operation || !value.work_unit_id
    || !SAFE_IDEMPOTENCY_KEY.test(value.idempotency_key) || !HASH.test(value.request_digest) || !Number.isSafeInteger(value.expected_revision)
    || !["intent_written", "state_written"].includes(value.phase) || !HASH.test(value.previous_state_hash) || !HASH.test(value.previous_plan_hash)
    || !HASH.test(value.after_state_hash) || !HASH.test(value.after_plan_hash) || typeof value.after_state_content !== "string"
    || sha256(value.after_state_content) !== value.after_state_hash || value.checksum !== checksum(value)) throw new Error("Mutation forward intent contract is invalid.")
  return value
}

export async function readMutationOwner(basedir: string) {
  return parseOwner(await readFile(path.join(basedir, ".mutation", "owner.json"), "utf8"))
}

async function ensureReceiptDirectory(transactions: string) {
  const receipts = path.join(transactions, "receipts")
  try {
    await mkdir(receipts)
    await syncDirectory(transactions)
  } catch (error) {
    if (!hasCode(error, "EEXIST")) throw error
    const entry = await lstat(receipts)
    if (!entry.isDirectory() || entry.isSymbolicLink()) throw new Error("Mutation receipts path is not a physical directory.")
  }
  return receipts
}

export async function validatePhysicalTransactionPaths(projectRoot: string, paths: ReturnType<typeof workUnitPaths>) {
  for (const candidate of [paths.basedir, paths.plan, paths.state, paths.transactions, paths.mutation]) await rejectSymlinkPath(projectRoot, candidate)
  const [unit, plan, state, transactions] = await Promise.all([lstat(paths.basedir), lstat(paths.plan), lstat(paths.state), lstat(paths.transactions)])
  if (!unit.isDirectory() || unit.isSymbolicLink()) throw new Error("Work Unit basedir is not a physical directory.")
  if (!plan.isFile() || plan.isSymbolicLink() || !state.isFile() || state.isSymbolicLink()) throw new Error("Work Unit canonical artifacts are not physical files.")
  if (!transactions.isDirectory() || transactions.isSymbolicLink()) throw new Error("Work Unit transactions path is not a physical directory.")
}

function parseReceipt(text: string): MutationReceipt {
  const value = YAML.parse(text) as MutationReceipt
  const keys = ["version", "operation", "work_unit_id", "idempotency_key", "request_digest", "outcome", "previous_revision", "previous_state_hash", "previous_plan_hash", "resulting_revision", "resulting_state_hash", "resulting_plan_hash", "timestamp", "checksum"]
  if (!value || Object.keys(value).some((key) => !keys.includes(key)) || value.version !== 1 || !value.operation || !SAFE_IDEMPOTENCY_KEY.test(value.idempotency_key)
    || !HASH.test(value.request_digest) || !["committed", "discarded"].includes(value.outcome)
    || !Number.isSafeInteger(value.previous_revision) || !Number.isSafeInteger(value.resulting_revision)
    || !HASH.test(value.previous_state_hash) || !HASH.test(value.previous_plan_hash) || !HASH.test(value.resulting_state_hash) || !HASH.test(value.resulting_plan_hash)
    || Number.isNaN(Date.parse(value.timestamp)) || value.checksum !== checksum(value)) throw new Error("Mutation receipt contract is invalid.")
  return value
}

function mutationRequestDigest(input: MutationTransactionInput) {
  return computeMutationRequestDigest(input)
}

export function computeMutationRequestDigest(input: Pick<MutationTransactionInput, "operation" | "id" | "idempotencyKey" | "expectedRevision" | "request">) {
  const encoded = JSON.stringify(sortDeep({ operation: input.operation, work_unit_id: input.id, idempotency_key: input.idempotencyKey, expected_revision: input.expectedRevision, request: input.request }))
  if (!encoded) throw new Error("Mutation request is not canonically serializable.")
  return sha256(encoded)
}

export function mutationIntentPath(directory: string, key: string) { return path.join(directory, `intent-${sha256(key)}.yaml`) }
function receiptPath(directory: string, key: string) { return path.join(directory, `receipt-${sha256(key)}.yaml`) }

function validateTransactionInput(input: MutationTransactionInput) {
  validateOwnerRequest({ operation: input.operation, session_id: input.sessionId })
  if (!SAFE_IDEMPOTENCY_KEY.test(input.idempotencyKey)) throw new Error("Mutation idempotency key is invalid.")
  if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1) throw new Error("Mutation expected revision is invalid.")
}

function validateOwnerRequest(request: MutationOwnerRequest) {
  if (!request.operation.trim() || /[\u0000-\u001f\u007f]/.test(request.operation)) throw new Error("Mutation operation is invalid.")
  if (!request.session_id.trim() || /[\u0000-\u001f\u007f]/.test(request.session_id)) throw new Error("Mutation session id is invalid.")
}

function parseOwner(text: string): MutationOwner {
  const value = JSON.parse(text) as MutationOwner
  if (!value || Object.keys(value).some((key) => !["operation", "session_id", "nonce", "acquired_at"].includes(key)) || typeof value.nonce !== "string" || !value.nonce || Number.isNaN(Date.parse(value.acquired_at))) throw new Error("Mutation lock owner metadata is invalid.")
  validateOwnerRequest(value)
  return value
}

function sameOwner(left: MutationOwner, right: MutationOwner) {
  return left.operation === right.operation && left.session_id === right.session_id && left.nonce === right.nonce && left.acquired_at === right.acquired_at
}

async function readOwnerForMessage(lock: string) {
  try { return await readFile(path.join(lock, "owner.json"), "utf8") } catch { return "owner metadata missing" }
}

async function assertArtifactHash(file: string, expected: string, label: string) {
  if (sha256(await readFile(file, "utf8")) !== expected) throw new Error(`Mutation ${label} hash changed under lock.`)
}

export async function writeSyncedExclusive(destination: string, content: string) {
  const temporary = `${destination}.tmp-${randomUUID()}`
  const handle = await open(temporary, "wx")
  try { await handle.writeFile(content, "utf8"); await handle.sync() } finally { await handle.close() }
  try { await link(temporary, destination); await rm(temporary) } catch (error) { await rm(temporary, { force: true }); throw error }
  await syncDirectory(path.dirname(destination))
}

export async function writeSynced(destination: string, content: string) {
  const temporary = `${destination}.tmp-${randomUUID()}`
  const handle = await open(temporary, "wx")
  try { await handle.writeFile(content, "utf8"); await handle.sync() } finally { await handle.close() }
  try { await rename(temporary, destination) } catch (error) { await rm(temporary, { force: true }); throw error }
  await syncDirectory(path.dirname(destination))
}

function withChecksum<T extends { checksum?: string }>(value: Omit<T, "checksum">): T {
  return { ...value, checksum: checksum(value) } as T
}

function withoutChecksum<T extends { checksum: string }>(value: T): Omit<T, "checksum"> {
  const { checksum: _checksum, ...rest } = value
  return rest
}

function checksum(value: { checksum?: string }) { return sha256(JSON.stringify(sortDeep(withoutOptionalChecksum(value)))) }
function withoutOptionalChecksum(value: { checksum?: string }) { const { checksum: _checksum, ...rest } = value; return rest }
function serialize(value: unknown) { return YAML.stringify(sortDeep(value), { indent: 2, lineWidth: 0 }) }
export function sha256(value: string) { return createHash("sha256").update(value, "utf8").digest("hex") }

function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortDeep)
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => [key, sortDeep(item)]))
  return value
}

function injectFault(input: MutationTransactionInput, phase: MutationTransactionPhase) {
  if (input.faultAfterPhase === phase) throw new Error(`Injected mutation fault after ${phase}`)
}

function hasCode(error: unknown, code: string) { return !!error && typeof error === "object" && "code" in error && error.code === code }

export async function syncDirectory(directory: string) {
  const handle = await open(directory, "r")
  try { await handle.sync() } finally { await handle.close() }
}
