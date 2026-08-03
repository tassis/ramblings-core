import assert from "node:assert/strict"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "bun:test"
import { createWorkUnitTools } from "./work-unit"

test("work-unit tools create and purely get canonical state from ToolContext", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ramblings-tools-"))
  const tools = createWorkUnitTools(false, async () => root)
  const context = { directory: root, worktree: root } as never
  const created = await tools.ramblings_work_unit_create.execute({
    id: "tool-unit",
    goal: "Use tools",
    risk: "Tool failure",
    approach: "Use canonical creator",
    verification: ["Get the unit"],
    completion_criteria: ["Unit resolves"],
    tasks: [{ id: "task-1", title: "Create", steps: ["Create"], verification: ["Get"], completion_criteria: ["Resolved"] }],
  }, context) as any
  assert.equal(created.metadata.id, "tool-unit")
  const fetched = await tools.ramblings_work_unit_get.execute({ id: "tool-unit" }, context) as any
  assert.equal(fetched.metadata.kind, "resolved")
})
