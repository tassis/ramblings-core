import assert from "node:assert/strict"
import { test } from "bun:test"
import { renderWorkUnitPlan, hashWorkUnitPlan } from "./plan"
import { computeWorkUnitChecksum, createInitialWorkUnitState, deriveWorkUnitOutcome, parseWorkUnitState, serializeWorkUnitState } from "./state"

const plan = { id: "state-unit", goal: "Test state", risk: "State drift", approach: "Validate state", verification: ["Run tests"], completion_criteria: ["State is valid"], tasks: [{ id: "task-1", title: "Work", steps: ["Work"], verification: ["Test"], completion_criteria: ["Done"] }] }

test("state checksum excludes checksum and serialization is repeatable", () => {
  const rendered = renderWorkUnitPlan(plan)
  const state = createInitialWorkUnitState(plan, hashWorkUnitPlan(rendered), "/tmp/project")
  assert.equal(state.revision, 1)
  assert.deepEqual(state.goal, { activation: "not_started", objective_sync: "not_started", closure: "not_started", objective: "[Ramblings Work Unit state-unit] Test state" })
  const changedChecksumField = { ...state, checksum: "wrong" }
  assert.equal(computeWorkUnitChecksum(state), computeWorkUnitChecksum(changedChecksumField))
  assert.deepEqual(parseWorkUnitState(serializeWorkUnitState(state)), state)
  assert.equal(deriveWorkUnitOutcome(state), "runnable")
})

test("derives active, waiting, runnable-before-blocked, blocked, and verifying outcomes", () => {
  const rendered = renderWorkUnitPlan(plan)
  const initial = createInitialWorkUnitState(plan, hashWorkUnitPlan(rendered), "/tmp/project")
  assert.equal(deriveWorkUnitOutcome({ ...initial, tasks: [{ ...initial.tasks[0]!, status: "in_progress" }] }), "active")
  assert.equal(deriveWorkUnitOutcome({ ...initial, status: "paused" }), "waiting")
  assert.equal(deriveWorkUnitOutcome({ ...initial, tasks: [{ ...initial.tasks[0]!, status: "blocked" }] }), "blocked")
  assert.equal(deriveWorkUnitOutcome({ ...initial, tasks: [{ ...initial.tasks[0]!, status: "blocked" }, { id: "task-2", title: "Runnable", status: "not_started" }] }), "runnable")
  assert.equal(deriveWorkUnitOutcome({ ...initial, tasks: [{ ...initial.tasks[0]!, status: "complete" }] }), "verifying")
})
