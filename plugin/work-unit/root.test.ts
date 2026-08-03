import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtemp, mkdir, realpath, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "bun:test"
import { resolvePhysicalProjectRoot, validateWorkUnitId, workUnitPaths } from "./root"

test("resolves non-Git physical roots and canonical paths", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ramblings-root-"))
  const alias = `${root}-alias`
  await symlink(root, alias)
  assert.equal(await resolvePhysicalProjectRoot({ directory: alias, worktree: alias }), await realpath(root))
  assert.equal(workUnitPaths(root, "unit-1").state, path.join(root, ".ramblings", "work", "unit-1", "state.yaml"))
  assert.throws(() => validateWorkUnitId("../escape"), /invalid/)
})

test("resolves regular Git root", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ramblings-git-"))
  await mkdir(path.join(root, "nested"))
  const result = spawnSync("git", ["init", "-q", root])
  assert.equal(result.status, 0)
  assert.equal(await resolvePhysicalProjectRoot({ directory: path.join(root, "nested"), worktree: path.join(root, "nested") }), await realpath(root))
})

test("resolves linked Git worktrees to their own physical root", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ramblings-main-"))
  const linked = `${root}-linked`
  assert.equal(spawnSync("git", ["init", "-q", root]).status, 0)
  assert.equal(spawnSync("git", ["-C", root, "config", "user.email", "test@example.com"]).status, 0)
  assert.equal(spawnSync("git", ["-C", root, "config", "user.name", "Test"]).status, 0)
  assert.equal(spawnSync("git", ["-C", root, "commit", "--allow-empty", "-qm", "initial"]).status, 0)
  assert.equal(spawnSync("git", ["-C", root, "worktree", "add", "-q", linked]).status, 0)
  assert.equal(await resolvePhysicalProjectRoot({ directory: linked, worktree: linked }), await realpath(linked))
})

test("fails closed for bare repositories", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ramblings-bare-"))
  assert.equal(spawnSync("git", ["init", "--bare", "-q", root]).status, 0)
  await assert.rejects(resolvePhysicalProjectRoot({ directory: root, worktree: root }), /Bare Git repositories/)
})

test("fails closed when Git discovery commands fail", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ramblings-git-failure-"))
  await assert.rejects(resolvePhysicalProjectRoot({ directory: root, worktree: root }, async () => {
    throw new Error("injected Git failure")
  }), /injected Git failure/)
})
