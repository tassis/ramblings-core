import { createHash, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { core, missionQueueDirectory, writeMissionQueueFile } from "./core";
import { missionQueueSchema, queueEntrySchema, teamSchema, workSchema, type RoleNode } from "../shared/contract";
import { missionStartBlocker } from "../shared/mission-state";

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export type MissionQueue = z.infer<typeof missionQueueSchema>;
export type QueueEntry = z.infer<typeof queueEntrySchema>;

export function reviewMission(cwd: string, workId: string, team: RoleNode[], scope?: unknown) {
  const { work, plan } = z.object({
    work: workSchema,
    plan: z.string().optional(),
  }).parse(core(["work", "export", workId], cwd));
  const confirmed = work.mission?.confirmed ?? [];
  return {
    work, plan, team, cwd,
    fingerprint: digest({ workId: work.id, cwd, confirmed, proposal: work.mission?.proposal, plan, worktree: work.worktree, scope, team: teamSchema.parse(team) }),
    blocker: missionStartBlocker(work),
  };
}

export function authorizeEntry(cwd: string, agentId: string, workId: string, fingerprint: string, team: RoleNode[], scope?: unknown): QueueEntry {
  const review = reviewMission(cwd, workId, team, scope);
  if (review.blocker || review.fingerprint !== fingerprint)
    throw new Error(review.blocker ?? "Mission, Plan or team changed; review again");
  return {
    id: randomUUID(), workId, title: review.work.title, cwd, agentId,
    fingerprint, status: "queued",
  };
}

export function readMissionQueue(projectId: string): MissionQueue {
  const file = queueFile(projectId);
  try {
    return missionQueueSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { entries: [] };
    throw error;
  }
}

export function saveMissionQueue(projectId: string, queue: MissionQueue) {
  writeMissionQueueFile(queueFile(projectId), missionQueueSchema.parse(queue));
}

export function queuedProjects() {
  try {
    return readdirSync(missionQueueDirectory())
      .filter(name => /^[a-f0-9]{64}\.json$/.test(name))
      .map(name => name.slice(0, -5));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

function queueFile(projectId: string) {
  if (!/^[a-f0-9]{64}$/.test(projectId)) throw new Error("Invalid project identity");
  return join(missionQueueDirectory(), `${projectId}.json`);
}
