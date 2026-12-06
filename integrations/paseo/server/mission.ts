import { randomUUID } from "node:crypto";
import { defineAgentTool, type PluginServerContext, type PluginTurnOutcome } from "@getpaseo/plugin/server";
import { z } from "zod";
import type { PaseoAgent, PaseoAgentHandle, PaseoApi } from "./paseo-types";
import { missionConfirmRpc, missionControlRpc, missionHandoffRpc, deployPresetRpc, activatePresetRpc, deployedRolesKey, retiredExecutionKey, executionAgentKey, missionRunKey, missionRunSchema, roleKey, roleConfigKey, projectTeamKey, nodeSchema, workBindRpc, workLifecycleRpc, workKey, workSchema, type MissionRun } from "../shared/contract";
import { core, showWork, roleNode, readProjectTeam, readTeam, missionPreference, projectIdentity } from "./core";
import { missionPreferenceRpc } from "../shared/contract";
import { draftEditRpc } from "../shared/contract";
import { draftWork } from "./drafting";
import { checkPrimaryPolicy, checkWorkerPolicy } from "./permissions";
import { hasBlockedRemainingTasks, missionStartBlocker, waitingForManualChecks } from "../shared/mission-state";
import { beginTeamStop, endTeamStop, stopNativeTeam, teamKey, teamSerial, teamStopping } from "./team-stop";

function validateModel(agent: PaseoAgent) {
  const saved = agent.metadata?.[roleConfigKey];
  const selected = agent.metadata?.[projectTeamKey];
  const team = selected ? readProjectTeam(agent.cwd) : undefined;
  if (team && (team.id !== selected || !team.overridden))
    throw new Error("Selected project team is unavailable");
  const config = saved === undefined ? roleNode("orchestrator", team?.nodes) : nodeSchema.parse(saved);
  if (config.role !== "orchestrator" || agent.provider !== config.provider || agent.model !== config.model)
    throw new Error("Agent provider/model differs from its configured role");
  if (config.modeId && agent.currentModeId !== config.modeId)
    throw new Error("Agent permission mode differs from its configured role");
  return config;
}

const continuation = (id: string) =>
  `Continue the explicitly started Ramblings Mission ${id}. Read the current Work Item and confirmed objective, constraints, decisions, and relevant documents. Reconcile changes before acting. A material change requires a proposal and explicit user confirmation; do not confirm it yourself. If a proposal is pending, pause and let the user review it. Choose the next useful task, implement or coordinate using native collaboration, and independently verify results. Update the checklist and acceptance evidence. Progress reports do not end the Mission. Complete through the Core CLI only when all acceptance criteria are verified. If user input or a concrete blocker is necessary, record it and use ramblings_pause_mission. Do not wait for routine approval.`;

function executionPrompt(id: string, reassessment?: string) {
  return continuation(id) + (reassessment ? `\nThe user requested reassessment of blocked work and reported: ${reassessment}\nIndependently check the relevant prerequisites before changing any blocked task. Keep unresolved blockers; do not infer permission approval or proposal confirmation.` : "");
}

function runOf(agent: Pick<PaseoAgent, "metadata">) {
  return missionRunSchema.safeParse(agent.metadata?.[missionRunKey]).data;
}

async function save(agent: PaseoAgentHandle, run: MissionRun) {
  await agent.setMetadata({ [missionRunKey]: run });
  return run;
}

export function registerMissionExecution(server: PluginServerContext) {
  // Serialize control and turn events locally; durable execution state belongs
  // to the owning native agent's metadata.
  const locks = new Map<string, Promise<unknown>>();
  const runtimeId = randomUUID();
  let stopped = false;
  server.handle(missionPreferenceRpc, async ({ cwd, enabled }, { paseo }) => {
    const value = missionPreference(cwd, enabled);
    if (enabled !== false) return value;
    const projectId = projectIdentity(cwd).id;
    let cursor: string | undefined;
    do {
      const page = await paseo.agents.list({ page: { limit: 100, cursor } });
      for (const { agent } of page.entries) {
        if (agent.archivedAt || agent.metadata?.[roleKey] !== "orchestrator" ||
            runOf(agent)?.status !== "running" || projectIdentity(agent.cwd).id !== projectId) continue;
        await serial(agent.id, async () => {
          const handle = paseo.agents.ref(agent.id);
          const current = (await handle.refresh())?.agent;
          const run = current && runOf(current);
          if (current && run?.status === "running")
            await settle(handle, current, run, "paused", "Auto execution is off; review and resume explicitly", paseo);
        });
      }
      cursor = page.pageInfo.nextCursor ?? undefined;
    } while (cursor);
    return value;
  });
  function serial<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const next = (locks.get(id) ?? Promise.resolve()).catch(() => {}).then(operation);
    locks.set(id, next);
    void next.finally(() => {
      if (locks.get(id) === next) locks.delete(id);
    }).catch(() => {});
    return next;
  }

  async function projectStart<T>(agentId: string, paseo: PaseoApi, operation: () => Promise<T>) {
    const agent = (await paseo.agents.ref(agentId).refresh())?.agent;
    if (!agent) throw new Error("Agent is unavailable");
    const projectId = projectIdentity(agent.cwd).id;
    return serial(`project:${projectId}`, operation);
  }

  async function assertProjectAvailable(agent: PaseoAgent, executionId: string | undefined, paseo: PaseoApi) {
    const projectId = projectIdentity(agent.cwd).id;
    let cursor: string | undefined;
    do {
      const page = await paseo.agents.list({ page: { limit: 100, cursor } });
      for (const { agent: other } of page.entries) {
        if (other.id === executionId || other.archivedAt || other.metadata?.[roleKey] !== "orchestrator") continue;
        const run = runOf(other);
        if (!run || !(run.status === "running" || run.cleanupPending || other.status === "running")) continue;
        if (projectIdentity(other.cwd).id === projectId)
          throw new Error("Another Mission is executing in this project; wait until it stops");
      }
      cursor = page.pageInfo.nextCursor ?? undefined;
    } while (cursor);
  }

  async function dispatch(agent: PaseoAgentHandle, run: MissionRun, reassessment?: string) {
    return teamSerial(teamKey({ id: agent.id }), async () => {
      run = { ...run, continuationMessageId: randomUUID(), activeTurnId: undefined };
      await save(agent, run);
      try {
        if (stopped || teamStopping(teamKey({ id: agent.id }))) throw new Error("Mission execution is stopping");
        await agent.send(executionPrompt(run.workId, reassessment), { activeTurnBehavior: "queue", messageId: run.continuationMessageId });
      } catch (error) {
        return stopContinuation(agent, run, "paused", `Continuation failed: ${String(error)}`);
      }
      return run;
    });
  }

  async function stopContinuation(handle: PaseoAgentHandle, run: MissionRun, status: "paused" | "cancelled" | "completed", reason?: string) {
    const result = await save(handle, { ...run, status, reason, cleanupPending: !!run.continuationMessageId });
    try {
      if (!run.continuationMessageId) return result;
      const queue = await handle.queue.list();
      if (queue.items.some(item => item.id === run.continuationMessageId)) {
        try {
          await handle.queue.withdraw(run.continuationMessageId);
        } catch (error) {
          const remaining = await handle.queue.list();
          if (remaining.items.some(item => item.id === run.continuationMessageId)) throw error;
        }
      }
      return await save(handle, { ...result, cleanupPending: false });
    } catch (error) {
      console.error("Mission queue cleanup failed", error);
      return result;
    }
  }

  async function settle(handle: PaseoAgentHandle, agent: PaseoAgent, run: MissionRun, status: "paused" | "cancelled", reason: string, paseo: PaseoApi) {
    if (status === "paused") {
      try {
        const work = showWork(agent.cwd, run.workId);
        if (work.status === "completed")
          return stopContinuation(handle, { ...run, revision: work.revision }, "completed");
      } catch (error) {
        console.error("Mission completion reconciliation failed", error);
      }
      return stopContinuation(handle, run, status, reason);
    }
    const key = teamKey(agent);
    beginTeamStop(key);
    const pending = { ...run, status: "cancelled" as const, reason, cleanupPending: true };
    try {
      await save(handle, pending);
      await stopNativeTeam(agent, paseo);
      const result = await save(handle, { ...pending, activeTurnId: undefined, pendingPermissionIds: undefined, cleanupPending: false });
      endTeamStop(key);
      return result;
    } catch (error) {
      return save(handle, { ...pending, reason: String(error) });
    }
  }

  async function recover(handle: PaseoAgentHandle, agent: PaseoAgent, run: MissionRun) {
    let work;
    try {
      work = showWork(agent.cwd, run.workId);
    } catch (error) {
      return stopContinuation(handle, run, "paused", `Execution interrupted; Core unavailable: ${String(error)}`);
    }
    if (work.status === "completed")
      return stopContinuation(handle, { ...run, revision: work.revision }, "completed");
    return stopContinuation(handle, run, "paused", "Execution interrupted; inspect native session and resume explicitly");
  }

  server.handle(missionControlRpc, async ({ agentId, action, workId, revision, runId, reassessment }, { paseo }) => {
    const starting = action === "start" || action === "reassess";
    const control = () => serial(agentId, async () => {
      const handle = paseo.agents.ref(agentId);
      const agent = (await handle.refresh())?.agent;
      if (!agent || agent.archivedAt) throw new Error("Agent is unavailable");
      const previous = runOf(agent);
      if (runId !== undefined && previous?.id !== runId)
        throw new Error("Mission execution changed; refresh the panel");
      if (action === "cleanup") {
        if (!previous || previous.status === "running" || !previous.cleanupPending)
          throw new Error("No pending continuation cleanup");
        return previous.status === "cancelled"
          ? teamSerial(teamKey(agent), () => settle(handle, agent, previous, "cancelled", previous.reason ?? "Execution stopped", paseo))
          : stopContinuation(handle, previous, previous.status, previous.reason);
      }
      if (action === "recover") {
        if (!previous || previous.status !== "running") throw new Error("No running Mission to recover");
        if (agent.status !== "closed" && agent.status !== "error" && agent.status !== "idle")
          throw new Error("Wait until the native agent stops; use pause instead");
        return recover(handle, agent, previous);
      }
      if (!starting) {
        if (!previous || previous.status === "completed" || (previous.status === "cancelled" && (action !== "cancel" || !previous.cleanupPending)))
          throw new Error("No unfinished Mission run");
        return action === "cancel"
          ? teamSerial(teamKey(agent), () => settle(handle, agent, previous, "cancelled", "User requested cancel", paseo))
          : settle(handle, agent, previous, "paused", "User requested pause", paseo);
      }
      if (agent.metadata?.[roleKey] !== "orchestrator") throw new Error("Select an Orchestrator agent");
      if (agent.metadata?.[retiredExecutionKey]) throw new Error("This execution was replaced; use the current Orchestrator");
      if (previous?.status === "running") throw new Error("Mission already running");
      if (previous?.cleanupPending) throw new Error("Retry pending continuation cleanup first");
      await checkPrimaryPolicy(validateModel(agent), agent.cwd, paseo);
      if (agent.status !== "idle" || agent.pendingPermissions.length) throw new Error("Wait until the agent is idle");
      if (!workId || agent.metadata?.[workKey] !== workId) throw new Error("Bind the Mission Work Item first");
      const work = showWork(agent.cwd, workId);
      if (action === "reassess" && revision === undefined)
        throw new Error("Review the current Work Item revision before reassessment");
      if (revision !== undefined && work.revision !== revision)
        throw new Error("Review the current confirmed Mission before starting execution");
      if (action === "reassess" && (!reassessment || !work.checklist?.some(task => task.status === "blocked")))
        throw new Error("Reassessment requires blocked tasks and an explicit description of changed prerequisites");
      const blocker = missionStartBlocker(work, action === "reassess");
      if (blocker) throw new Error(blocker);
      const queue = await handle.queue.list();
      if (queue.held || queue.items.length) throw new Error("Resolve queued messages first");
      await assertProjectAvailable(agent, agentId, paseo);
      return dispatch(handle, { id: randomUUID(), runtimeId, workId, status: "running", revision: work.revision, confirmedRevisions: work.mission!.confirmed!.length, unchangedTurns: 0 }, action === "reassess" ? reassessment : undefined);
    });
    return starting ? projectStart(agentId, paseo, control) : control();
  });

  server.handle(activatePresetRpc, async ({ agentId, project }, { paseo }) =>
    serial(agentId, async () => {
      const parent = paseo.agents.ref(agentId);
      const agent = (await parent.refresh())?.agent;
      if (!agent || agent.archivedAt || agent.metadata?.[roleKey] !== "conductor" || agent.status !== "idle" || agent.pendingPermissions.length)
        throw new Error("Select a preset when the Conductor is idle");
      const queue = await parent.queue.list();
      if (queue.held || queue.items.length) throw new Error("Resolve queued messages first");
      const team = project ? readProjectTeam(agent.cwd) : undefined;
      const scope = team?.overridden ? team.id : null;
      if ((agent.metadata?.[projectTeamKey] ?? null) !== scope)
        await parent.setMetadata({ [projectTeamKey]: scope });
      await parent.reload();
      return true;
    }),
  );
  server.handle(deployPresetRpc, async ({ agentId, nodes, project, replace, expectedAgentId }, { paseo }) =>
    serial(agentId, async () => {
      const parent = paseo.agents.ref(agentId);
      const agent = (await parent.refresh())?.agent;
      if (!agent || agent.archivedAt || agent.metadata?.[roleKey] !== "conductor" || agent.status !== "idle" || agent.pendingPermissions.length)
        throw new Error("Deploy from an idle Conductor");
      const queue = await parent.queue.list();
      if (queue.held || queue.items.length) throw new Error("Resolve queued messages first");
      const selected = project ? readProjectTeam(agent.cwd) : undefined;
      const team = selected?.overridden ? selected : undefined;
      const configured = team?.nodes ?? readTeam();
      if (JSON.stringify(configured) !== JSON.stringify(nodes)) throw new Error("Preset changed; refresh and save first");
      const lead = roleNode("orchestrator", configured);
      const collaborators = configured.filter(node => node.role !== "conductor" && node.role !== "orchestrator").map(node => roleNode(node.role, configured));
      for (const node of [lead, ...collaborators]) {
        await checkWorkerPolicy(node, agent.cwd, paseo);
      }
      const scope = team?.id ?? null;
      const linked = agent.metadata?.[executionAgentKey];
      if (replace && (typeof linked !== "string" || linked !== expectedAgentId))
        throw new Error("Linked execution changed; refresh the panel");
      let existing = typeof linked === "string" ? (await paseo.agents.ref(linked).refresh())?.agent : undefined;
      if (existing?.archivedAt) existing = undefined;
      if (existing?.workspaceId) {
        const currentWorkspace = await paseo.workspaces.ref(existing.workspaceId).refresh();
        if (currentWorkspace?.archivingAt) throw new Error("Wait for the implementation workspace to finish archiving");
        if (!currentWorkspace) existing = undefined;
      }
      const replaced = replace && existing && !existing.metadata?.[retiredExecutionKey] ? existing : undefined;
      const checkReplacement = async (old: PaseoAgent, retire: boolean) => {
        await serial(old.id, async () => {
          const handle = paseo.agents.ref(old.id);
          const current = (await handle.refresh())?.agent;
          if (!current || current.archivedAt) return;
          const oldRun = runOf(current);
          if (oldRun?.status === "running" || oldRun?.cleanupPending)
            throw new Error("Pause the Mission and resolve continuation cleanup before replacing execution");
          const checkIdle = async (id: string, seen = new Set<string>()) => {
            if (seen.has(id)) return;
            seen.add(id);
            const child = paseo.agents.ref(id);
            const snapshot = (await child.refresh())?.agent;
            if (!snapshot || snapshot.archivedAt) return;
            if (!["idle", "closed", "error"].includes(snapshot.status) || snapshot.pendingPermissions.length || snapshot.backgroundWork?.count)
              throw new Error(`Wait for ${id} to stop and resolve its permissions/background work`);
            const queue = await child.queue.list();
            if (queue.held || queue.items.length) throw new Error(`Resolve the queue for ${id}`);
            let cursor: string | undefined;
            do {
              const page = await paseo.agents.list({ filter: { labels: { "paseo.parent-agent-id": id }, includeBackground: true }, page: { limit: 100, cursor } });
              for (const entry of page.entries) await checkIdle(entry.agent.id, seen);
              cursor = page.pageInfo.nextCursor ?? undefined;
            } while (cursor);
          };
          await checkIdle(old.id);
          if (retire) await handle.setMetadata({ [retiredExecutionKey]: true });
        });
      };
      if (replaced) await checkReplacement(replaced, false);
      if (replace) {
        existing = undefined;
      }
      if (existing?.metadata?.[retiredExecutionKey]) existing = undefined;
      if (existing && !existing.archivedAt && (runOf(existing) || existing.status !== "idle" ||
        JSON.stringify(existing.metadata?.[roleConfigKey]) !== JSON.stringify(lead) ||
        (lead.modeId && existing.currentModeId !== lead.modeId) ||
        (existing.metadata?.[projectTeamKey] ?? null) !== scope))
        throw new Error("A different implementation session is already linked; finish or archive it before deploying");
      if ((agent.metadata?.[projectTeamKey] ?? null) !== scope) {
        await parent.setMetadata({ [projectTeamKey]: scope });
        await parent.reload();
      }
      const workspace = existing && !existing.archivedAt && existing.workspaceId
        ? paseo.workspaces.ref(existing.workspaceId)
        : await paseo.workspaces.create({
          source: { kind: "directory", path: agent.cwd },
          callerAgentId: agentId,
          title: "Implementation — Team",
          idempotencyKey: `ramblings-deploy:${agentId}:${typeof linked === "string" ? linked : "initial"}`,
        });
      const orchestrator = existing && !existing.archivedAt ? paseo.agents.ref(existing.id) : await workspace.agents.create({
        parent, title: "Orchestrator — Team",
        idempotencyKey: `ramblings-deploy:${agentId}:${typeof linked === "string" ? linked : "initial"}:orchestrator`,
        config: { provider: `${lead.provider}/${lead.model}`, ...(lead.modeId ? { modeId: lead.modeId } : {}) },
        metadata: { [roleKey]: lead.role, [roleConfigKey]: lead, ...(team ? { [projectTeamKey]: team.id } : {}) },
      });
      const staged = (await orchestrator.refresh())?.agent;
      if (!staged || staged.archivedAt || staged.status !== "idle" || staged.pendingPermissions.length ||
          JSON.stringify(staged.metadata?.[roleConfigKey]) !== JSON.stringify(lead))
        throw new Error("The staged Orchestrator is unavailable or uses a different preset");
      const saved = z.record(z.string(), z.string()).safeParse(staged.metadata?.[deployedRolesKey]).data ?? {};
      for (const node of collaborators) {
        const current = saved[node.role] ? (await paseo.agents.ref(saved[node.role]).refresh())?.agent : undefined;
        if (current && !current.archivedAt) {
          if (JSON.stringify(current.metadata?.[roleConfigKey]) !== JSON.stringify(node))
            throw new Error(`Existing ${node.role} uses a different preset; archive it before redeploying`);
          continue;
        }
        const child = await workspace.agents.create({
          parent: orchestrator, title: node.role,
          idempotencyKey: `ramblings-deploy:${orchestrator.id}:${node.role}:${saved[node.role] ?? "initial"}`,
          config: { provider: `${node.provider}/${node.model}`, ...(node.modeId ? { modeId: node.modeId } : {}) },
          metadata: { [roleKey]: node.role, [roleConfigKey]: node, ...(team ? { [projectTeamKey]: team.id } : {}) },
        });
        saved[node.role] = child.id;
        await orchestrator.setMetadata({ [deployedRolesKey]: saved });
      }
      if (replaced) await checkReplacement(replaced, true);
      await parent.setMetadata({ [executionAgentKey]: orchestrator.id });
      return orchestrator.id;
    }),
  );

  server.handle(missionHandoffRpc, async ({ agentId, workId, revision, reassessment }, { paseo }) =>
    projectStart(agentId, paseo, () => serial(agentId, async () => {
      const parent = paseo.agents.ref(agentId);
      const agent = (await parent.refresh())?.agent;
      if (!agent || agent.archivedAt || agent.metadata?.[roleKey] !== "conductor" ||
          agent.metadata?.[workKey] !== workId)
        throw new Error("Bind the Work Item to a Conductor first");
      if (agent.status !== "idle" || agent.pendingPermissions.length)
        throw new Error("Wait until the Conductor is idle");
      const queue = await parent.queue.list();
      if (queue.held || queue.items.length) throw new Error("Resolve queued messages first");
      const work = showWork(agent.cwd, workId);
      if (reassessment && !work.checklist?.some(task => task.status === "blocked"))
        throw new Error("No blocked task to reassess");
      if (work.revision !== revision || missionStartBlocker(work, !!reassessment))
        throw new Error("Review the current confirmed Mission before starting execution");
      const linked = agent.metadata?.[executionAgentKey];
      let existing = typeof linked === "string" ? (await paseo.agents.ref(linked).refresh())?.agent : undefined;
      if (existing?.archivedAt || existing?.metadata?.[retiredExecutionKey]) existing = undefined;
      if (existing?.workspaceId) {
        const workspace = await paseo.workspaces.ref(existing.workspaceId).refresh();
        if (workspace?.archivingAt) throw new Error("Wait for the implementation workspace to finish archiving");
        if (!workspace) existing = undefined;
      }
      if (existing && typeof linked === "string") {
        if (existing && !existing.archivedAt) {
          if (existing.metadata?.[workKey] === workId && runOf(existing)) return linked;
          const run = runOf(existing);
          const previousClosed = run?.status === "paused" &&
            ["archived", "completed"].includes(showWork(existing.cwd, run.workId).status);
          if (run?.status === "running" || (run?.status === "paused" && !previousClosed) || run?.cleanupPending)
            throw new Error("Finish or cancel the linked execution before starting another Mission");
        }
      }
      const projectTeam = agent.metadata?.[projectTeamKey];
      const team = projectTeam ? readProjectTeam(agent.cwd) : undefined;
      if (team && (team.id !== projectTeam || !team.overridden))
        throw new Error("Selected project team is unavailable");
      const node = roleNode("orchestrator", team?.nodes);
      await checkWorkerPolicy(node, agent.cwd, paseo);
      await assertProjectAvailable(agent, existing?.id, paseo);
      const run: MissionRun = {
        id: randomUUID(), runtimeId, workId, status: "running", revision,
        confirmedRevisions: work.mission!.confirmed!.length, unchangedTurns: 0,
        continuationMessageId: randomUUID(),
      };
      if (existing && !existing.archivedAt) {
        const handle = paseo.agents.ref(existing.id);
        return serial(existing.id, async () => {
          const current = (await handle.refresh())?.agent;
          const previous = current && runOf(current);
          if (!current || current.archivedAt || current.metadata?.[retiredExecutionKey] ||
              current.status !== "idle" || current.pendingPermissions.length || current.activeTurn || current.backgroundWork?.count ||
              JSON.stringify(current.metadata?.[roleConfigKey]) !== JSON.stringify(node) ||
              (node.modeId && current.currentModeId !== node.modeId) ||
              (current.metadata?.[projectTeamKey] ?? null) !== (team?.id ?? null))
            throw new Error("The deployed Orchestrator is busy or uses a different preset");
          if (previous?.cleanupPending || previous?.status === "running" ||
              (previous?.status === "paused" && !["archived", "completed"].includes(showWork(current.cwd, previous.workId).status)))
            throw new Error("Finish or cancel the linked execution before starting another Mission");
          const queue = await handle.queue.list();
          if (queue.held || queue.items.length) throw new Error("Resolve queued messages first");
          await handle.setMetadata({ [workKey]: workId });
          await dispatch(handle, run, reassessment);
          return existing.id;
        });
      }
      const executionWorkspace = await paseo.workspaces.create({
        source: { kind: "directory", path: agent.cwd },
        callerAgentId: agentId,
        title: `Implementation — ${work.title}`,
        idempotencyKey: `ramblings-implementation:${agentId}:${workId}${typeof linked === "string" ? `:${linked}` : ""}`,
      });
      const child = await executionWorkspace.agents.create({
        parent, title: `Orchestrator — ${work.title}`,
        idempotencyKey: `ramblings-mission:${agentId}:${workId}${typeof linked === "string" ? `:${linked}` : ""}`,
        config: { provider: `${node.provider}/${node.model}`, ...(node.modeId ? { modeId: node.modeId } : {}) },
        metadata: {
          [roleKey]: node.role, [roleConfigKey]: node, [workKey]: workId,
          [missionRunKey]: run, ...(team ? { [projectTeamKey]: team.id } : {}),
        },
        clientMessageId: run.continuationMessageId,
        prompt: executionPrompt(workId, reassessment),
      });
      await parent.setMetadata({ [executionAgentKey]: child.id });
      return child.id;
    })),
  );

  // Lifecycle operations are serialized with every Mission start in this project.
  server.handle(workLifecycleRpc, async ({ agentId, workId, revision, action }, { paseo }) =>
    projectStart(agentId, paseo, () => serial(agentId, async () => {
      const agent = (await paseo.agents.ref(agentId).refresh())?.agent;
      if (!agent || agent.archivedAt || !["conductor", "orchestrator"].includes(String(agent.metadata?.[roleKey])))
        throw new Error("Select a Ramblings Conductor or Orchestrator");
      const work = showWork(agent.cwd, workId);
      if (work.revision !== revision) throw new Error("Work Item revision changed; refresh and review");
      if (work.status === "archived") throw new Error("Work Item is already archived");
      const projectId = projectIdentity(agent.cwd).id;
      const roots: PaseoAgent[] = [];
      let cursor: string | undefined;
      do {
        const page = await paseo.agents.list({ page: { limit: 100, cursor }, filter: { includeBackground: true, includeArchived: true } });
        for (const { agent: candidate } of page.entries) {
          const run = runOf(candidate);
          const matchesRun = run?.workId === workId && (candidate.archivedAt || run.status === "running" || run.cleanupPending);
          if ((candidate.metadata?.[workKey] !== workId && !matchesRun) ||
              projectIdentity(candidate.cwd).id !== projectId) continue;
          roots.push(candidate);
        }
        cursor = page.pageInfo.nextCursor ?? undefined;
      } while (cursor);
      const locked = async (index: number): Promise<number> => {
        if (index < roots.length)
          return teamSerial(teamKey(roots[index]), () => locked(index + 1));
        const seen = new Set<string>();
        const assertStopped = async (candidate: PaseoAgent) => {
          const id = candidate.id;
          if (seen.has(id)) return;
          seen.add(id);
          const handle = paseo.agents.ref(id);
          const current = (await handle.refresh())?.agent ?? (candidate.archivedAt ? candidate : undefined);
          if (!current) throw new Error("A related agent is unavailable; refresh and retry");
          if (!current.archivedAt) {
            const run = runOf(current);
            if (run?.status === "running" || run?.cleanupPending || !["idle", "closed", "error"].includes(current.status) ||
                current.activeTurn || current.pendingPermissions.length || current.backgroundWork?.count)
              throw new Error("Stop the Mission and resolve permissions/background work before changing its lifecycle");
            const queue = await handle.queue.list();
            if (queue.held || queue.items.length) throw new Error("Resolve queued work before changing its lifecycle");
          }
          let cursor: string | undefined;
          do {
            const page = await paseo.agents.list({ filter: { labels: { "paseo.parent-agent-id": id }, includeBackground: true, includeArchived: true }, page: { limit: 100, cursor } });
            for (const { agent: child } of page.entries) {
              if (child.labels?.["paseo.parent-agent-id"] !== id || ["conductor", "orchestrator"].includes(String(child.metadata?.[roleKey]))) continue;
              await assertStopped(child);
            }
            cursor = page.pageInfo.nextCursor ?? undefined;
          } while (cursor);
        };
        for (const root of roots) await assertStopped(root);
        const flags = ["--revision", String(revision), "--project", agent.cwd];
        const args = action.kind === "manual"
          ? ["acceptance", "submit-manual", ...flags, "--", workId, action.criterionId, action.result, action.observation]
          : ["work", action.kind, ...flags, workId];
        return workSchema.parse(core(args, agent.cwd)).revision;
      };
      roots.sort((a, b) => a.id.localeCompare(b.id));
      return locked(0);
    })),
  );

  server.handle(workBindRpc, async ({ agentId, workId }, { paseo }) =>
    serial(agentId, async () => {
      const handle = paseo.agents.ref(agentId);
      const agent = (await handle.refresh())?.agent;
      if (!agent || agent.archivedAt || typeof agent.metadata?.[roleKey] !== "string")
        throw new Error("Activate a Ramblings role first");
      const run = runOf(agent);
      if (run?.status === "running" || run?.cleanupPending)
        throw new Error("Pause execution and resolve continuation cleanup first");
      if (agent.status !== "idle" || agent.pendingPermissions.length) throw new Error("Wait until the agent is idle");
      const queue = await handle.queue.list();
      if (queue.held || queue.items.length) throw new Error("Resolve queued messages first");
      if (workId) showWork(agent.cwd, workId);
      await handle.setMetadata({ [workKey]: workId });
      return true;
    }),
  );
  server.handle(draftEditRpc, async ({ agentId, workId, revision, edit }, { paseo }) =>
    serial(agentId, async () => {
      const agent = (await paseo.agents.ref(agentId).refresh())?.agent;
      if (!agent || agent.archivedAt || agent.metadata?.[roleKey] !== "conductor" || agent.metadata?.[workKey] !== workId)
        throw new Error("Bind the Work Item to a Conductor first");
      const apply = () => workSchema.parse(draftWork({ ...edit, id: workId, revision }, agent.cwd)).revision;
      const linked = agent.metadata?.[executionAgentKey];
      if (edit.operation !== "propose_mission" && typeof linked === "string" && linked !== agentId) {
        return serial(linked, async () => {
          const child = (await paseo.agents.ref(linked).refresh())?.agent;
          const run = child && runOf(child);
          if (run?.workId === workId && (run.status === "running" || run.cleanupPending || child?.status === "running"))
            throw new Error("Pause the Mission and wait for execution to stop before editing tasks");
          return apply();
        });
      }
      return apply();
    }),
  );

  server.handle(missionConfirmRpc, async ({ agentId, workId, revision }, { paseo }) =>
    serial(agentId, async () => {
      const handle = paseo.agents.ref(agentId);
      const agent = (await handle.refresh())?.agent;
      if (!agent || agent.archivedAt || !["orchestrator", "conductor"].includes(String(agent.metadata?.[roleKey])) ||
          agent.metadata?.[workKey] !== workId)
        throw new Error("Bind the Work Item to a Conductor or Orchestrator first");
      if (agent.status !== "idle" || agent.pendingPermissions.length || runOf(agent)?.status === "running" || runOf(agent)?.cleanupPending)
        throw new Error("Pause execution and wait until the agent is idle");
      const queue = await handle.queue.list();
      if (queue.held || queue.items.length) throw new Error("Resolve queued messages first");
      const confirm = () => workSchema.parse(core(["mission", "confirm", workId, "--revision", String(revision), "--project", agent.cwd], agent.cwd)).revision;
      const linked = agent.metadata?.[executionAgentKey];
      if (agent.metadata?.[roleKey] === "conductor" && typeof linked === "string") {
        return serial(linked, async () => {
          const child = paseo.agents.ref(linked);
          const current = (await child.refresh())?.agent;
          if (current && !current.archivedAt && current.metadata?.[workKey] === workId) {
            const run = runOf(current);
            if (run?.status === "running" || run?.cleanupPending || current.status !== "idle" || current.pendingPermissions.length)
              throw new Error("Pause the linked Orchestrator and wait until it is idle");
            const pending = await child.queue.list();
            if (pending.held || pending.items.length) throw new Error("Resolve the Orchestrator queue first");
          }
          return confirm();
        });
      }
      return confirm();
    }),
  );

  server.addHook("agent.close.after", async ({ agent }, { paseo }) => {
    const eventRun = runOf(agent);
    if (eventRun?.status !== "running" && !eventRun?.pendingPermissionIds?.length) return;
    await serial(agent.id, async () => {
      const handle = paseo.agents.ref(agent.id);
      const current = (await handle.refresh())?.agent;
      const run = current && runOf(current);
      if (run?.id === eventRun.id && run.status === "running")
        await settle(handle, current!, run, "paused", "Agent session closed; reopen and resume explicitly", paseo);
      else if (run?.id === eventRun.id && run.status === "paused" && run.pendingPermissionIds?.length && !current?.pendingPermissions.length)
        await save(handle, { ...run, pendingPermissionIds: undefined,
          reason: run.permissionDenied ? run.reason : "Agent session closed during permission review; reopen and resume explicitly" });
    });
  });

  server.addHook("agent.turn.before", async ({ agent, turnId }, { paseo }) => {
    const eventRun = runOf(agent);
    if (!turnId || eventRun?.status !== "running") return;
    await serial(agent.id, async () => {
      const handle = paseo.agents.ref(agent.id);
      const current = (await handle.refresh())?.agent;
      const run = current && runOf(current);
      if (run?.id === eventRun.id && run.status === "running" && run.runtimeId === runtimeId &&
          !run.handledTurnIds?.includes(turnId) && run.lastTurnId !== turnId &&
          (!current?.activeTurn || current.activeTurn.turnId === turnId) &&
          (!run.activeTurnId || run.activeTurnId === turnId))
        await save(handle, { ...run, activeTurnId: turnId });
    });
  });

  server.addHook("agent.permission.before", async ({ agent, request }, { paseo }) => {
    const eventRun = runOf(agent);
    if (agent.metadata[roleKey] !== "orchestrator" || !eventRun || !["running", "paused"].includes(eventRun.status)) return;
    await serial(agent.id, async () => {
      const handle = paseo.agents.ref(agent.id);
      const current = (await handle.refresh())?.agent;
      const run = current && runOf(current);
      if (!current || run?.id !== eventRun.id || !["running", "paused"].includes(run.status) ||
          !current.pendingPermissions.some(permission => permission.id === request.id)) return;
      const next = { ...run, pendingPermissionIds: [...new Set([...(run.pendingPermissionIds ?? []), ...current.pendingPermissions.map(permission => permission.id)])] };
      const reason = run.permissionDenied ? run.reason ?? "Provider permission denied; review before resuming." :
        `Provider permission request: ${request.name}. Resolve it in the native agent session, then review and resume.`;
      if (run.status === "running") await settle(handle, current, next, "paused", reason, paseo);
      else await save(handle, { ...next, reason });
    });
  });

  server.addHook("agent.permission.after", async ({ agent, requestId, resolution }, { paseo }) => {
    const eventRun = runOf(agent);
    if (agent.metadata[roleKey] !== "orchestrator" || !eventRun) return;
    await serial(agent.id, async () => {
      const handle = paseo.agents.ref(agent.id);
      const current = (await handle.refresh())?.agent;
      const run = current && runOf(current);
      if (!current || run?.id !== eventRun.id || !["running", "paused"].includes(run.status)) return;
      if (!run.pendingPermissionIds?.includes(requestId) && resolution.behavior !== "deny") return;
      const pendingPermissionIds = [...new Set([...(run.pendingPermissionIds ?? []), ...current.pendingPermissions.map(permission => permission.id)])].filter(id => id !== requestId);
      const permissionDenied = run.permissionDenied || resolution.behavior === "deny";
      const reason = permissionDenied
        ? "Provider permission denied; review the decision and unresolved prerequisites before resuming."
        : pendingPermissionIds.length ? "Provider permission request: resolve the remaining requests in the native agent session."
        : "Provider permission resolved; review the current turn and resume explicitly.";
      const next = { ...run, pendingPermissionIds, permissionDenied };
      if (run.status === "running") await settle(handle, current, next, "paused", reason, paseo);
      else await save(handle, { ...next, reason });
    });
  });

  server.addHook("agent.turn.after", async ({ agent, turnId, outcome }, { paseo }) => {
    if (agent.metadata[roleKey] !== "orchestrator" || !turnId || stopped) return;
    await serial(agent.id, async () => {
      const handle = paseo.agents.ref(agent.id);
      const current = (await handle.refresh())?.agent;
      if (!current || current.archivedAt) return;
      const run = runOf(current);
      if (!run || run.status === "completed" || run.lastTurnId === turnId || run.handledTurnIds?.includes(turnId)) return;
      const eventRun = missionRunSchema.safeParse(agent.metadata[missionRunKey]).data;
      if (eventRun?.id !== run.id) return;
      if (run.status === "running" && run.runtimeId !== runtimeId)
        return recover(handle, current, run);
      if (run.status === "running" && run.activeTurnId !== turnId) {
        if (current.status === "idle" && !run.activeTurnId)
          await settle(handle, current, run, "paused", "Unexpected native turn completion; inspect and resume", paseo);
        return;
      }
      const next = { ...run, lastTurnId: turnId, handledTurnIds: [...(run.handledTurnIds ?? []), turnId] };
      if (run.status === "cancelled") return;
      if (run.status === "paused") {
        if (current.metadata?.[workKey] !== run.workId) return;
        const pendingPermissionIds = run.pendingPermissionIds?.filter(id => current.pendingPermissions.some(permission => permission.id === id));
        const reason = run.pendingPermissionIds?.length && !pendingPermissionIds?.length && !run.permissionDenied
          ? "Permission review ended with the native turn; review and resume explicitly."
          : run.reason ?? "Execution stopped";
        await settle(handle, current, { ...next, pendingPermissionIds }, run.status, reason, paseo);
        return;
      }
      const pause = (reason: string) => settle(handle, current, next, "paused", reason, paseo);
      if (current.metadata?.[workKey] !== run.workId) return pause("Work Item binding changed");
      const reason = outcomeReason(outcome);
      if (reason) return pause(reason);
      let continuationRun: MissionRun;
      try {
        const work = showWork(current.cwd, run.workId);
        if (work.status === "completed") return stopContinuation(handle, { ...next, revision: work.revision }, "completed");
        if (work.status !== "active") return pause("Work Item is no longer active");
        if (work.mission?.proposal) return pause("A Mission revision awaits confirmation");
        if (run.confirmedRevisions !== undefined && work.mission?.confirmed?.length !== run.confirmedRevisions)
          return pause("Confirmed Mission changed; review and resume explicitly");
        if (hasBlockedRemainingTasks(work))
          return pause("Remaining checklist tasks are blocked");
        if (waitingForManualChecks(work))
          return pause("Waiting for user verification");
        if (!missionPreference(current.cwd))
          return pause("Auto execution is off; review and resume explicitly");
        if (current.pendingPermissions.length) return pause("Permission decision required");
        // A user message already in flight takes priority; its turn will
        // reconcile the current objective and trigger the next boundary.
        const queue = await handle.queue.list();
        if (queue.held) return pause("Native message queue is held");
        if (queue.items.length || current.status === "running") {
          return pause("Native messages or another turn are pending; resume after reviewing them");
        }
        if (current.status !== "idle") return pause(`Agent status: ${current.status}`);
        await checkPrimaryPolicy(validateModel(current), current.cwd, paseo);
        const unchangedTurns = work.revision === run.revision ? run.unchangedTurns + 1 : 0;
        if (unchangedTurns >= 2) return pause("Two turns ended without recorded Work Item progress");
        continuationRun = { ...next, revision: work.revision, unchangedTurns };
      } catch (error) {
        return pause(String(error));
      }
      // Dispatch owns its latest persisted message ID. Never catch a dispatch
      // failure here and write an older run snapshot over it.
      await dispatch(handle, continuationRun);
    });
  });
  const pauseTool = defineAgentTool({
    name: "ramblings_pause_mission",
    description: "Pause this explicitly running Mission when a concrete blocker or user decision prevents further independent work. Record progress and explain what resolves the blocker.",
    input: z.object({ reason: z.string().trim().min(1) }),
    execute: ({ reason }, { agent, paseo }) => serial(agent.id, async () => {
      const handle = paseo.agents.ref(agent.id);
      const current = (await handle.refresh())?.agent;
      const run = current && runOf(current);
      if (!current || current.metadata?.[roleKey] !== "orchestrator" || run?.status !== "running")
        return { isError: true, text: "No running Mission for this agent" };
      const result = await settle(handle, current, run, "paused", reason, paseo);
      return { text: `Mission ${result.status}${result.cleanupPending ? "; native queue cleanup pending" : ""}${result.reason ? ": " + result.reason : ""}` };
    }),
  });
  return { pauseTool, cleanup: () => { stopped = true; } };
}

function outcomeReason(outcome: PluginTurnOutcome) {
  switch (outcome.kind) {
    case "completed": return undefined;
    case "failed": return `Agent turn failed: ${outcome.error.message}`;
    case "canceled": return `Agent turn canceled: ${outcome.reason}`;
  }
}
