import { execFile as execFileCallback } from "node:child_process"
import { realpath } from "node:fs/promises"
import path from "node:path"
import { promisify } from "node:util"
import type { WorkUnitPaths } from "./types"

const execFile = promisify(execFileCallback)
const WORK_UNIT_ID = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/

export interface WorkUnitRootContext {
  directory: string
  worktree: string
}

export function validateWorkUnitId(id: string) {
  if (!WORK_UNIT_ID.test(id)) {
    throw new Error(`Work Unit id is invalid: ${id}`)
  }
  return id
}

export function workUnitPaths(projectRoot: string, id: string): WorkUnitPaths {
  validateWorkUnitId(id)
  const basedir = path.join(projectRoot, ".ramblings", "work", id)
  return {
    basedir,
    plan: path.join(basedir, "plan.md"),
    state: path.join(basedir, "state.yaml"),
    handoffs: path.join(basedir, "handoffs"),
    bootstrap: path.join(basedir, "bootstrap"),
    mutation: path.join(basedir, ".mutation"),
    transactions: path.join(basedir, ".transactions"),
  }
}

export function assertPathContained(projectRoot: string, candidate: string) {
  const relative = path.relative(projectRoot, candidate)
  if (relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative))) {
    return
  }
  throw new Error(`Path escapes physical project root: ${candidate}`)
}

export type GitRunner = (cwd: string, args: string[]) => Promise<string>

export async function resolvePhysicalProjectRoot(context: WorkUnitRootContext, runGit: GitRunner = git): Promise<string> {
  const start = await realpath(context.worktree || context.directory)
  let root: string
  try {
    const bare = await runGit(start, ["rev-parse", "--is-bare-repository"])
    if (bare === "true") throw new Error("Bare Git repositories are not supported.")
    root = await runGit(start, ["rev-parse", "--show-toplevel"])
  } catch (error) {
    if (error instanceof NotGitRepositoryError) return start
    throw error
  }
  const physicalRoot = await realpath(root)
  return physicalRoot
}


async function git(cwd: string, args: string[]) {
  try {
    const { stdout } = await execFile("git", ["-C", cwd, ...args], { encoding: "utf8" })
    return stdout.trim()
  } catch (error) {
    const stderr = error && typeof error === "object" && "stderr" in error ? String(error.stderr).trim() : ""
    if (/not a git repository/i.test(stderr)) throw new NotGitRepositoryError()
    throw new Error(`Git command failed: git ${args.join(" ")}${stderr ? `: ${stderr}` : ""}`)
  }
}

class NotGitRepositoryError extends Error {}
