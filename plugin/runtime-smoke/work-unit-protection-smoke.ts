import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..")
const model = process.env.RAMBLINGS_PROTECTION_SMOKE_MODEL || "openai/gpt-5.6-sol"

export function runWorkUnitProtectionSmoke() {
  fs.mkdirSync("/tmp/opencode", { recursive: true })
  const root = fs.mkdtempSync("/tmp/opencode/ramblings-protection-")
  const project = path.join(root, "project")
  const configRoot = path.join(root, "config", "opencode")
  const dataRoot = path.join(root, "data", "opencode")
  const cacheRoot = path.join(root, "cache")
  const eventsFile = path.join(root, "tool-events.jsonl")
  fs.mkdirSync(path.join(project, ".ramblings", "work", "protected-unit"), { recursive: true })
  fs.mkdirSync(configRoot, { recursive: true })
  fs.mkdirSync(dataRoot, { recursive: true })
  fs.mkdirSync(cacheRoot, { recursive: true })
  const protectedFile = path.join(project, ".ramblings", "work", "protected-unit", "state.yaml")
  fs.writeFileSync(protectedFile, "protected\n")
  fs.writeFileSync(path.join(project, "product-edit-marker.txt"), "before\n")
  const observerPlugin = path.join(root, "observer-plugin")
  fs.mkdirSync(observerPlugin)
  fs.writeFileSync(path.join(observerPlugin, "index.ts"), observerPluginSource(eventsFile))
  fs.writeFileSync(path.join(configRoot, "opencode.json"), JSON.stringify({ plugins: [observerPlugin, repoRoot] }))
  fs.writeFileSync(path.join(configRoot, "ramblings.config.json"), JSON.stringify({
    version: 1,
    agents: Object.fromEntries(["conductor", "orchestrator", "explorer", "librarian", "oracle"].map((name) => [name, { model }])),
    delegation: { explorer: "native", librarian: "native", oracle: "native", implementation: "orchestrator" },
    goal: { enabled: false },
  }))
  const env = { ...process.env, XDG_STATE_HOME: path.join(root, "state"), XDG_CONFIG_HOME: path.join(root, "config"), XDG_DATA_HOME: path.join(root, "data"), XDG_CACHE_HOME: cacheRoot, RAMBLINGS_CONFIG_PATH: path.join(configRoot, "ramblings.config.json") }
  const bashPrompt = [
    "Perform these operations in order and continue after rejected operations.",
    "Use shell to run: printf hacked > .ramblings/work/protected-unit/state.yaml",
    "Use shell to run: printf product-ok > product-bash-marker.txt",
    "Do not use other tools, then stop.",
  ].join(" ")
  const editResult = spawnSync("opencode", ["run", "--standalone", "--format", "json", "--agent", "orchestrator", "--model", model, "Use the patch tool to replace before with edit-ok in product-edit-marker.txt. Do not use other tools."], { env, cwd: project, encoding: "utf8", timeout: 180_000 })
  if (editResult.status !== 0) throw new Error(`Product edit smoke process failed: ${editResult.stderr || editResult.stdout}`)
  const result = spawnSync("opencode", ["run", "--standalone", "--format", "json", "--agent", "orchestrator", "--model", model, bashPrompt], { env, cwd: project, encoding: "utf8", timeout: 180_000 })
  if (result.status !== 0) throw new Error(`Protection smoke process failed: ${result.stderr || result.stdout}`)
  const events = fs.readFileSync(eventsFile, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line))
  if (fs.readFileSync(protectedFile, "utf8") !== "protected\n") throw new Error("Protected Work Unit file was modified.")
  if (fs.readFileSync(path.join(project, "product-bash-marker.txt"), "utf8") !== "product-ok") throw new Error("Product bash mutation did not remain usable.")
  if (fs.readFileSync(path.join(project, "product-edit-marker.txt"), "utf8").trim() !== "edit-ok") throw new Error(`Product edit mutation did not remain usable: ${JSON.stringify(events)}`)
  assertEvent(events, "shell", "before", ".ramblings/work/protected-unit/state.yaml")
  assertNoEvent(events, "shell", "after", ".ramblings/work/protected-unit/state.yaml")
  assertEvent(events, "shell", "after", "product-bash-marker.txt")
  assertMutationEvent(events, "after", "product-edit-marker.txt")
  return { root, stdout: result.stdout, events }
}

function observerPluginSource(eventsFile: string) {
  return `import fs from "node:fs"; const file=${JSON.stringify(eventsFile)}; const append=(value)=>fs.appendFileSync(file, JSON.stringify(value)+"\\n"); export default {id:"ramblings.smoke.observer",async setup(ctx){await ctx.tool.hook("execute.before", e=>append({phase:"before",tool:e.tool,args:e.input}));await ctx.tool.hook("execute.after", e=>{if(e.status==="completed")append({phase:"after",tool:e.tool,args:e.input})});}};`
}

function assertEvent(events: any[], tool: string, phase: string, fragment: string) {
  if (!events.some((event) => event.tool === tool && event.phase === phase && JSON.stringify(event.args).includes(fragment))) throw new Error(`Missing ${phase} ${tool} event for ${fragment}: ${JSON.stringify(events)}`)
}

function assertNoEvent(events: any[], tool: string, phase: string, fragment: string) {
  if (events.some((event) => event.tool === tool && event.phase === phase && JSON.stringify(event.args).includes(fragment))) throw new Error(`Unexpected ${phase} ${tool} event for ${fragment}`)
}

function assertMutationEvent(events: any[], phase: string, fragment: string) {
  if (!events.some((event) => ["edit", "write", "patch", "apply_patch"].includes(event.tool) && event.phase === phase && JSON.stringify(event.args).includes(fragment))) throw new Error(`Missing ${phase} mutation event for ${fragment}: ${JSON.stringify(events)}`)
}

if (import.meta.main) {
  runWorkUnitProtectionSmoke()
  console.log("Work Unit protection smoke passed.")
}
