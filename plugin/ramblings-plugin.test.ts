import { test } from "bun:test"
import assert from "node:assert/strict"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import entry from "./ramblings-plugin"
import { setupRamblings } from "./create-ramblings-plugin"
import { ramblingsCommands } from "./commands/index"

// Exercise the registered V2 callbacks, including replay against existing entries.
async function setup() {
  const agents = new Map<string, any>([["conductor", { system: "Custom planner.", color: "accent" }]])
  const commands = new Map<string, any>([["archive", { description: "user archive" }]])
  const skills = new Map<string, any>()
  const tools = new Map<string, any>()
  const hooks = new Map<string, any>()
  const calls: unknown[] = []
  const directory = await mkdtemp(path.join(tmpdir(), "ramblings-v2-"))
  const hook = (name: string, callback: Function) => hooks.set(name, callback)
  const addTools = (edit: Function) => edit({ add: (tool: any) => tools.set(tool.name, tool) })
  await setupRamblings(
    {
      agent: {
        transform(edit: Function) {
          const editor = {
            update(name: string, update: Function) {
              const agent = agents.get(name) ?? {}
              update(agent)
              agents.set(name, agent)
            },
          }
          edit(editor)
          edit(editor)
        },
      },
      command: {
        list: () => ({ data: [{ name: "archive" }] }),
        transform: (edit: Function) => edit({ add: (cmd: any) => commands.set(cmd.name, cmd) }),
      },
      skill: {
        transform: (edit: Function) =>
          edit({ get: (id: string) => skills.get(id), add: (skill: any) => skills.set(skill.id, skill) }),
      },
      tool: { transform: addTools, hook },
      permission: { hook },
      session: {
        hook,
        get: () => ({ location: { directory } }),
        switchAgent: (args: unknown) => calls.push(args),
        prompt: (args: unknown) => calls.push(args),
      },
    } as never,
    path.resolve("plugin/fixtures/ramblings.config.json"),
  )
  return { agents, commands, skills, tools, hooks, calls, directory }
}

test("registers the V2 surface, preserving user commands and unrelated agent fields", async () => {
  const { agents, commands, skills, tools } = await setup()
  assert.equal(entry.id, "ramblings-core")
  assert.deepEqual([...agents.keys()].sort(), [
    "conductor",
    "explorer",
    "librarian",
    "oracle",
    "orchestrator",
  ])
  assert.deepEqual([...commands.keys()].sort(), Object.keys(ramblingsCommands).sort())
  assert.equal(commands.get("archive").description, "user archive")
  assert.equal(skills.size, 9)
  assert.ok(skills.get("ramblings-writing-plans").content.includes("Checklist"))
  assert.equal(tools.size, 4)
  const planner = agents.get("conductor")
  assert.equal(planner.color, "accent")
  assert.equal(planner.mode, "primary")
  assert.deepEqual(planner.model, { providerID: "openai", id: "gpt-5.6-luna" })
  assert.match(planner.system, /^Custom planner/)
  assert.equal(planner.system.match(/<ramblings_delegation_policy>/g).length, 1)
})

test("/start-work routes to orchestrator and preserves arguments and attachments", async () => {
  const { commands, calls } = await setup()
  const prompt = { text: "resume ticket 12", files: [{ uri: "file:///example.txt" }] }
  await commands.get("start-work").execute({ sessionID: "s", prompt, delivery: "queue" })
  assert.deepEqual(calls, [
    { sessionID: "s", agent: "orchestrator" },
    {
      ...prompt,
      sessionID: "s",
      delivery: "queue",
      text: `${ramblingsCommands["start-work"].template}\n\n${prompt.text}`,
    },
  ])
})

test("V2 policy rejects later grants and guards session-relative canonical state", async () => {
  const { hooks, directory, tools } = await setup()
  for (const [action, resource, effect] of [
    ["edit", ".ramblings/plans/test.md", "allow"],
    ["edit", "product.ts", "deny"],
    ["shell", "pwd", "deny"],
    ["subagent", "oracle", "allow"],
    ["subagent", "explorer", "deny"],
  ]) {
    const event = { agent: "conductor", action, resources: [resource], effect: "allow" }
    hooks.get("evaluate")(event)
    assert.equal(event.effect, effect)
  }
  await assert.rejects(
    hooks.get("execute.before")({
      sessionID: "s",
      id: "c",
      tool: "shell",
      input: { command: "touch .ramblings/work/file" },
    }),
    /forbidden/,
  )
  const result = await tools.get("ramblings_start_work_resolve").execute({ project_root: directory })
  assert.equal(result.metadata.artifactResolutionKind, "no-active-plan")
})
