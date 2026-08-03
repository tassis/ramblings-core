import { lstat, readdir, readFile } from "node:fs/promises"
import path from "node:path"
import { parseWorkUnitState } from "./state"
import type { WorkUnitPlanInput, WorkUnitState } from "./types"
import { validateWorkUnit } from "./validate"
import { validateWorkUnitId } from "./root"

export type GetWorkUnitResult =
  | { kind: "resolved"; id: string; plan: WorkUnitPlanInput; state: WorkUnitState }
  | { kind: "none"; reason: string }
  | { kind: "ask-user"; reason: string; ids: string[] }
  | { kind: "incomplete"; reason: string; id: string }
  | { kind: "recovery-required"; reason: string; ids: string[] }

export async function getWorkUnit(projectRoot: string, id?: string): Promise<GetWorkUnitResult> {
  if (id) {
    validateWorkUnitId(id)
    return readExact(projectRoot, id)
  }
  const root = path.join(projectRoot, ".ramblings", "work")
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch (error) {
    if (hasCode(error, "ENOENT")) return { kind: "none", reason: "No Work Units exist." }
    throw error
  }
  const valid: Array<Extract<GetWorkUnitResult, { kind: "resolved" }>> = []
  const incomplete: string[] = []
  const recoveryRequired: string[] = []
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) {
      incomplete.push(entry.name)
      continue
    }
    const result = await readExact(projectRoot, entry.name)
    if (result.kind === "resolved" && result.state.status !== "done" && result.state.status !== "cancelled") valid.push(result)
    if (result.kind === "incomplete") incomplete.push(result.id)
    if (result.kind === "recovery-required") recoveryRequired.push(...result.ids)
  }
  if (recoveryRequired.length) return { kind: "recovery-required", reason: "Work Unit control operations require explicit recovery.", ids: [...new Set(recoveryRequired)] }
  if (incomplete.length) return { kind: "recovery-required", reason: "Incomplete Work Unit reservations require explicit recovery.", ids: incomplete }
  if (valid.length === 0) return { kind: "none", reason: "No complete active Work Unit exists." }
  if (valid.length > 1) return { kind: "ask-user", reason: "Multiple active Work Units exist.", ids: valid.map((unit) => unit.id) }
  return valid[0]!
}

async function readExact(projectRoot: string, id: string): Promise<GetWorkUnitResult> {
  const basedir = path.join(projectRoot, ".ramblings", "work", id)
  try {
    let entry
    try { entry = await lstat(basedir) } catch (error) {
      if (hasCode(error, "ENOENT")) return { kind: "none", reason: `Work Unit does not exist: ${id}` }
      throw error
    }
    if (!entry.isDirectory() || entry.isSymbolicLink()) return { kind: "incomplete", id, reason: "Work Unit reservation is not a physical directory." }
    const transactionDir = path.join(basedir, ".transactions")
    const [transactions, handoffs, mutation] = await Promise.all([
      readdir(transactionDir),
      lstat(path.join(basedir, "handoffs")),
      lstat(path.join(basedir, ".mutation")).then(() => true, (error) => {
        if (hasCode(error, "ENOENT")) return false
        throw error
      }),
    ])
    if (mutation) return { kind: "recovery-required", ids: [id], reason: "Work Unit has an outstanding mutation lock." }
    if (transactions.some((entry) => entry !== "receipts")) return { kind: "recovery-required", ids: [id], reason: "Work Unit has an outstanding or unknown transaction entry." }
    if (transactions.includes("receipts")) {
      const receipts = await lstat(path.join(transactionDir, "receipts"))
      if (!receipts.isDirectory() || receipts.isSymbolicLink()) return { kind: "recovery-required", ids: [id], reason: "Work Unit receipt history is not a physical directory." }
    }
    if (!handoffs.isDirectory() || handoffs.isSymbolicLink()) return { kind: "incomplete", id, reason: "Work Unit handoffs directory is invalid." }
    const [planText, stateText] = await Promise.all([
      readFile(path.join(basedir, "plan.md"), "utf8"),
      readFile(path.join(basedir, "state.yaml"), "utf8"),
    ])
    const state = parseWorkUnitState(stateText)
    const validated = await validateWorkUnit(planText, state, projectRoot)
    if (validated.plan.id !== id || validated.state.work_unit_id !== id) return { kind: "incomplete", id, reason: "Work Unit directory, plan, and state identities do not match." }
    return { kind: "resolved", id, ...validated }
  } catch (error) {
    if (hasCode(error, "ENOENT") || error instanceof Error) return { kind: "incomplete", id, reason: error instanceof Error ? error.message : String(error) }
    throw error
  }
}

function hasCode(error: unknown, code: string) {
  return !!error && typeof error === "object" && "code" in error && error.code === code
}
