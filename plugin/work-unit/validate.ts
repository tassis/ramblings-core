import { lstat, realpath } from "node:fs/promises"
import path from "node:path"
import { normalizeGoal, parseWorkUnitPlan, hashWorkUnitPlan, workUnitGoalObjective } from "./plan"
import { assertPathContained, validateWorkUnitId, workUnitPaths } from "./root"
import { computeWorkUnitChecksum } from "./state"
import type { WorkUnitPlanInput, WorkUnitState, WorkUnitTaskStatus } from "./types"

const TASK_STATUSES: WorkUnitTaskStatus[] = ["not_started", "in_progress", "blocked", "complete", "cancelled"]
const UNIT_STATUSES = ["not_started", "active", "paused", "replanning", "verifying", "done", "cancelled"]
const PLACEHOLDER = /(?:\bTBD\b|\bTODO\b|<[^>]+>|\{\{[^}]+\}\})/i

export async function validateWorkUnit(planText: string, state: WorkUnitState, expectedRoot: string) {
  const plan = parseWorkUnitPlan(planText)
  validatePlanInput(plan)
  validateState(plan, planText, state, expectedRoot)
  const physicalRoot = await realpath(expectedRoot)
  if (state.physical_project_root !== physicalRoot) throw new Error("State physical_project_root does not match the physical project root.")
  for (const candidate of Object.values(workUnitPaths(physicalRoot, plan.id))) await rejectSymlinkPath(physicalRoot, candidate)
  return { plan, state }
}

export function validatePlanInput(plan: WorkUnitPlanInput) {
  validateWorkUnitId(plan.id)
  requireText(plan.goal, "Plan goal")
  requireText(plan.risk, "Plan risk")
  requireText(plan.approach, "Plan approach")
  if (PLACEHOLDER.test(plan.risk) || PLACEHOLDER.test(plan.approach)) throw new Error("Plan risk/approach contains a placeholder.")
  requireNonEmptyStrings(plan.verification, "Plan verification")
  requireNonEmptyStrings(plan.completion_criteria, "Plan completion_criteria")
  if (PLACEHOLDER.test(plan.goal)) throw new Error("Plan goal contains a placeholder.")
  if (plan.tasks.length === 0) throw new Error("Plan tasks must not be empty.")
  const ids = new Set<string>()
  for (const [index, task] of plan.tasks.entries()) {
    validateWorkUnitId(task.id)
    requireText(task.title, `Plan task ${index} title`)
    if (ids.has(task.id)) throw new Error(`Plan task id is duplicated: ${task.id}`)
    ids.add(task.id)
    if (PLACEHOLDER.test(task.title)) throw new Error(`Plan task ${task.id} title contains a placeholder.`)
    requireNonEmptyStrings(task.steps, `Plan task ${task.id} steps`)
    requireNonEmptyStrings(task.verification, `Plan task ${task.id} verification`)
    requireNonEmptyStrings(task.completion_criteria, `Plan task ${task.id} completion_criteria`)
    for (const [field, values] of Object.entries(task)) {
      if (Array.isArray(values) && values.some((value) => typeof value !== "string" || !value.trim() || PLACEHOLDER.test(value))) {
        throw new Error(`Plan task ${task.id} ${field} contains an empty value or placeholder.`)
      }
    }
  }
  if (plan.parent_mission && (!plan.parent_mission.startsWith(".ramblings/missions/") || !plan.parent_mission.endsWith(".md") || plan.parent_mission.includes(".."))) {
    throw new Error("Plan parent_mission must be a contained .ramblings/missions Markdown path.")
  }
}

export function validateState(plan: WorkUnitPlanInput, planText: string, state: WorkUnitState, expectedRoot: string) {
  assertStrictStateShape(state)
  if (state.version !== 1) throw new Error(`State version is invalid: ${String(state.version)}`)
  if (state.work_unit_id !== plan.id) throw new Error("State work_unit_id does not match plan.")
  if (!Number.isSafeInteger(state.revision) || state.revision < 1) throw new Error("State revision must be a positive integer starting at 1.")
  if (state.plan_hash !== hashWorkUnitPlan(planText)) throw new Error("State plan_hash does not match canonical plan content.")
  if (state.checksum !== computeWorkUnitChecksum(state)) throw new Error("State checksum does not match canonical state content.")
  if (!UNIT_STATUSES.includes(state.status)) throw new Error(`State status is invalid: ${String(state.status)}`)
  assertPathContained(expectedRoot, state.physical_project_root)
  if (state.tasks.length !== plan.tasks.length) throw new Error("State tasks do not match plan task count.")
  state.tasks.forEach((task, index) => {
    const planned = plan.tasks[index]
    if (!planned || task.id !== planned.id || task.title !== planned.title) throw new Error(`State task ${task.id} id/title/order does not match plan.`)
    if (!TASK_STATUSES.includes(task.status)) throw new Error(`State task ${task.id} has invalid status: ${String(task.status)}`)
    if (task.status === "blocked") {
      try {
        requireText(task.blocked_by, `State task ${task.id} blocked_by`)
        requireText(task.unblock_when, `State task ${task.id} unblock_when`)
        requireText(task.next_action, `State task ${task.id} next_action`)
      } catch {
        throw new Error(`State task ${task.id} blocked metadata is incomplete.`)
      }
    }
    for (const field of ["blocked_by", "unblock_when", "next_action", "last_update"] as const) if (task[field] !== undefined && typeof task[field] !== "string") throw new Error(`State task ${task.id} ${field} must be a string.`)
  })
  if (state.tasks.filter((task) => task.status === "in_progress").length > 1) throw new Error("State has more than one in_progress task.")
  if (state.status === "active" && !state.tasks.some((task) => task.status === "in_progress" || task.status === "not_started")) throw new Error("Active state requires a runnable task.")
  if (state.status === "active" && (state.goal.activation === "pending" || state.goal.objective_sync === "pending")) throw new Error("Active state cannot retain pending Goal activation or objective sync.")
  if (["active", "replanning", "verifying", "not_started"].includes(state.status) && state.goal.closure === "confirmed") throw new Error(`${state.status} state cannot have confirmed Goal closure.`)
  if (state.status === "verifying" && state.tasks.some((task) => task.status === "not_started" || task.status === "in_progress")) throw new Error("Verifying state cannot contain a runnable task.")
  validateVerification(state)
  validateWorker(state)
  if (state.status === "done") {
    if (!state.verification) throw new Error("Done state requires verification evidence.")
    if (state.tasks.some((task) => task.status !== "complete")) throw new Error("Done state contains unfinished tasks.")
    if (state.goal.activation === "pending" || state.goal.objective_sync === "pending") throw new Error("Done state cannot retain pending Goal activation or objective sync.")
  }
  if (state.status === "cancelled" && (!state.cancellation || !["confirmed", "not_required"].includes(state.goal.closure))) {
    throw new Error("Cancelled state requires cancellation metadata and closed Goal lifecycle.")
  }
  if (state.status === "cancelled" && state.tasks.some((task) => task.status !== "complete" && task.status !== "cancelled")) throw new Error("Cancelled state contains unfinished tasks.")
  if (state.cancellation) {
    requireText(state.cancellation.reason, "Cancellation reason")
    requireText(state.cancellation.actor, "Cancellation actor")
    if (Number.isNaN(Date.parse(state.cancellation.timestamp))) throw new Error("Cancellation timestamp is invalid.")
  }
  if (state.predecessors && (!Array.isArray(state.predecessors) || state.predecessors.some((item) => !item || typeof item.work_unit_id !== "string" || typeof item.goal_session_id !== "string" || typeof item.closure_receipt_reference !== "string"))) throw new Error("State predecessors are invalid.")
  if (state.receipts && (!Array.isArray(state.receipts) || state.receipts.some((receipt) => !receipt || typeof receipt.kind !== "string" || typeof receipt.reference !== "string" || Number.isNaN(Date.parse(receipt.timestamp))))) throw new Error("State receipts are invalid.")
  if (!["not_started", "pending", "active", "not_required"].includes(state.goal.activation)) throw new Error(`State goal.activation is invalid: ${String(state.goal.activation)}`)
  for (const field of ["objective_sync", "closure"] as const) if (!["not_started", "pending", "confirmed", "not_required"].includes(state.goal[field])) throw new Error(`State goal.${field} is invalid: ${String(state.goal[field])}`)
  validateGoalReceipts(state)
  if (state.goal.objective !== undefined && typeof state.goal.objective !== "string") throw new Error("State Goal objective must be a string.")
  if (normalizeGoal(state.goal.objective ?? "") !== normalizeGoal(workUnitGoalObjective(plan.id, plan.goal))) throw new Error("State Goal objective does not match the prefixed Work Unit objective.")
}

export async function rejectSymlinkPath(projectRoot: string, candidate: string) {
  assertPathContained(projectRoot, candidate)
  const relative = path.relative(projectRoot, candidate)
  let current = projectRoot
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, segment)
    try {
      if ((await lstat(current)).isSymbolicLink()) throw new Error(`Symlink paths are not allowed: ${current}`)
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return
      throw error
    }
  }
}

function validateVerification(state: WorkUnitState) {
  const evidence = state.verification
  if (!evidence) throw new Error("State verification is required.")
  if (evidence.verified_plan_hash !== state.plan_hash) throw new Error("Verification verified_plan_hash does not match state plan_hash.")
  const doneEvidenceRevision = state.goal.closure === "confirmed" ? state.revision - 2 : state.revision - 1
  const validSubjectRevision = state.status === "done" ? evidence.subject_revision === doneEvidenceRevision : evidence.subject_revision === state.revision
  if (!Number.isSafeInteger(evidence.subject_revision) || !validSubjectRevision) throw new Error("Verification subject_revision must bind the verified state revision.")
  if (evidence.physical_project_root !== state.physical_project_root) throw new Error("Verification physical_project_root does not match state.")
  requireText(evidence.evidence_summary, "Verification evidence_summary")
  if (Number.isNaN(Date.parse(evidence.timestamp))) throw new Error("Verification timestamp is invalid.")
  if (evidence.status === "pending") {
    if (state.status === "done") throw new Error("Done state requires passed verification.")
    if (evidence.checks.length !== 0) throw new Error("Pending verification cannot contain checks.")
    return
  }
  if (evidence.status !== "passed" && evidence.status !== "failed") throw new Error(`Verification status is invalid: ${String(evidence.status)}`)
  if (evidence.checks.length === 0) throw new Error("Completed verification requires at least one check.")
  evidence.checks.forEach((check, index) => {
    requireText(check.procedure, `Verification check ${index} procedure`)
    requireText(check.summary, `Verification check ${index} summary`)
    if (check.type !== "command" && check.type !== "manual") throw new Error(`Verification check ${index} type is invalid.`)
    if (check.outcome !== "passed" && check.outcome !== "failed") throw new Error(`Verification check ${index} outcome is invalid.`)
    if (check.type === "command" && !Number.isInteger(check.exit_status)) throw new Error(`Verification check ${index} command requires exit_status.`)
    if (check.type === "command" && ((check.exit_status === 0) !== (check.outcome === "passed"))) throw new Error(`Verification check ${index} command outcome does not match exit_status.`)
    if (check.type === "manual" && check.exit_status !== undefined) throw new Error(`Verification check ${index} manual cannot contain exit_status.`)
  })
  if (evidence.status === "passed" && (evidence.checks.some((check) => check.outcome !== "passed") || !evidence.checks.some((check) => check.outcome === "passed"))) {
    throw new Error("Passed verification requires at least one passed check and no failed checks.")
  }
  if (evidence.status === "failed" && !evidence.checks.some((check) => check.outcome === "failed")) throw new Error("Failed verification requires at least one failed check.")
  if (state.status === "done" && evidence.status !== "passed") throw new Error("Done state requires passed verification.")
}

function validateWorker(state: WorkUnitState) {
  const worker = state.implementation_worker
  if (!worker) {
    if (state.editor_owner !== "session") throw new Error("State without implementation_worker must return editor_owner to the active session.")
    return
  }
  requireText(state.editor_owner, "State editor_owner")
  if (!state.tasks.some((task) => task.id === worker.task_id && task.status === "in_progress")) throw new Error("Worker binding must reference the in_progress task.")
  if (worker.allowed_paths.length === 0) throw new Error("Worker binding requires allowed paths.")
  requireText(worker.backend, "Worker backend")
  requireText(worker.updated_at, "Worker updated_at")
  if (Number.isNaN(Date.parse(worker.updated_at)) || (worker.dispatched_at && Number.isNaN(Date.parse(worker.dispatched_at)))) throw new Error("Worker timestamps are invalid.")
  if (!["dispatch_pending", "running", "result_ready", "cancel_pending"].includes(worker.status)) throw new Error(`Worker status is invalid: ${String(worker.status)}`)
  requireText(worker.editor_owner, "Worker editor_owner")
  for (const field of ["external_agent_id", "external_workspace_id", "dispatched_at", "error", "result"] as const) if (worker[field] !== undefined && typeof worker[field] !== "string") throw new Error(`Worker ${field} must be a string.`)
  if (state.editor_owner !== worker.editor_owner || state.editor_owner === "session") throw new Error("Active worker must retain authoritative product editor ownership.")
  for (const allowedPath of worker.allowed_paths) {
    if (typeof allowedPath !== "string") throw new Error("Worker allowed paths must be strings.")
    const slashNormalized = allowedPath.replaceAll("\\", "/")
    const normalized = path.posix.normalize(slashNormalized)
    if (!slashNormalized || normalized === "." || normalized.startsWith("/") || /^[A-Za-z]:\//.test(normalized) || slashNormalized.split("/").includes("..") || normalized === ".ramblings" || normalized.startsWith(".ramblings/")) throw new Error(`Worker allowed path is invalid: ${allowedPath}`)
  }
}

export function validateStateTransition(previous: WorkUnitState, next: WorkUnitState) {
  if (next.revision !== previous.revision + 1) throw new Error("State transition must increment revision exactly once.")
  if (next.work_unit_id !== previous.work_unit_id || next.physical_project_root !== previous.physical_project_root) throw new Error("State transition cannot change Work Unit identity or physical root.")
  if (next.plan_hash !== previous.plan_hash && previous.status !== "replanning" && next.status !== "replanning") throw new Error("Plan hash may change only during replanning.")
  const allowed: Record<WorkUnitState["status"], WorkUnitState["status"][]> = {
    not_started: ["active", "paused", "cancelled"],
    active: ["active", "paused", "replanning", "verifying"],
    paused: ["paused", "active", "replanning", "verifying", "cancelled"],
    replanning: ["paused", "active"],
    verifying: ["active", "paused", "verifying", "done"],
    done: ["done"],
    cancelled: [],
  }
  if (!allowed[previous.status].includes(next.status)) throw new Error(`Invalid Work Unit status transition: ${previous.status} -> ${next.status}`)
  if (previous.status === "done" && next.status === "done" && !(previous.goal.closure === "pending" && next.goal.closure === "confirmed")) throw new Error("Done bookkeeping transition may only confirm pending Goal closure.")
  const taskAllowed: Record<WorkUnitTaskStatus, WorkUnitTaskStatus[]> = {
    not_started: ["not_started", "in_progress", "blocked", "cancelled"],
    in_progress: ["in_progress", "blocked", "complete", "cancelled"],
    blocked: ["blocked", "not_started", "in_progress", "cancelled"],
    complete: ["complete", "not_started"],
    cancelled: ["cancelled", "not_started"],
  }
  previous.tasks.forEach((task, index) => {
    const nextTask = next.tasks[index]
    if (!nextTask || !taskAllowed[task.status].includes(nextTask.status)) throw new Error(`Invalid task ${task.id} transition: ${task.status} -> ${String(nextTask?.status)}`)
    if (previous.implementation_worker?.task_id === task.id && nextTask.status === "complete") throw new Error("Worker success cannot directly complete a task.")
  })
  if (previous.implementation_worker && !next.implementation_worker) {
    const added = next.receipts?.slice(previous.receipts?.length ?? 0) ?? []
    const expectedReceipt = previous.implementation_worker.status === "result_ready"
      ? "worker_collection_validated"
      : previous.implementation_worker.status === "cancel_pending"
        ? "worker_cancellation_validated"
        : null
    if (!expectedReceipt || !added.some((receipt) => receipt.kind === expectedReceipt && receipt.control_artifacts_validated === true)) {
      throw new Error("Returning editor ownership requires a validated worker collection or cancellation receipt.")
    }
  }
  if (!previous.implementation_worker && next.implementation_worker && next.implementation_worker.status !== "dispatch_pending") throw new Error("A new worker binding must start dispatch_pending.")
  const previousReceipts = previous.receipts ?? []
  if (JSON.stringify((next.receipts ?? []).slice(0, previousReceipts.length)) !== JSON.stringify(previousReceipts)) throw new Error("State receipts must be append-only.")
  if (previous.implementation_worker && next.implementation_worker) {
    const workerAllowed: Record<string, string[]> = {
      dispatch_pending: ["dispatch_pending", "running", "cancel_pending"],
      running: ["running", "result_ready", "cancel_pending"],
      result_ready: ["result_ready", "cancel_pending"],
      cancel_pending: ["cancel_pending"],
    }
    if (!workerAllowed[previous.implementation_worker.status]?.includes(next.implementation_worker.status)) throw new Error(`Invalid worker status transition: ${previous.implementation_worker.status} -> ${next.implementation_worker.status}`)
  }
  const activationAllowed: Record<string, string[]> = { not_started: ["not_started", "pending", "not_required"], pending: ["pending", "active", "not_required"], active: ["active"], not_required: ["not_required"] }
  const syncAllowed: Record<string, string[]> = { not_started: ["not_started", "pending", "not_required"], pending: ["pending", "confirmed", "not_required"], confirmed: ["confirmed", "pending"], not_required: ["not_required"] }
  const closureAllowed: Record<string, string[]> = { not_started: ["not_started", "pending", "not_required"], pending: ["pending", "confirmed", "not_required"], confirmed: ["confirmed"], not_required: ["not_required"] }
  if (!activationAllowed[previous.goal.activation]?.includes(next.goal.activation)) throw new Error(`Invalid Goal activation transition: ${previous.goal.activation} -> ${next.goal.activation}`)
  if (!syncAllowed[previous.goal.objective_sync]?.includes(next.goal.objective_sync)) throw new Error(`Invalid Goal objective_sync transition: ${previous.goal.objective_sync} -> ${next.goal.objective_sync}`)
  if (previous.goal.objective_sync === "confirmed" && next.goal.objective_sync === "pending" && next.status !== "replanning") throw new Error("Goal objective sync may become pending only during replanning.")
  if (!closureAllowed[previous.goal.closure]?.includes(next.goal.closure)) throw new Error(`Invalid Goal closure transition: ${previous.goal.closure} -> ${next.goal.closure}`)
  if (previous.goal.closure === "pending" && next.goal.closure === "confirmed" && !["paused", "done", "cancelled"].includes(next.status)) throw new Error("Goal closure may be confirmed only for paused or terminal work.")
  const regressed = previous.tasks.some((task, index) => ["complete", "cancelled"].includes(task.status) && next.tasks[index]?.status === "not_started")
  if (regressed && next.verification.status !== "pending") throw new Error("Task regression must invalidate verification to pending.")
  if (previous.plan_hash !== next.plan_hash && next.verification.status !== "pending") throw new Error("Replanning must invalidate verification to pending.")
  if (previous.verification.status === "passed" && next.status === "done" && JSON.stringify(previous.verification) !== JSON.stringify(next.verification)) throw new Error("Done transition must preserve immutable verification evidence.")
}

function assertStrictStateShape(state: WorkUnitState) {
  rejectUnknown(state as unknown as Record<string, unknown>, ["version", "work_unit_id", "revision", "checksum", "plan_hash", "physical_project_root", "status", "editor_owner", "tasks", "verification", "cancellation", "goal", "predecessors", "receipts", "implementation_worker"], "State")
  for (const legacy of ["plan", "active_task", "notes"]) if (legacy in (state as unknown as Record<string, unknown>)) throw new Error(`State legacy field is forbidden: ${legacy}`)
  if (!Array.isArray(state.tasks) || !state.goal || typeof state.goal !== "object" || !state.verification || typeof state.verification !== "object") throw new Error("State required objects are missing.")
  for (const field of ["activation", "objective_sync", "closure"]) if (!(field in state.goal)) throw new Error(`State goal is missing required field: ${field}`)
  rejectUnknown(state.goal as unknown as Record<string, unknown>, ["activation", "objective_sync", "closure", "objective"], "State goal")
  state.tasks.forEach((task, index) => {
    if (!task || typeof task !== "object") throw new Error(`State task ${index} must be an object.`)
    rejectUnknown(task as unknown as Record<string, unknown>, ["id", "title", "status", "blocked_by", "unblock_when", "next_action", "last_update"], `State task ${index}`)
  })
  rejectUnknown(state.verification as unknown as Record<string, unknown>, ["status", "verified_plan_hash", "subject_revision", "physical_project_root", "timestamp", "checks", "evidence_summary"], "State verification")
  if (!Array.isArray(state.verification.checks)) throw new Error("State verification checks must be an array.")
  state.verification.checks.forEach((check, index) => {
    if (!check || typeof check !== "object") throw new Error(`State verification check ${index} must be an object.`)
    rejectUnknown(check as unknown as Record<string, unknown>, ["type", "procedure", "exit_status", "outcome", "summary"], `State verification check ${index}`)
  })
  if (state.cancellation) rejectUnknown(state.cancellation as unknown as Record<string, unknown>, ["reason", "actor", "timestamp"], "State cancellation")
  if (state.receipts !== undefined && !Array.isArray(state.receipts)) throw new Error("State receipts must be an array.")
  state.receipts?.forEach((receipt, index) => {
    if (!receipt || typeof receipt !== "object") throw new Error(`State receipt ${index} must be an object.`)
    const goalReceipt = ["goal_activation", "goal_objective_sync", "goal_closure"].includes(receipt.kind)
    rejectUnknown(receipt as unknown as Record<string, unknown>, goalReceipt
      ? ["kind", "timestamp", "reference", "goal_session_id", "objective", "agent", "observed_status", "history_reference", "predecessor_goal_session_id", "closure_reason", "reason"]
      : ["kind", "timestamp", "reference", "control_artifacts_validated"], `State receipt ${index}`)
    for (const field of ["kind", "timestamp", "reference"] as const) if (typeof receipt[field] !== "string") throw new Error(`State receipt ${index} ${field} must be a string.`)
    if (!goalReceipt) {
      const value = receipt as import("./types").WorkUnitWorkerReceipt
      if (value.control_artifacts_validated !== undefined && typeof value.control_artifacts_validated !== "boolean") throw new Error(`State receipt ${index} control_artifacts_validated must be a boolean.`)
    }
    if (goalReceipt) {
      const value = receipt as import("./types").WorkUnitGoalReceipt
      for (const field of ["goal_session_id", "objective", "agent", "history_reference"] as const) requireText(value[field], `State receipt ${index} ${field}`)
      if (value.predecessor_goal_session_id !== undefined) requireText(value.predecessor_goal_session_id, `State receipt ${index} predecessor_goal_session_id`)
      if (!["active", "paused", "complete", "unmet"].includes(value.observed_status)) throw new Error(`State receipt ${index} observed_status is invalid.`)
      if (value.kind === "goal_closure") {
        if (!["completion", "blocker", "cancellation"].includes(value.closure_reason ?? "")) throw new Error(`State receipt ${index} closure_reason is invalid.`)
        requireText(value.reason, `State receipt ${index} reason`)
      }
    }
  })
  state.predecessors?.forEach((predecessor, index) => {
    if (!predecessor || typeof predecessor !== "object") throw new Error(`State predecessor ${index} must be an object.`)
    rejectUnknown(predecessor as unknown as Record<string, unknown>, ["work_unit_id", "goal_session_id", "closure_receipt_reference"], `State predecessor ${index}`)
  })
  if (state.implementation_worker) {
    if (typeof state.implementation_worker !== "object" || !Array.isArray(state.implementation_worker.allowed_paths)) throw new Error("State implementation_worker shape is invalid.")
    rejectUnknown(state.implementation_worker as unknown as Record<string, unknown>, ["backend", "status", "task_id", "external_agent_id", "external_workspace_id", "allowed_paths", "dispatched_at", "updated_at", "error", "result", "editor_owner"], "State implementation_worker")
  }
}

function validateGoalReceipts(state: WorkUnitState) {
  const allowedKinds = new Set(["worker_collection_validated", "worker_cancellation_validated", "goal_activation", "goal_objective_sync", "goal_closure"])
  const unknown = state.receipts?.find((receipt) => !allowedKinds.has(receipt.kind))
  if (unknown) throw new Error(`State receipt kind is invalid: ${String(unknown.kind)}`)
  const receipts = (state.receipts ?? []).filter((receipt): receipt is import("./types").WorkUnitGoalReceipt => receipt.kind.startsWith("goal_"))
  const newestFirst = [...receipts].reverse()
  const activation = newestFirst.find((receipt) => receipt.kind === "goal_activation")
  const sync = newestFirst.find((receipt) => receipt.kind === "goal_objective_sync")
  const closure = newestFirst.find((receipt) => receipt.kind === "goal_closure")
  const lifecycleValues = [state.goal.activation, state.goal.objective_sync, state.goal.closure]
  if (lifecycleValues.includes("not_required")) {
    if (!lifecycleValues.every((value) => value === "not_required") || receipts.length > 0) throw new Error("Disabled Goal mode requires all lifecycle fields not_required and no Goal receipts.")
    return
  }
  if (state.goal.activation === "active" && (!activation || activation.observed_status !== "active" || (state.goal.objective_sync !== "pending" && normalizeGoal(activation.objective) !== normalizeGoal(state.goal.objective ?? "")))) {
    throw new Error("Active Goal lifecycle requires a matching activation receipt.")
  }
  if (state.goal.objective_sync === "confirmed" && (!sync || normalizeGoal(sync.objective) !== normalizeGoal(state.goal.objective ?? ""))) throw new Error("Confirmed Goal objective sync requires a matching receipt.")
  if (sync && !["active", "paused"].includes(sync.observed_status)) throw new Error("Goal objective sync receipt must observe an active or paused Goal.")
  for (const receipt of [sync, closure]) {
    if (receipt && activation && (receipt.goal_session_id !== activation.goal_session_id || receipt.agent !== activation.agent)) throw new Error("Goal lifecycle receipts must identify the same Goal session and agent.")
  }
  if (state.goal.closure === "confirmed") {
    if (!closure || state.goal.activation !== "active" || !activation) throw new Error("Confirmed Goal closure requires the activated Goal and matching receipts.")
    const expected = closure.closure_reason === "completion" ? "complete" : "unmet"
    if (closure.observed_status !== expected || normalizeGoal(closure.objective) !== normalizeGoal(state.goal.objective ?? "")) throw new Error("Goal closure receipt does not match terminal state.")
    if (state.status === "done" && closure.closure_reason !== "completion") throw new Error("Done state requires a completion Goal closure receipt.")
    if (state.status === "cancelled" && closure.closure_reason !== "cancellation") throw new Error("Cancelled state requires a cancellation Goal closure receipt.")
    if (state.status === "paused" && closure.closure_reason === "completion") throw new Error("Paused state cannot use a completion Goal closure receipt.")
  }
  if (state.predecessors?.length && state.goal.activation === "active") {
    const predecessor = state.predecessors.at(-1)!
    if (activation?.predecessor_goal_session_id !== predecessor.goal_session_id) throw new Error("Successor Goal activation does not match the declared predecessor Goal.")
  }
}

function rejectUnknown(value: Record<string, unknown>, allowed: string[], label: string) {
  const key = Object.keys(value).find((candidate) => !allowed.includes(candidate))
  if (key) throw new Error(`${label} contains unknown field: ${key}`)
}

function requireText(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || value.trim().length === 0) throw new Error(`${label} must be a non-empty string.`)
}

function requireNonEmptyStrings(value: unknown, label: string): asserts value is string[] {
  if (!Array.isArray(value) || value.length === 0 || value.some((item) => typeof item !== "string" || !item.trim() || PLACEHOLDER.test(item))) {
    throw new Error(`${label} must contain non-empty, non-placeholder strings.`)
  }
}
