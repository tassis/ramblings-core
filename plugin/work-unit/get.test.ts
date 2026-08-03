import assert from "node:assert/strict"
import { mkdir, mkdtemp, rename, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "bun:test"
import { createWorkUnit } from "./create"
import { getWorkUnit } from "./get"

test("gets exact and sole active units without mutation", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ramblings-get-"))
  await createWorkUnit({ projectRoot: root, goalEnabled: false, plan: plan("only-unit", "Get safely") })
  assert.equal((await getWorkUnit(root, "only-unit")).kind, "resolved")
  assert.equal((await getWorkUnit(root)).kind, "resolved")
  const missing = await getWorkUnit(root, "missing-unit")
  assert.equal(missing.kind, "none")
})

test("surfaces incomplete reservations before selecting a valid unit", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ramblings-get-incomplete-"))
  await createWorkUnit({ projectRoot: root, goalEnabled: false, plan: plan("valid-unit", "Get valid") })
  await mkdir(path.join(root, ".ramblings", "work", "broken-unit"))
  const result = await getWorkUnit(root)
  assert.deepEqual(result.kind === "recovery-required" ? result.ids : [], ["broken-unit"])
  await symlink(path.join(root, ".ramblings", "work", "valid-unit"), path.join(root, ".ramblings", "work", "alias-unit"))
  const withAlias = await getWorkUnit(root)
  assert.deepEqual(withAlias.kind === "recovery-required" ? withAlias.ids : [], ["alias-unit", "broken-unit"])
})

test("rejects directory, plan, and state identity mismatch", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ramblings-get-identity-"))
  await createWorkUnit({ projectRoot: root, goalEnabled: false, plan: plan("original-unit", "Get original") })
  await rename(path.join(root, ".ramblings", "work", "original-unit"), path.join(root, ".ramblings", "work", "renamed-unit"))
  assert.equal((await getWorkUnit(root, "renamed-unit")).kind, "incomplete")
})

test("asks when multiple active units are valid", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ramblings-get-many-"))
  for (const id of ["unit-a", "unit-b"]) await createWorkUnit({ projectRoot: root, goalEnabled: false, plan: plan(id, `Get ${id}`) })
  const result = await getWorkUnit(root)
  assert.deepEqual(result.kind === "ask-user" ? result.ids : [], ["unit-a", "unit-b"])
})

function plan(id: string, goal: string) {
  return { id, goal, risk: "Selection ambiguity", approach: "Validate exact identity", verification: ["Read unit"], completion_criteria: ["Correct unit selected"], tasks: [{ id: "task-1", title: "Get", steps: ["Read"], verification: ["Validate"], completion_criteria: ["Resolved"] }] }
}
