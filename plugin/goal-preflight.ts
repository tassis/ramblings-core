type GoalCall = { tool: string; sessionID: string; callID: string; args?: unknown }

export const GOAL_TOOL_NAMES = [
  "get_goal",
  "get_goal_history",
  "create_goal",
  "update_goal_objective",
  "update_goal",
  "update_goal_status",
] as const

export type GoalToolName = typeof GOAL_TOOL_NAMES[number]
export type GoalStatus = "active" | "paused" | "budgetLimited" | "usageLimited" | "complete" | "unmet" | "cancelled"

export type ObservedGoal = {
  sessionID: string
  objective: string
  status: GoalStatus
  agent: string | null
}

export type GoalPreflightRecord = {
  callID: string
  observedAt: number
  goal: ObservedGoal | null
  runtime?: GoalRuntimeContext
}

export type GoalPreflightExpectation = {
  objective?: string
  statuses?: readonly GoalStatus[]
  missing?: boolean
}

export type GoalToolObservation = {
  tool: GoalToolName
  sessionID: string
  goal: ObservedGoal | null
  observedAt: number
}

export type GoalRuntimeContext = {
  directory: string
  worktree: string
  projectID: string
}

const goalToolNames = new Set<string>(GOAL_TOOL_NAMES)
const goalStatuses = new Set<GoalStatus>([
  "active",
  "paused",
  "budgetLimited",
  "usageLimited",
  "complete",
  "unmet",
  "cancelled",
])

export class GoalPreflight {
  readonly enabled: boolean
  private readonly guardedTools: ReadonlyMap<string, GoalPreflightExpectation>
  private readonly onObservation?: (observation: GoalToolObservation) => void
  private readonly runtime?: GoalRuntimeContext
  private readonly pendingCalls = new Set<string>()
  private readonly records = new Map<string, GoalPreflightRecord>()

  constructor(
    enabled: boolean,
    guardedTools: Readonly<Record<string, GoalPreflightExpectation>> = {},
    onObservation?: (observation: GoalToolObservation) => void,
    runtime?: GoalRuntimeContext,
  ) {
    this.enabled = enabled
    this.guardedTools = new Map(Object.entries(guardedTools))
    this.onObservation = onObservation
    this.runtime = runtime
  }

  hooks() {
    return {
      "tool.execute.before": async (input: GoalCall) => {
        if (!this.enabled) return
        const expectation = this.guardedTools.get(input.tool)
        if (expectation) {
          try {
            this.requireObserved(input.sessionID, expectation)
          } finally {
            this.clear(input.sessionID)
          }
          return
        }
        if (input.tool === "get_goal") this.clear(input.sessionID)
        if (goalToolNames.has(input.tool)) {
          this.pendingCalls.add(callKey(input.sessionID, input.callID))
        }
      },
      "tool.execute.after": async (input: GoalCall, output: { output: string }) => {
        if (!this.enabled || !goalToolNames.has(input.tool)) return

        const key = callKey(input.sessionID, input.callID)
        if (!this.pendingCalls.delete(key)) {
          throw new Error(`Goal tool result was not preceded by an observed call: ${input.tool}`)
        }

        const summary = input.tool === "get_goal" && isObject(input.args) && input.args.view === "summary"
        const goal = parseGoalToolOutput(input.tool, input.sessionID, output.output, summary)
        const observedAt = Date.now()
        this.onObservation?.({
          tool: input.tool as GoalToolName,
          sessionID: input.sessionID,
          goal,
          observedAt,
        })
        if (input.tool === "get_goal") {
          this.records.set(input.sessionID, {
            callID: input.callID,
            observedAt,
            goal,
            runtime: this.runtime,
          })
        }
      },
    }
  }

  failed(call: GoalCall) {
    this.pendingCalls.delete(callKey(call.sessionID, call.callID))
    if (call.tool === "get_goal") this.clear(call.sessionID)
  }

  requireObserved(sessionID: string, expectation: GoalPreflightExpectation = {}): GoalPreflightRecord | null {
    if (!this.enabled) return null

    const record = this.records.get(sessionID)
    if (!record) {
      throw new Error("Goal integration is enabled but no successful get_goal result was observed for this session")
    }

    if (expectation.missing && record.goal !== null) {
      throw new Error("Observed Goal must be absent before this work-unit mutation")
    }

    if (expectation.objective !== undefined && record.goal?.objective !== expectation.objective) {
      throw new Error("Observed Goal objective does not match the selected work unit")
    }

    if (expectation.statuses && (!record.goal || !expectation.statuses.includes(record.goal.status))) {
      throw new Error(`Observed Goal status must be one of: ${expectation.statuses.join(", ")}`)
    }

    return record
  }

  clear(sessionID: string) {
    this.records.delete(sessionID)
  }
}

function parseGoalToolOutput(tool: string, sessionID: string, output: string, summary: boolean): ObservedGoal | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(output)
  } catch {
    throw new Error(`Unable to validate ${tool} output as JSON`)
  }

  if (!isObject(parsed) || !("goal" in parsed)) {
    throw new Error(`Unable to validate ${tool} output: missing goal`)
  }

  if (parsed.goal === null) {
    if (tool !== "get_goal" && tool !== "get_goal_history") {
      throw new Error(`Unable to validate ${tool} output: goal must not be null`)
    }
    return null
  }

  if (!isObject(parsed.goal)) {
    throw new Error(`Unable to validate ${tool} output: goal must be an object`)
  }

  const goal = parsed.goal
  if (!(summary && goal.sessionID === undefined) && goal.sessionID !== sessionID) {
    throw new Error(`Unable to validate ${tool} output: sessionID mismatch`)
  }
  if (typeof goal.objective !== "string" || !goal.objective.trim()) {
    throw new Error(`Unable to validate ${tool} output: objective must be a non-empty string`)
  }
  if (!goalStatuses.has(goal.status as GoalStatus)) {
    throw new Error(`Unable to validate ${tool} output: unsupported status`)
  }
  if (goal.lastPromptAgent !== undefined && goal.lastPromptAgent !== null && typeof goal.lastPromptAgent !== "string") {
    throw new Error(`Unable to validate ${tool} output: lastPromptAgent must be a string or null`)
  }

  return {
    sessionID,
    objective: goal.objective,
    status: goal.status as GoalStatus,
    agent: typeof goal.lastPromptAgent === "string" ? goal.lastPromptAgent : null,
  }
}

function callKey(sessionID: string, callID: string) {
  return `${sessionID}\u0000${callID}`
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
