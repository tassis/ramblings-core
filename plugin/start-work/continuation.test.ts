import { test } from "bun:test"
import * as assert from "node:assert/strict"
import { decideStartWorkContinuation, orchestratorModeResetContract, routeOutBoundaryContract } from "./continuation"

test("decideStartWorkContinuation returns continue for a runnable task", () => {
  const continuation = decideStartWorkContinuation({
    checklist: {
      plan: ".ramblings/plans/2026-06-19-topic.md",
      active_task: null,
      execution_state: "running",
      tasks: [],
    },
    taskSelection: {
      kind: "task",
      task: {
        id: "task-1",
        title: "Implement",
        status: "not_started",
      },
    },
  })

  assert.equal(continuation.kind, "continue")
  assert.equal(continuation.activeTaskId, "task-1")
})

test("decideStartWorkContinuation preserves ask-user note from artifact resolution", () => {
  const continuation = decideStartWorkContinuation({
    artifactResolution: {
      kind: "ask-user",
      reason: "Multiple unfinished plans remain.",
      candidates: [
        { planPath: ".ramblings/plans/a.md", checklistPath: null, handoffPath: null },
        { planPath: ".ramblings/plans/b.md", checklistPath: null, handoffPath: null },
      ],
    },
  })

  assert.equal(continuation.kind, "ask-user")
  assert.match(continuation.note ?? "", /a\.md.*b\.md/)
})

test("route-out boundary contract requires route-out to replace execution continuation", () => {
  assert.ok(routeOutBoundaryContract.includes("first valid /archive or /handoff route-out"))
  assert.ok(routeOutBoundaryContract.includes("/handoff is also terminal"))
})

test("orchestrator mode reset contract forbids conductor posture leakage", () => {
  assert.ok(orchestratorModeResetContract.includes("hard mode reset"))
  assert.ok(orchestratorModeResetContract.includes("no conductor planning posture"))
})
