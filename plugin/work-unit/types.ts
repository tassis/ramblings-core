export const WORK_UNIT_VERSION = 1 as const

export type WorkUnitStatus = "not_started" | "active" | "paused" | "replanning" | "verifying" | "done" | "cancelled"
export type WorkUnitTaskStatus = "not_started" | "in_progress" | "blocked" | "complete" | "cancelled"
export type GoalActivationStatus = "not_started" | "pending" | "active" | "not_required"
export type GoalConfirmationStatus = "not_started" | "pending" | "confirmed" | "not_required"
export type VerificationCheckType = "command" | "manual"

export interface WorkUnitPlanTaskInput {
  id: string
  title: string
  files?: string[]
  steps: string[]
  verification: string[]
  completion_criteria: string[]
  reentry?: string[]
}

export interface WorkUnitPlanInput {
  id: string
  goal: string
  risk: string
  approach: string
  verification: string[]
  completion_criteria: string[]
  tasks: WorkUnitPlanTaskInput[]
  parent_mission?: string
  parent_phase?: string
}

export interface WorkUnitTaskState {
  id: string
  title: string
  status: WorkUnitTaskStatus
  blocked_by?: string
  unblock_when?: string
  next_action?: string
  last_update?: string
}

export interface WorkUnitVerificationCheck {
  type: VerificationCheckType
  procedure: string
  exit_status?: number
  outcome: "passed" | "failed"
  summary: string
}

export interface WorkUnitVerification {
  status: "pending" | "passed" | "failed"
  verified_plan_hash: string
  subject_revision: number
  physical_project_root: string
  timestamp: string
  checks: WorkUnitVerificationCheck[]
  evidence_summary: string
}

export interface WorkUnitWorkerBinding {
  backend: string
  status: "dispatch_pending" | "running" | "result_ready" | "cancel_pending"
  task_id: string
  external_agent_id?: string
  external_workspace_id?: string
  allowed_paths: string[]
  dispatched_at?: string
  updated_at: string
  error?: string
  result?: string
  editor_owner: string
}

interface WorkUnitReceiptBase {
  timestamp: string
  reference: string
}

export interface WorkUnitWorkerReceipt extends WorkUnitReceiptBase {
  kind: "worker_collection_validated" | "worker_cancellation_validated"
  control_artifacts_validated?: boolean
}

export interface WorkUnitGoalReceipt extends WorkUnitReceiptBase {
  kind: "goal_activation" | "goal_objective_sync" | "goal_closure"
  goal_session_id: string
  objective: string
  agent: string
  observed_status: "active" | "paused" | "complete" | "unmet"
  history_reference: string
  predecessor_goal_session_id?: string
  closure_reason?: "completion" | "blocker" | "cancellation"
  reason?: string
}

export type WorkUnitReceipt = WorkUnitWorkerReceipt | WorkUnitGoalReceipt

export interface WorkUnitPredecessor {
  work_unit_id: string
  goal_session_id: string
  closure_receipt_reference: string
}

export interface WorkUnitCancellation {
  reason: string
  actor: string
  timestamp: string
}

export interface WorkUnitGoalState {
  activation: GoalActivationStatus
  objective_sync: GoalConfirmationStatus
  closure: GoalConfirmationStatus
  objective?: string
}

export interface WorkUnitState {
  version: typeof WORK_UNIT_VERSION
  work_unit_id: string
  revision: number
  checksum: string
  plan_hash: string
  physical_project_root: string
  status: WorkUnitStatus
  editor_owner: string
  tasks: WorkUnitTaskState[]
  verification: WorkUnitVerification
  cancellation?: WorkUnitCancellation
  goal: WorkUnitGoalState
  predecessors?: WorkUnitPredecessor[]
  receipts?: WorkUnitReceipt[]
  implementation_worker?: WorkUnitWorkerBinding
}

export type DerivedWorkUnitOutcome = "runnable" | "active" | "waiting" | "blocked" | "replanning" | "verifying" | "done" | "cancelled"

export interface WorkUnitPaths {
  basedir: string
  plan: string
  state: string
  handoffs: string
  bootstrap: string
  mutation: string
  transactions: string
}
