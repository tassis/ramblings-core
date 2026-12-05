import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

type Preset = {
  role: string
  skills: string[]
  workId?: string
  trustedProject?: string
  denyTools?: string[]
  allowedTools?: string[]
  collaborators?: { name: string; responsibility: string }[]
}

type Context = {
  cwd: string
  agent: { kind: "main" | "sub" }
  sessionManager: {
    getEntries(): Array<{ type: string; customType?: string; data?: unknown }>
  }
  ui: { notify(message: string, type: "info" | "error"): void }
}
type PromptEvent = { systemPrompt: string[]; reason: string }
type Extension = {
  on(name: "before_agent_start", handler: (event: PromptEvent, ctx: Context) => Promise<{ systemPrompt: string[] } | undefined>): void
  registerCommand(name: string, options: { description: string; handler: (args: string, ctx: Context) => Promise<void> }): void
  appendEntry(type: string, data: unknown): void
  getActiveTools(): string[]
  setActiveTools(names: string[]): Promise<void>
}

function core<T>(args: string[], cwd: string): T {
  return JSON.parse(execFileSync(process.env.RAMBLINGS_BIN || "ramblings", [...args, "--json"], {
    cwd, encoding: "utf8", timeout: 10000,
  }))
}

export function selectedPreset(): Preset | undefined {
  if (process.env.RAMBLINGS_OWNER !== "omp") return
  const value = process.env.RAMBLINGS_PRESET
  if (!value) return
  let preset: Preset
  if (value.startsWith("{")) {
    preset = JSON.parse(value) as Preset
  } else {
    const path = process.env.RAMBLINGS_OMP_CONFIG || join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "ramblings", "presets", "omp", "config.json")
    const entries = JSON.parse(readFileSync(path, "utf8")) as Record<string, Preset>
    if (!Object.hasOwn(entries, value)) throw new Error(`Unknown Ramblings OMP preset: ${value}`)
    preset = entries[value]
  }
  if (!preset.role || !Array.isArray(preset.skills)) throw new Error("Invalid Ramblings OMP preset")
  return preset
}

export function instructions(preset: Preset, cwd: string): string {
  const root = preset.trustedProject ? core<{ root: string }>(["project", "resolve"], cwd).root : undefined
  const scope = root && root === preset.trustedProject ? ["--project", root, "--trust-project"] : []
  const role = core<{ content: string }>(["role", "show", preset.role, ...scope], cwd)
  const skills = preset.skills.map(id => {
    const asset = core<{ description?: string }>(["skill", "show", id, ...scope], cwd)
    const path = core<{ entry: string }>(["skill", "path", id, ...scope], cwd)
    return `- ${id}: ${asset.description ?? ""}\n  Read ${path.entry} when relevant.`
  })
  let work = "No Work Item selected. Use explicit IDs when tracking work."
  if (preset.workId) {
    const item = core<{ id: string; project_id: string; revision: number }>(["work", "show", preset.workId], cwd)
    work = `Selected Work Item: ${item.id}; project: ${item.project_id}; revision: ${item.revision}. Read current state using ramblings work show before updating it.`
  }
  const collaborators = preset.collaborators?.map(member => `- ${member.name}: ${member.responsibility}`) ?? []
  return [role.content, "Available working methods:", ...skills,
    "Configured collaborators (use native capabilities only when permitted):", ...collaborators,
    `Core CLI executable: ${process.env.RAMBLINGS_BIN || "ramblings"}`, work].join("\n\n")
}

export default function ramblings(pi: Extension) {
  const preset = selectedPreset()
  if (!preset) return
  pi.registerCommand("ramblings-work", {
    description: "Bind this session to a Work Item ID, or use none to clear",
    async handler(args, ctx) {
      if (ctx.agent.kind !== "main") return
      const id = args.trim()
      if (!id) {
        ctx.ui.notify("Provide a Work Item ID or none", "error")
        return
      }
      try {
        if (id !== "none") core(["work", "show", id], ctx.cwd)
        pi.appendEntry("ramblings-work", id === "none" ? null : id)
        ctx.ui.notify(id === "none" ? "Work Item cleared" : `Work Item: ${id}`, "info")
      } catch (error) {
        ctx.ui.notify(String(error), "error")
      }
    },
  })
  pi.on("before_agent_start", async (event, ctx) => {
    if (event.reason !== "prompt" || ctx.agent.kind !== "main") return
    const binding = ctx.sessionManager.getEntries().findLast(entry => entry.type === "custom" && entry.customType === "ramblings-work")
    const workId = binding ? typeof binding.data === "string" ? binding.data : undefined : preset.workId
    if (preset.allowedTools || preset.denyTools?.length) {
      await pi.setActiveTools(pi.getActiveTools().filter(name =>
        (!preset.allowedTools || preset.allowedTools.includes(name)) &&
        !preset.denyTools?.includes(name)))
    }
    return { systemPrompt: [...event.systemPrompt, instructions({ ...preset, workId }, ctx.cwd)] }
  })
}
