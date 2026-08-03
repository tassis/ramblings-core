import { createHash } from "node:crypto"
import { lstat, mkdir, readFile, realpath, rm, stat } from "node:fs/promises"
import path from "node:path"
import YAML from "yaml"
import { hashWorkUnitPlan, renderWorkUnitPlan, workUnitGoalObjective } from "./plan"
import { workUnitPaths } from "./root"
import { parseWorkUnitState, serializeWorkUnitState, withWorkUnitChecksum } from "./state"
import {
  acquireMutationLock,
  computeMutationRequestDigest,
  findMutationReceipt,
  persistMutationReceipt,
  readMutationReceipt,
  releaseMutationLock,
  sha256,
  syncDirectory,
  validatePhysicalTransactionPaths,
  writeSynced,
  writeSyncedExclusive,
} from "./transaction"
import type { WorkUnitPlanInput, WorkUnitState } from "./types"
import { rejectSymlinkPath, validatePlanInput, validateStateTransition, validateWorkUnit } from "./validate"

export type ReplanDisposition = { task_id: string; disposition: "retain" | "reset" | "remove" }
export type ReplanPhase = "intent_written" | "plan_written" | "state_written" | "receipt_written"

export interface ReplanWorkUnitInput {
  projectRoot: string
  id: string
  sessionId: string
  idempotencyKey: string
  expectedRevision: number
  plan: WorkUnitPlanInput
  dispositions: ReplanDisposition[]
  confirm: () => Promise<boolean>
  faultAfterPhase?: ReplanPhase
}

export interface ReplanIntent {
  version: 1
  operation: "replan"
  work_unit_id: string
  idempotency_key: string
  request_digest: string
  expected_revision: number
  phase: "intent_written" | "plan_written" | "state_written"
  previous_plan_hash: string
  previous_state_hash: string
  after_plan_hash: string
  after_state_hash: string
  after_plan_content: string
  after_state_content: string
  checksum: string
}

export async function replanWorkUnit(input: ReplanWorkUnitInput) {
  if (input.plan.id !== input.id) throw new Error("Replan cannot change Work Unit identity.")
  validatePlanInput(input.plan)
  const request = { plan: input.plan, dispositions: input.dispositions }
  const existing = await findMutationReceipt({ projectRoot: input.projectRoot, id: input.id, operation: "replan", idempotencyKey: input.idempotencyKey, expectedRevision: input.expectedRevision, request })
  if (existing) return { idempotent: true, receipt: existing }
  if (!await input.confirm()) throw new Error("Replan confirmation was not granted.")
  await validateMissionReference(input.projectRoot, input.plan.parent_mission)

  const paths = workUnitPaths(input.projectRoot, input.id)
  await validatePhysicalTransactionPaths(input.projectRoot, paths)
  const [beforePlan, beforeStateText] = await Promise.all([readFile(paths.plan, "utf8"), readFile(paths.state, "utf8")])
  const beforeState = parseWorkUnitState(beforeStateText)
  await validateWorkUnit(beforePlan, beforeState, input.projectRoot)
  if (beforeState.revision !== input.expectedRevision) throw new Error(`Work Unit revision conflict: expected ${input.expectedRevision}, found ${beforeState.revision}.`)
  const afterPlan = renderWorkUnitPlan(input.plan)
  const afterState = deriveReplannedState(beforeState, input.plan, afterPlan, input.dispositions)
  const afterStateText = serializeWorkUnitState(afterState)
  validateStateTransition(beforeState, afterState)
  await validateWorkUnit(afterPlan, parseWorkUnitState(afterStateText), input.projectRoot)

  const owner = await acquireMutationLock(paths.basedir, { operation: "replan", session_id: input.sessionId })
  let intentWritten = false
  try {
    await validatePhysicalTransactionPaths(input.projectRoot, paths)
    const receipts = await ensureReceipts(paths.transactions)
    const receipt = await readMutationReceipt(receipts, input.idempotencyKey)
    const requestDigest = computeMutationRequestDigest({ operation: "replan", id: input.id, idempotencyKey: input.idempotencyKey, expectedRevision: input.expectedRevision, request })
    if (receipt) {
      if (receipt.operation !== "replan" || receipt.request_digest !== requestDigest) throw new Error("Mutation idempotency key was already used with a different request.")
      await releaseMutationLock(paths.basedir, owner)
      return { idempotent: true, receipt }
    }
    const [lockedPlan, lockedState] = await Promise.all([readFile(paths.plan, "utf8"), readFile(paths.state, "utf8")])
    if (sha256(lockedPlan) !== sha256(beforePlan) || sha256(lockedState) !== sha256(beforeStateText)) throw new Error("Replan canonical artifacts changed before intent publication.")
    const intent = withIntentChecksum({
      version: 1,
      operation: "replan",
      work_unit_id: input.id,
      idempotency_key: input.idempotencyKey,
      request_digest: requestDigest,
      expected_revision: input.expectedRevision,
      phase: "intent_written",
      previous_plan_hash: sha256(beforePlan),
      previous_state_hash: sha256(beforeStateText),
      after_plan_hash: sha256(afterPlan),
      after_state_hash: sha256(afterStateText),
      after_plan_content: afterPlan,
      after_state_content: afterStateText,
    })
    const intentPath = replanIntentPath(paths.transactions, input.idempotencyKey)
    await writeSyncedExclusive(intentPath, serializeIntent(intent))
    intentWritten = true
    injectFault(input, "intent_written")
    await writeSynced(paths.plan, afterPlan)
    await writeSynced(intentPath, serializeIntent(withIntentChecksum({ ...withoutChecksum(intent), phase: "plan_written" })))
    injectFault(input, "plan_written")
    await writeSynced(paths.state, afterStateText)
    await writeSynced(intentPath, serializeIntent(withIntentChecksum({ ...withoutChecksum(intent), phase: "state_written" })))
    injectFault(input, "state_written")
    const [persistedPlan, persistedState] = await Promise.all([readFile(paths.plan, "utf8"), readFile(paths.state, "utf8")])
    if (sha256(persistedPlan) !== intent.after_plan_hash || sha256(persistedState) !== intent.after_state_hash) throw new Error("Persisted replan artifacts do not match the forward intent.")
    await validateWorkUnit(persistedPlan, parseWorkUnitState(persistedState), input.projectRoot)
    const committed = await persistMutationReceipt(receipts, {
      version: 1,
      operation: "replan",
      work_unit_id: input.id,
      idempotency_key: input.idempotencyKey,
      request_digest: requestDigest,
      outcome: "committed",
      previous_revision: beforeState.revision,
      previous_state_hash: intent.previous_state_hash,
      previous_plan_hash: intent.previous_plan_hash,
      resulting_revision: afterState.revision,
      resulting_state_hash: intent.after_state_hash,
      resulting_plan_hash: intent.after_plan_hash,
      timestamp: new Date().toISOString(),
    })
    injectFault(input, "receipt_written")
    await rm(intentPath)
    await syncDirectory(paths.transactions)
    await releaseMutationLock(paths.basedir, owner)
    return { idempotent: false, receipt: committed }
  } catch (error) {
    if (!intentWritten) await releaseMutationLock(paths.basedir, owner)
    throw error
  }
}

export function deriveReplannedState(previous: WorkUnitState, plan: WorkUnitPlanInput, planText: string, dispositions: ReplanDisposition[]) {
  if (previous.status !== "active" && previous.status !== "paused") throw new Error("Replan requires active or paused Work Unit status.")
  if (previous.implementation_worker) throw new Error("Replan requires implementation-worker reconciliation first.")
  if (previous.goal.closure === "pending" || previous.goal.objective_sync === "pending") throw new Error("Replan is blocked by a pending Goal saga.")
  if (previous.goal.activation !== "active" && previous.goal.activation !== "not_required") throw new Error("Replan requires active or disabled Goal lifecycle.")
  const byId = new Map(dispositions.map((item) => [item.task_id, item.disposition]))
  if (byId.size !== dispositions.length || dispositions.length !== previous.tasks.length) throw new Error("Replan requires exactly one disposition for every previous task.")
  const previousById = new Map(previous.tasks.map((task) => [task.id, task]))
  const nextById = new Map(plan.tasks.map((task) => [task.id, task]))
  for (const task of previous.tasks) {
    const disposition = byId.get(task.id)
    if (!disposition) throw new Error(`Replan disposition is missing for task: ${task.id}`)
    const planned = nextById.get(task.id)
    if (disposition === "remove" && planned) throw new Error(`Removed task remains in replacement plan: ${task.id}`)
    if (disposition !== "remove" && !planned) throw new Error(`Retained/reset task is missing from replacement plan: ${task.id}`)
    if (disposition === "retain" && (task.status !== "complete" || planned?.title !== task.title)) throw new Error(`Retain requires an unchanged completed task: ${task.id}`)
  }
  const tasks = plan.tasks.map((planned) => {
    const prior = previousById.get(planned.id)
    const retained = prior && byId.get(planned.id) === "retain"
    return { id: planned.id, title: planned.title.trim(), status: retained ? "complete" as const : "not_started" as const }
  })
  const revision = previous.revision + 1
  const planHash = hashWorkUnitPlan(planText)
  return withWorkUnitChecksum({
    ...previous,
    revision,
    plan_hash: planHash,
    status: "replanning",
    tasks,
    verification: { status: "pending", verified_plan_hash: planHash, subject_revision: revision, physical_project_root: previous.physical_project_root, timestamp: new Date(0).toISOString(), checks: [], evidence_summary: "pending" },
    goal: { ...previous.goal, objective: workUnitGoalObjective(plan.id, plan.goal), objective_sync: previous.goal.activation === "active" ? "pending" : "not_required" },
  })
}

export function replanIntentPath(transactions: string, key: string) { return path.join(transactions, `replan-${sha256(key)}.yaml`) }

export async function readReplanIntent(file: string): Promise<ReplanIntent> {
  const value = YAML.parse(await readFile(file, "utf8")) as ReplanIntent
  const keys = ["version", "operation", "work_unit_id", "idempotency_key", "request_digest", "expected_revision", "phase", "previous_plan_hash", "previous_state_hash", "after_plan_hash", "after_state_hash", "after_plan_content", "after_state_content", "checksum"]
  if (!value || Object.keys(value).some((key) => !keys.includes(key)) || value.version !== 1 || value.operation !== "replan" || !value.work_unit_id || !value.idempotency_key
    || !["intent_written", "plan_written", "state_written"].includes(value.phase) || sha256(value.after_plan_content) !== value.after_plan_hash || sha256(value.after_state_content) !== value.after_state_hash
    || value.checksum !== intentChecksum(value)) throw new Error("Replan forward intent contract is invalid.")
  return value
}

export async function writeReplanIntentPhase(file: string, intent: ReplanIntent, phase: ReplanIntent["phase"]) {
  await writeSynced(file, serializeIntent(withIntentChecksum({ ...withoutChecksum(intent), phase })))
}

async function ensureReceipts(transactions: string) {
  const receipts = path.join(transactions, "receipts")
  try { await mkdir(receipts); await syncDirectory(transactions) } catch (error) {
    if (!hasCode(error, "EEXIST")) throw error
    const info = await lstat(receipts)
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Mutation receipts path is not a physical directory.")
  }
  return receipts
}

async function validateMissionReference(projectRoot: string, mission?: string) {
  if (!mission) return
  const candidate = path.join(projectRoot, mission)
  await rejectSymlinkPath(projectRoot, candidate)
  let physical: string
  try { physical = await realpath(candidate) } catch { throw new Error(`Plan parent_mission does not exist: ${mission}`) }
  const relative = path.relative(path.join(projectRoot, ".ramblings", "missions"), physical)
  if (relative.startsWith("..") || path.isAbsolute(relative) || !(await stat(physical)).isFile()) throw new Error(`Plan parent_mission is not a contained regular file: ${mission}`)
}

function withIntentChecksum(value: Omit<ReplanIntent, "checksum">): ReplanIntent { return { ...value, checksum: intentChecksum(value) } }
function withoutChecksum(value: ReplanIntent): Omit<ReplanIntent, "checksum"> { const { checksum: _checksum, ...rest } = value; return rest }
function intentChecksum(value: Omit<ReplanIntent, "checksum"> | ReplanIntent) { const { checksum: _checksum, ...rest } = value as ReplanIntent; return createHash("sha256").update(JSON.stringify(sortDeep(rest))).digest("hex") }
function serializeIntent(value: ReplanIntent) { return YAML.stringify(sortDeep(value), { indent: 2, lineWidth: 0 }) }
function sortDeep(value: unknown): unknown { if (Array.isArray(value)) return value.map(sortDeep); if (value && typeof value === "object") return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, sortDeep(item)])); return value }
function injectFault(input: ReplanWorkUnitInput, phase: ReplanPhase) { if (input.faultAfterPhase === phase) throw new Error(`Injected replan fault after ${phase}`) }
function hasCode(error: unknown, code: string) { return !!error && typeof error === "object" && "code" in error && error.code === code }
