import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export const agentConfigFile = "ramblings.config.json"

export const BUILT_IN_AGENT_NAMES = [
  "conductor",
  "orchestrator",
  "explorer",
  "librarian",
  "oracle",
] as const

export const ADVISOR_ROLES = ["explorer", "librarian", "oracle"] as const
export const DELEGATION_ROLES = [...ADVISOR_ROLES, "implementation"] as const

export const DEFAULT_AGENT_CONFIG = {
  version: 1,
  agents: {
    conductor: { model: "openai/gpt-5.6-sol" },
    orchestrator: { model: "openai/gpt-5.6-sol" },
    explorer: { model: "openai/gpt-5.6-luna" },
    librarian: { model: "openai/gpt-5.6-luna" },
    oracle: { model: "openai/gpt-5.6-sol" },
  },
  delegation: {
    explorer: "native",
    librarian: "native",
    oracle: "native",
    implementation: "orchestrator",
  },
  goal: {
    enabled: false,
  },
} as const

export type BuiltInAgentName = typeof BUILT_IN_AGENT_NAMES[number]
export type AdvisorRole = typeof ADVISOR_ROLES[number]
export type DelegationRole = typeof DELEGATION_ROLES[number]
export type AdvisorRoute = "native" | "paseo" | "disabled"
export type ImplementationRoute = "orchestrator" | "paseo" | "disabled"

export type PaseoWorker = {
  provider: string
  model: string
  mode?: string
  thinking?: string
  workspace?: "shared"
}

export type ResolvedAgentConfig = {
  version: 1
  agentModels: Record<BuiltInAgentName, string>
  delegation: Record<AdvisorRole, AdvisorRoute> & {
    implementation: ImplementationRoute
  }
  paseoWorkers: Partial<Record<DelegationRole, PaseoWorker>>
  goal: {
    enabled: boolean
  }
}

type JsonObject = Record<string, unknown>

export function resolveAgentConfigPath() {
  if (process.env.RAMBLINGS_CONFIG_PATH) {
    return path.resolve(process.env.RAMBLINGS_CONFIG_PATH)
  }

  const configHome = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config")
  return path.resolve(configHome, "opencode", agentConfigFile)
}

export function loadAgentConfig(filePath: string): ResolvedAgentConfig {
  let value: unknown

  try {
    value = JSON.parse(readOrCreateAgentConfig(filePath))
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`Unable to load ${agentConfigFile}: ${reason}`)
  }

  const root = readObject(value, agentConfigFile)
  assertExactKeys(root, ["version", "agents", "delegation", "paseo", "goal"], agentConfigFile, ["paseo", "goal"])

  if (root.version !== 1) {
    throw new Error(`${agentConfigFile}.version must be 1`)
  }

  const agentModels = parseAgents(root.agents)
  const delegation = parseDelegation(root.delegation)
  const paseoWorkers = parsePaseo(root.paseo)
  const goal = parseGoal(root.goal)

  for (const role of DELEGATION_ROLES) {
    if (delegation[role] === "paseo" && !paseoWorkers[role]) {
      throw new Error(`${agentConfigFile}.paseo.workers.${role} is required when delegation.${role} is 'paseo'`)
    }
  }

  return {
    version: 1,
    agentModels,
    delegation,
    paseoWorkers,
    goal,
  }
}

function readOrCreateAgentConfig(filePath: string): string {
  try {
    return fs.readFileSync(filePath, "utf8")
  } catch (error) {
    if (!isFileNotFound(error)) throw error
  }

  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const contents = `${JSON.stringify(DEFAULT_AGENT_CONFIG, null, 2)}\n`

  try {
    fs.writeFileSync(filePath, contents, { flag: "wx" })
    return contents
  } catch (error) {
    if (!isFileExists(error)) throw error
    return fs.readFileSync(filePath, "utf8")
  }
}

function isFileNotFound(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error && error.code === "ENOENT"
}

function isFileExists(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error && error.code === "EEXIST"
}

function parseAgents(value: unknown): Record<BuiltInAgentName, string> {
  const agents = readObject(value, `${agentConfigFile}.agents`)
  assertExactKeys(agents, BUILT_IN_AGENT_NAMES, `${agentConfigFile}.agents`)

  return Object.fromEntries(BUILT_IN_AGENT_NAMES.map((name) => {
    const agent = readObject(agents[name], `${agentConfigFile}.agents.${name}`)
    assertExactKeys(agent, ["model"], `${agentConfigFile}.agents.${name}`)
    return [name, readNonEmptyString(agent.model, `${agentConfigFile}.agents.${name}.model`)]
  })) as Record<BuiltInAgentName, string>
}

function parseDelegation(value: unknown): ResolvedAgentConfig["delegation"] {
  const delegation = readObject(value, `${agentConfigFile}.delegation`)
  assertExactKeys(delegation, DELEGATION_ROLES, `${agentConfigFile}.delegation`)

  return {
    explorer: readEnum(delegation.explorer, ["native", "paseo", "disabled"], `${agentConfigFile}.delegation.explorer`),
    librarian: readEnum(delegation.librarian, ["native", "paseo", "disabled"], `${agentConfigFile}.delegation.librarian`),
    oracle: readEnum(delegation.oracle, ["native", "paseo", "disabled"], `${agentConfigFile}.delegation.oracle`),
    implementation: readEnum(delegation.implementation, ["orchestrator", "paseo", "disabled"], `${agentConfigFile}.delegation.implementation`),
  }
}

function parsePaseo(value: unknown): Partial<Record<DelegationRole, PaseoWorker>> {
  if (value === undefined) return {}

  const paseo = readObject(value, `${agentConfigFile}.paseo`)
  assertExactKeys(paseo, ["workers"], `${agentConfigFile}.paseo`)
  const workers = readObject(paseo.workers, `${agentConfigFile}.paseo.workers`)
  assertKnownKeys(workers, DELEGATION_ROLES, `${agentConfigFile}.paseo.workers`)

  return Object.fromEntries(Object.entries(workers).map(([role, workerValue]) => {
    return [role, parsePaseoWorker(role as DelegationRole, workerValue)]
  }))
}

function parseGoal(value: unknown): ResolvedAgentConfig["goal"] {
  if (value === undefined) return { enabled: false }

  const goal = readObject(value, `${agentConfigFile}.goal`)
  assertExactKeys(goal, ["enabled"], `${agentConfigFile}.goal`)
  if (typeof goal.enabled !== "boolean") {
    throw new Error(`${agentConfigFile}.goal.enabled must be a boolean`)
  }
  return { enabled: goal.enabled }
}

function parsePaseoWorker(role: DelegationRole, value: unknown): PaseoWorker {
  const fieldPath = `${agentConfigFile}.paseo.workers.${role}`
  const worker = readObject(value, fieldPath)
  const allowedKeys = role === "implementation"
    ? ["provider", "model", "mode", "thinking", "workspace"]
    : ["provider", "model", "mode", "thinking"]
  assertKnownKeys(worker, allowedKeys, fieldPath)

  const parsed: PaseoWorker = {
    provider: readNonEmptyString(worker.provider, `${fieldPath}.provider`),
    model: readNonEmptyString(worker.model, `${fieldPath}.model`),
  }

  if (worker.mode !== undefined) {
    parsed.mode = readNonEmptyString(worker.mode, `${fieldPath}.mode`)
  }
  if (worker.thinking !== undefined) {
    parsed.thinking = readNonEmptyString(worker.thinking, `${fieldPath}.thinking`)
  }

  if (role === "implementation") {
    parsed.workspace = readEnum(worker.workspace, ["shared"], `${fieldPath}.workspace`)
  }

  return parsed
}

function readObject(value: unknown, fieldPath: string): JsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${fieldPath} must be an object`)
  }
  return value as JsonObject
}

function readNonEmptyString(value: unknown, fieldPath: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${fieldPath} must be a non-empty string`)
  }
  return value
}

function readEnum<const T extends readonly string[]>(value: unknown, values: T, fieldPath: string): T[number] {
  if (typeof value !== "string" || !values.includes(value)) {
    throw new Error(`${fieldPath} must be one of: ${values.join(", ")}`)
  }
  return value as T[number]
}

function assertExactKeys(
  value: JsonObject,
  keys: readonly string[],
  fieldPath: string,
  optionalKeys: readonly string[] = [],
) {
  assertKnownKeys(value, keys, fieldPath)
  for (const key of keys) {
    if (!(key in value) && !optionalKeys.includes(key)) {
      throw new Error(`${fieldPath}.${key} is required`)
    }
  }
}

function assertKnownKeys(value: JsonObject, keys: readonly string[], fieldPath: string) {
  const unknownKey = Object.keys(value).find((key) => !keys.includes(key))
  if (unknownKey) {
    throw new Error(`${fieldPath}.${unknownKey} is not allowed`)
  }
}
