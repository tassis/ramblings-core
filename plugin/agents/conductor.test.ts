import { test } from "bun:test"
import * as assert from "node:assert/strict"
import type { ResolvedAgentConfig } from "../agent-config"
import { conductor } from "./conductor"

const policy: ResolvedAgentConfig = {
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
    implementation: "paseo",
  },
  paseoWorkers: {},
  goal: { enabled: true },
}

test("conductor permissions constrain writes and permit only native-routed advisors", () => {
  const agent = conductor(policy)

  assert.equal(agent.name, "conductor")
  assert.equal(agent.mode, "primary")
  assert.equal(agent.permission["*"], "deny")
  assert.equal(agent.permission.skill, "allow")
  assert.equal(agent.permission.question, "allow")
  assert.equal("get_goal" in agent.permission, false)
  assert.deepEqual(agent.permission.task, {
    "*": "deny",
    explorer: "deny",
    librarian: "allow",
    oracle: "deny",
  })
  assert.equal(agent.permission.edit[".ramblings/plans/*"], "allow")
  assert.equal(agent.permission.edit[".ramblings/checklists/*"], "allow")
  assert.equal(agent.permission.edit[".ramblings/archive/*"], "allow")
  assert.match(agent.prompt, /explorer: Paseo worker; unavailable until the Phase 3 adapter is available/)
  assert.match(agent.prompt, /librarian: native OpenCode subagent @librarian/)
  assert.match(agent.prompt, /oracle: disabled/)
})

test("conductor prompt describes planning without duplicating permission restrictions", () => {
  const prompt = conductor(policy).prompt

  assert.doesNotMatch(prompt, /writes are limited|Do not write product code|Do not act as an implementation|avoid implementation or code\/test changes/)
  assert.equal(prompt.match(/delegation policy was resolved at plugin startup/g)?.length, 1)
  for (const term of ["scheduler", "terminal reconciliation", "Background Job Board", "hard-mode reset", "lane"]) {
    assert.ok(!prompt.includes(term), `unexpected runtime contract: ${term}`)
  }
})
