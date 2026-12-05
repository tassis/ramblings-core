import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { Model, Plugin } from "@opencode/plugin"

type Preset = {
  role: string
  model: string
  skills: string[]
  workId?: string
  trustedProject?: string
  denyActions?: string[]
  allowedActions?: string[]
  collaborators?: { name: string; responsibility: string }[]
}

function core<T>(args: string[], cwd: string): T {
  return JSON.parse(execFileSync(process.env.RAMBLINGS_BIN || "ramblings", [...args, "--json"], {
    cwd, encoding: "utf8", timeout: 10000,
  }))
}

function presets(): Map<string, Preset> {
  const config = process.env.RAMBLINGS_OPENCODE_CONFIG || join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "ramblings", "presets", "opencode", "config.json")
  let text: string
  try {
    text = readFileSync(config, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map()
    throw error
  }
  const entries = JSON.parse(text) as Record<string, Preset>
  return new Map(Object.entries(entries).map(([name, preset]) => {
    if (!/^[a-z0-9-]+$/.test(name) || !preset.role || !preset.model || !Array.isArray(preset.skills)) {
      throw new Error(`Invalid Ramblings preset: ${name}`)
    }
    return [`ramblings-${name}`, preset]
  }))
}

export async function instructions(preset: Preset, cwd: string): Promise<string> {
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

export default Plugin.define({
  id: "ramblings-opencode",
  async setup(ctx) {
    if (process.env.RAMBLINGS_OWNER && process.env.RAMBLINGS_OWNER !== "opencode") return
    const configured = presets()
    if (configured.size === 0) return
    await ctx.permission.hook("evaluate", event => {
      const preset = configured.get(String(event.agent))
      if (!preset) return
      if (preset.denyActions?.includes(event.action) ||
          (preset.allowedActions && !preset.allowedActions.includes(event.action))) {
        event.effect = "deny"
        event.message = "Denied by the selected Ramblings role"
      }
    })
    await ctx.agent.transform(editor => {
      for (const [id, preset] of configured) {
        editor.update(id, agent => {
          agent.mode = "primary"
          agent.description = `Ramblings ${preset.role}`
          agent.model = Model.Ref.parse(preset.model)
        })
      }
    })
    await ctx.session.hook("context", async event => {
      const preset = configured.get(String(event.agent))
      if (!preset) return
      const session = await ctx.session.get({ sessionID: event.sessionID })
      const selected = session.metadata?.["ramblings.workId"]
      const workId = typeof selected === "string" ? selected : selected === null ? undefined : preset.workId
      event.system.push({ type: "text", text: await instructions({ ...preset, workId }, session.location.directory) })
    })
    await ctx.command.transform(editor => {
      editor.add({
        name: "ramblings-work",
        description: "Bind this session to a Work Item ID, or use none to clear",
        async execute({ sessionID, prompt }) {
          const session = await ctx.session.get({ sessionID })
          if (!configured.has(String(session.agent))) throw new Error("Select a Ramblings role first")
          const id = prompt.text.trim()
          if (!id) throw new Error("Provide a Work Item ID or none")
          if (id !== "none") core(["work", "show", id], session.location.directory)
          await ctx.session.update({
            sessionID,
            metadata: { ...session.metadata, "ramblings.workId": id === "none" ? null : id },
          })
        },
      })
    })
  },
})
