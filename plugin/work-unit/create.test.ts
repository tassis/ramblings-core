import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "bun:test"
import { createWorkUnit, recoverCreationReservation } from "./create"

test("creates a complete canonical unit without overwrite", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ramblings-create-"))
  const input = { projectRoot: root, goalEnabled: false, plan: plan("created-unit", "Create safely") }
  const created = await createWorkUnit(input)
  assert.equal(created.state.goal.activation, "not_required")
  assert.match(await readFile(path.join(created.basedir, "plan.md"), "utf8"), /Create safely/)
  await assert.rejects(createWorkUnit(input), /already exists or is reserved/)
})

test("writes optional bootstrap history with computed manifest", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ramblings-bootstrap-"))
  const created = await createWorkUnit({
    projectRoot: root,
    goalEnabled: true,
    plan: plan("bootstrap-unit", "Preserve history"),
    bootstrapHistory: { legacy_plan: "# old\n", legacy_checklist: "tasks: []\n" },
  })
  const manifest = await readFile(path.join(created.basedir, "bootstrap", "manifest.yaml"), "utf8")
  assert.match(manifest, /legacy-plan\.md: [a-f0-9]{64}/)
})

test("validates parent Mission existence and physical file type", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ramblings-mission-"))
  await assert.rejects(createWorkUnit({ projectRoot: root, goalEnabled: false, plan: { ...plan("missing-mission-unit", "Mission"), parent_mission: ".ramblings/missions/missing.md" } }), /does not exist/)
  await mkdir(path.join(root, ".ramblings", "missions"), { recursive: true })
  await writeFile(path.join(root, ".ramblings", "missions", "valid.md"), "# Mission\n")
  await assert.doesNotReject(createWorkUnit({ projectRoot: root, goalEnabled: false, plan: { ...plan("mission-unit", "Mission"), parent_mission: ".ramblings/missions/valid.md" } }))
})

test("serializes concurrent creators through no-overwrite reservation", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ramblings-concurrent-"))
  const input = { projectRoot: root, goalEnabled: false, plan: plan("same-unit", "Create once") }
  const results = await Promise.allSettled([createWorkUnit(input), createWorkUnit(input)])
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1)
  assert.equal(results.filter((result) => result.status === "rejected").length, 1)
})

test("leaves phase-aware journals and completes or quarantines interrupted creation", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ramblings-recover-create-"))
  await assert.rejects(createWorkUnit({ projectRoot: root, goalEnabled: false, plan: plan("recover-unit", "Recover"), faultAfterPhase: "artifacts_written" }), /Injected creation fault/)
  assert.equal((await recoverCreationReservation(root, "recover-unit", "complete")).action, "complete")
  await assert.rejects(recoverCreationReservation(root, "recover-unit", "complete"), /Refusing destructive recovery/)
  await assert.rejects(createWorkUnit({ projectRoot: root, goalEnabled: false, plan: plan("quarantine-unit", "Quarantine"), faultAfterPhase: "plan_written" }), /Injected creation fault/)
  const quarantined = await recoverCreationReservation(root, "quarantine-unit", "quarantine")
  assert.match(quarantined.path, /\.ramblings\/quarantine\/quarantine-unit-/)
  await assert.rejects(recoverCreationReservation(root, "recover-unit", "discard"), /Refusing destructive recovery/)
  const preJournal = path.join(root, ".ramblings", "work", "pre-journal-unit")
  await mkdir(preJournal)
  assert.equal((await recoverCreationReservation(root, "pre-journal-unit", "discard")).action, "discard")
})

test("rejects quarantine symlink escape and incomplete creation artifacts", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ramblings-recover-safety-"))
  await assert.rejects(createWorkUnit({ projectRoot: root, goalEnabled: false, plan: plan("unsafe-unit", "Unsafe"), faultAfterPhase: "plan_written" }), /Injected creation fault/)
  const outside = await mkdtemp(path.join(tmpdir(), "ramblings-quarantine-outside-"))
  await symlink(outside, path.join(root, ".ramblings", "quarantine"))
  await assert.rejects(recoverCreationReservation(root, "unsafe-unit", "quarantine"), /Symlink paths/)
  await rm(path.join(root, ".ramblings", "quarantine"))
  await assert.rejects(recoverCreationReservation(root, "unsafe-unit", "complete"), /ENOENT|artifact hash mismatch/)
  await recoverCreationReservation(root, "unsafe-unit", "discard")
})

test("recovers every injected creation phase without ambiguous reservations", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ramblings-phase-matrix-"))
  const phases = ["journaled", "plan_written", "state_written", "artifacts_written", "committed"] as const
  for (const phase of phases) {
    const id = `phase-${phase.replaceAll("_", "-")}`
    await assert.rejects(createWorkUnit({ projectRoot: root, goalEnabled: false, plan: plan(id, phase), faultAfterPhase: phase }), /Injected creation fault/)
    if (phase === "artifacts_written" || phase === "committed") {
      assert.equal((await recoverCreationReservation(root, id, "complete")).action, "complete")
    } else {
      assert.equal((await recoverCreationReservation(root, id, "discard")).action, "discard")
    }
  }
})

function plan(id: string, goal: string) {
  return { id, goal, risk: "Creation may fail", approach: "Reserve then persist", verification: ["Read artifacts"], completion_criteria: ["Unit validates"], tasks: [{ id: "task-1", title: "Create", steps: ["Create files"], verification: ["Read files"], completion_criteria: ["Files exist"] }] }
}
