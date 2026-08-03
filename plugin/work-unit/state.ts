import { createHash } from "node:crypto"
import YAML from "yaml"
import { WORK_UNIT_VERSION, type DerivedWorkUnitOutcome, type WorkUnitPlanInput, type WorkUnitState } from "./types"
import { workUnitGoalObjective } from "./plan"

export function createInitialWorkUnitState(plan: WorkUnitPlanInput, planHash: string, physicalProjectRoot: string): WorkUnitState {
  const state: WorkUnitState = {
    version: WORK_UNIT_VERSION,
    work_unit_id: plan.id,
    revision: 1,
    checksum: "",
    plan_hash: planHash,
    physical_project_root: physicalProjectRoot,
    status: "not_started",
    editor_owner: "session",
    tasks: plan.tasks.map(({ id, title }) => ({ id, title: title.trim(), status: "not_started" })),
    verification: {
      status: "pending",
      verified_plan_hash: planHash,
      subject_revision: 1,
      physical_project_root: physicalProjectRoot,
      timestamp: new Date(0).toISOString(),
      checks: [],
      evidence_summary: "pending",
    },
    goal: { activation: "not_started", objective_sync: "not_started", closure: "not_started", objective: workUnitGoalObjective(plan.id, plan.goal) },
  }
  return withWorkUnitChecksum(state)
}

export function canonicalStateContent(state: WorkUnitState) {
  const { checksum: _checksum, ...content } = state
  return YAML.stringify(sortDeep(content), { indent: 2, lineWidth: 0 })
}

export function computeWorkUnitChecksum(state: WorkUnitState) {
  return createHash("sha256").update(canonicalStateContent(state), "utf8").digest("hex")
}

export function withWorkUnitChecksum(state: WorkUnitState): WorkUnitState {
  return { ...state, checksum: computeWorkUnitChecksum(state) }
}

export function serializeWorkUnitState(state: WorkUnitState) {
  return YAML.stringify(sortDeep(withWorkUnitChecksum(state)), { indent: 2, lineWidth: 0 })
}

export function parseWorkUnitState(text: string): WorkUnitState {
  const parsed = YAML.parse(text)
  if (!parsed || typeof parsed !== "object") throw new Error("State YAML did not parse to an object.")
  const value = parsed as Record<string, unknown>
  const allowed = ["version", "work_unit_id", "revision", "checksum", "plan_hash", "physical_project_root", "status", "editor_owner", "tasks", "verification", "cancellation", "goal", "predecessors", "receipts", "implementation_worker"]
  const unknown = Object.keys(value).find((key) => !allowed.includes(key))
  if (unknown) throw new Error(`State contains unknown field: ${unknown}`)
  for (const required of ["version", "work_unit_id", "revision", "checksum", "plan_hash", "physical_project_root", "status", "editor_owner", "tasks", "verification", "goal"]) {
    if (!(required in value)) throw new Error(`State is missing required field: ${required}`)
  }
  if (!Array.isArray(value.tasks) || typeof value.goal !== "object" || typeof value.verification !== "object") throw new Error("State required objects have invalid types.")
  return parsed as WorkUnitState
}

export function deriveWorkUnitOutcome(state: WorkUnitState): DerivedWorkUnitOutcome {
  if (state.status === "done" || state.status === "cancelled" || state.status === "replanning" || state.status === "verifying") return state.status
  if (state.tasks.some((task) => task.status === "in_progress")) return "active"
  if (state.status === "paused") return state.tasks.some((task) => task.status === "blocked") && !state.tasks.some((task) => task.status === "not_started") ? "blocked" : "waiting"
  if (state.tasks.some((task) => task.status === "not_started")) return "runnable"
  if (state.tasks.some((task) => task.status === "blocked")) return "blocked"
  return state.tasks.every((task) => task.status === "complete" || task.status === "cancelled") ? "verifying" : "blocked"
}

function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortDeep)
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, sortDeep(item)]))
  }
  return value
}
