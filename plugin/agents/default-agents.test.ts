import { test } from "bun:test"
import * as assert from "node:assert/strict"
import type { ResolvedAgentConfig } from "../agent-config"
import { explorer } from "./explorer"
import { librarian } from "./librarian"
import { oracle } from "./oracle"
import { orchestrator } from "./orchestrator"
import { PRODUCT_EDIT_PERMISSION } from "../delegation-policy"

function policy(implementation: ResolvedAgentConfig["delegation"]["implementation"]): ResolvedAgentConfig {
  return {
    version: 1,
    agentModels: {
      conductor: "model/conductor",
      orchestrator: "model/orchestrator",
      explorer: "model/explorer",
      librarian: "model/librarian",
      oracle: "model/oracle",
    },
    delegation: {
      explorer: "paseo",
      librarian: "native",
      oracle: "disabled",
      implementation,
    },
    paseoWorkers: {},
    goal: { enabled: true },
  }
}

test("orchestrator retains execution ownership while permitting only native-routed advisors", () => {
  const agent = orchestrator(policy("paseo"))

  assert.equal(agent.mode, "primary")
  assert.equal(agent.permission["*"], "deny")
  assert.equal(agent.permission.read, "allow")
  assert.notEqual(agent.permission.edit, "allow")
  const editPermission = agent.permission.edit as Record<string, string>
  assert.equal(editPermission[".ramblings/checklists/*"], "allow")
  assert.equal(editPermission["*"], "deny")
  assert.equal(agent.permission.bash, "deny")
  assert.equal(agent.permission.get_goal, "allow")
  assert.equal(agent.permission.get_goal_history, "allow")
  assert.equal(agent.permission.create_goal, "allow")
  assert.equal(agent.permission.update_goal_objective, "allow")
  assert.equal(agent.permission.update_goal, "allow")
  assert.equal(agent.permission.update_goal_status, "allow")
  assert.equal("set_goal" in agent.permission, false)
  assert.equal("clear_goal" in agent.permission, false)
  assert.equal("list_all_goals" in agent.permission, false)
  assert.deepEqual(agent.permission.task, {
    "*": "deny",
    explorer: "deny",
    librarian: "allow",
    oracle: "deny",
  })
  assert.match(agent.prompt, /Do not commit, push/)
  assert.match(agent.prompt, /Read the active plan and checklist, select one runnable task/)
  assert.match(agent.prompt, /implement, test, integrate, verify, and write checklist state/)
  assert.match(agent.prompt, /Use advisors for bounded advisory work/)
  assert.match(agent.prompt, /implementation: Paseo worker; unavailable until the Phase 3 adapter is available/)
  assert.match(agent.prompt, /without serializing advisory state as checklist blockers/)
  assert.match(agent.prompt, /Do not use lane IDs, scheduler, polling, or reconciliation workflows/)
  assert.equal(agent.prompt.match(/delegation policy was resolved at plugin startup/g)?.length, 1)
})

test("orchestrator reminder represents direct and disabled implementation ownership", () => {
  const directAgent = orchestrator(policy("orchestrator"))
  assert.match(
    directAgent.prompt,
    /implementation: orchestrator direct implementation authorized/,
  )
  assert.deepEqual(directAgent.permission.edit, PRODUCT_EDIT_PERMISSION)
  assert.equal(directAgent.permission.bash, "allow")

  const disabledAgent = orchestrator(policy("disabled"))
  assert.match(
    disabledAgent.prompt,
    /implementation: disabled; implementation is unavailable/,
  )
  assert.notEqual(disabledAgent.permission.edit, "allow")
  assert.equal(disabledAgent.permission.bash, "deny")
})

test("orchestrator omits Goal permissions when Goal coordination is disabled", () => {
  const disabledGoal = policy("orchestrator")
  disabledGoal.goal.enabled = false
  const agent = orchestrator(disabledGoal)

  assert.equal("get_goal" in agent.permission, false)
  assert.equal("create_goal" in agent.permission, false)
  assert.equal("update_goal" in agent.permission, false)
})

test("advisory agents remain read-only, non-delegating, and policy-independent", () => {
  const advisors = [
    [explorer, /repository, call-flow, and impact discovery/],
    [librarian, /official primary-source external documentation/],
    [oracle, /high-cost decisions, repeated-failure diagnosis, and completed-work review/],
  ] as const

  for (const [createAgent, specialty] of advisors) {
    const agent = createAgent()

    assert.equal(agent.mode, "subagent")
    assert.equal(agent.permission.edit, "deny")
    assert.equal(agent.permission.task, "deny")
    assert.match(agent.prompt, specialty)
    assert.match(agent.prompt, /findings, evidence, uncertainty, and a recommendation/)
    assert.doesNotMatch(agent.prompt, /Do not edit files|delegate tasks/)
  }

  assert.equal(explorer().permission["*"], "deny")
  assert.equal(librarian().permission["*"], "deny")
  assert.equal(oracle().permission["*"], "deny")
  assert.equal(librarian().permission.webfetch, "allow")
})
