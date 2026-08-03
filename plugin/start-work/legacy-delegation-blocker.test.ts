import { test } from "bun:test"
import * as assert from "node:assert/strict"
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises"
import * as os from "node:os"
import * as path from "node:path"
import { hasLegacyDelegationBlocker } from "./checklist"
import { rerunContinuation, resolveStartWorkLoop } from "./index"

async function writeActiveChecklist(
  projectRoot: string,
  taskMetadata: string,
  options: { status?: "in_progress" | "blocked"; executionState?: "waiting" | "blocked" } = {},
) {
  const checklistDir = path.join(projectRoot, ".ramblings", "checklists")
  await mkdir(checklistDir, { recursive: true })
  const checklistPath = path.join(checklistDir, "legacy.yaml")
  await writeFile(checklistPath, `plan: .ramblings/plans/legacy.md
active_task: task-1
execution_state: ${options.executionState ?? "waiting"}
tasks:
  - id: task-1
    title: Legacy task
    status: ${options.status ?? "in_progress"}
${taskMetadata}`)
  return checklistPath
}

test("resolver asks how to handle a legacy delegation blocker without changing checklist state", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "ramblings-legacy-delegation-"))
  const checklistPath = await writeActiveChecklist(projectRoot, "    blocked_by: delegation:explorer\n    unblock_when: delegated lane completion\n")

  const resolution = await resolveStartWorkLoop(projectRoot)

  assert.ok("checklistPath" in resolution)
  assert.equal(resolution.taskSelection.kind, "ask-user")
  assert.equal(resolution.continuation.kind, "ask-user")
  assert.equal(resolution.continuation.activeTaskId, "task-1")
  assert.match(resolution.continuation.reason, /Task task-1/)
  assert.match(resolution.continuation.reason, /resume, verify-and-complete, or replan/)
  const written = await readFile(checklistPath, "utf8")
  assert.match(written, /blocked_by: delegation:explorer/)
  assert.match(written, /unblock_when: delegated lane completion/)
})

test("resolver asks for a lane-completion blocker but preserves ordinary external waiting", async () => {
  const legacyRoot = await mkdtemp(path.join(os.tmpdir(), "ramblings-legacy-lane-"))
  await writeActiveChecklist(legacyRoot, "    blocked_by: manual review\n    unblock_when: delegated lane completion\n")
  const legacy = await resolveStartWorkLoop(legacyRoot)

  assert.ok("checklistPath" in legacy)
  assert.equal(legacy.taskSelection.kind, "ask-user")
  assert.equal(legacy.continuation.kind, "ask-user")

  const externalRoot = await mkdtemp(path.join(os.tmpdir(), "ramblings-external-wait-"))
  await writeActiveChecklist(externalRoot, "    blocked_by: vendor approval\n    unblock_when: vendor replies\n")
  const external = await resolveStartWorkLoop(externalRoot)

  assert.ok("checklistPath" in external)
  assert.equal(external.taskSelection.kind, "waiting")
  assert.equal(external.continuation.kind, "waiting")
  assert.equal(external.continuation.activeTaskId, "task-1")
})

test("legacy blocker detection recognizes equivalent lane-only metadata", () => {
  assert.equal(hasLegacyDelegationBlocker({
    id: "task-1",
    title: "Legacy",
    status: "in_progress",
    blocked_by: "specialist lane paused",
  }), true)
})

test("blocked legacy tasks ask the user through resolver and direct continuation", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "ramblings-legacy-blocked-"))
  const checklistPath = await writeActiveChecklist(
    projectRoot,
    "    blocked_by: delegation:oracle\n    unblock_when: lane completion\n",
    { status: "blocked", executionState: "blocked" },
  )

  const resolution = await resolveStartWorkLoop(projectRoot)

  assert.ok("checklistPath" in resolution)
  assert.equal(resolution.taskSelection.kind, "ask-user")
  assert.equal(resolution.continuation.kind, "ask-user")
  assert.match(resolution.continuation.reason, /resume, verify-and-complete, or replan/)
  const written = await readFile(checklistPath, "utf8")
  assert.match(written, /status: blocked/)
  assert.match(written, /blocked_by: delegation:oracle/)

  const continuation = rerunContinuation({
    plan: ".ramblings/plans/legacy.md",
    active_task: "task-1",
    execution_state: "waiting",
    tasks: [{
      id: "task-1",
      title: "Legacy task",
      status: "in_progress",
      blocked_by: "specialist lane paused",
    }],
  })
  assert.equal(continuation.kind, "ask-user")
  assert.equal(continuation.activeTaskId, "task-1")
  assert.equal(rerunContinuation({
    plan: ".ramblings/plans/legacy.md",
    active_task: "task-1",
    execution_state: "blocked",
    tasks: [{
      id: "task-1",
      title: "Legacy blocked task",
      status: "blocked",
      blocked_by: "delegation:librarian",
      unblock_when: "delegated lane completion",
    }],
  }).kind, "ask-user")
})

test("ordinary external blocked tasks remain blocked through resolver and direct continuation", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "ramblings-external-blocked-"))
  await writeActiveChecklist(
    projectRoot,
    "    blocked_by: vendor approval\n    unblock_when: vendor replies\n",
    { status: "blocked", executionState: "blocked" },
  )

  const resolution = await resolveStartWorkLoop(projectRoot)

  assert.ok("checklistPath" in resolution)
  assert.equal(resolution.taskSelection.kind, "blocked")
  assert.equal(resolution.continuation.kind, "blocked")
  assert.equal(rerunContinuation({
    plan: ".ramblings/plans/external.md",
    active_task: "task-1",
    execution_state: "blocked",
    tasks: [{
      id: "task-1",
      title: "External task",
      status: "blocked",
      blocked_by: "vendor approval",
      unblock_when: "vendor replies",
    }],
  }).kind, "blocked")
})

test("resolver does not advance past a legacy blocked task to later work", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "ramblings-legacy-precedence-"))
  const checklistDir = path.join(projectRoot, ".ramblings", "checklists")
  await mkdir(checklistDir, { recursive: true })
  await writeFile(path.join(checklistDir, "legacy.yaml"), `plan: .ramblings/plans/legacy.md
active_task: task-1
execution_state: blocked
tasks:
  - id: task-1
    title: Legacy blocked task
    status: blocked
    blocked_by: delegation:explorer
    unblock_when: delegated lane completion
  - id: task-2
    title: Later task
    status: not_started
`)

  const resolution = await resolveStartWorkLoop(projectRoot)

  assert.ok("checklistPath" in resolution)
  assert.equal(resolution.taskSelection.kind, "ask-user")
  assert.equal(resolution.continuation.kind, "ask-user")
  assert.equal(resolution.continuation.activeTaskId, "task-1")
  assert.match(resolution.continuation.reason, /resume, verify-and-complete, or replan/)
})

test("ordinary external blocked metadata does not prevent later runnable work", () => {
  const continuation = rerunContinuation({
    plan: ".ramblings/plans/external.md",
    active_task: "task-1",
    execution_state: "blocked",
    tasks: [
      {
        id: "task-1",
        title: "External blocker",
        status: "blocked",
        blocked_by: "vendor approval",
        unblock_when: "vendor replies",
      },
      { id: "task-2", title: "Later task", status: "not_started" },
    ],
  })

  assert.equal(continuation.kind, "continue")
  assert.equal(continuation.activeTaskId, "task-2")
})
