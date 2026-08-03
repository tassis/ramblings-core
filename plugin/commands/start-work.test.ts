import { test } from "bun:test"
import * as assert from "node:assert/strict"
import { startWork } from "./start-work"

test("start-work targets orchestrator for direct checklist-backed execution", () => {
  assert.equal(startWork.agent, "orchestrator")
  assert.match(startWork.template, /Resolve the project-root checklist and plan/)
  assert.match(startWork.template, /Select one runnable task, implement it directly, test and verify it, then write the owning checklist state/)
  assert.match(startWork.template, /Normal flow can run without any subagent/)
})

test("start-work has no conductor-switch or lane-runtime wording", () => {
  for (const term of [
    "conductor",
    "scheduler",
    "Background Job Board",
    "polling",
    "terminal-result",
    "reconciliation",
    "mode reset",
    "specialist-lane",
    "subagent-first",
  ]) {
    assert.ok(!startWork.template.includes(term), `unexpected legacy contract: ${term}`)
  }
})
