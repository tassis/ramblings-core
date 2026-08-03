import { readFileSync, readdirSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { Agent, Model, Plugin, Skill } from "@opencode/plugin"
import { parse } from "yaml"
import { loadAgentConfig } from "./agent-config"
import { conductor } from "./agents/conductor"
import { orchestrator } from "./agents/orchestrator"
import { explorer } from "./agents/explorer"
import { librarian } from "./agents/librarian"
import { oracle } from "./agents/oracle"
import { ramblingsCommands } from "./commands/index"
import { compileDelegationPolicy } from "./delegation-policy"
import {
  GOAL_TOOL_NAMES,
  GoalPreflight,
  type GoalPreflightExpectation,
  type GoalToolObservation,
} from "./goal-preflight"
import { startWorkTools } from "./tools/start-work"
import { createWorkUnitTools } from "./tools/work-unit"
import { assertWorkUnitToolCallSafe } from "./work-unit/protection"
import { resolvePhysicalProjectRoot } from "./work-unit/root"

function loadSkills() {
  const directory = new URL("../skills/", import.meta.url)
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const path = fileURLToPath(new URL(`${entry.name}/SKILL.md`, directory))
      const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(readFileSync(path, "utf8"))
      if (!match) throw new Error(`Missing skill frontmatter: ${path}`)
      const { name, description } = parse(match[1])
      return Skill.Info.make({
        id: Skill.ID.make(name),
        name: Skill.Name.make(name),
        description,
        path: Skill.Info.fields.path.make(path),
        content: match[2],
      })
    })
}

type Effect = "allow" | "deny"
function permissions(map: Record<string, Effect | Record<string, Effect> | undefined>) {
  const aliases: Record<string, string> = { bash: "shell", task: "subagent" }
  return Object.entries(map).flatMap(([key, rules]) =>
    Object.entries(typeof rules === "string" ? { "*": rules } : (rules ?? {})).map(([resource, effect]) => ({
      action: aliases[key] ?? key,
      resource,
      effect,
    })),
  )
}

export async function setupRamblings(
  ctx: Plugin.Context,
  configPath: string,
  verification: {
    guardedGoalTools?: Record<string, GoalPreflightExpectation>
    onGoalObservation?: (observation: GoalToolObservation) => void
    orchestratorPermission?: Record<string, Effect>
  } = {},
) {
  const config = loadAgentConfig(configPath)
  const roles = {
    conductor: conductor(config),
    orchestrator: orchestrator(config, verification.orchestratorPermission),
    explorer: explorer(),
    librarian: librarian(),
    oracle: oracle(),
  }
  const { reminder } = compileDelegationPolicy(config)
  const skills = loadSkills()
  const policies = new Map(
    Object.values(roles).map((role) => [String(role.name), permissions(role.permission).reverse()]),
  )
  // Config transforms can append permissions after the agent transform. Only narrow
  // the host decision here; never turn a configured deny or ask into an allow.
  await ctx.permission.hook("evaluate", (event) => {
    const rules = event.agent && policies.get(event.agent)
    if (!rules) return
    for (const resource of event.resources.length ? event.resources : ["*"]) {
      const rule = rules.find(
        (rule) =>
          (rule.action === "*" || rule.action === event.action) && matchesResource(rule.resource, resource),
      )
      if (rule?.effect !== "allow") {
        event.effect = "deny"
        event.message = `Ramblings ${event.agent} cannot ${event.action} ${resource}`
        return
      }
    }
  })
  await ctx.session.hook("context", (event) => {
    if (event.agent !== "conductor" && event.agent !== "orchestrator") return
    if (!event.system.some((part) => part.text.includes(reminder)))
      event.system.push({ type: "text", text: reminder })
  })
  await ctx.agent.transform((editor) => {
    for (const role of Object.values(roles)) {
      editor.update(role.name, (agent) => {
        agent.mode = role.mode
        agent.description ??= role.description
        agent.model = Model.Ref.parse(config.agentModels[role.name])
        agent.permissions = permissions(role.permission)
        const system = agent.system ?? role.prompt
        agent.system = role.mode === "primary" ? replaceDelegationReminder(system, reminder) : system
      })
    }
  })
  await ctx.skill.transform((editor) => {
    for (const skill of skills) if (!editor.get(skill.id)) editor.add(skill)
  })
  const existing = new Set((await ctx.command.list()).data.map((command) => command.name))
  await ctx.command.transform((editor) => {
    for (const [name, command] of Object.entries(ramblingsCommands)) {
      if (existing.has(name)) continue
      editor.add({
        name,
        description: command.description,
        async execute({ sessionID, prompt, delivery }) {
          if ("agent" in command)
            await ctx.session.switchAgent({ sessionID, agent: Agent.ID.make(command.agent) })
          await ctx.session.prompt({
            ...prompt,
            sessionID,
            delivery,
            text: [command.template, prompt.text].filter(Boolean).join("\n\n"),
          })
        },
      })
    }
  })
  async function sessionPaths({ sessionID }: Parameters<typeof ctx.session.get>[0]) {
    const { location } = await ctx.session.get({ sessionID })
    const directory = location.directory
    const root = await resolvePhysicalProjectRoot({ directory, worktree: directory })
    return { root, directory }
  }
  const work = createWorkUnitTools(config.goal.enabled, async (context) => (await sessionPaths(context)).root)
  await ctx.tool.transform((editor) => {
    editor.add(startWorkTools.ramblings_start_work_resolve)
    editor.add(startWorkTools.ramblings_start_work_record_blocked)
    editor.add(work.ramblings_work_unit_create)
    editor.add(work.ramblings_work_unit_get)
  })
  const goal = new GoalPreflight(
    config.goal.enabled,
    verification.guardedGoalTools,
    verification.onGoalObservation,
  )
  const hooks = goal.hooks()
  const observedTools = new Set<string>(GOAL_TOOL_NAMES)
  await ctx.tool.hook("execute.before", async (event) => {
    await hooks["tool.execute.before"]({ ...event, callID: event.id })
    if (["shell", "edit", "write", "patch", "apply_patch"].includes(event.tool)) {
      const { root, directory } = await sessionPaths(event)
      await assertWorkUnitToolCallSafe(root, event.tool, event.input, directory)
    }
  })
  await ctx.tool.hook("execute.after", async (event) => {
    if (!config.goal.enabled || !observedTools.has(event.tool)) return
    const call = { tool: event.tool, sessionID: event.sessionID, callID: event.id, args: event.input }
    if (event.status === "error") return goal.failed(call)
    const content = event.result.content
    const output =
      typeof content === "string"
        ? content
        : content?.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n")
    await hooks["tool.execute.after"](call, { output: output ?? JSON.stringify(event.result.output) })
  })
}
// Ramblings policies use only literal path segments and '*' wildcards.
function matchesResource(pattern: string, resource: string) {
  if (pattern === "*") return true
  const expression = pattern
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*")
  return new RegExp(`^${expression}$`).test(resource)
}

function replaceDelegationReminder(prompt: string, reminder: string) {
  const withoutPriorPolicy = prompt
    .replace(
      /\n*<internal_reminder>\s*Ramblings delegation policy was resolved at plugin startup[\s\S]*?<\/internal_reminder>\n*/g,
      "\n",
    )
    .replace(/\n*<ramblings_delegation_policy>[\s\S]*?<\/ramblings_delegation_policy>\n*/g, "\n")
    .trim()
  return withoutPriorPolicy ? `${withoutPriorPolicy}\n\n${reminder}` : reminder
}
