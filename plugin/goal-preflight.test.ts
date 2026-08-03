import { test } from "bun:test"
import * as assert from "node:assert/strict"
import { GoalPreflight } from "./goal-preflight"

const sessionID = "session-1"

function goal(status = "active", objective = "Implement the work unit") {
  return {
    sessionID,
    objective,
    status,
    lastPromptAgent: "orchestrator",
  }
}

test("records a validated get_goal observation for the current session", async () => {
  const preflight = new GoalPreflight(true)
  const hooks = preflight.hooks()

  await hooks["tool.execute.before"]!({ tool: "get_goal", sessionID, callID: "call-1" }, { args: {} })
  await hooks["tool.execute.after"]!(
    { tool: "get_goal", sessionID, callID: "call-1", args: {} },
    { title: "Goal", output: JSON.stringify({ goal: goal() }), metadata: {} },
  )

  assert.deepEqual(preflight.requireObserved(sessionID, {
    objective: "Implement the work unit",
    statuses: ["active"],
  })?.goal, {
    sessionID,
    objective: "Implement the work unit",
    status: "active",
    agent: "orchestrator",
  })
})

test("accepts a validated empty get_goal result but rejects status expectations", async () => {
  const preflight = new GoalPreflight(true)
  const hooks = preflight.hooks()

  await hooks["tool.execute.before"]!({ tool: "get_goal", sessionID, callID: "call-1" }, { args: {} })
  await hooks["tool.execute.after"]!(
    { tool: "get_goal", sessionID, callID: "call-1", args: {} },
    { title: "Goal", output: JSON.stringify({ goal: null }), metadata: {} },
  )

  assert.equal(preflight.requireObserved(sessionID)?.goal, null)
  assert.throws(
    () => preflight.requireObserved(sessionID, { statuses: ["active"] }),
    /Observed Goal status must be one of: active/,
  )
})

test("fails closed on missing, malformed, mismatched, or unobserved Goal output", async () => {
  const preflight = new GoalPreflight(true)
  const hooks = preflight.hooks()

  assert.throws(() => preflight.requireObserved(sessionID), /no successful get_goal result/)
  await assert.rejects(
    hooks["tool.execute.after"]!(
      { tool: "get_goal", sessionID, callID: "missing-before", args: {} },
      { title: "Goal", output: JSON.stringify({ goal: goal() }), metadata: {} },
    ),
    /not preceded by an observed call/,
  )

  await hooks["tool.execute.before"]!({ tool: "get_goal", sessionID, callID: "bad-json" }, { args: {} })
  await assert.rejects(
    hooks["tool.execute.after"]!(
      { tool: "get_goal", sessionID, callID: "bad-json", args: {} },
      { title: "Goal", output: "not-json", metadata: {} },
    ),
    /as JSON/,
  )

  await hooks["tool.execute.before"]!({ tool: "get_goal", sessionID, callID: "wrong-session" }, { args: {} })
  await assert.rejects(
    hooks["tool.execute.after"]!(
      { tool: "get_goal", sessionID, callID: "wrong-session", args: {} },
      { title: "Goal", output: JSON.stringify({ goal: { ...goal(), sessionID: "other" } }), metadata: {} },
    ),
    /sessionID mismatch/,
  )
})

test("disabled Goal coordination requires no observation", () => {
  const preflight = new GoalPreflight(false)
  assert.equal(preflight.requireObserved(sessionID), null)
})

test("guarded mutations require a successful observed get_goal", async () => {
  const preflight = new GoalPreflight(true, { smoke_mutation: { objective: "Implement the work unit", statuses: ["active"] } })
  const hooks = preflight.hooks()

  await assert.rejects(
    hooks["tool.execute.before"]!({ tool: "smoke_mutation", sessionID, callID: "mutation-1" }, { args: {} }),
    /no successful get_goal result/,
  )

  await hooks["tool.execute.before"]!({ tool: "get_goal", sessionID, callID: "get-1" }, { args: {} })
  await hooks["tool.execute.after"]!(
    { tool: "get_goal", sessionID, callID: "get-1", args: {} },
    { title: "Goal", output: JSON.stringify({ goal: goal() }), metadata: {} },
  )
  await hooks["tool.execute.before"]!({ tool: "smoke_mutation", sessionID, callID: "mutation-2" }, { args: {} })
  await assert.rejects(
    hooks["tool.execute.before"]!({ tool: "smoke_mutation", sessionID, callID: "mutation-3" }, { args: {} }),
    /no successful get_goal result/,
  )
})

test("guarded mutation rejects a conflicting observed Goal", async () => {
  const preflight = new GoalPreflight(true, { smoke_begin: { missing: true } })
  const hooks = preflight.hooks()
  await hooks["tool.execute.before"]!({ tool: "get_goal", sessionID, callID: "get-conflict" }, { args: {} })
  await hooks["tool.execute.after"]!(
    { tool: "get_goal", sessionID, callID: "get-conflict", args: {} },
    { title: "Goal", output: JSON.stringify({ goal: goal("active", "Conflicting objective") }), metadata: {} },
  )
  await assert.rejects(
    hooks["tool.execute.before"]!({ tool: "smoke_begin", sessionID, callID: "mutation-conflict" }, { args: {} }),
    /Goal must be absent/,
  )
  await assert.rejects(
    hooks["tool.execute.before"]!({ tool: "smoke_begin", sessionID, callID: "mutation-retry" }, { args: {} }),
    /no successful get_goal result/,
  )
})

test("reports validated Goal observations to the runtime verifier", async () => {
  const observations: unknown[] = []
  const preflight = new GoalPreflight(true, {}, (observation) => observations.push(observation))
  const hooks = preflight.hooks()

  await hooks["tool.execute.before"]!({ tool: "get_goal", sessionID, callID: "get-1" }, { args: {} })
  await hooks["tool.execute.after"]!(
    { tool: "get_goal", sessionID, callID: "get-1", args: {} },
    { title: "Goal", output: JSON.stringify({ goal: goal("complete") }), metadata: {} },
  )

  assert.equal(observations.length, 1)
  assert.deepEqual(observations[0], {
    tool: "get_goal",
    sessionID,
    goal: { sessionID, objective: "Implement the work unit", status: "complete", agent: "orchestrator" },
    observedAt: (observations[0] as { observedAt: number }).observedAt,
  })
  assert.equal(typeof (observations[0] as { observedAt: unknown }).observedAt, "number")
})

test("accepts empty get_goal_history output from the pinned public contract", async () => {
  const preflight = new GoalPreflight(true)
  const hooks = preflight.hooks()
  await hooks["tool.execute.before"]!({ tool: "get_goal_history", sessionID, callID: "history-1" }, { args: {} })
  await hooks["tool.execute.after"]!(
    { tool: "get_goal_history", sessionID, callID: "history-1", args: {} },
    { title: "History", output: JSON.stringify({ goal: null, history_report: "No goal history." }), metadata: {} },
  )
})


test("correlates V2 summary results without weakening full-result session validation", async () => {
  const preflight = new GoalPreflight(true)
  const hooks = preflight.hooks()
  const call = { sessionID, tool: "get_goal", callID: "summary", args: { view: "summary" } }
  const output = { output: JSON.stringify({ goal: { objective: "test", status: "active" } }) }
  await hooks["tool.execute.before"](call)
  await hooks["tool.execute.after"](call, output)
  assert.equal(preflight.requireObserved(sessionID)?.goal?.objective, "test")
  const full = { ...call, args: { view: "full" } }
  await hooks["tool.execute.before"](full)
  await assert.rejects(hooks["tool.execute.after"](full, output), /sessionID mismatch/)
  assert.throws(() => preflight.requireObserved(sessionID), /no successful get_goal/)
})
