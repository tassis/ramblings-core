import assert from "node:assert/strict"
import { test } from "bun:test"
import { mkdir, mkdtemp, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { assertWorkUnitToolCallSafe } from "./protection"

test("blocks direct edit and bash mutation of canonical paths", async () => {
  const root = "/tmp/project"
  await assert.rejects(assertWorkUnitToolCallSafe(root, "edit", { filePath: ".ramblings/work/unit/state.yaml" }), /lifecycle tools/)
  await assert.rejects(assertWorkUnitToolCallSafe(root, "bash", { command: "rm .ramblings/work/unit/state.yaml" }), /lifecycle tools/)
  await assert.rejects(assertWorkUnitToolCallSafe(root, "bash", { command: "cd .ramblings && rm work/unit/state.yaml" }), /lifecycle tools/)
  await assert.rejects(assertWorkUnitToolCallSafe(root, "apply_patch", { patchText: "*** Update File: .ramblings/work/unit/state.yaml" }), /lifecycle tools/)
  await assert.doesNotReject(assertWorkUnitToolCallSafe(root, "edit", { filePath: "plugin/source.ts" }))
  await assert.doesNotReject(assertWorkUnitToolCallSafe(root, "bash", { command: "bun test" }))
})

test("blocks a physical symlink alias into canonical work paths", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ramblings-protection-"))
  const work = path.join(root, ".ramblings", "work")
  await mkdir(path.join(work, "unit"), { recursive: true })
  await symlink(work, path.join(root, "control-alias"))
  await assert.rejects(assertWorkUnitToolCallSafe(root, "edit", { filePath: "control-alias/unit/state.yaml" }), /lifecycle tools/)
  await assert.rejects(assertWorkUnitToolCallSafe(root, "bash", { command: "cd control-alias && rm unit/state.yaml" }), /lifecycle tools/)
})

test("resolves V2 shell workdir and freeform patch paths from the session directory", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ramblings-v2-protect-"))
  const work = path.join(root, ".ramblings/work/unit")
  await mkdir(work, { recursive: true })
  const directory = path.join(root, "src")
  await mkdir(directory)
  await symlink(work, path.join(directory, "alias"))
  await assert.rejects(assertWorkUnitToolCallSafe(root, "patch", "*** Update File: alias/state.yaml", directory), /lifecycle tools/)
  await assert.rejects(assertWorkUnitToolCallSafe(root, "shell", { command: "touch state.yaml", workdir: "alias" }, directory), /lifecycle tools/)
})
