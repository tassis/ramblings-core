import { test } from "bun:test"
import * as assert from "node:assert/strict"
import { mkdtemp, mkdir } from "node:fs/promises"
import * as os from "node:os"
import * as path from "node:path"
import { rerunContinuation } from "./index"
import { startWorkTools } from "../tools/start-work"

function assertObjectToolResult(result: unknown): asserts result is { metadata?: Record<string, unknown> } {
  assert.equal(typeof result, "object")
  assert.ok(result !== null)
}

test("ramblings_start_work_resolve preserves artifact resolution outcomes", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "ramblings-tool-resolve-"))
  await mkdir(path.join(projectRoot, ".ramblings", "checklists"), { recursive: true })

  const result = await startWorkTools.ramblings_start_work_resolve.execute(
    { project_root: projectRoot },
    {} as never,
  )

  assertObjectToolResult(result)
  assert.equal(result.metadata?.ok, true)
  assert.equal(result.metadata?.artifactResolutionKind, "no-active-plan")
  assert.equal(result.metadata?.continuationKind, "ask-user")
})

test("rerunContinuation calculates direct runnable, blocked, and done outcomes", () => {
  const base = { plan: ".ramblings/plans/tool.md", active_task: null }

  assert.equal(rerunContinuation({
    ...base,
    execution_state: "running",
    tasks: [{ id: "task-1", title: "Implement", status: "not_started" }],
  }).kind, "continue")
  assert.equal(rerunContinuation({
    ...base,
    execution_state: "blocked",
    tasks: [{ id: "task-1", title: "External wait", status: "blocked", blocked_by: "vendor", unblock_when: "vendor replies" }],
  }).kind, "blocked")
  assert.equal(rerunContinuation({
    ...base,
    execution_state: "running",
    tasks: [{ id: "task-1", title: "Complete", status: "complete" }],
  }).kind, "done")
})
