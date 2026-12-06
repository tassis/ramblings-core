import type { z } from "zod";
import type { MissionRun, workSchema } from "./contract";

export type MissionWork = z.infer<typeof workSchema>;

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

export function orderedMissions(works: MissionWork[], run?: MissionRun | MissionRun[]) {
  const priority = (status: string) => ["Running", "Cancellation pending"].includes(status) ? 0 :
    ["Completed", "Archived", "Cancelled"].includes(status) ? 2 : 1;
  return works.map(work => ({ work, status: missionStatus(work, Array.isArray(run) ? run.find(candidate => candidate.workId === work.id) : run) }))
    .sort((a, b) => priority(a.status) - priority(b.status) ||
      (Date.parse(b.work.created_at ?? "") || 0) - (Date.parse(a.work.created_at ?? "") || 0));
}
