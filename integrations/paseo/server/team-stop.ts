import type { PaseoApi, PaseoAgent, PaseoAgentHandle } from "./paseo-types";
import { missionRunKey, missionRunSchema, roleKey } from "../shared/contract";
import { projectIdentity } from "./core";
import { existsSync } from "node:fs";

const locks = new Map<string, Promise<unknown>>();
const stopping = new Set<string>();

export function teamKey(agent: Pick<PaseoAgent, "id">) {
  return `team:${agent.id}`;
}

export function teamStopping(key: string) {
  return stopping.has(key);
}

export function beginTeamStop(key: string) {
  stopping.add(key);
}

export function endTeamStop(key: string) {
  stopping.delete(key);
}

export function teamSerial<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const next = (locks.get(key) ?? Promise.resolve()).catch(() => {}).then(operation);
  locks.set(key, next);
  void next.finally(() => {
    if (locks.get(key) === next) locks.delete(key);
  }).catch(() => {});
  return next;
}

export function projectExecutionSerial<T>(cwd: string, operation: () => Promise<T>): Promise<T> {
  return teamSerial(`project:${projectIdentity(cwd).id}`, operation);
}

export async function projectExecutions(cwd: string, paseo: PaseoApi, includeUnstarted = false) {
  const projectId = projectIdentity(cwd).id;
  const projects = new Map([[cwd, projectId]]);
  const executions: PaseoAgent[] = [];
  let cursor: string | undefined;
  do {
    const page = await paseo.agents.list({ filter: { includeBackground: true, includeArchived: true }, page: { limit: 100, cursor } });
    for (const { agent } of page.entries) {
      if (agent.metadata?.[roleKey] !== "orchestrator" ||
          (!includeUnstarted && !missionRunSchema.safeParse(agent.metadata?.[missionRunKey]).success)) continue;
      if (!projects.has(agent.cwd)) {
        if (!existsSync(agent.cwd)) continue;
        projects.set(agent.cwd, projectIdentity(agent.cwd).id);
      }
      if (projects.get(agent.cwd) === projectId) executions.push(agent);
    }
    cursor = page.pageInfo.nextCursor ?? undefined;
  } while (cursor);
  return executions;
}

export async function assertStoppedTeam(root: PaseoAgent, paseo: PaseoApi, seen = new Set<string>()) {
  if (seen.has(root.id)) return;
  seen.add(root.id);
  const handle = paseo.agents.ref(root.id);
  const current = (await handle.refresh())?.agent ?? (root.archivedAt ? root : undefined);
  if (!current) throw new Error(`Related agent ${root.id} is unavailable; refresh and retry`);
  if (!current.archivedAt) {
    const run = missionRunSchema.safeParse(current.metadata?.[missionRunKey]).data;
    const name = current.title || current.id;
    if (run?.status === "running" || run?.cleanupPending)
      throw new Error(`Stop the Mission and resolve continuation cleanup for ${name}`);
    if (current.pendingPermissions.length) throw new Error(`Stop the Mission and resolve pending permissions for ${name}`);
    if (current.backgroundWork?.count) throw new Error(`Stop the Mission and resolve background work for ${name}`);
    if (!["idle", "closed", "error"].includes(current.status) || current.activeTurn)
      throw new Error(`Stop the Mission and wait for ${name} (${current.status})`);
    const queue = await handle.queue.list();
    if (queue.held || queue.items.length) throw new Error(`Resolve queued work for ${name}`);
  }
  let cursor: string | undefined;
  do {
    const page = await paseo.agents.list({ filter: { labels: { "paseo.parent-agent-id": root.id }, includeBackground: true, includeArchived: true }, page: { limit: 100, cursor } });
    for (const { agent: child } of page.entries) {
      if (child.labels?.["paseo.parent-agent-id"] !== root.id || ["conductor", "orchestrator"].includes(String(child.metadata?.[roleKey]))) continue;
      await assertStoppedTeam(child, paseo, seen);
    }
    cursor = page.pageInfo.nextCursor ?? undefined;
  } while (cursor);
}

function retryable(error: unknown) {
  return `Retryable native team stop failure: ${String(error)}`;
}

async function listBackgroundForStop(handle: PaseoAgentHandle, agent: PaseoAgent) {
  try {
    return await handle.backgroundWork.list();
  } catch (error) {
    // Paseo has no provider inventory for a closed runtime. Daemon-owned
    // background work remains visible through its summary and inventory.
    if (agent.status === "closed" && !agent.activeTurn &&
        !agent.pendingPermissions.length && !agent.backgroundWork?.count &&
        String(error).includes("Background work inventory is unavailable"))
      return [];
    throw error;
  }
}

/**
 * Stop only the requested native team. Sessions are reloaded, not archived;
 * unrelated agents and sessions are never touched.
 */
export async function stopNativeTeam(root: PaseoAgent, paseo: PaseoApi) {
  const failures: string[] = [];
  const ids = new Set([root.id]);
  const parents = [root.id];
  const discover = async () => {
    for (let index = 0; index < parents.length; index++) {
      let cursor: string | undefined;
      do {
        const page = await paseo.agents.list({
          filter: { labels: { "paseo.parent-agent-id": parents[index] }, includeBackground: true },
          page: { limit: 100, cursor },
        });
        for (const entry of page.entries) {
          const child = entry.agent;
          if (child.id === root.id || child.archivedAt || ids.has(child.id)) continue;
          const role = child.metadata?.[roleKey];
          if (role === "conductor" || role === "orchestrator") continue;
          if (child.labels?.["paseo.parent-agent-id"] !== parents[index]) continue;
          ids.add(child.id);
          parents.push(child.id);
        }
        cursor = page.pageInfo.nextCursor ?? undefined;
      } while (cursor);
    }
  };
  try {
    await discover();
  } catch (error) {
    failures.push(`descendant discovery: ${String(error)}`);
  }
  const processed = new Set<string>();
  for (;;) {
    for (const id of ids) {
      if (processed.has(id)) continue;
      processed.add(id);
      const handle = paseo.agents.ref(id);
      let current;
      try {
        current = (await handle.refresh())?.agent;
        if (!current) throw new Error("agent is unavailable");
        if (current.archivedAt) continue;
      } catch (error) {
        failures.push(`${id}: refresh: ${String(error)}`);
        continue;
      }
      const agentFailures: string[] = [];
      const attempt = async (label: string, operation: () => Promise<void>) => {
        try { await operation(); } catch (error) { agentFailures.push(`${id}: ${label}: ${String(error)}`); }
      };
      for (const permission of [...current.pendingPermissions]) {
        await attempt(`deny permission ${permission.id}`, () => handle.respondToPermission({
          requestId: permission.id,
          response: { behavior: "deny", interrupt: true, message: "Native team cancellation requested" },
        }));
      }
      let items: Awaited<ReturnType<typeof handle.backgroundWork.list>> = [];
      await attempt("list background work", async () => { items = await listBackgroundForStop(handle, current); });
      for (const item of [...items]) {
        await attempt(`stop background work ${item.id}`, async () => {
          if (item.canStop === false) throw new Error("background work is not stoppable");
          await handle.backgroundWork.stop(item);
        });
      }
      let queue: Awaited<ReturnType<typeof handle.queue.list>> | undefined;
      await attempt("list queue", async () => { queue = await handle.queue.list(); });
      for (const item of [...(queue?.items ?? [])]) {
        await attempt(`withdraw queue item ${item.id}`, async () => {
          try { await handle.queue.withdraw(item.id); }
          catch (error) {
            const remaining = await handle.queue.list();
            if (remaining.items.some(candidate => candidate.id === item.id)) throw error;
          }
        });
      }
      if (current.status === "running" || current.activeTurn)
        await attempt("reload foreground", () => handle.reload().then(() => undefined));
      const verifyStopped = async () => {
        const verified = (await handle.refresh())?.agent;
        if (!verified) throw new Error("agent disappeared during native team stop");
        if (verified.archivedAt) return;
        const remainingBackground = await listBackgroundForStop(handle, verified);
        const remainingQueue = await handle.queue.list();
        if (!["idle", "closed", "error"].includes(verified.status) || verified.activeTurn ||
            verified.pendingPermissions.length || remainingBackground.length || remainingQueue.items.length || remainingQueue.held)
          throw new Error("native work remains after stop");
      };
      try {
        await verifyStopped();
      } catch (error) {
        // A transient inventory or refresh error should not permanently
        // retain cancellation when a fresh snapshot proves all work stopped.
        try {
          await verifyStopped();
        } catch (retryError) {
          failures.push(...agentFailures, `${id}: verify stopped: ${String(retryError)}`);
        }
      }
    }
    const before = ids.size;
    try {
      await discover();
    } catch (error) {
      failures.push(`descendant discovery: ${String(error)}`);
    }
    if (ids.size === before) break;
    // Newly discovered descendants are processed on the next pass.
  }
  if (failures.length) throw new Error(retryable(failures.join("; ")));
}
