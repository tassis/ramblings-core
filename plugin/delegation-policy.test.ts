import { test } from "bun:test"
import * as assert from "node:assert/strict"
import type { ResolvedAgentConfig } from "./agent-config"
import { compileDelegationPolicy, PRODUCT_EDIT_PERMISSION } from "./delegation-policy"

function config(delegation: ResolvedAgentConfig["delegation"]): ResolvedAgentConfig {
  return {
    version: 1,
    agentModels: {
      conductor: "model/conductor",
      orchestrator: "model/orchestrator",
      explorer: "model/explorer",
      librarian: "model/librarian",
      oracle: "model/oracle",
    },
    delegation,
    paseoWorkers: {},
    goal: { enabled: false },
  }
}

test("allows only advisors routed to native OpenCode tasks", () => {
  const projection = compileDelegationPolicy(config({
    explorer: "paseo",
    librarian: "native",
    oracle: "disabled",
    implementation: "paseo",
  }))

  assert.deepEqual(projection.taskPermission, {
    "*": "deny",
    explorer: "deny",
    librarian: "allow",
    oracle: "deny",
  })
  assert.equal(projection.implementationPermission.bash, "deny")
  assert.notEqual(projection.implementationPermission.edit, "allow")
})

test("renders the complete immutable mixed-route policy in stable order", () => {
  const projection = compileDelegationPolicy(config({
    explorer: "paseo",
    librarian: "native",
    oracle: "disabled",
    implementation: "paseo",
  }))

  assert.equal(projection.reminder, `<ramblings_delegation_policy>
Ramblings delegation policy was resolved at plugin startup and is immutable until plugin reload.
- explorer: Paseo worker; unavailable until the Phase 3 adapter is available
- librarian: native OpenCode subagent @librarian
- oracle: disabled; fail visibly if requested
- implementation: Paseo worker; unavailable until the Phase 3 adapter is available
Routes are authoritative; unavailable routes fail visibly without fallback.
</ramblings_delegation_policy>`)
})

test("renders direct orchestrator implementation ownership", () => {
  const projection = compileDelegationPolicy(config({
    explorer: "native",
    librarian: "native",
    oracle: "native",
    implementation: "orchestrator",
  }))

  assert.deepEqual(projection.taskPermission, {
    "*": "deny",
    explorer: "allow",
    librarian: "allow",
    oracle: "allow",
  })
  assert.match(projection.reminder, /implementation: orchestrator direct implementation authorized/)
  assert.deepEqual(projection.implementationPermission, { edit: PRODUCT_EDIT_PERMISSION, bash: "allow" })
})

test("renders disabled implementation without exposing worker configuration", () => {
  const projection = compileDelegationPolicy(config({
    explorer: "disabled",
    librarian: "disabled",
    oracle: "disabled",
    implementation: "disabled",
  }))

  assert.match(projection.reminder, /implementation: disabled; implementation is unavailable/)
  assert.doesNotMatch(projection.reminder, /model\//)
  assert.doesNotMatch(projection.reminder, /provider/)
  assert.doesNotMatch(projection.reminder, /thinking/)
  assert.equal(projection.implementationPermission.bash, "deny")
  assert.notEqual(projection.implementationPermission.edit, "allow")
})
