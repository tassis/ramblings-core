import { readFile } from "node:fs/promises"
import { workUnitPaths } from "./root"
import { parseWorkUnitState, withWorkUnitChecksum } from "./state"
import { findMutationReceipt, runMutationTransaction } from "./transaction"
import type { WorkUnitGoalReceipt, WorkUnitState, WorkUnitTaskState, WorkUnitVerificationCheck } from "./types"

export type WorkUnitTransitionAction =
  | { type: "activate" }
  | { type: "task_start"; task_id: string }
  | { type: "task_block"; task_id: string; blocked_by: string; unblock_when: string; next_action: string }
  | { type: "task_unblock"; task_id: string }
  | { type: "task_complete"; task_id: string; next_action?: string }
  | { type: "pause" }
  | { type: "verification_begin" }
  | { type: "verification_record"; checks: WorkUnitVerificationCheck[]; evidence_summary: string }
  | { type: "verification_invalidate" }
  | { type: "done" }
  | { type: "goal_closure_confirm"; goal_session_id: string; objective: string; agent: string; history_reference: string; reason: string }
  | { type: "goal_activation_pending" }
  | { type: "goal_activation_confirm"; goal_session_id: string; objective: string; agent: string; history_reference: string; predecessor_goal_session_id?: string }
  | { type: "goal_objective_sync_confirm"; goal_session_id: string; objective: string; agent: string; observed_status: "active" | "paused"; history_reference: string }
  | { type: "blocker_closure_pending" }
  | { type: "blocker_closure_confirm"; goal_session_id: string; objective: string; agent: string; history_reference: string; reason: string }
  | { type: "cancellation_prepare"; reason: string; actor: string }
  | { type: "cancellation_closure_confirm"; goal_session_id: string; objective: string; agent: string; history_reference: string }
  | { type: "cancellation_finalize" }
  | { type: "replan_finalize_disabled"; status: "active" | "paused" }

export type NonTerminalTransitionAction = WorkUnitTransitionAction

export interface TransitionWorkUnitInput {
  projectRoot: string
  id: string
  sessionId: string
  idempotencyKey: string
  expectedRevision: number
  action: WorkUnitTransitionAction
  now?: () => Date
}

export async function transitionWorkUnit(input: TransitionWorkUnitInput) {
  const existing = await findMutationReceipt({ projectRoot: input.projectRoot, id: input.id, operation: "transition", idempotencyKey: input.idempotencyKey, expectedRevision: input.expectedRevision, request: input.action })
  if (existing) return { idempotent: true, receipt: existing }
  const paths = workUnitPaths(input.projectRoot, input.id)
  const [planText, stateText] = await Promise.all([readFile(paths.plan, "utf8"), readFile(paths.state, "utf8")])
  const previous = parseWorkUnitState(stateText)
  if (previous.revision !== input.expectedRevision) throw new Error(`Work Unit revision conflict: expected ${input.expectedRevision}, found ${previous.revision}.`)
  const next = deriveNonTerminalTransition(previous, input.action, (input.now ?? (() => new Date()))().toISOString())
  return runMutationTransaction({
    projectRoot: input.projectRoot,
    id: input.id,
    operation: "transition",
    sessionId: input.sessionId,
    idempotencyKey: input.idempotencyKey,
    expectedRevision: input.expectedRevision,
    request: input.action,
    nextPlanText: planText,
    nextState: next,
  })
}

export function deriveNonTerminalTransition(previous: WorkUnitState, action: WorkUnitTransitionAction, timestamp: string): WorkUnitState {
  if (Number.isNaN(Date.parse(timestamp))) throw new Error("Transition timestamp is invalid.")
  if (previous.status === "cancelled" || (previous.status === "replanning" && !["goal_objective_sync_confirm", "replan_finalize_disabled"].includes(action.type))) throw new Error(`Action ${action.type} is not allowed from Work Unit status ${previous.status}.`)
  if (previous.status === "done" && action.type !== "goal_closure_confirm") throw new Error(`Action ${action.type} is not allowed from Work Unit status done.`)
  if (previous.status === "verifying" && !["verification_record", "verification_invalidate", "done", "pause"].includes(action.type)) throw new Error(`Action ${action.type} is not allowed from Work Unit status verifying.`)
  if (previous.implementation_worker) throw new Error("Non-terminal transition actions require implementation-worker reconciliation first.")
  if (previous.goal.objective_sync === "pending" && action.type !== "goal_objective_sync_confirm") throw new Error("Transition action is blocked by a pending Goal objective-sync saga.")
  if (previous.goal.closure === "pending" && !["goal_closure_confirm", "blocker_closure_confirm", "cancellation_closure_confirm"].includes(action.type)) throw new Error("Transition action is blocked by a pending Goal closure saga.")
  const activationExempt = ["pause", "goal_activation_pending", "goal_activation_confirm", "goal_objective_sync_confirm", "goal_closure_confirm", "blocker_closure_confirm", "cancellation_closure_confirm", "cancellation_finalize", "replan_finalize_disabled"]
  if (!activationExempt.includes(action.type) && previous.goal.activation !== "active" && previous.goal.activation !== "not_required") throw new Error("Execution requires active or disabled Goal activation.")
  const revision = previous.revision + 1
  let status: WorkUnitState["status"] = previous.status
  let tasks = previous.tasks.map((task) => ({ ...task }))
  let invalidateVerification = false
  let verification = { ...previous.verification, checks: previous.verification.checks.map((check) => ({ ...check })), subject_revision: revision }
  let goal = { ...previous.goal }
  let receipts = previous.receipts ? [...previous.receipts] : undefined
  let preserveVerification = false

  switch (action.type) {
    case "activate": {
      if (previous.status !== "not_started" && previous.status !== "paused") throw new Error("Activate requires not_started or paused Work Unit status.")
      if (tasks.some((task) => task.status === "in_progress") || !tasks.some((task) => task.status === "not_started")) throw new Error("Activate requires no in_progress task and at least one runnable task.")
      status = "active"
      break
    }
    case "task_start": {
      if (previous.status !== "active" && previous.status !== "paused") throw new Error("Task start requires active or paused Work Unit status.")
      if (tasks.some((task) => task.status === "in_progress")) throw new Error("Task start requires no existing in_progress task.")
      tasks = updateTask(tasks, action.task_id, (task) => {
        if (task.status !== "not_started") throw new Error(`Task start requires not_started status: ${task.id}`)
        return clearTaskMetadata({ ...task, status: "in_progress", last_update: timestamp })
      })
      status = "active"
      invalidateVerification = true
      break
    }
    case "task_block": {
      requireText(action.blocked_by, "Task blocked_by")
      requireText(action.unblock_when, "Task unblock_when")
      requireText(action.next_action, "Task next_action")
      tasks = updateTask(tasks, action.task_id, (task) => {
        if (task.status !== "in_progress") throw new Error(`Task block requires in_progress status: ${task.id}`)
        return { ...task, status: "blocked", blocked_by: action.blocked_by.trim(), unblock_when: action.unblock_when.trim(), next_action: action.next_action.trim(), last_update: timestamp }
      })
      status = tasks.some((task) => task.status === "not_started") ? "active" : "paused"
      invalidateVerification = true
      break
    }
    case "task_unblock": {
      tasks = updateTask(tasks, action.task_id, (task) => {
        if (task.status !== "blocked") throw new Error(`Task unblock requires blocked status: ${task.id}`)
        return clearTaskMetadata({ ...task, status: "not_started", last_update: timestamp })
      })
      status = "active"
      invalidateVerification = true
      break
    }
    case "task_complete": {
      if (action.next_action !== undefined) requireText(action.next_action, "Task next_action")
      tasks = updateTask(tasks, action.task_id, (task) => {
        if (task.status !== "in_progress") throw new Error(`Task complete requires in_progress status: ${task.id}`)
        return { ...clearTaskMetadata({ ...task, status: "complete" }), next_action: action.next_action?.trim(), last_update: timestamp }
      })
      status = tasks.some((task) => task.status === "not_started") ? "active" : tasks.some((task) => task.status === "blocked") ? "paused" : "verifying"
      invalidateVerification = true
      break
    }
    case "pause": {
      if (previous.status !== "active" && previous.status !== "paused" && previous.status !== "verifying") throw new Error("Pause requires active, paused, or verifying Work Unit status.")
      if (tasks.some((task) => task.status === "in_progress")) throw new Error("Pause requires no in_progress task; block or complete the active task first.")
      status = "paused"
      break
    }
    case "verification_begin": {
      if (previous.status !== "active" && previous.status !== "paused") throw new Error("Verification begin requires active or paused Work Unit status.")
      if (tasks.some((task) => task.status !== "complete")) throw new Error("Verification begin requires every task complete.")
      status = "verifying"
      invalidateVerification = true
      break
    }
    case "verification_record": {
      if (previous.status !== "verifying") throw new Error("Verification record requires verifying Work Unit status.")
      requireText(action.evidence_summary, "Verification evidence_summary")
      if (action.checks.length === 0) throw new Error("Verification record requires at least one check.")
      const checks = action.checks.map((check) => ({ ...check }))
      const failed = checks.some((check) => check.outcome === "failed")
      verification = {
        status: failed ? "failed" : "passed",
        verified_plan_hash: previous.plan_hash,
        subject_revision: revision,
        physical_project_root: previous.physical_project_root,
        timestamp,
        checks,
        evidence_summary: action.evidence_summary.trim(),
      }
      status = "verifying"
      break
    }
    case "verification_invalidate": {
      if (previous.status !== "verifying" && previous.status !== "active" && previous.status !== "paused") throw new Error("Verification invalidation requires a non-terminal executable status.")
      invalidateVerification = true
      break
    }
    case "done": {
      if (previous.status !== "verifying" || previous.verification.status !== "passed" || previous.verification.subject_revision !== previous.revision) throw new Error("Done requires immediately preceding passed verification evidence.")
      if (tasks.some((task) => task.status !== "complete")) throw new Error("Done requires every task complete.")
      status = "done"
      goal = { ...goal, closure: previous.goal.activation === "active" ? "pending" : "not_required" }
      preserveVerification = true
      break
    }
    case "goal_closure_confirm": {
      if (previous.status !== "done" || previous.goal.activation !== "active" || previous.goal.closure !== "pending") throw new Error("Goal closure confirmation requires done state with pending active Goal closure.")
      for (const [label, value] of [["goal_session_id", action.goal_session_id], ["objective", action.objective], ["agent", action.agent], ["history_reference", action.history_reference], ["reason", action.reason]] as const) requireText(value, `Goal closure ${label}`)
      const receipt: WorkUnitGoalReceipt = {
        kind: "goal_closure",
        timestamp,
        reference: action.history_reference.trim(),
        goal_session_id: action.goal_session_id.trim(),
        objective: action.objective.trim(),
        agent: action.agent.trim(),
        observed_status: "complete",
        history_reference: action.history_reference.trim(),
        closure_reason: "completion",
        reason: action.reason.trim(),
      }
      receipts = [...(receipts ?? []), receipt]
      goal = { ...goal, closure: "confirmed" }
      preserveVerification = true
      break
    }
    case "goal_activation_pending": {
      if (previous.status !== "not_started" && previous.status !== "paused") throw new Error("Goal activation pending requires not_started or paused Work Unit status.")
      if (previous.goal.activation !== "not_started") throw new Error("Goal activation is not in not_started state.")
      status = "paused"
      goal = { ...goal, activation: "pending" }
      break
    }
    case "goal_activation_confirm": {
      if (previous.status !== "paused" || previous.goal.activation !== "pending") throw new Error("Goal activation confirmation requires paused state with pending activation.")
      if (!tasks.some((task) => task.status === "not_started") || tasks.some((task) => task.status === "in_progress")) throw new Error("Goal activation confirmation requires a runnable task and no in_progress task.")
      for (const [label, value] of [["goal_session_id", action.goal_session_id], ["objective", action.objective], ["agent", action.agent], ["history_reference", action.history_reference]] as const) requireText(value, `Goal activation ${label}`)
      if (action.predecessor_goal_session_id !== undefined) requireText(action.predecessor_goal_session_id, "Goal activation predecessor_goal_session_id")
      receipts = [...(receipts ?? []), goalReceipt("goal_activation", action, timestamp, "active")]
      goal = { ...goal, activation: "active" }
      status = "active"
      break
    }
    case "goal_objective_sync_confirm": {
      if (previous.status !== "replanning" || previous.goal.activation !== "active" || previous.goal.objective_sync !== "pending") throw new Error("Goal objective-sync confirmation requires replanning state with active Goal and pending sync.")
      for (const [label, value] of [["goal_session_id", action.goal_session_id], ["objective", action.objective], ["agent", action.agent], ["history_reference", action.history_reference]] as const) requireText(value, `Goal objective sync ${label}`)
      receipts = [...(receipts ?? []), goalReceipt("goal_objective_sync", action, timestamp, action.observed_status)]
      goal = { ...goal, objective_sync: "confirmed" }
      status = action.observed_status
      break
    }
    case "blocker_closure_pending": {
      if (previous.status !== "paused" || previous.goal.activation !== "active" || previous.goal.closure !== "not_started") throw new Error("Blocker closure pending requires paused state with active open Goal.")
      if (!tasks.some((task) => task.status === "blocked") || tasks.some((task) => task.status === "not_started" || task.status === "in_progress")) throw new Error("Blocker closure requires blocked work with no runnable task.")
      goal = { ...goal, closure: "pending" }
      break
    }
    case "blocker_closure_confirm": {
      if (previous.status !== "paused" || previous.goal.activation !== "active" || previous.goal.closure !== "pending") throw new Error("Blocker closure confirmation requires paused state with pending Goal closure.")
      for (const [label, value] of [["goal_session_id", action.goal_session_id], ["objective", action.objective], ["agent", action.agent], ["history_reference", action.history_reference], ["reason", action.reason]] as const) requireText(value, `Blocker closure ${label}`)
      receipts = [...(receipts ?? []), { ...goalReceipt("goal_closure", action, timestamp, "unmet"), closure_reason: "blocker", reason: action.reason.trim() }]
      goal = { ...goal, closure: "confirmed" }
      break
    }
    case "cancellation_prepare": {
      if (!["not_started", "active", "paused"].includes(previous.status)) throw new Error("Cancellation preparation requires non-terminal executable state.")
      requireText(action.reason, "Cancellation reason")
      requireText(action.actor, "Cancellation actor")
      tasks = tasks.map((task) => task.status === "complete" ? task : clearTaskMetadata({ ...task, status: "cancelled", last_update: timestamp }))
      status = "paused"
      goal = { ...goal, closure: previous.goal.activation === "active" ? "pending" : "not_required" }
      invalidateVerification = true
      break
    }
    case "cancellation_closure_confirm": {
      if (previous.status !== "paused" || !previous.cancellation || previous.goal.activation !== "active" || previous.goal.closure !== "pending") throw new Error("Cancellation closure confirmation requires prepared cancellation with pending active Goal closure.")
      for (const [label, value] of [["goal_session_id", action.goal_session_id], ["objective", action.objective], ["agent", action.agent], ["history_reference", action.history_reference]] as const) requireText(value, `Cancellation closure ${label}`)
      receipts = [...(receipts ?? []), { ...goalReceipt("goal_closure", action, timestamp, "unmet"), closure_reason: "cancellation", reason: previous.cancellation.reason }]
      goal = { ...goal, closure: "confirmed" }
      break
    }
    case "cancellation_finalize": {
      if (previous.status !== "paused" || !previous.cancellation || !["confirmed", "not_required"].includes(previous.goal.closure)) throw new Error("Cancellation finalization requires prepared cancellation and closed or disabled Goal lifecycle.")
      if (tasks.some((task) => task.status !== "complete" && task.status !== "cancelled")) throw new Error("Cancellation finalization requires every task complete or cancelled.")
      status = "cancelled"
      break
    }
    case "replan_finalize_disabled": {
      if (previous.status !== "replanning" || previous.goal.activation !== "not_required" || previous.goal.objective_sync !== "not_required") throw new Error("Disabled replan finalization requires replanning state with disabled Goal lifecycle.")
      if (action.status === "active" && !tasks.some((task) => task.status === "not_started")) throw new Error("Active replan finalization requires a runnable task.")
      status = action.status
      break
    }
  }

  if (previous.verification.status !== "pending" && action.type !== "verification_record" && !preserveVerification) invalidateVerification = true
  verification = invalidateVerification
    ? { ...previous.verification, status: "pending" as const, subject_revision: revision, timestamp: new Date(0).toISOString(), checks: [], evidence_summary: "pending" }
    : preserveVerification
      ? previous.verification
      : verification
  const cancellation = action.type === "cancellation_prepare"
    ? { reason: action.reason.trim(), actor: action.actor.trim(), timestamp }
    : previous.cancellation
  return withWorkUnitChecksum({ ...previous, revision, status, tasks, verification, goal, receipts, cancellation })
}

function updateTask(tasks: WorkUnitTaskState[], id: string, update: (task: WorkUnitTaskState) => WorkUnitTaskState) {
  let found = false
  const next = tasks.map((task) => {
    if (task.id !== id) return task
    found = true
    return update(task)
  })
  if (!found) throw new Error(`Work Unit task does not exist: ${id}`)
  return next
}

function clearTaskMetadata(task: WorkUnitTaskState): WorkUnitTaskState {
  const { blocked_by: _blockedBy, unblock_when: _unblockWhen, next_action: _nextAction, ...rest } = task
  return rest
}

function requireText(value: string, label: string) {
  if (!value.trim() || /[\u0000-\u001f\u007f]/.test(value)) throw new Error(`${label} must be non-empty text without control characters.`)
}

function goalReceipt(kind: WorkUnitGoalReceipt["kind"], action: { goal_session_id: string; objective: string; agent: string; history_reference: string; predecessor_goal_session_id?: string }, timestamp: string, observed_status: WorkUnitGoalReceipt["observed_status"]): WorkUnitGoalReceipt {
  return {
    kind,
    timestamp,
    reference: action.history_reference.trim(),
    goal_session_id: action.goal_session_id.trim(),
    objective: action.objective.trim(),
    agent: action.agent.trim(),
    observed_status,
    history_reference: action.history_reference.trim(),
    predecessor_goal_session_id: action.predecessor_goal_session_id?.trim(),
  }
}
