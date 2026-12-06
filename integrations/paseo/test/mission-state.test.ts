import assert from "node:assert/strict";
import { test } from "node:test";
import { missionDisplayStatus, missionProgress, missionStartBlocker, missionStatus, orderedMissions, missionListGroups, type MissionQueue, type MissionWork } from "../shared/mission-state";
import type { MissionRun } from "../shared/contract";

const objective = { objective: "Review a reference", acceptance: [{ id: "A1", text: "Reference reviewed" }] };
const work: MissionWork = {
  id: "work", title: "Review", status: "active", revision: 3,
  mission: { confirmed: [objective] },
};
const run: MissionRun = { id: "run", workId: work.id, status: "running", revision: 3, unchangedTurns: 0 };

test("Mission list prioritizes running and unfinished work, newest first within each group", () => {
  const items = [
    { ...work, id: "closed", status: "completed", created_at: "2026-12-05T12:00:00Z" },
    { ...work, id: "older", created_at: "2026-12-05T09:00:00Z" },
    { ...work, id: "newer", status: "draft", created_at: "2026-12-05T11:00:00Z" },
    { ...work, created_at: "2026-12-05T08:00:00Z" },
  ];
  assert.deepEqual(orderedMissions(items, run).map(entry => entry.work.id), ["work", "newer", "older", "closed"]);
  assert.equal(items[0].id, "closed");
});

test("Mission readiness distinguishes proposals, terminal items and matching execution", () => {
  assert.equal(missionStatus(work), "Ready");
  assert.equal(missionStartBlocker(work), undefined);
  assert.equal(missionStatus({ ...work, status: "draft" }), "Draft");
  assert.equal(missionStatus({ ...work, mission: { ...work.mission, proposal: objective } }), "Needs discussion");
  assert.equal(missionStatus(work, { ...run, workId: "other" }), "Ready");
  assert.equal(missionStatus(work, run), "Running");
  assert.equal(missionStatus(work, { ...run, status: "paused" }), "Paused");
  assert.equal(missionStatus(work, { ...run, status: "paused", pendingPermissionIds: ["request"] }), "Waiting for permission");
  assert.equal(missionStatus(work, { ...run, status: "paused", permissionDenied: true }), "Permission denied");
  assert.equal(missionStatus(work, { ...run, status: "paused", reason: "Agent turn failed: fixture" }), "Runtime failure");
  assert.equal(missionStatus(work, { ...run, status: "cancelled" }), "Cancelled");
  assert.equal(missionStatus(work, { ...run, status: "cancelled", cleanupPending: true }), "Cancellation pending");
  for (const status of ["completed", "archived"]) {
    const terminal = { ...work, status };
    assert.ok(missionStartBlocker(terminal));
    assert.notEqual(missionStatus(terminal, run), "Running");
  }
});

test("Blocked remaining tasks prevent start, but independent pending tasks remain actionable", () => {
  const blocked = { ...work, checklist: [{ id: "T1", title: "Blocked task", status: "blocked" }] };
  assert.equal(missionStatus(blocked), "Blocked");
  assert.ok(missionStartBlocker(blocked));
  const actionable = { ...blocked, checklist: [...blocked.checklist, { id: "T2", title: "Independent task", status: "pending" }] };
  assert.equal(missionStatus(actionable), "Ready");
  assert.equal(missionStartBlocker(actionable), undefined);
});

test("Mission display status uses matching execution and queue, with terminal and running precedence", () => {
  const queue: MissionQueue = { entries: [{ id: "entry", workId: work.id, title: work.title, cwd: "/fixture", agentId: "agent", fingerprint: "review", status: "queued" }] };
  const other = { ...run, workId: "other" };
  assert.equal(missionDisplayStatus(work, [other]), "Ready");
  assert.equal(missionDisplayStatus(work, [other], queue), "Queued");
  assert.equal(missionDisplayStatus(work, [other, run], queue), "Running");
  assert.equal(missionDisplayStatus(work, [{ ...run, status: "cancelled", cleanupPending: true }], queue), "Cancellation pending");
  assert.equal(missionDisplayStatus(work, [other, { ...run, status: "paused" }]), "Paused");
  assert.equal(missionDisplayStatus({ ...work, status: "completed" }, [other], queue), "Completed");
  assert.equal(missionDisplayStatus({ ...work, status: "archived" }, [other], queue), "Archived");
  queue.entries[0].status = "needs-review";
  assert.equal(missionDisplayStatus(work, [other], queue), "Needs review");
  queue.entries[0].status = "dispatching";
  assert.equal(missionDisplayStatus(work, [other], queue), "Dispatching");
});

test("Mission progress counts current confirmed evidence and settled tasks only", () => {
  const revised = {
    ...work,
    mission: { confirmed: [objective, { ...objective, acceptance: [{ id: "A2", text: "Current" }] }], evidence: { A1: "Historical", A2: "Verified" } },
    checklist: [
      { id: "T1", title: "Done", status: "completed" },
      { id: "T2", title: "Skipped", status: "skipped" },
      { id: "T3", title: "Blocked", status: "blocked" },
    ],
  };
  assert.deepEqual(missionProgress(revised), { verified: 1, criteria: 1, settled: 2, tasks: 3 });
  assert.deepEqual(missionProgress({ ...work, mission: undefined }), { verified: 0, criteria: 0, settled: 0, tasks: 0 });
});

test("Mission groups keep recent history bounded and Queue in authorized order", () => {
  const history = Array.from({ length: 1000 }, (_, index) => ({
    ...work, id: `history-${index}`, status: index % 10 === 0 ? "archived" : "completed",
    created_at: new Date(2_000_000_000_000 - index * 1000).toISOString(),
    completed_at: new Date(2_000_000_000_000 + index * 1000).toISOString(),
  }));
  const queuedWorks = ["first", "second", "third"].map(id => ({ ...work, id }));
  const queue: MissionQueue = { entries: ["third", "first", "second"].map(id => ({
    id: `entry-${id}`, workId: id, title: id, cwd: "/fixture", agentId: "agent", fingerprint: "review", status: "queued",
  })) };
  const groups = missionListGroups([...history, ...queuedWorks, work, { ...work, id: "draft", status: "draft" }], [run], queue);
  assert.deepEqual(groups.execution.map(entry => entry.work.id), [work.id]);
  assert.deepEqual(groups.queued.map(entry => entry.work.id), ["third", "first", "second"]);
  assert.deepEqual(groups.other.map(entry => entry.work.id), ["draft"]);
  assert.equal(groups.recent.length, 5);
  assert.equal(groups.recent[0].work.id, "history-999");
  assert.equal(groups.history.length, 1000);
  assert.equal(groups.history.filter(entry => entry.status === "Archived").length, 100);
});
