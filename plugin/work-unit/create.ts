import { createHash, randomUUID } from "node:crypto"
import { lstat, mkdir, open, readFile, readdir, realpath, rename, rm, stat } from "node:fs/promises"
import path from "node:path"
import YAML from "yaml"
import { hashWorkUnitPlan, renderWorkUnitPlan } from "./plan"
import { workUnitPaths } from "./root"
import { createInitialWorkUnitState, parseWorkUnitState, serializeWorkUnitState, withWorkUnitChecksum } from "./state"
import type { WorkUnitPlanInput, WorkUnitState } from "./types"
import { rejectSymlinkPath, validatePlanInput, validateWorkUnit } from "./validate"

export interface BootstrapHistory {
  legacy_plan: string
  legacy_checklist: string
}

export interface CreateWorkUnitInput {
  projectRoot: string
  plan: WorkUnitPlanInput
  goalEnabled: boolean
  bootstrapHistory?: BootstrapHistory
  faultAfterPhase?: CreationPhase
}

export type CreationPhase = "journaled" | "plan_written" | "state_written" | "artifacts_written" | "committed"

export interface CreatedWorkUnit {
  planText: string
  state: WorkUnitState
  basedir: string
}

export async function createWorkUnit(input: CreateWorkUnitInput): Promise<CreatedWorkUnit> {
  validatePlanInput(input.plan)
  await validateMissionReference(input.projectRoot, input.plan.parent_mission)
  const paths = workUnitPaths(input.projectRoot, input.plan.id)
  await rejectSymlinkPath(input.projectRoot, paths.basedir)
  await mkdir(path.dirname(paths.basedir), { recursive: true })
  try {
    await mkdir(paths.basedir)
    await syncDirectory(path.dirname(paths.basedir))
  } catch (error) {
    if (hasCode(error, "EEXIST")) throw new Error(`Work Unit already exists or is reserved: ${input.plan.id}`)
    throw error
  }

  const operation = randomUUID()
  const journalDir = paths.transactions
  const journal = path.join(journalDir, `create-${operation}.yaml`)
  try {
    const planText = renderWorkUnitPlan(input.plan)
    let state = createInitialWorkUnitState(input.plan, hashWorkUnitPlan(planText), input.projectRoot)
    if (!input.goalEnabled) {
      state = withWorkUnitChecksum({ ...state, goal: { ...state.goal, activation: "not_required", objective_sync: "not_required", closure: "not_required" } })
    }
    const canonicalState = serializeWorkUnitState(state)
    const bootstrapManifest = input.bootstrapHistory ? bootstrapManifestFor(input.bootstrapHistory) : undefined
    const intent = {
      version: 1,
      operation: "create",
      id: input.plan.id,
      phase: "journaled",
      artifacts: {
        "plan.md": sha256(planText),
        "state.yaml": sha256(canonicalState),
        ...(bootstrapManifest ? {
          "bootstrap/legacy-plan.md": bootstrapManifest.files["legacy-plan.md"],
          "bootstrap/legacy-checklist.yaml": bootstrapManifest.files["legacy-checklist.yaml"],
          "bootstrap/manifest.yaml": sha256(YAML.stringify(bootstrapManifest)),
        } : {}),
      },
    }
    await mkdir(journalDir)
    await syncDirectory(paths.basedir)
    await writeSynced(journal, YAML.stringify(intent))
    injectFault(input, "journaled")
    await mkdir(paths.handoffs)
    await syncDirectory(paths.basedir)
    await writeSynced(paths.plan, planText)
    await writeSynced(journal, YAML.stringify({ ...intent, phase: "plan_written" }))
    injectFault(input, "plan_written")
    await writeSynced(paths.state, canonicalState)
    await writeSynced(journal, YAML.stringify({ ...intent, phase: "state_written" }))
    injectFault(input, "state_written")
    if (input.bootstrapHistory) await writeBootstrap(paths.bootstrap, input.bootstrapHistory, bootstrapManifest!)
    await writeSynced(journal, YAML.stringify({ ...intent, phase: "artifacts_written" }))
    injectFault(input, "artifacts_written")
    const [persistedPlan, persistedStateText] = await Promise.all([readFile(paths.plan, "utf8"), readFile(paths.state, "utf8")])
    const persistedState = parseWorkUnitState(persistedStateText)
    const validated = await validateWorkUnit(persistedPlan, persistedState, input.projectRoot)
    if (sha256(persistedPlan) !== intent.artifacts["plan.md"] || sha256(persistedStateText) !== intent.artifacts["state.yaml"]) throw new Error("Persisted Work Unit artifacts do not match creation intent.")
    if (input.bootstrapHistory) await validateBootstrap(paths.bootstrap, bootstrapManifest!)
    await writeSynced(journal, YAML.stringify({ ...intent, phase: "committed" }))
    injectFault(input, "committed")
    await rm(journal)
    await syncDirectory(journalDir)
    return { planText: persistedPlan, state: validated.state, basedir: paths.basedir }
  } catch (error) {
    // The reserved directory and journal are intentionally retained for explicit recovery.
    throw error
  }
}

export async function recoverCreationReservation(projectRoot: string, id: string, action: "complete" | "discard" | "quarantine") {
  const paths = workUnitPaths(projectRoot, id)
  let reservation
  try { reservation = await lstat(paths.basedir) } catch { throw new Error(`Creation reservation does not exist: ${id}`) }
  if (!reservation.isDirectory() || reservation.isSymbolicLink()) throw new Error(`Creation reservation is not a physical directory: ${id}`)
  const journals = await creationJournals(paths.transactions)
  if (journals.length === 0 && await isCompleteCleanUnit(projectRoot, paths)) throw new Error(`Refusing destructive recovery of complete Work Unit: ${id}`)
  if (action === "discard") {
    await validateDiscardableCreationReservation(projectRoot, paths, journals, id)
    await rm(paths.basedir, { recursive: true, force: true })
    await syncDirectory(path.dirname(paths.basedir))
    return { action, path: paths.basedir }
  }
  if (action === "quarantine") {
    const quarantineRoot = path.join(projectRoot, ".ramblings", "quarantine")
    await rejectSymlinkPath(projectRoot, quarantineRoot)
    await mkdir(quarantineRoot, { recursive: true })
    const physicalQuarantine = await realpath(quarantineRoot)
    const containment = path.relative(projectRoot, physicalQuarantine)
    if (containment.startsWith("..") || path.isAbsolute(containment)) throw new Error("Quarantine root escapes the physical project root.")
    const destination = path.join(quarantineRoot, `${id}-${randomUUID()}`)
    await rename(paths.basedir, destination)
    await syncDirectory(path.dirname(paths.basedir))
    await syncDirectory(quarantineRoot)
    return { action, path: destination }
  }
  if (journals.length !== 1) throw new Error(`Creation recovery requires exactly one journal for ${id}.`)
  const journalPath = path.join(paths.transactions, journals[0]!)
  const intent = parseCreationJournal(await readFile(journalPath, "utf8"), id)
  for (const [relative, digest] of Object.entries(intent.artifacts)) {
    const artifact = path.join(paths.basedir, relative)
    await rejectSymlinkPath(projectRoot, artifact)
    const content = await readFile(artifact, "utf8")
    if (sha256(content) !== digest) throw new Error(`Creation recovery artifact hash mismatch: ${relative}`)
  }
  const [planText, stateText] = await Promise.all([readFile(paths.plan, "utf8"), readFile(paths.state, "utf8")])
  await validateWorkUnit(planText, parseWorkUnitState(stateText), projectRoot)
  if (intent.hasBootstrap) await validateBootstrap(paths.bootstrap, YAML.parse(await readFile(path.join(paths.bootstrap, "manifest.yaml"), "utf8")))
  await rm(journalPath)
  await syncDirectory(paths.transactions)
  return { action, path: paths.basedir }
}

async function validateDiscardableCreationReservation(projectRoot: string, paths: ReturnType<typeof workUnitPaths>, journals: string[], id: string) {
  await rejectSymlinkPath(projectRoot, paths.basedir)
  if (journals.length === 0) {
    if ((await readdir(paths.basedir)).length !== 0) throw new Error(`Creation reservation contains unclassified content and requires quarantine: ${id}`)
    return
  }
  if (journals.length !== 1) throw new Error(`Creation discard requires exactly one valid journal for ${id}.`)
  const journalName = journals[0]!
  const journalPath = path.join(paths.transactions, journalName)
  const intent = parseCreationJournal(await readFile(journalPath, "utf8"), id)
  const allowedFiles = new Set([path.posix.join(".transactions", journalName), ...Object.keys(intent.artifacts)])
  const allowedDirectories = new Set([".transactions", "handoffs", ...(intent.hasBootstrap ? ["bootstrap"] : [])])
  const entries = await reservationEntries(paths.basedir)
  for (const entry of entries) {
    if (entry.symlink || (entry.directory ? !allowedDirectories.has(entry.relative) : !allowedFiles.has(entry.relative))) {
      throw new Error(`Creation reservation contains unclassified content and requires quarantine: ${entry.relative}`)
    }
  }
  for (const [relative, digest] of Object.entries(intent.artifacts)) {
    const artifact = path.join(paths.basedir, relative)
    try {
      const info = await lstat(artifact)
      if (!info.isFile() || info.isSymbolicLink() || sha256(await readFile(artifact, "utf8")) !== digest) throw new Error(`Creation reservation artifact is not safely discardable: ${relative}`)
    } catch (error) {
      if (hasCode(error, "ENOENT")) continue
      throw error
    }
  }
}

async function reservationEntries(root: string, relative = ""): Promise<Array<{ relative: string; directory: boolean; symlink: boolean }>> {
  const result: Array<{ relative: string; directory: boolean; symlink: boolean }> = []
  for (const entry of await readdir(path.join(root, relative), { withFileTypes: true })) {
    const child = path.join(relative, entry.name)
    const normalized = child.replaceAll("\\", "/")
    result.push({ relative: normalized, directory: entry.isDirectory(), symlink: entry.isSymbolicLink() })
    if (entry.isDirectory() && !entry.isSymbolicLink()) result.push(...await reservationEntries(root, child))
  }
  return result
}

const CREATION_PHASES: CreationPhase[] = ["journaled", "plan_written", "state_written", "artifacts_written", "committed"]
const CREATION_ARTIFACTS = new Set(["plan.md", "state.yaml", "bootstrap/legacy-plan.md", "bootstrap/legacy-checklist.yaml", "bootstrap/manifest.yaml"])

function parseCreationJournal(text: string, id: string) {
  const value = YAML.parse(text) as Record<string, unknown>
  if (!value || value.version !== 1 || value.operation !== "create" || value.id !== id || !CREATION_PHASES.includes(value.phase as CreationPhase) || !value.artifacts || typeof value.artifacts !== "object") throw new Error("Creation journal contract is invalid.")
  const artifacts = value.artifacts as Record<string, unknown>
  if (typeof artifacts["plan.md"] !== "string" || typeof artifacts["state.yaml"] !== "string") throw new Error("Creation journal is missing required artifact hashes.")
  for (const [relative, digest] of Object.entries(artifacts)) {
    if (!CREATION_ARTIFACTS.has(relative) || typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest)) throw new Error(`Creation journal artifact is invalid: ${relative}`)
  }
  const keys = Object.keys(artifacts)
  const bootstrap = ["bootstrap/legacy-plan.md", "bootstrap/legacy-checklist.yaml", "bootstrap/manifest.yaml"]
  const bootstrapCount = bootstrap.filter((key) => keys.includes(key)).length
  if (bootstrapCount !== 0 && bootstrapCount !== bootstrap.length) throw new Error("Creation journal bootstrap artifact set is incomplete.")
  return { artifacts: artifacts as Record<string, string>, hasBootstrap: bootstrapCount === bootstrap.length }
}

async function creationJournals(directory: string) {
  try { return (await readdir(directory)).filter((name) => name.startsWith("create-") && name.endsWith(".yaml")) } catch { return [] }
}

async function isCompleteCleanUnit(projectRoot: string, paths: ReturnType<typeof workUnitPaths>) {
  try {
    if ((await readdir(paths.transactions)).length !== 0 || !(await lstat(paths.handoffs)).isDirectory()) return false
    const [planText, stateText] = await Promise.all([readFile(paths.plan, "utf8"), readFile(paths.state, "utf8")])
    await validateWorkUnit(planText, parseWorkUnitState(stateText), projectRoot)
    return true
  } catch { return false }
}

async function writeBootstrap(directory: string, history: BootstrapHistory, manifest: ReturnType<typeof bootstrapManifestFor>) {
  await mkdir(directory)
  const planPath = path.join(directory, "legacy-plan.md")
  const checklistPath = path.join(directory, "legacy-checklist.yaml")
  await writeSynced(planPath, history.legacy_plan)
  await writeSynced(checklistPath, history.legacy_checklist)
  await writeSynced(path.join(directory, "manifest.yaml"), YAML.stringify(manifest))
}

function bootstrapManifestFor(history: BootstrapHistory) {
  return { version: 1, files: { "legacy-plan.md": sha256(history.legacy_plan), "legacy-checklist.yaml": sha256(history.legacy_checklist) } }
}

async function validateBootstrap(directory: string, manifest: ReturnType<typeof bootstrapManifestFor>) {
  const [plan, checklist, manifestText] = await Promise.all([
    readFile(path.join(directory, "legacy-plan.md"), "utf8"),
    readFile(path.join(directory, "legacy-checklist.yaml"), "utf8"),
    readFile(path.join(directory, "manifest.yaml"), "utf8"),
  ])
  if (sha256(plan) !== manifest.files["legacy-plan.md"] || sha256(checklist) !== manifest.files["legacy-checklist.yaml"] || YAML.stringify(YAML.parse(manifestText)) !== YAML.stringify(manifest)) throw new Error("Bootstrap history does not match its manifest.")
}

async function writeSynced(destination: string, content: string) {
  const temporary = `${destination}.tmp-${randomUUID()}`
  const handle = await open(temporary, "wx")
  try {
    await handle.writeFile(content, "utf8")
    await handle.sync()
  } finally {
    await handle.close()
  }
  await rename(temporary, destination)
  const parent = await open(path.dirname(destination), "r")
  try {
    await parent.sync()
  } finally {
    await parent.close()
  }
}

async function syncDirectory(directory: string) {
  const handle = await open(directory, "r")
  try { await handle.sync() } finally { await handle.close() }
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

function sha256(value: string) {
  return createHash("sha256").update(value).digest("hex")
}

function hasCode(error: unknown, code: string) {
  return !!error && typeof error === "object" && "code" in error && error.code === code
}

function injectFault(input: CreateWorkUnitInput, phase: CreationPhase) {
  if (input.faultAfterPhase === phase) throw new Error(`Injected creation fault after ${phase}`)
}
