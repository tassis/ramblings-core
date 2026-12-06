import { randomUUID } from "node:crypto";
import { defineAgentTool, type PluginServerContext, type PluginTurnOutcome } from "@getpaseo/plugin/server";
import { z } from "zod";
import type { PaseoAgent, PaseoAgentHandle, PaseoApi } from "./paseo-types";
import { missionConfirmRpc, missionControlRpc, missionExecutionsRpc, missionHandoffRpc, deployPresetRpc, activatePresetRpc, deployedRolesKey, deploymentNodesKey, deploymentErrorsKey, pendingDeploymentKey, deploymentAttemptKey, teamHealthRpc, recoverRoleRpc, abandonDeploymentRpc, retiredExecutionKey, executionAgentKey, missionRunKey, missionRunSchema, roleKey, roleConfigKey, projectTeamKey, nodeSchema, workBindRpc, workLifecycleRpc, workKey, workSchema, type MissionRun } from "../shared/contract";
import { core, showWork, roleNode, readProjectTeam, readTeam, missionPreference, projectIdentity } from "./core";
import { missionPreferenceRpc } from "../shared/contract";
import { draftEditRpc } from "../shared/contract";
import { draftWork } from "./drafting";
import { checkPrimaryPolicy, checkWorkerPolicy } from "./permissions";
import { assertTeamAvailable, teamAvailability } from "./team-availability";
import { hasBlockedRemainingTasks, missionStartBlocker, waitingForManualChecks } from "../shared/mission-state";
import { assertStoppedTeam, beginTeamStop, endTeamStop, projectExecutions, projectExecutionSerial, stopNativeTeam, teamKey, teamSerial, teamStopping } from "./team-stop";
import { deploymentNodes, executionTeamSnapshot, ensureTeamReady, inspectTeam, recoverRole, resolveHealthRoot, reviewedDeploymentNodes, verifyReviewedTeamReady } from "./team-health";
import { missionQueueRpc, missionReviewRpc } from "../shared/contract";
import { authorizeEntry, queuedProjects, readMissionQueue, reviewMission, saveMissionQueue } from "./mission-queue";
import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { executionTeamKey, stagedMissionKey } from "../shared/contract";
const executionHistoryKey = "ramblings-paseo.execution-history";
const stagedMissionSchema = z.object({ workId: z.string(), sourceId: z.string(), fresh: z.boolean() });

function validateModel(agent: PaseoAgent) {
  const saved = agent.metadata?.[roleConfigKey];
  const selected = agent.metadata?.[projectTeamKey];
  const snapshot = executionTeamSnapshot(agent.metadata);
  if (selected && selected !== projectIdentity(agent.cwd).id)
    throw new Error("Selected project team belongs to another project");
  const team = selected && !snapshot ? readProjectTeam(agent.cwd) : undefined;
  if (team && (team.id !== selected || !team.overridden))
    throw new Error("Selected project team is unavailable");
  const config = saved === undefined ? roleNode("orchestrator", snapshot ?? team?.nodes) : nodeSchema.parse(saved);
  if (config.role !== "orchestrator" || agent.provider !== config.provider || agent.model !== config.model)
    throw new Error("Agent provider/model differs from its configured role");
  if (config.modeId && agent.currentModeId !== config.modeId)
    throw new Error("Agent permission mode differs from its configured role");
  return config;
}

const continuation = (id: string) =>
  `Continue the explicitly started Ramblings Mission ${id} as Orchestrator. First call ramblings_current_context to recover the current persisted role, run, Work Item and progress; do not rely on a previous summary or binding. Read the current Work Item and confirmed objective, constraints, decisions, and relevant documents. Reconcile changes before acting. A material change requires a proposal and explicit user confirmation; do not confirm it yourself. If a proposal is pending, pause and let the user review it. Choose the next useful task, implement or coordinate using native collaboration, and independently verify results. Update the checklist and acceptance evidence. Progress reports do not end the Mission. Complete through the Core CLI only when all acceptance criteria are verified. If user input or a concrete blocker is necessary, record it and use ramblings_pause_mission. Do not wait for routine approval.`;

function executionPrompt(id: string, reassessment?: string, compacted = false) {
  return continuation(id) + "\nThe checkout may contain changes from the user or previous Missions. Inspect and preserve existing changes; do not arbitrarily overwrite, discard, stash or commit them." + (compacted ? "\nThe previous native turn reported compaction. Recover from persisted Core context before proceeding." : "") + (reassessment ? `\nThe user requested reassessment of blocked work and reported: ${reassessment}\nIndependently check the relevant prerequisites before changing any blocked task. Keep unresolved blockers; do not infer permission approval or proposal confirmation.` : "");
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
  let queueTimer: ReturnType<typeof setInterval> | undefined;
  let reconcilingQueues = false;
  const permissionDenials = new Map<string, number>();
  function loadQueue(projectId: string) {
    const queue = readMissionQueue(projectId);
    if (queue.runtimeId !== runtimeId && queue.entries.length) {
      queue.paused = queue.paused ?? "Service restarted; review the queue and resume explicitly";
      delete queue.waiting;
      queue.runtimeId = runtimeId;
      saveMissionQueue(projectId, queue);
    }
    return queue;
  }
  async function queueAgent(agentId: string, paseo: PaseoApi) {
    const agent = (await paseo.agents.ref(agentId).refresh())?.agent;
    if (!agent || agent.archivedAt || !["conductor", "orchestrator"].includes(String(agent.metadata?.[roleKey])))
      throw new Error("Select a Ramblings Conductor or Orchestrator");
    return agent;
  }
  async function queueTeam(agent: PaseoAgent, workId: string, paseo: PaseoApi, freshSession?: boolean) {
    const matching = runOf(agent)?.workId === workId ? [agent] :
      (await projectExecutions(agent.cwd, paseo, true)).filter(candidate => {
        const stage = stagedMissionSchema.safeParse(candidate.metadata?.[stagedMissionKey]).data;
        return !candidate.archivedAt && !candidate.metadata?.[retiredExecutionKey] &&
          (runOf(candidate)?.workId === workId || (!runOf(candidate) && stage?.workId === workId && stage.sourceId === agent.id));
      });
    if (matching.length > 1) throw new Error("Multiple execution sessions match this Mission; review its original session");
    const previous = matching[0];
    const stage = previous && !runOf(previous) ? stagedMissionSchema.parse(previous.metadata?.[stagedMissionKey]) : undefined;
    if (stage && freshSession !== undefined && stage.fresh !== freshSession)
      throw new Error("A staged Mission already exists with another execution mode; retry that mode or abandon the partial deployment");
    const snapshot = previous && executionTeamSnapshot(previous.metadata);
    if (snapshot) return snapshot;
    if (!agent.metadata?.[projectTeamKey]) return readTeam();
    const cwd = showWork(agent.cwd, workId).worktree ?? agent.cwd;
    const team = readProjectTeam(cwd);
    if (!team.overridden || team.id !== agent.metadata[projectTeamKey])
      throw new Error("Selected project team is unavailable");
    return team.nodes;
  }
  async function assertReviewed(agent: PaseoAgent, workId: string, paseo: PaseoApi, fingerprint?: string, revision?: number, reassessment = false) {
    const review = fingerprint ? reviewMission(agent.cwd, workId, await queueTeam(agent, workId, paseo), agent.metadata?.[projectTeamKey]) : undefined;
    if (review && review.fingerprint !== fingerprint)
      throw new Error("Mission, Plan or team changed; review again");
    if (revision !== undefined) {
      const work = review?.work ?? showWork(agent.cwd, workId);
      if (work.revision !== revision || missionStartBlocker(work, reassessment))
        throw new Error("Mission eligibility changed; review again");
    }
  }
  server.handle(missionReviewRpc, async ({ agentId, workId }, { paseo }) => {
    const agent = await queueAgent(agentId, paseo);
    const review = reviewMission(agent.cwd, workId, await queueTeam(agent, workId, paseo), agent.metadata?.[projectTeamKey]);
    return { ...review, availability: await teamAvailability(review.team, review.work.worktree ?? agent.cwd, paseo) };
  });
  server.handle(missionQueueRpc, async ({ agentId, action }, { paseo }) =>
    projectStart(agentId, paseo, async () => {
      const agent = await queueAgent(agentId, paseo);
      const id = projectIdentity(agent.cwd).id;
      const queue = loadQueue(id);
      watchQueues(paseo);
      if (action.kind === "read") return queue;
      if (action.kind === "add") {
        const executions = await projectExecutions(agent.cwd, paseo);
        const running = executions.filter(candidate => runOf(candidate)?.status === "running" || runOf(candidate)?.pendingPermissionIds?.length || runOf(candidate)?.cleanupPending).map(candidate => runOf(candidate)!.id);
        if (executions.some(candidate => runOf(candidate)?.status === "running" && runOf(candidate)?.workId === action.workId))
          throw new Error("This Mission is already running");
        queue.observedRunIds ??= executions.map(candidate => runOf(candidate)!.id);
        queue.watchedRunIds = [...new Set([...(queue.watchedRunIds ?? []), ...running])];
        const nodes = await queueTeam(agent, action.workId, paseo, !!action.freshSession);
        const entry = authorizeEntry(agent.cwd, agentId, action.workId, action.fingerprint, nodes, agent.metadata?.[projectTeamKey]);
        await assertTeamAvailable(nodes, showWork(agent.cwd, action.workId).worktree ?? agent.cwd, paseo);
        if (action.freshSession) entry.freshSession = true;
        const existing = queue.entries.findIndex(candidate => candidate.workId === entry.workId);
        if (existing >= 0) {
          if (queue.entries[existing].status === "dispatching") throw new Error("Resolve the pending dispatch first");
          queue.entries[existing] = entry;
        } else {
          queue.entries.push(entry);
        }
      } else if (action.kind === "pause") {
        queue.paused = "User paused the project queue";
      } else if (action.kind === "resume") {
        const executions = await projectExecutions(agent.cwd, paseo);
        for (const entry of queue.entries.filter(entry => entry.status === "dispatching")) {
          const matching = executions.filter(candidate => runOf(candidate)?.id === entry.id && runOf(candidate)?.workId === entry.workId);
          if (matching.length > 1) throw new Error("Multiple matching dispatch sessions; resolve them first");
          if (matching.length === 1 && runOf(matching[0])?.dispatchAccepted)
            queue.entries = queue.entries.filter(candidate => candidate.id !== entry.id);
          else {
            for (const candidate of executions) await assertStoppedTeam(candidate, paseo);
            entry.status = "needs-review";
            entry.reason = "Previous dispatch could not be verified; review again";
          }
        }
        queue.observedRunIds = executions.map(candidate => runOf(candidate)!.id);
        queue.watchedRunIds = executions.filter(candidate => runOf(candidate)?.status === "running").map(candidate => runOf(candidate)!.id);
        delete queue.paused;
      } else if (action.kind === "reorder") {
        const ids = queue.entries.map(entry => entry.id);
        if (JSON.stringify(ids) !== JSON.stringify(action.expectedEntryIds))
          throw new Error("Queue changed; refresh before reordering");
        if (queue.entries.some(entry => entry.status === "dispatching"))
          throw new Error("Resolve the pending dispatch first");
        if (action.entryIds.length !== ids.length ||
            new Set(action.entryIds).size !== ids.length ||
            action.entryIds.some(id => !ids.includes(id)))
          throw new Error("Invalid Queue order; refresh before reordering");
        const byId = new Map(queue.entries.map(entry => [entry.id, entry]));
        queue.entries = action.entryIds.map(id => byId.get(id)!);
      } else if ("entryId" in action) {
        const index = queue.entries.findIndex(entry => entry.id === action.entryId);
        if (index < 0) throw new Error("Queue changed; refresh and review");
        if (queue.entries[index].status === "dispatching") throw new Error("Resolve the pending dispatch first");
        if (action.kind === "remove") queue.entries.splice(index, 1);
        else {
          const to = index + (action.kind === "up" ? -1 : 1);
          if (to >= 0 && to < queue.entries.length && queue.entries[to].status !== "dispatching")
            [queue.entries[index], queue.entries[to]] = [queue.entries[to], queue.entries[index]];
        }
      }
      queue.runtimeId = runtimeId;
      saveMissionQueue(id, queue);
      return queue;
    }),
  );
  function watchQueues(paseo: PaseoApi) {
    if (stopped || queueTimer) return;
    queueTimer = setInterval(async () => {
      if (reconcilingQueues) return;
      reconcilingQueues = true;
      try { await reconcileQueues(paseo); }
      finally { reconcilingQueues = false; }
    }, 1500);
    queueTimer.unref();
  }
  async function reconcileQueues(paseo: PaseoApi) {
    if (stopped) return;
    for (const projectId of queuedProjects()) {
      try {
        const snapshot = readMissionQueue(projectId);
        if (!snapshot.entries.length || snapshot.paused) continue;
        await teamSerial(`project:${projectId}`, async () => {
          if (stopped) return;
          const queue = loadQueue(projectId);
          if (queue.paused || !queue.entries.length) return;
          if (permissionDenials.has(projectId)) return;
          delete queue.waiting;
          const entry = queue.entries.find(candidate => {
            try {
              return existsSync(candidate.cwd) && projectIdentity(candidate.cwd).id === projectId;
            } catch {
              return false;
            }
          });
          if (!entry) {
            for (const candidate of queue.entries) {
              if (candidate.status === "dispatching") {
                queue.paused = "Dispatch checkout unavailable; inspect previous result";
                break;
              }
              candidate.status = "needs-review";
              candidate.reason = "Checkout unavailable or project identity changed";
            }
            saveMissionQueue(projectId, queue);
            return;
          }
          const executions = await projectExecutions(entry.cwd, paseo, true);
          const runs = executions.flatMap(agent => {
            const run = runOf(agent);
            return run ? [{ agent, run }] : [];
          });
          const pending = queue.entries.find(candidate => candidate.status === "dispatching");
          if (pending) {
            const matches = runs.filter(({ run }) => run.id === pending.id && run.workId === pending.workId);
            if (matches.length !== 1 || !matches[0].run.dispatchAccepted) {
              queue.paused = "Previous dispatch outcome is unknown; inspect native sessions before continuing";
              saveMissionQueue(projectId, queue);
              return;
            }
            queue.entries = queue.entries.filter(candidate => candidate.id !== pending.id);
            queue.watchedRunIds = [...new Set([...(queue.watchedRunIds ?? []), pending.id])];
          }
          const observed = new Set(queue.observedRunIds ?? []);
          const watched = new Set(queue.watchedRunIds ?? []);
          for (const { run } of runs) {
            if (!observed.has(run.id) || run.status === "running") watched.add(run.id);
            observed.add(run.id);
          }
          queue.observedRunIds = [...observed];
          queue.watchedRunIds = [...watched];
          if ([...watched].some(id => !runs.some(({ run }) => run.id === id))) {
            queue.paused = "Previous Mission execution is unavailable; inspect native sessions before continuing";
            saveMissionQueue(projectId, queue);
            return;
          }
          for (const { agent, run } of runs) {
            if (!watched.has(run.id)) continue;
            if (agent.pendingPermissions.length || run.pendingPermissionIds?.length) {
              queue.waiting = "Waiting for native permission decision";
              saveMissionQueue(projectId, queue);
              return;
            }
            if (run.status === "running" && run.runtimeId !== runtimeId && agent.status !== "running" &&
                !agent.activeTurn && !agent.backgroundWork?.count) {
              const handle = paseo.agents.ref(agent.id);
              await serial(agent.id, async () => {
                const latest = (await handle.refresh())?.agent;
                const latestRun = latest && runOf(latest);
                if (latest && latestRun?.id === run.id && latestRun.status === "running" && latestRun.runtimeId !== runtimeId)
                  await recover(handle, latest, latestRun);
              });
              queue.waiting = "Reconciling interrupted Mission execution";
              saveMissionQueue(projectId, queue);
              return;
            }
            if (run.status === "running" || run.cleanupPending) {
              queue.waiting = run.cleanupPending ? "Waiting for continuation cleanup" : "Waiting for the running Mission to stop";
              saveMissionQueue(projectId, queue);
              return;
            }
            if (run.status !== "completed" && !(run.status === "paused" && !run.permissionDenied &&
                (run.queueAdvance || ["Remaining checklist tasks are blocked", "Waiting for user verification"].includes(run.reason ?? "")))) {
              queue.paused = run.reason ?? "Previous Mission stopped; review and resume the queue";
              saveMissionQueue(projectId, queue);
              return;
            }
            watched.delete(run.id);
          }
          queue.watchedRunIds = [...watched];
          for (const agent of executions) {
            try { await assertStoppedTeam(agent, paseo); }
            catch (error) { queue.waiting = String(error); saveMissionQueue(projectId, queue); return; }
          }
          for (const candidate of queue.entries) {
            if (candidate.status !== "queued") continue;
            let source: PaseoAgent;
            let review: ReturnType<typeof reviewMission>;
            try {
              source = await queueAgent(candidate.agentId, paseo);
              if (source.cwd !== candidate.cwd || projectIdentity(candidate.cwd).id !== projectId) throw new Error("Execution directory or project changed");
              review = reviewMission(candidate.cwd, candidate.workId, await queueTeam(source, candidate.workId, paseo, !!candidate.freshSession), source.metadata?.[projectTeamKey]);
              if (review.blocker || review.fingerprint !== candidate.fingerprint)
                throw new Error(review.blocker ?? "Mission, Plan or team changed");
              if (review.work.worktree && (!existsSync(review.work.worktree) || projectIdentity(review.work.worktree).id !== projectId))
                throw new Error("Bound worktree unavailable or project identity changed");
              await assertTeamAvailable(review.team, review.work.worktree ?? candidate.cwd, paseo);
            } catch (error) {
              candidate.status = "needs-review";
              candidate.reason = String(error);
              continue;
            }
            try {
              const conflicts = execFileSync("git", ["--no-optional-locks", "ls-files", "--unmerged"], { cwd: review.work.worktree ?? candidate.cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
              if (conflicts.trim()) throw new Error("Unresolved Git conflicts in the next Mission checkout");
            } catch (error) {
              if (!String(error).includes("not a git repository")) {
                queue.paused = String(error);
                saveMissionQueue(projectId, queue);
                return;
              }
            }
            candidate.status = "dispatching";
            if (permissionDenials.has(projectId)) return;
            saveMissionQueue(projectId, queue);
            try {
              const executionId = await handoff(candidate.agentId, candidate.workId, review.work.revision, paseo, undefined, candidate.id, candidate.fingerprint, candidate.freshSession);
              const started = (await paseo.agents.ref(executionId).refresh())?.agent;
              if (!started || runOf(started)?.id !== candidate.id || !runOf(started)?.dispatchAccepted)
                throw new Error("Native dispatch identity could not be verified");
              queue.entries = queue.entries.filter(item => item.id !== candidate.id);
              queue.watchedRunIds = [...new Set([...queue.watchedRunIds!, candidate.id])];
              queue.observedRunIds = [...new Set([...(queue.observedRunIds ?? []), candidate.id])];
              saveMissionQueue(projectId, queue);
            } catch (error) {
              queue.paused = `Dispatch interrupted: ${String(error)}`;
              saveMissionQueue(projectId, queue);
            }
            return;
          }
          saveMissionQueue(projectId, queue);
        });
      } catch (error) {
        console.error("Mission queue reconciliation failed", error);
      }
    }
  }
  server.handle(teamHealthRpc, async ({ agentId }, { paseo }) => {
    const agent = (await paseo.agents.ref(agentId).refresh())?.agent;
    if (!agent) throw new Error("Agent unavailable");
    const root = await resolveHealthRoot(agent, paseo);
    if (root) {
      if (agent.metadata?.[pendingDeploymentKey] === root.id && !deploymentNodes(root))
        throw new Error("Partial deployment manifest is missing; abandon the attempt and deploy again");
      return inspectTeam(root, paseo, agent.metadata?.[roleKey] === "conductor" ? agent.id : undefined);
    }
    const nodes = agent.metadata?.[projectTeamKey] ? readProjectTeam(agent.cwd).nodes : readTeam();
    return { rootId: null, partial: false, roles: nodes.filter(node => node.role !== "conductor" && node.provider && node.model).map(node => ({
      role: node.role, status: "Not deployed" as const, detail: "Created only when explicitly deployed or assigned", canRecover: false,
    })) };
  });
  server.handle(abandonDeploymentRpc, async ({ agentId, rootId }, { paseo }) =>
    projectStart(agentId, paseo, () => serial(agentId, async () => {
      const handle = paseo.agents.ref(agentId);
      const agent = (await handle.refresh())?.agent;
      if (!agent || agent.archivedAt || agent.metadata?.[roleKey] !== "conductor")
        throw new Error("Partial deployment changed; refresh and review");
      const pending = agent.metadata?.[pendingDeploymentKey];
      const root = pending === rootId ? (await paseo.agents.ref(rootId)?.refresh())?.agent : await resolveHealthRoot(agent, paseo);
      if (pending !== rootId && (!root || root.id !== rootId || root.id === agent.metadata?.[executionAgentKey] ||
          !(root.metadata?.[stagedMissionKey] || root.metadata?.[deploymentAttemptKey])))
        throw new Error("Partial deployment changed; refresh and review");
      await assertProjectAvailable(agent, undefined, paseo);
      if (root && root.metadata?.[roleKey] === "orchestrator" && root.labels?.["paseo.parent-agent-id"] === agent.id &&
          projectIdentity(root.cwd).id === projectIdentity(agent.cwd).id) {
        await assertStoppedTeam(root, paseo);
        if (pending !== rootId) await handle.setMetadata({ [pendingDeploymentKey]: rootId });
        await paseo.agents.ref(rootId).setMetadata({ [retiredExecutionKey]: true, [stagedMissionKey]: null });
      }
      await handle.setMetadata({ [pendingDeploymentKey]: null, [deploymentAttemptKey]: randomUUID() });
      return true;
    })),
  );
  server.handle(recoverRoleRpc, async ({ agentId, rootId, role }, { paseo }) =>
    projectStart(agentId, paseo, () => serial(agentId, async () => {
      const agent = (await paseo.agents.ref(agentId).refresh())?.agent;
      if (!agent || agent.archivedAt) throw new Error("Agent unavailable");
      const root = await resolveHealthRoot(agent, paseo);
      if (!root || root.id !== rootId || root.archivedAt) throw new Error("Implementation team changed; refresh and review");
      return teamSerial(teamKey(root), async () => {
        const current = (await paseo.agents.ref(root.id).refresh())?.agent;
        if (!current || current.archivedAt || current.metadata?.[retiredExecutionKey]) throw new Error("Implementation team unavailable");
        await assertProjectAvailable(agent, current.id, paseo);
        await assertStoppedTeam(current, paseo);
        const manifest = deploymentNodes(current);
        if (agent.metadata?.[pendingDeploymentKey] === root.id && !manifest)
          throw new Error("Partial deployment manifest is missing; abandon the attempt and deploy again");
        const configured = manifest ?? (current.metadata?.[projectTeamKey] ? readProjectTeam(current.cwd).nodes : readTeam());
        await assertTeamAvailable(manifest ?? configured, current.cwd, paseo);
        const node = roleNode(role, manifest ?? configured);
        if (role === "conductor") throw new Error("Select an implementation role");
        const before = await inspectTeam(current, paseo);
        const entry = before.roles.find(entry => entry.role === role);
        if (!entry) throw new Error("Role not part of this deployment");
        if (entry.canRecover) await recoverRole(current, node, paseo);
        else if (entry.status !== "Ready") throw new Error(`${role}: ${entry.detail}`);
        const refreshed = (await paseo.agents.ref(root.id).refresh())?.agent;
        if (!refreshed) throw new Error("Implementation team unavailable");
        const health = await inspectTeam(refreshed, paseo, agent.metadata?.[roleKey] === "conductor" ? agent.id : undefined);
        const pending = agent.metadata?.[roleKey] === "conductor" &&
          (agent.metadata?.[pendingDeploymentKey] === root.id ||
            root.id !== agent.metadata?.[executionAgentKey] && !!(refreshed.metadata?.[stagedMissionKey] || refreshed.metadata?.[deploymentAttemptKey]));
        if (!health.partial && pending) {
          const previousId = agent.metadata?.[executionAgentKey];
          if (!refreshed.metadata?.[stagedMissionKey] && typeof previousId === "string" && previousId !== root.id) {
            const previousHandle = paseo.agents.ref(previousId);
            const previous = (await previousHandle.refresh())?.agent;
            if (previous && !previous.archivedAt && previous.cwd === agent.cwd &&
                previous.labels?.["paseo.parent-agent-id"] === agent.id && previous.metadata?.[roleKey] === "orchestrator") {
              await assertStoppedTeam(previous, paseo);
              const run = runOf(previous);
              if (!run || ["completed", "archived"].includes(showWork(previous.cwd, run.workId).status))
                await previousHandle.setMetadata({ [retiredExecutionKey]: true });
            }
          }
          await paseo.agents.ref(agent.id).setMetadata({ [executionAgentKey]: root.id, [pendingDeploymentKey]: null });
          await paseo.agents.ref(root.id).setMetadata({ [deploymentAttemptKey]: null });
        }
        return health;
      });
    })),
  );
  server.handle(missionExecutionsRpc, async ({ cwd }, { paseo }) =>
    (await projectExecutions(cwd, paseo)).filter(agent => !agent.archivedAt && !agent.metadata?.[retiredExecutionKey]).map(agent => ({
      agent: { id: agent.id, workspaceId: agent.workspaceId ?? null, status: agent.status, attentionReason: agent.attentionReason ?? null },
      run: runOf(agent)!,
    })),
  );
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
    return projectExecutionSerial(agent.cwd, operation);
  }

  async function assertProjectAvailable(agent: PaseoAgent, executionId: string | undefined, paseo: PaseoApi) {
    for (const other of await projectExecutions(agent.cwd, paseo, true)) {
      if (other.id === executionId) continue;
      const run = runOf(other);
      if (!other.archivedAt && (run?.status === "running" || run?.cleanupPending || other.status === "running"))
        throw new Error(`Another Mission is executing in this project (${other.title || other.id}); wait until it stops and resolve cleanup`);
      await assertStoppedTeam(other, paseo);
    }
  }

  async function dispatch(agent: PaseoAgentHandle, run: MissionRun, reassessment?: string, binding?: Parameters<PaseoAgentHandle["setMetadata"]>[0], validate?: () => void | Promise<void>, compacted = false) {
    return teamSerial(teamKey({ id: agent.id }), async () => {
      if (binding) await validate?.();
      run = { ...run, continuationMessageId: randomUUID(), activeTurnId: undefined };
      let persisted = false;
      try {
        if (!binding) await validate?.();
        await agent.setMetadata({ ...binding, [missionRunKey]: run });
        persisted = true;
        await validate?.();
        if (stopped || teamStopping(teamKey({ id: agent.id }))) throw new Error("Mission execution is stopping");
        await agent.send(executionPrompt(run.workId, reassessment, compacted), { activeTurnBehavior: "queue", messageId: run.continuationMessageId });
      } catch (error) {
        const latest = (await agent.refresh())?.agent;
        const saved = latest && runOf(latest);
        if (saved?.id !== run.id || (persisted && saved.continuationMessageId !== run.continuationMessageId))
          throw error;
        return stopContinuation(agent, saved, "paused", `Continuation failed: ${String(error)}`);
      }
      if (run.dispatchAccepted === false) return save(agent, { ...run, dispatchAccepted: true });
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

  server.handle(missionControlRpc, async ({ agentId, action, workId, revision, runId, reassessment, fingerprint }, { paseo }) => {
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
        const projectId = projectIdentity(agent.cwd).id;
        const queue = readMissionQueue(projectId);
        if (queue.entries.length) {
          queue.paused = action === "cancel" ? "User requested Mission cancellation" : "User requested Mission pause";
          saveMissionQueue(projectId, queue);
        }
        return action === "cancel"
          ? teamSerial(teamKey(agent), () => settle(handle, agent, previous, "cancelled", "User requested cancel", paseo))
          : settle(handle, agent, { ...previous, queueAdvance: false }, "paused", "User requested pause", paseo);
      }
      if (agent.metadata?.[roleKey] !== "orchestrator") throw new Error("Select an Orchestrator agent");
      if (agent.metadata?.[retiredExecutionKey]) throw new Error("This execution was replaced; use the current Orchestrator");
      if (previous?.status === "running") throw new Error("Mission already running");
      if (previous?.cleanupPending) throw new Error("Retry pending continuation cleanup first");
      if (previous && previous.workId !== workId) throw new Error("Start a separate execution for another Mission; retain this session");
      await checkPrimaryPolicy(validateModel(agent), agent.cwd, paseo);
      if (agent.status !== "idle" || agent.pendingPermissions.length || agent.activeTurn || agent.backgroundWork?.count)
        throw new Error("Wait until the agent is idle");
      if (!workId || agent.metadata?.[workKey] !== workId) throw new Error("Bind the Mission Work Item first");
      const work = showWork(agent.cwd, workId);
      if (work.worktree && realpathSync(work.worktree) !== realpathSync(agent.cwd))
        throw new Error("Start from the Mission's bound checkout");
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
      for (const existing of await projectExecutions(agent.cwd, paseo)) {
        if (existing.id !== agentId && !existing.archivedAt && !existing.metadata?.[retiredExecutionKey] &&
            runOf(existing)?.workId === workId)
          throw new Error("Resume the original Mission execution instead of creating another run");
      }
      await assertStoppedTeam(agent, paseo);
      const selectedTeam = await queueTeam(agent, workId, paseo);
      await ensureTeamReady(agent, selectedTeam, paseo, agent.labels?.["paseo.parent-agent-id"]);
      await assertReviewed(agent, workId, paseo, fingerprint, work.revision, action === "reassess");
      return dispatch(handle, { id: randomUUID(), runtimeId, workId, status: "running", revision: work.revision, confirmedRevisions: work.mission!.confirmed!.length, unchangedTurns: 0 }, action === "reassess" ? reassessment : undefined, { [executionTeamKey]: selectedTeam }, async () => {
        await verifyReviewedTeamReady(agent.id, selectedTeam, paseo, agent.labels?.["paseo.parent-agent-id"]);
        const latest = (await handle.refresh())?.agent;
        if (!latest || latest.metadata?.[workKey] !== workId ||
            (latest.metadata?.[projectTeamKey] ?? null) !== (agent.metadata?.[projectTeamKey] ?? null))
          throw new Error("Mission binding or reviewed Team changed");
        await assertReviewed(latest, workId, paseo, fingerprint, work.revision, action === "reassess");
      });
    });
    return projectStart(agentId, paseo, control);
  });

  server.handle(activatePresetRpc, async ({ agentId, project }, { paseo }) =>
    projectStart(agentId, paseo, () => serial(agentId, async () => {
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
    })),
  );
  server.handle(deployPresetRpc, async ({ agentId, nodes, project, replace, expectedAgentId }, { paseo }) =>
    projectStart(agentId, paseo, () => serial(agentId, async () => {
      const parent = paseo.agents.ref(agentId);
      const agent = (await parent.refresh())?.agent;
      if (!agent || agent.archivedAt || agent.metadata?.[roleKey] !== "conductor" || agent.status !== "idle" || agent.pendingPermissions.length)
        throw new Error("Deploy from an idle Conductor");
      const queue = await parent.queue.list();
      if (queue.held || queue.items.length) throw new Error("Resolve queued messages first");
      await assertProjectAvailable(agent, undefined, paseo);
      const selected = project ? readProjectTeam(agent.cwd) : undefined;
      const team = selected?.overridden ? selected : undefined;
      const configured = team?.nodes ?? readTeam();
      if (JSON.stringify(configured) !== JSON.stringify(nodes)) throw new Error("Preset changed; refresh and save first");
      await assertTeamAvailable(configured, agent.cwd, paseo);
      const lead = roleNode("orchestrator", configured);
      const collaborators = configured.filter(node => node.role !== "conductor" && node.role !== "orchestrator" && node.provider && node.model).map(node => roleNode(node.role, configured));
      for (const node of [lead, ...collaborators]) {
        await checkWorkerPolicy(node, agent.cwd, paseo);
      }
      const scope = team?.id ?? null;
      const linked = agent.metadata?.[executionAgentKey];
      const pending = agent.metadata?.[pendingDeploymentKey];
      const attempt = agent.metadata?.[deploymentAttemptKey];
      const attemptSuffix = typeof attempt === "string" ? `:${attempt}` : "";
      if (typeof pending === "string") throw new Error("Recover the existing partial deployment before deploying another team");
      if (replace && (typeof linked !== "string" || linked !== expectedAgentId))
        throw new Error("Linked execution changed; refresh the panel");
      let existing = typeof linked === "string" ? (await paseo.agents.ref(linked).refresh())?.agent : undefined;
      if (existing && (existing.metadata?.[roleKey] !== "orchestrator" ||
          existing.labels?.["paseo.parent-agent-id"] !== agent.id ||
          projectIdentity(existing.cwd).id !== projectIdentity(agent.cwd).id))
        throw new Error("Linked implementation identity differs; no unrelated session was changed");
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
          if (retire && (!oldRun || ["completed", "archived"].includes(showWork(current.cwd, oldRun.workId).status)))
            await handle.setMetadata({ [retiredExecutionKey]: true });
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
          idempotencyKey: `ramblings-deploy:${agentId}:${typeof linked === "string" ? linked : "initial"}${attemptSuffix}`,
        });
      let orchestrator: PaseoAgentHandle;
      try {
        orchestrator = existing && !existing.archivedAt ? paseo.agents.ref(existing.id) : await workspace.agents.create({
          parent, title: "Orchestrator — Team",
          idempotencyKey: `ramblings-deploy:${agentId}:${typeof linked === "string" ? linked : "initial"}${attemptSuffix}:orchestrator`,
          config: { provider: `${lead.provider}/${lead.model}`, ...(lead.modeId ? { modeId: lead.modeId } : {}) },
           metadata: { [roleKey]: lead.role, [roleConfigKey]: lead, [deploymentNodesKey]: [lead, ...collaborators],
             [deploymentAttemptKey]: `ramblings-deploy:${agentId}:${typeof linked === "string" ? linked : "initial"}${attemptSuffix}`, ...(team ? { [projectTeamKey]: team.id } : {}) },
        });
      } catch (error) {
        throw new Error(`Orchestrator: ${String(error)}`);
      }
      const staged = (await orchestrator.refresh())?.agent;
      await parent.setMetadata({ [pendingDeploymentKey]: orchestrator.id });
      if (!staged) throw new Error("Orchestrator: staged native session is unavailable");
      if (staged.cwd !== agent.cwd || (workspace.id && staged.workspaceId !== workspace.id) || (staged.metadata?.[projectTeamKey] ?? null) !== scope)
        throw new Error("Orchestrator: staged project or role scope differs from deployment");
      await ensureTeamReady(staged, configured, paseo, agentId);
      if (replaced) await checkReplacement(replaced, true);
      await parent.setMetadata({ [executionAgentKey]: orchestrator.id, [pendingDeploymentKey]: null });
      await orchestrator.setMetadata({ [deploymentAttemptKey]: null });
      return orchestrator.id;
    })),
  );

  async function handoff(agentId: string, workId: string, revision: number, paseo: PaseoApi, reassessment?: string, dispatchId?: string, fingerprint?: string, freshSession?: boolean) {
    return serial(agentId, async () => {
      const parent = paseo.agents.ref(agentId);
      const agent = (await parent.refresh())?.agent;
      const role = agent?.metadata?.[roleKey];
      if (!agent || agent.archivedAt || !["conductor", "orchestrator"].includes(String(role)) ||
          (role === "conductor" && agent.metadata?.[workKey] !== workId && !dispatchId))
        throw new Error("Bind the Work Item to a Conductor or select an Orchestrator");
      if ((role === "conductor" ? agent.status !== "idle" : !["idle", "closed", "error"].includes(agent.status)) || agent.pendingPermissions.length)
        throw new Error("Wait until the current agent is idle");
      const queue = await parent.queue.list();
      if (queue.held || queue.items.length) throw new Error("Resolve queued messages first");
      const work = showWork(agent.cwd, workId);
      if (reassessment && !work.checklist?.some(task => task.status === "blocked"))
        throw new Error("No blocked task to reassess");
      if (work.revision !== revision || missionStartBlocker(work, !!reassessment))
        throw new Error("Review the current confirmed Mission before starting execution");
      const targetCwd = work.worktree ? realpathSync(work.worktree) : agent.cwd;
      if (projectIdentity(targetCwd).id !== projectIdentity(agent.cwd).id)
        throw new Error("Execution checkout belongs to another project");
      const checkDenials = () => {
        if (dispatchId && permissionDenials.has(projectIdentity(agent.cwd).id))
          throw new Error("Native permission denial is being reconciled");
      };
      const parentId = agent.labels?.["paseo.parent-agent-id"];
      const owner = role === "conductor" ? agent : parentId ? (await paseo.agents.ref(parentId).refresh())?.agent : undefined;
      const conductor = owner?.metadata?.[roleKey] === "conductor" && !owner.archivedAt &&
        projectIdentity(owner.cwd).id === projectIdentity(agent.cwd).id ? paseo.agents.ref(owner.id) : undefined;
      const linked = (role === "conductor" ? agent : owner)?.metadata?.[executionAgentKey];
      const linkedAgent = typeof linked === "string" ? (await paseo.agents.ref(linked).refresh())?.agent : undefined;
      const executions = await projectExecutions(agent.cwd, paseo, true);
      // Native execution metadata is authoritative, including sessions created before switching existed.
      const safeLinked = linkedAgent && linkedAgent.metadata?.[roleKey] === "orchestrator" &&
        linkedAgent.labels?.["paseo.parent-agent-id"] === owner?.id &&
        projectIdentity(linkedAgent.cwd).id === projectIdentity(agent.cwd).id ? linkedAgent : undefined;
      if (linkedAgent && !safeLinked) throw new Error("Linked implementation identity differs; refresh Team Health");
      const candidates = [...executions, ...(safeLinked ? [safeLinked] : []), ...(role === "orchestrator" ? [agent] : [])];
      const staged = [...new Map(candidates.filter(candidate => {
        const stage = stagedMissionSchema.safeParse(candidate.metadata?.[stagedMissionKey]).data;
        return !candidate.archivedAt && !candidate.metadata?.[retiredExecutionKey] && !runOf(candidate) &&
          stage?.workId === workId && stage.sourceId === agentId;
      }).map(candidate => [candidate.id, candidate])).values()];
      if (staged.length > 1) throw new Error("Multiple partial deployments match this Mission; resolve Team Health first");
      const matching = [...new Map(candidates.filter(candidate => !candidate.archivedAt &&
        !candidate.metadata?.[retiredExecutionKey] && runOf(candidate)?.workId === workId)
        .map(candidate => [candidate.id, candidate])).values()];
      if (matching.length > 1) throw new Error("Multiple execution sessions match this Mission; review the original session before resuming");
      if (freshSession && matching.some(candidate => runOf(candidate)?.dispatchAccepted !== false))
        throw new Error("This Mission already has an execution session; resume the original Mission instead");
      let existing: PaseoAgent | undefined = matching[0] ?? staged[0] ?? (!freshSession && safeLinked && !safeLinked.archivedAt &&
        !safeLinked.metadata?.[retiredExecutionKey] && !runOf(safeLinked) ? safeLinked : undefined);
      if (!existing && !freshSession && typeof linked === "string" && !linkedAgent)
        throw new Error("Linked Team is unavailable; recover it or explicitly choose Queue with New Team");
      const selectedTeam = await queueTeam(agent, workId, paseo, !!freshSession);
      await assertTeamAvailable(selectedTeam, targetCwd, paseo);
      if (existing && realpathSync(existing.cwd) !== realpathSync(targetCwd)) {
        if (runOf(existing)) throw new Error("Original execution uses a different checkout; review from that checkout");
        existing = undefined;
      }
      if (!existing && !freshSession) {
        const completed = safeLinked ?? (role === "orchestrator" ? agent : undefined);
        const previous = completed && runOf(completed);
        const usage = completed?.lastUsage;
        const contextFull = usage?.contextWindowMaxTokens !== undefined && usage.contextWindowUsedTokens !== undefined &&
          usage.contextWindowUsedTokens >= usage.contextWindowMaxTokens;
        const contextWarning = completed?.sessionMetrics?.some(metric =>
          /context/i.test(metric.label) && ["warning", "danger"].includes(metric.tone ?? ""));
        if (completed?.archivedAt)
          throw new Error("Linked Team was archived; explicitly choose Queue with New Team");
        if (completed) {
          await assertProjectAvailable(agent, undefined, paseo);
          const reason = completed.metadata?.[retiredExecutionKey] ? "Existing Team was replaced" :
            previous?.status !== "completed" ? "Existing Team has an unfinished Mission" :
            contextFull || contextWarning ? "Existing Orchestrator context is exhausted" :
            completed.status !== "idle" ? `Existing Orchestrator is ${completed.status}` :
            completed.cwd !== targetCwd ? "Existing Team uses another checkout" :
            (completed.metadata?.[projectTeamKey] ?? null) !== (agent.metadata?.[projectTeamKey] ?? null) ? "Existing Team uses another preset scope" :
            completed.metadata?.[executionTeamKey] && JSON.stringify(completed.metadata[executionTeamKey]) !== JSON.stringify(selectedTeam) ? "Existing Team differs from the reviewed specification" :
            showWork(completed.cwd, previous.workId).status !== "completed" ? "Existing Mission is not completed in Core" : undefined;
          if (reason) throw new Error(`${reason}; recover it or explicitly choose Queue with New Team`);
          existing = completed;
        }
      }
      if (existing?.workspaceId) {
        const workspace = await paseo.workspaces.ref(existing.workspaceId).refresh();
        if (workspace?.archivingAt) throw new Error("Wait for the implementation workspace to finish archiving");
        if (!workspace) throw new Error("The associated implementation workspace is unavailable; reopen it before resuming");
      }
      if (existing && runOf(existing)?.status === "running") {
        if (runOf(existing)?.workId === workId && runOf(existing)?.revision === revision) {
          await conductor?.setMetadata({ [executionAgentKey]: existing.id });
          return existing.id;
        }
        throw new Error("The Mission is already running; review its current execution");
      }
      const resuming = existing && (runOf(existing)?.workId === workId || staged.some(candidate => candidate.id === existing?.id));
      const projectTeam = resuming ? existing?.metadata?.[projectTeamKey] : agent.metadata?.[projectTeamKey];
      const team = projectTeam ? resuming
        ? { id: projectIdentity(targetCwd).id, nodes: selectedTeam, overridden: true }
        : readProjectTeam(targetCwd) : undefined;
      if (team && (team.id !== projectTeam || !team.overridden))
        throw new Error("Selected project team is unavailable");
      const node = existing && (resuming || runOf(existing)) ? validateModel(existing) : roleNode("orchestrator", selectedTeam);
      await checkWorkerPolicy(node, targetCwd, paseo);
      if (dispatchId) {
        for (const configured of selectedTeam.filter(node => node.role !== "conductor" && node.provider && node.model))
          await checkWorkerPolicy(roleNode(configured.role, selectedTeam), targetCwd, paseo);
        if (JSON.stringify(node) !== JSON.stringify(roleNode("orchestrator", selectedTeam)))
          throw new Error("Original execution uses a different role configuration; review before resuming");
        if (existing && ((existing.metadata?.[projectTeamKey] ?? null) !== (team?.id ?? null) ||
            (existing.metadata?.[executionTeamKey] && JSON.stringify(existing.metadata[executionTeamKey]) !== JSON.stringify(selectedTeam))))
          throw new Error("Original execution team differs from the reviewed team; resolve team health first");
      }
      await assertProjectAvailable(agent, existing?.id, paseo);
      const run: MissionRun = {
        id: dispatchId ?? randomUUID(), runtimeId, workId, status: "running", revision,
        ...(dispatchId ? { dispatchAccepted: false } : {}),
        confirmedRevisions: work.mission!.confirmed!.length, unchangedTurns: 0,
        continuationMessageId: randomUUID(),
      };
      const verifyStart = async (rootId: string) => {
        await verifyReviewedTeamReady(rootId, selectedTeam, paseo, conductor?.id);
        const source = (await parent.refresh())?.agent;
        if (!source || source.archivedAt ||
            (source.metadata?.[projectTeamKey] ?? null) !== (agent.metadata?.[projectTeamKey] ?? null) ||
            (!dispatchId && role === "conductor" && source.metadata?.[workKey] !== workId))
          throw new Error("Mission binding or reviewed Team scope changed");
        await assertReviewed(source, workId, paseo, fingerprint, revision, !!reassessment);
        checkDenials();
      };
      if (existing && !existing.archivedAt) {
        const handle = paseo.agents.ref(existing.id);
        const resume = async () => {
          let current = (await handle.refresh())?.agent;
          const previous = current && runOf(current);
          if (current) await assertStoppedTeam(current, paseo);
          if (current && (current.status === "closed" || current.status === "error")) current = (await handle.reload())?.agent;
          if (!current || current.archivedAt || current.metadata?.[retiredExecutionKey] ||
              current.status !== "idle" || current.pendingPermissions.length || current.activeTurn || current.backgroundWork?.count ||
              current.provider !== node.provider || current.model !== node.model ||
              JSON.stringify(current.metadata?.[roleConfigKey]) !== JSON.stringify(node) ||
              (node.modeId && current.currentModeId !== node.modeId) ||
              (!previous && (current.metadata?.[projectTeamKey] ?? null) !== (team?.id ?? null)))
            throw new Error("The deployed Orchestrator is busy or uses a different preset");
          if (previous && previous.workId !== workId &&
              (previous.status !== "completed" || showWork(current.cwd, previous.workId).status !== "completed"))
            throw new Error("The associated execution belongs to another Mission");
          const queue = await handle.queue.list();
          if (queue.held || queue.items.length) throw new Error("Resolve queued messages first");
          current = await ensureTeamReady(current, selectedTeam, paseo, conductor?.id);
          await assertReviewed(agent, workId, paseo, fingerprint, revision, !!reassessment);
          checkDenials();
          const history = z.array(missionRunSchema).safeParse(current.metadata?.[executionHistoryKey]).data ?? [];
          await dispatch(handle, run, reassessment, { [workKey]: workId, [executionTeamKey]: selectedTeam, [stagedMissionKey]: null,
            ...(previous && previous.workId !== workId ? { [executionHistoryKey]: [...history, previous] } : {}) },
            () => verifyStart(handle.id));
          await conductor?.setMetadata({ [executionAgentKey]: handle.id, [pendingDeploymentKey]: null });
          return handle.id;
        };
        return existing.id === agentId ? resume() : serial(existing.id, resume);
      }
      const attemptSuffix = owner?.metadata?.[deploymentAttemptKey] ? `:${owner.metadata[deploymentAttemptKey]}` : "";
      const executionWorkspace = await paseo.workspaces.create({
        source: { kind: "directory", path: targetCwd },
        callerAgentId: agentId,
        title: `Implementation — ${work.title}`,
        idempotencyKey: `ramblings-implementation:${agentId}:${workId}${typeof linked === "string" ? `:${linked}` : ""}${dispatchId ? `:${dispatchId}` : ""}${attemptSuffix}`,
      });
      await assertReviewed(agent, workId, paseo, fingerprint, revision, !!reassessment);
      checkDenials();
      const child = await executionWorkspace.agents.create({
        ...(conductor ? { parent: conductor } : {}), title: `Orchestrator — ${work.title}`,
        idempotencyKey: `ramblings-mission:${agentId}:${workId}${typeof linked === "string" ? `:${linked}` : ""}${dispatchId ? `:${dispatchId}` : ""}${attemptSuffix}`,
        config: { provider: `${node.provider}/${node.model}`, ...(node.modeId ? { modeId: node.modeId } : {}) },
        metadata: {
          [roleKey]: node.role, [roleConfigKey]: node, [workKey]: workId,
          [stagedMissionKey]: { workId, sourceId: agentId, fresh: !!freshSession }, [executionTeamKey]: selectedTeam, [deploymentNodesKey]: reviewedDeploymentNodes(selectedTeam), ...(team ? { [projectTeamKey]: team.id } : {}),
        },
      });
      await conductor?.setMetadata({ [pendingDeploymentKey]: child.id });
      const current = (await child.refresh())?.agent;
      if (!current || runOf(current)) throw new Error("Staged Orchestrator unavailable or already started");
      await ensureTeamReady(current, selectedTeam, paseo, conductor?.id);
      await assertReviewed(agent, workId, paseo, fingerprint, revision, !!reassessment);
      checkDenials();
      await dispatch(child, run, reassessment, { [stagedMissionKey]: null },
        () => verifyStart(child.id));
      await conductor?.setMetadata({ [executionAgentKey]: child.id, [pendingDeploymentKey]: null });
      return child.id;
    });
  }
  server.handle(missionHandoffRpc, async ({ agentId, workId, revision, reassessment, fingerprint }, { paseo }) =>
    projectStart(agentId, paseo, () => handoff(agentId, workId, revision, paseo, reassessment, undefined, fingerprint)),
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
          const matchesRun = run?.workId === workId;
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
        for (const root of roots) await assertStoppedTeam(root, paseo, seen);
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
      if (run && run.workId !== workId && !["completed", "archived"].includes(showWork(agent.cwd, run.workId).status))
        throw new Error("Keep the original Mission binding; start a separate execution for another Work Item");
      if (agent.status !== "idle" || agent.pendingPermissions.length) throw new Error("Wait until the agent is idle");
      const queue = await handle.queue.list();
      if (queue.held || queue.items.length) throw new Error("Resolve queued messages first");
      if (workId) showWork(agent.cwd, workId);
      await handle.setMetadata({ [workKey]: workId });
      return true;
    }),
  );
  server.handle(draftEditRpc, async ({ agentId, workId, revision, edit }, { paseo }) =>
    projectStart(agentId, paseo, () => serial(agentId, async () => {
      const agent = (await paseo.agents.ref(agentId).refresh())?.agent;
      if (!agent || agent.archivedAt || agent.metadata?.[roleKey] !== "conductor" || agent.metadata?.[workKey] !== workId)
        throw new Error("Bind the Work Item to a Conductor first");
      const apply = () => workSchema.parse(draftWork({ ...edit, id: workId, revision }, agent.cwd)).revision;
      if (edit.operation !== "propose_mission") {
        for (const execution of await projectExecutions(agent.cwd, paseo))
          if (runOf(execution)?.workId === workId) await assertStoppedTeam(execution, paseo);
      }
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
    })),
  );

  server.handle(missionConfirmRpc, async ({ agentId, workId, revision, fingerprint }, { paseo }) =>
    projectStart(agentId, paseo, () => serial(agentId, async () => {
      const handle = paseo.agents.ref(agentId);
      const agent = (await handle.refresh())?.agent;
      if (!agent || agent.archivedAt || !["orchestrator", "conductor"].includes(String(agent.metadata?.[roleKey])) ||
          (agent.metadata?.[roleKey] === "conductor" && agent.metadata?.[workKey] !== workId))
        throw new Error("Bind the Work Item to a Conductor or Orchestrator first");
      if (agent.status !== "idle" || agent.pendingPermissions.length || runOf(agent)?.status === "running" || runOf(agent)?.cleanupPending)
        throw new Error("Pause execution and wait until the agent is idle");
      const queue = await handle.queue.list();
      if (queue.held || queue.items.length) throw new Error("Resolve queued messages first");
      const confirm = async () => {
        await assertReviewed(agent, workId, paseo, fingerprint);
        return workSchema.parse(core(["mission", "confirm", workId, "--revision", String(revision), "--project", agent.cwd], agent.cwd)).revision;
      };
      if (agent.metadata?.[roleKey] === "orchestrator") await assertStoppedTeam(agent, paseo);
      for (const execution of await projectExecutions(agent.cwd, paseo))
        if (execution.id !== agentId && runOf(execution)?.workId === workId) await assertStoppedTeam(execution, paseo);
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
    })),
  );

  server.addHook("agent.close.after", async ({ agent }, { paseo }) => {
    watchQueues(paseo);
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
    watchQueues(paseo);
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
    watchQueues(paseo);
    if (resolution.behavior === "deny" && agent.metadata[roleKey] !== "orchestrator") {
      // A collaborator's native denial must not be lost when the lead later
      // reports a normal terminal boundary.
      const id = projectIdentity(agent.cwd).id;
      permissionDenials.set(id, (permissionDenials.get(id) ?? 0) + 1);
      try {
        await projectExecutionSerial(agent.cwd, async () => {
          let current: PaseoAgent | undefined = (await paseo.agents.ref(agent.id).refresh())?.agent;
          const seen = new Set<string>();
          while (current && !seen.has(current.id)) {
            seen.add(current.id);
            if (current.metadata?.[roleKey] === "orchestrator") {
              if (runOf(current) && projectIdentity(current.cwd).id === id) {
                const queue = loadQueue(id);
                if (queue.entries.length) {
                  queue.paused = `Native collaborator permission denied (${agent.title || agent.id}); review before resuming`;
                  saveMissionQueue(id, queue);
                }
              }
              break;
            }
            const parent = current.labels?.["paseo.parent-agent-id"];
            current = parent ? (await paseo.agents.ref(parent).refresh())?.agent : undefined;
          }
        });
      } finally {
        const remaining = (permissionDenials.get(id) ?? 1) - 1;
        if (remaining) permissionDenials.set(id, remaining);
        else permissionDenials.delete(id);
      }
    }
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
    watchQueues(paseo);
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
      let compacted = false;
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
        if (current.backgroundWork?.count) return pause("Native background work is pending; review and resume when idle");
        // A missed or unavailable event never disables the generic Core recovery
        // instruction. Only a completed event from this exact turn affects the prompt.
        try {
          const timeline = await handle.timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
          compacted = !timeline.error && timeline.entries.some(entry =>
            entry.turnId === turnId && entry.item.type === "compaction" && entry.item.status === "completed");
        } catch {
          // Some providers do not expose compaction in their timeline.
        }
        // A user message already in flight takes priority; its turn will
        // reconcile the current objective and trigger the next boundary.
        const latest = (await handle.refresh())?.agent;
        if (!latest || runOf(latest)?.id !== run.id || runOf(latest)?.status !== "running") return;
        if (latest.pendingPermissions.length || latest.backgroundWork?.count || latest.activeTurn)
          return pause("Native turn, permission or background work is pending; review and resume");
        const queue = await handle.queue.list();
        if (queue.held) return pause("Native message queue is held");
        if (queue.items.length || latest.status === "running") {
          return pause("Native messages or another turn are pending; resume after reviewing them");
        }
        if (latest.status !== "idle") return pause(`Agent status: ${latest.status}`);
        await checkPrimaryPolicy(validateModel(latest), latest.cwd, paseo);
        const unchangedTurns = work.revision === run.revision ? run.unchangedTurns + 1 : 0;
        if (unchangedTurns >= 2) return pause("Two turns ended without recorded Work Item progress");
        continuationRun = { ...next, revision: work.revision, unchangedTurns };
      } catch (error) {
        return pause(String(error));
      }
      // Dispatch owns its latest persisted message ID. Never catch a dispatch
      // failure here and write an older run snapshot over it.
      const validateContinuation = async () => {
        const queue = await handle.queue.list();
        const latest = (await handle.refresh())?.agent;
        const latestRun = latest && runOf(latest);
        if (!latest || latest.archivedAt || latest.metadata?.[roleKey] !== "orchestrator" ||
            latestRun?.id !== run.id || latestRun.status !== "running" || latestRun.runtimeId !== runtimeId ||
            latestRun.cleanupPending || latestRun.pendingPermissionIds?.length ||
            latest.metadata?.[workKey] !== run.workId || latest.status !== "idle" ||
            latest.activeTurn || latest.pendingPermissions.length || latest.backgroundWork?.count ||
            queue.held || queue.items.length)
          throw new Error("Native execution changed; inspect and resume explicitly");
        validateModel(latest);
        await assertTeamAvailable(executionTeamSnapshot(latest.metadata) ?? await queueTeam(latest, run.workId, paseo), latest.cwd, paseo);
        const work = showWork(latest.cwd, run.workId);
        if (work.status !== "active" || work.mission?.proposal ||
            (run.confirmedRevisions !== undefined && work.mission?.confirmed?.length !== run.confirmedRevisions) ||
            hasBlockedRemainingTasks(work) || waitingForManualChecks(work) || !missionPreference(latest.cwd))
          throw new Error("Mission eligibility changed; review and resume explicitly");
      };
      await dispatch(handle, continuationRun, undefined, undefined, validateContinuation, compacted);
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
      const work = showWork(current.cwd, run.workId);
      const queueAdvance = !work.mission?.proposal && (hasBlockedRemainingTasks(work) || waitingForManualChecks(work));
      const result = await settle(handle, current, { ...run, queueAdvance }, "paused", reason, paseo);
      return { text: `Mission ${result.status}${result.cleanupPending ? "; native queue cleanup pending" : ""}${result.reason ? ": " + result.reason : ""}` };
    }),
  });
  return { pauseTool, reconcileQueues, cleanup: () => { stopped = true; if (queueTimer) clearInterval(queueTimer); } };
}

function outcomeReason(outcome: PluginTurnOutcome) {
  switch (outcome.kind) {
    case "completed": return undefined;
    case "failed": return `Agent turn failed: ${outcome.error.message}`;
    case "canceled": return `Agent turn canceled: ${outcome.reason}`;
  }
}
