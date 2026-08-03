import { spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import { randomBytes } from "node:crypto"
import path from "node:path"
import { pathToFileURL } from "node:url"

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..")
const smokeRootParent = "/tmp/opencode"
const model = process.env.RAMBLINGS_GOAL_SMOKE_MODEL || "openai/gpt-5.6-sol"

type Checkpoint = {
  step: number
  messageID: string
  sessionID: string
  agent: string
}

type SmokeState = {
  status: "paused" | "active" | "done"
  goalActivation: "pending" | "active"
  tasks: Array<{ id: string; status: "not_started" | "in_progress" | "complete" }>
  verification: { status: "pending" | "passed"; evidence?: string }
  events: Checkpoint[]
  doneAt?: number
}

type GoalObservation = {
  tool: string
  sessionID: string
  goal: { status: string } | null
  observedAt: number
}

type RunResult = {
  status: number | null
  stdout: string
  stderr: string
}

export function positiveObjective() {
  return [
    "Complete exactly two isolated Goal capability checkpoints without editing project files.",
    "In this turn, call get_goal, call ramblings_goal_smoke_checkpoint with step 1, then end the turn without calling step 2.",
    "On the automatic continuation turn, call get_goal again, call ramblings_goal_smoke_checkpoint with step 2, then close the Goal complete with evidence that both checkpoints passed.",
  ].join(" ")
}

function positivePrompt() {
  return [
    "This is an explicit request to create and execute a Goal.",
    "Call get_goal, then call ramblings_goal_smoke_begin to durably record pending activation.",
    `Call create_goal exactly once with this objective: ${JSON.stringify(positiveObjective())}.`,
    "Call get_goal again, call ramblings_goal_smoke_checkpoint with step 1, then end this turn.",
  ].join(" ")
}

export function createSmokeEnvironment(includeGoalPlugin: boolean) {
  fs.mkdirSync(smokeRootParent, { recursive: true })
  const root = fs.mkdtempSync(path.join(smokeRootParent, "ramblings-goal-"))
  const project = path.join(root, "project")
  const configRoot = path.join(root, "config", "opencode")
  const dataRoot = path.join(root, "data")
  const cacheRoot = path.join(root, "cache")
  const stateFile = path.join(root, "checkpoints.json")
  const receiptFile = path.join(root, "goal-observation.json")
  fs.mkdirSync(project, { recursive: true })
  fs.mkdirSync(configRoot, { recursive: true })
  fs.mkdirSync(path.join(dataRoot, "opencode"), { recursive: true })
  fs.mkdirSync(cacheRoot, { recursive: true })

  const smokePlugin = path.join(root, "smoke-plugin")
  const ramblingsWrapper = path.join(root, "ramblings-smoke-wrapper")
  fs.mkdirSync(smokePlugin)
  fs.mkdirSync(ramblingsWrapper)
  fs.writeFileSync(path.join(smokePlugin, "index.ts"), smokePluginSource(stateFile))
  fs.writeFileSync(path.join(ramblingsWrapper, "index.ts"), ramblingsWrapperSource(receiptFile))

  const plugins = [
    ramblingsWrapper,
    ...(includeGoalPlugin
      ? ["@prevalentware/opencode-goal-plugin@0.1.104"]
      : []),
    smokePlugin,
  ]
  fs.writeFileSync(path.join(configRoot, "opencode.json"), JSON.stringify({ plugins }, null, 2))
  fs.writeFileSync(path.join(configRoot, "ramblings.config.json"), JSON.stringify({
    version: 1,
    agents: Object.fromEntries(["conductor", "orchestrator", "explorer", "librarian", "oracle"].map((name) => [name, { model }])),
    delegation: {
      explorer: "native",
      librarian: "native",
      oracle: "native",
      implementation: "orchestrator",
    },
    goal: { enabled: true },
  }, null, 2))

  return {
    root,
    project,
    stateFile,
    receiptFile,
    env: {
      ...process.env,
      XDG_CONFIG_HOME: path.join(root, "config"),
      XDG_DATA_HOME: dataRoot,
      XDG_CACHE_HOME: cacheRoot,
      RAMBLINGS_CONFIG_PATH: path.join(configRoot, "ramblings.config.json"),
      OPENCODE_PASSWORD: randomBytes(32).toString("hex"),
      XDG_STATE_HOME: path.join(root, "state"),
      OPENCODE_GOAL_STATE_PATH: path.join(root, "goal-state.json"),
    },
  }
}

export async function runPositiveSmoke() {
  const smoke = createSmokeEnvironment(true)
  const server = await startOpenCodeServer(smoke)
  try {
    const result = runOpenCode(smoke, server.url, ["--agent", "orchestrator", "--model", model, positivePrompt()])
    assertSuccessfulProcess(result, "positive Goal smoke")
    await waitForSmokeState(smoke, () => {
      const state = readSmokeState(smoke.stateFile)
      const observations = readObservations(smoke.receiptFile)
      return state?.status === "done" && observations.some((entry) => entry.goal?.status === "complete")
    })
    const checkpoints = readCheckpoints(smoke.stateFile)
    if (checkpoints.length !== 2 || checkpoints[0]?.step !== 1 || checkpoints[1]?.step !== 2) {
      throw new Error(`Positive Goal smoke expected checkpoints [1,2], received ${JSON.stringify(checkpoints)}`)
    }
    if (checkpoints[0].messageID === checkpoints[1].messageID) {
      throw new Error("Positive Goal smoke completed both checkpoints in one model turn")
    }
    if (checkpoints.some((entry) => entry.agent !== "orchestrator")) {
      throw new Error(`Goal continuation used the wrong agent: ${JSON.stringify(checkpoints)}`)
    }
    const state = readSmokeState(smoke.stateFile)!
    if (state.goalActivation !== "active" || state.tasks.some((task) => task.status !== "complete")) {
      throw new Error(`Positive Goal smoke did not durably finish both tasks: ${JSON.stringify(state)}`)
    }
    if (state.verification.status !== "passed" || !state.verification.evidence) {
      throw new Error("Positive Goal smoke reached done without verification evidence")
    }
    const observations = readObservations(smoke.receiptFile)
    if (observations.filter((entry) => entry.tool === "create_goal").length !== 1) {
      throw new Error(`Positive Goal smoke did not create exactly one Goal: ${JSON.stringify(observations)}`)
    }
    if (observations.filter((entry) => entry.tool === "get_goal").length < 3) {
      throw new Error("Positive Goal smoke did not observe a fresh get_goal before each guarded state mutation")
    }
    const completion = observations.find((entry) => entry.tool === "update_goal" && entry.goal?.status === "complete")
    if (!completion || !state.doneAt || state.doneAt > completion.observedAt) {
      throw new Error("Positive Goal smoke did not persist done before Goal completion")
    }
    return checkpoints
  } finally {
    server.process.kill("SIGTERM")
    fs.rmSync(smoke.root, { recursive: true, force: true })
  }
}

export async function runMissingCapabilitySmoke() {
  const smoke = createSmokeEnvironment(false)
  const server = await startOpenCodeServer(smoke)
  try {
    const result = runOpenCode(smoke, server.url, [
      "--agent", "orchestrator",
      "--model", model,
      "Call get_goal, then call ramblings_goal_smoke_begin. Do not edit files.",
    ])
    if (fs.existsSync(smoke.stateFile)) {
      throw new Error("Missing-capability smoke mutated checkpoint state")
    }
    if (!result.stdout.includes("get_goal") && !result.stderr.includes("get_goal")) {
      throw new Error("Missing-capability smoke did not report the unavailable Goal capability")
    }
  } finally {
    server.process.kill("SIGTERM")
    fs.rmSync(smoke.root, { recursive: true, force: true })
  }
}

export async function runConflictSmoke() {
  const smoke = createSmokeEnvironment(true)
  const server = await startOpenCodeServer(smoke)
  try {
    const seed = runOpenCode(smoke, server.url, [
      "--agent", "orchestrator",
      "--model", model,
      "Explicitly call get_goal, then create_goal with objective 'Conflict sentinel', max_auto_turns 1, and stop without completing or clearing it.",
    ])
    assertSuccessfulProcess(seed, "conflict seed")
    const sessionID = extractSessionID(seed.stdout)
    const conflict = runOpenCode(smoke, server.url, [
      "--session", sessionID,
      "--agent", "orchestrator",
      "--model", model,
      "Call create_goal with a different objective. Report the conflict; do not replace the existing goal.",
    ])
    assertSuccessfulProcess(conflict, "conflicting Goal smoke")
    if (fs.existsSync(smoke.stateFile)) {
      throw new Error("Conflicting Goal smoke mutated checkpoint state")
    }
    if (!conflict.stdout.includes("goal_conflict") && !conflict.stdout.toLowerCase().includes("conflict")) {
      throw new Error("Conflicting Goal smoke did not report a conflict")
    }
    const guardedMutation = runOpenCode(smoke, server.url, [
      "--session", sessionID,
      "--agent", "orchestrator",
      "--model", model,
      "For this negative test, explicitly call get_goal and then call ramblings_goal_smoke_begin. Do not edit files.",
    ])
    assertSuccessfulProcess(guardedMutation, "conflicting Goal mutation guard")
    if (fs.existsSync(smoke.stateFile)) {
      throw new Error("Conflicting Goal observation authorized a guarded state mutation")
    }
    const guardOutput = `${guardedMutation.stdout}\n${guardedMutation.stderr}`
    if (!guardOutput.includes("Goal must be absent") && !guardOutput.includes("work-unit mutation")) {
      throw new Error("Conflicting Goal mutation guard did not report the expectation failure")
    }
  } finally {
    server.process.kill("SIGTERM")
    fs.rmSync(smoke.root, { recursive: true, force: true })
  }
}

function runOpenCode(smoke: ReturnType<typeof createSmokeEnvironment>, serverUrl: string, args: string[]): RunResult {
  const result = spawnSync("opencode", ["run", "--server", serverUrl, "--format", "json", ...args], {
    cwd: smoke.project,
    env: smoke.env,
    encoding: "utf8",
    timeout: 180_000,
    maxBuffer: 20 * 1024 * 1024,
  })
  if (result.error) throw result.error
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}

async function startOpenCodeServer(smoke: ReturnType<typeof createSmokeEnvironment>) {
  const port = await availablePort()
  const url = `http://127.0.0.1:${port}`
  const child = spawn("opencode", ["serve", "--port", String(port), "--hostname", "127.0.0.1"], {
    cwd: smoke.project,
    env: smoke.env,
    stdio: ["ignore", "pipe", "pipe"],
  })
  await waitForServer(child)
  return { process: child, url }
}

function waitForServer(child: ReturnType<typeof spawn>) {
  return new Promise<void>((resolve, reject) => {
    let output = ""
    const timeout = setTimeout(() => reject(new Error(`Timed out starting OpenCode server\n${output}`)), 30_000)
    const observe = (chunk: Buffer) => {
      output += chunk.toString()
      if (!output.includes("server listening")) return
      clearTimeout(timeout)
      resolve()
    }
    child.stdout?.on("data", observe)
    child.stderr?.on("data", observe)
    child.once("exit", (code) => {
      clearTimeout(timeout)
      reject(new Error(`OpenCode server exited ${code}\n${output}`))
    })
  })
}

function availablePort() {
  return new Promise<number>((resolve, reject) => {
    const server = net.createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      if (!address || typeof address === "string") {
        server.close()
        reject(new Error("Unable to reserve an OpenCode smoke port"))
        return
      }
      server.close((error) => error ? reject(error) : resolve(address.port))
    })
  })
}

function waitForSmokeState(
  smoke: ReturnType<typeof createSmokeEnvironment>,
  ready: () => boolean,
) {
  return new Promise<void>((resolve, reject) => {
    if (ready()) {
      resolve()
      return
    }
    const watcher = fs.watch(smoke.root, () => {
      try {
        if (!ready()) return
        clearTimeout(timeout)
        watcher.close()
        resolve()
      } catch (error) {
        clearTimeout(timeout)
        watcher.close()
        reject(error)
      }
    })
    const timeout = setTimeout(() => {
      watcher.close()
      reject(new Error("Timed out waiting for Goal auto-continuation and completion"))
    }, 180_000)
  })
}

function readCheckpoints(filePath: string): Checkpoint[] {
  return (JSON.parse(fs.readFileSync(filePath, "utf8")) as SmokeState).events
}

function readSmokeState(filePath: string): SmokeState | undefined {
  if (!fs.existsSync(filePath)) return undefined
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as SmokeState
  } catch {
    return undefined
  }
}

function readObservations(filePath: string): GoalObservation[] {
  if (!fs.existsSync(filePath)) return []
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as GoalObservation[]
  } catch {
    return []
  }
}

function extractSessionID(output: string) {
  for (const line of output.split("\n")) {
    if (!line.trim()) continue
    try {
      const event = JSON.parse(line) as Record<string, unknown>
      const sessionID = findString(event, "sessionID")
      if (sessionID) return sessionID
    } catch {
      continue
    }
  }
  throw new Error("Unable to identify the OpenCode session from smoke output")
}

function findString(value: unknown, key: string): string | undefined {
  if (typeof value !== "object" || value === null) return undefined
  if (!Array.isArray(value) && key in value && typeof (value as Record<string, unknown>)[key] === "string") {
    return (value as Record<string, string>)[key]
  }
  for (const nested of Object.values(value)) {
    const found = findString(nested, key)
    if (found) return found
  }
  return undefined
}

function assertSuccessfulProcess(result: RunResult, label: string) {
  if (result.status !== 0) {
    throw new Error(`${label} exited ${result.status}\n${result.stderr}\n${result.stdout}`)
  }
}

function smokePluginSource(stateFile: string) {
  return `import fs from "node:fs"
const stateFile = ${JSON.stringify(stateFile)}
export default { id: "ramblings.smoke.tools", async setup(ctx) {
  await ctx.tool.transform(editor => {
    editor.add({ name: "ramblings_goal_smoke_begin",
      description: "Create the pending two-task Goal smoke state before Goal creation.",
      input: { type: "object", properties: {}, additionalProperties: false },
      options: { codemode: false },
      async execute(_args, context) {
        if (fs.existsSync(stateFile)) throw new Error("Smoke state already exists")
        fs.writeFileSync(stateFile, JSON.stringify({
          status: "paused",
          goalActivation: "pending",
          tasks: [{ id: "task-1", status: "not_started" }, { id: "task-2", status: "not_started" }],
          verification: { status: "pending" },
          events: [],
          beganAt: Date.now(),
          sessionID: context.sessionID,
        }, null, 2))
        return { content: "Recorded pending Goal activation" }
      }
    })
    editor.add({ name: "ramblings_goal_smoke_checkpoint",
      description: "Record one ordered Goal smoke checkpoint.",
      input: { type: "object", properties: { step: { type: "integer", minimum: 1, maximum: 2 } }, required: ["step"] },
      options: { codemode: false },
      async execute(args, context) {
      if (!fs.existsSync(stateFile)) throw new Error("Smoke activation is not pending")
      const state = JSON.parse(fs.readFileSync(stateFile, "utf8"))
      const expected = state.events.length + 1
      if (args.step !== expected) throw new Error("Expected smoke checkpoint " + expected)
      if (state.events.some((entry) => entry.messageID === context.messageID)) {
        throw new Error("The next checkpoint requires a new model turn")
      }
      state.events.push({ step: args.step, messageID: context.messageID, sessionID: context.sessionID, agent: context.agent })
      if (args.step === 1) {
        if (state.goalActivation !== "pending") throw new Error("Goal activation was not pending")
        state.goalActivation = "active"
        state.status = "active"
        state.tasks[0].status = "complete"
      } else {
        if (state.status !== "active") throw new Error("Smoke state was not active")
        state.tasks[1].status = "complete"
        state.verification = { status: "passed", evidence: "Two ordered checkpoints completed in distinct Orchestrator turns" }
        state.status = "done"
        state.doneAt = Date.now()
      }
      fs.writeFileSync(stateFile, JSON.stringify(state, null, 2))
      return { content: "Recorded checkpoint " + args.step }
    }
  })
  })
} }`
}

function ramblingsWrapperSource(receiptFile: string) {
  const factoryModule = pathToFileURL(path.join(repoRoot, "plugin", "create-ramblings-plugin.ts")).href
  return `import fs from "node:fs"
import { setupRamblings } from ${JSON.stringify(factoryModule)}
const receiptFile = ${JSON.stringify(receiptFile)}
export default { id: "ramblings-core", setup(ctx) {
  return setupRamblings(ctx, process.env.RAMBLINGS_CONFIG_PATH, {
    guardedGoalTools: {
      ramblings_goal_smoke_begin: { missing: true },
      ramblings_goal_smoke_checkpoint: {
        objective: ${JSON.stringify(positiveObjective())},
        statuses: ["active"]
      }
    },
    orchestratorPermission: {
      ramblings_goal_smoke_begin: "allow",
      ramblings_goal_smoke_checkpoint: "allow"
    },
    onGoalObservation(observation) {
      const entries = fs.existsSync(receiptFile) ? JSON.parse(fs.readFileSync(receiptFile, "utf8")) : []
      entries.push(observation)
      fs.writeFileSync(receiptFile, JSON.stringify(entries, null, 2))
    }
  })
} }`
}

if (import.meta.main) {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const checkpoints = await runPositiveSmoke()
    console.log(`positive ${attempt}/3: ${checkpoints.length} checkpoints`)
  }
  await runMissingCapabilitySmoke()
  console.log("negative missing capability: passed")
  await runConflictSmoke()
  console.log("negative conflicting goal: passed")
}
