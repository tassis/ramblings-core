import type { z } from "zod";
import type { MissionRun, missionQueueSchema, workSchema } from "./contract";

export type MissionWork = z.infer<typeof workSchema>;
export type MissionQueue = z.infer<typeof missionQueueSchema>;

export function hasBlockedRemainingTasks(work: MissionWork) {
  const tasks = work.checklist ?? [];
  return tasks.some(task => task.status === "blocked") &&
    !tasks.some(task => task.status === "pending" || task.status === "working");
}

export function waitingForManualChecks(work: MissionWork) {
  return Object.values(work.mission?.manual_checks ?? {}).some(check => check.status === "pending");
}

export function missionStartBlocker(work: MissionWork, reassessment = false) {
  if (work.status !== "active" || !work.mission?.confirmed?.length || work.mission.proposal)
    return "Start requires an active confirmed Mission without a pending proposal";
  if (waitingForManualChecks(work))
    return "Waiting for user verification";
  if (!reassessment && hasBlockedRemainingTasks(work))
    return "Remaining checklist tasks are blocked";
  return undefined;
}

export function missionStatus(work: MissionWork, run?: MissionRun) {
  if (run?.workId === work.id && run.status === "cancelled" && run.cleanupPending) return "Cancellation pending";
  if (work.status === "completed") return "Completed";
  if (work.status === "archived") return "Archived";
  if (run?.workId === work.id && run.status === "running") return "Running";
  if (work.mission?.proposal) return "Needs discussion";
  if (run?.workId === work.id && run.status === "paused") {
    if (run.pendingPermissionIds?.length) return "Waiting for permission";
    if (run.permissionDenied) return "Permission denied";
    if (run.reason?.startsWith("Agent turn failed:")) return "Runtime failure";
  }
  if (waitingForManualChecks(work)) return "Waiting for user verification";
  if (Object.values(work.mission?.manual_checks ?? {}).some(check => check.status === "failed")) return "User verification failed";
  if (hasBlockedRemainingTasks(work)) return "Blocked";
  if (run?.workId === work.id && run.status === "paused") return "Paused";
  if (run?.workId === work.id && run.status === "cancelled") return "Cancelled";
  if (!missionStartBlocker(work)) return "Ready";
  return "Draft";
}

// Queue labels are presentation only; the existing Work Item and Run
// precedence remains authoritative for running and terminal Missions.
export function missionDisplayStatus(work: MissionWork, runs: MissionRun[], queue?: MissionQueue) {
  const status = missionStatus(work, runs.find(run => run.workId === work.id));
  const queued = queue?.entries.find(entry => entry.workId === work.id);
  if (!queued || ["Running", "Cancellation pending", "Completed", "Archived"].includes(status)) return status;
  return queued.status === "needs-review" ? "Needs review" : queued.status === "dispatching" ? "Dispatching" : "Queued";
}

export function missionProgress(work: MissionWork) {
  const criteria = work.mission?.confirmed?.at(-1)?.acceptance ?? [];
  const tasks = work.checklist ?? [];
  return {
    verified: criteria.filter(criterion => !!work.mission?.evidence?.[criterion.id]).length,
    criteria: criteria.length,
    settled: tasks.filter(task => ["completed", "skipped"].includes(task.status)).length,
    tasks: tasks.length,
  };
}

export function orderedMissions(works: MissionWork[], run?: MissionRun | MissionRun[]) {
  const priority = (status: string) => ["Running", "Cancellation pending"].includes(status) ? 0 :
    ["Completed", "Archived", "Cancelled"].includes(status) ? 2 : 1;
  return works.map(work => ({ work, status: missionStatus(work, Array.isArray(run) ? run.find(candidate => candidate.workId === work.id) : run) }))
    .sort((a, b) => priority(a.status) - priority(b.status) ||
      (Date.parse(b.work.created_at ?? "") || 0) - (Date.parse(a.work.created_at ?? "") || 0));
}

export function missionListGroups(works: MissionWork[], runs: MissionRun[], queue?: MissionQueue) {
  const entries = orderedMissions(works, runs).map(entry => ({ ...entry, status: missionDisplayStatus(entry.work, runs, queue) }));
  const execution = entries.filter(entry => ["Running", "Cancellation pending", "Paused", "Waiting for permission", "Permission denied", "Runtime failure", "Blocked", "Waiting for user verification", "User verification failed"].includes(entry.status));
  const queued = (queue?.entries ?? []).flatMap(item => {
    const entry = entries.find(candidate => candidate.work.id === item.workId);
    return entry && ["Queued", "Dispatching", "Needs review"].includes(entry.status) ? [entry] : [];
  });
  const history = entries.filter(entry => ["Completed", "Archived"].includes(entry.status))
    .sort((a, b) => (Date.parse(b.work.completed_at ?? b.work.updated_at ?? b.work.created_at ?? "") || 0) -
      (Date.parse(a.work.completed_at ?? a.work.updated_at ?? a.work.created_at ?? "") || 0));
  const grouped = new Set([...execution, ...queued, ...history].map(entry => entry.work.id));
  return { execution, queued, other: entries.filter(entry => !grouped.has(entry.work.id)),
    recent: history.filter(entry => entry.status === "Completed").slice(0, 5), history };
}
