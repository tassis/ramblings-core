import { defineAgentTool } from "@getpaseo/plugin/server";
import { z } from "zod";
import { deployedRolesKey, retiredExecutionKey, projectTeamKey, roleKey, roleConfigKey, missionRunKey, missionRunSchema, nodeSchema, type RoleNode } from "../shared/contract";
import { readProjectTeam, readTeam, roleNode, showWork } from "./core";
import { workKey } from "../shared/contract";
import { checkPrimaryPolicy, checkWorkerPolicy, matchesNativeWorkerOptions } from "./permissions";
import { assertStoppedTeam, projectExecutions, projectExecutionSerial, teamKey, teamSerial, teamStopping } from "./team-stop";
import type { PaseoAgent, PaseoApi } from "./paseo-types";
import { deploymentNodes, recoverRole, roleHealth } from "./team-health";

async function collaborationSerial<T>(agentId: string, paseo: PaseoApi, operation: () => Promise<T>): Promise<T> {
  const agent = (await paseo.agents.ref(agentId).refresh())?.agent;
  const execute = () => teamSerial(teamKey({ id: agentId }), operation);
  if (!agent || agent.metadata?.[roleKey] !== "orchestrator") return execute();
  return projectExecutionSerial(agent.cwd, execute);
}

async function assertMissionAvailable(agent: PaseoAgent, paseo: PaseoApi) {
  if (agent.metadata?.[roleKey] !== "orchestrator") return;
  for (const other of await projectExecutions(agent.cwd, paseo, true)) {
    if (other.id === agent.id) continue;
    const run = missionRunSchema.safeParse(other.metadata?.[missionRunKey]).data;
    if (!other.archivedAt && (run?.status === "running" || run?.cleanupPending || other.status === "running"))
      throw new Error("Another Mission is executing in this project; resume this Mission explicitly before delegating");
    await assertStoppedTeam(other, paseo);
  }
}

export function createCollaborationTool(advertisedTeam: RoleNode[]) {
  return defineAgentTool({
    name: "ramblings_create_collaborator",
    description: "Create a native Paseo child for a configured collaborator role, using its selected provider, model and skills. Give it a bounded engineering assignment. Use native Paseo tools for subsequent communication.",
    input: z.object({
      role: z.string().min(1),
      title: z.string().trim().min(1).max(60),
      assignment: z.string().trim().min(1),
    }),
    async execute({ role, title, assignment }, { agent, paseo }) {
      return collaborationSerial(agent.id, paseo, async () => {
       try {
        const parent = paseo.agents.ref(agent.id);
        const current = (await parent.refresh())?.agent;
        if (teamStopping(teamKey(agent)) || missionRunSchema.safeParse(current?.metadata?.[missionRunKey]).data?.status === "cancelled")
          throw new Error("Mission cancelled; resume explicitly before delegating");
        const parentRole = current?.metadata?.[roleKey];
        if (!current || current.archivedAt || (parentRole !== "orchestrator" && parentRole !== "conductor"))
          throw new Error("Select a Ramblings Conductor or Orchestrator role first");
        if (current.metadata?.[retiredExecutionKey]) throw new Error("This execution was replaced; use the current Orchestrator");
        await assertMissionAvailable(current, paseo);
        const workId = current.metadata?.[workKey];
        if (parentRole === "orchestrator" && typeof workId === "string" && ["archived", "completed"].includes(showWork(current.cwd, workId).status))
          throw new Error("Work Item is closed");
        const primary = nodeSchema.safeParse(current.metadata?.[roleConfigKey]).data;
        if (primary) await checkPrimaryPolicy(primary, current.cwd, paseo);
        if (role === "orchestrator" || role === "conductor")
          throw new Error("Select a collaborator role rather than a primary role");
        if (parentRole === "conductor" && !["explorer", "librarian", "oracle"].includes(role))
          throw new Error("Conductor may only consult Explorer, Librarian or Oracle");
        const projectTeam = current.metadata?.[projectTeamKey];
        const manifest = parentRole === "orchestrator" ? deploymentNodes(current) : undefined;
        const selected = !manifest && projectTeam ? readProjectTeam(current.cwd) : undefined;
        if (selected && (selected.id !== projectTeam || !selected.overridden))
          throw new Error("The selected project team is unavailable");
        const node = roleNode(role, manifest ?? selected?.nodes ?? readTeam());
        const expectedOptions = await checkWorkerPolicy(node, current.cwd, paseo);
        if (!manifest && JSON.stringify(node) !== JSON.stringify(advertisedTeam.find(member => member.role === role)))
          throw new Error("Collaborator configuration changed; reopen the parent session to refresh its team");
        const deployed = z.record(z.string(), z.string()).safeParse(current.metadata?.[deployedRolesKey]).data;
        let collaboratorId = deployed?.[role];
        if (parentRole === "orchestrator" && !collaboratorId) {
          let cursor: string | undefined;
          do {
            const page = await paseo.agents.list({ filter: { labels: { "paseo.parent-agent-id": current.id } }, page: { limit: 100, cursor } });
            const candidate = page.entries.find(({ agent: child }) =>
              !child.archivedAt && !child.metadata?.[retiredExecutionKey] && child.workspaceId === current.workspaceId && child.cwd === current.cwd &&
              child.metadata?.[roleKey] === role &&
              JSON.stringify(child.metadata?.[roleConfigKey]) === JSON.stringify(node) &&
              (child.metadata?.[projectTeamKey] ?? null) === (projectTeam ?? null));
            collaboratorId = candidate?.agent.id;
            cursor = page.pageInfo.nextCursor ?? undefined;
          } while (!collaboratorId && cursor);
        }
        if (manifest) {
          const health = await roleHealth(current, node, collaboratorId, true, paseo);
          if (health.status === "Mismatch") throw new Error(`${role}: ${health.detail}; resolve Team Health`);
          if (collaboratorId && !deployed?.[role] && ["Ready", "Closed"].includes(health.status))
            await parent.setMetadata({ [deployedRolesKey]: { ...deployed, [role]: collaboratorId } });
          if (["Missing", "Archived", "Closed", "Failed"].includes(health.status)) {
            const latest = (await parent.refresh())?.agent;
            if (!latest) throw new Error("Implementation session unavailable");
            await recoverRole(latest, node, paseo);
            const recovered = (await parent.refresh())?.agent;
            collaboratorId = z.record(z.string(), z.string()).safeParse(recovered?.metadata?.[deployedRolesKey]).data?.[role];
          }
          if (!collaboratorId) throw new Error(`${role}: reviewed Team session unavailable`);
        }
        if (parentRole === "orchestrator" && collaboratorId) {
          const handle = paseo.agents.ref(collaboratorId);
          let candidate = (await handle.refresh())?.agent;
          const matches = (candidate: typeof current) =>
              !candidate.archivedAt && !candidate.metadata?.[retiredExecutionKey] && !candidate.pendingPermissions.length && !candidate.backgroundWork?.count &&
              candidate.workspaceId === current.workspaceId &&
              candidate.cwd === current.cwd &&
              candidate.labels?.["paseo.parent-agent-id"] === current.id &&
              candidate.metadata?.[roleKey] === role &&
              candidate.provider === node.provider && candidate.model === node.model &&
              (candidate.metadata?.[projectTeamKey] ?? null) === (projectTeam ?? null) &&
              matchesNativeWorkerOptions(expectedOptions, candidate.options) &&
              (!node.modeId || candidate.currentModeId === node.modeId) &&
              JSON.stringify(candidate.metadata?.[roleConfigKey]) === JSON.stringify(node);
          if (candidate && !candidate.archivedAt) {
            if (!matches(candidate)) throw new Error("Deployed collaborator configuration changed; deploy a new team");
            if (candidate.status === "closed") candidate = (await handle.reload())?.agent;
            if (!candidate || candidate.status !== "idle" || !matches(candidate))
              throw new Error("Wait for the deployed collaborator to become idle");
            const queue = await handle.queue.list();
            if (queue.held || queue.items.length) throw new Error("Resolve the deployed collaborator queue first");
            if (!manifest && deployed?.[role] !== handle.id)
              await parent.setMetadata({ [deployedRolesKey]: { ...deployed, [role]: handle.id } });
            await handle.send(assignment, { activeTurnBehavior: "queue" });
            return { text: `Native collaborator ${handle.id} assigned as ${node.role}.`, structuredContent: { agentId: handle.id, role: node.role } };
          }
        }
        if (manifest) throw new Error(`${role}: reviewed Team session unavailable; resolve Team Health`);
        const child = await paseo.agents.create({
          parent,
          cwd: current.cwd,
          title,
          config: { provider: `${node.provider}/${node.model}`, ...(node.modeId ? { modeId: node.modeId } : {}) },
          metadata: {
            [roleKey]: node.role,
            [roleConfigKey]: node,
            ...(selected ? { [projectTeamKey]: selected.id } : {}),
          },
          prompt: assignment,
        });
        if (parentRole === "orchestrator")
          await parent.setMetadata({ [deployedRolesKey]: { ...deployed, [role]: child.id } });
        return { text: `Native collaborator ${child.id} created for ${node.role}.`, structuredContent: { agentId: child.id, role: node.role } };
       } catch (error) {
         return { isError: true, text: String(error) };
       }
      });
    },
});
}

export function createCollaboratorFollowupTool(advertisedTeam: RoleNode[]) {
  return defineAgentTool({
    name: "ramblings_followup_collaborator",
    description: "Give a bounded follow-up to one of your idle, configured Ramblings collaborator sessions.",
    input: z.object({ agentId: z.string().min(1), assignment: z.string().trim().min(1) }),
    async execute({ agentId, assignment }, { agent, paseo }) {
      return collaborationSerial(agent.id, paseo, async () => {
       try {
        const parent = (await paseo.agents.ref(agent.id).refresh())?.agent;
        if (teamStopping(teamKey(agent)) || missionRunSchema.safeParse(parent?.metadata?.[missionRunKey]).data?.status === "cancelled")
          throw new Error("Mission cancelled; resume explicitly before delegating");
        const handle = paseo.agents.ref(agentId);
        const child = (await handle.refresh())?.agent;
        const parentRole = parent?.metadata?.[roleKey];
        const role = child?.metadata?.[roleKey];
        if (!parent || parent.archivedAt || parent.metadata?.[retiredExecutionKey] ||
          (parentRole !== "conductor" && parentRole !== "orchestrator") ||
          !child || child.archivedAt || child.metadata?.[retiredExecutionKey] || child.labels?.["paseo.parent-agent-id"] !== parent.id ||
          child.workspaceId !== parent.workspaceId || child.cwd !== parent.cwd ||
          typeof role !== "string" || role === "conductor" || role === "orchestrator")
          throw new Error("Select one of your own configured collaborators");
        await assertMissionAvailable(parent, paseo);
        if (parentRole === "conductor" && !["explorer", "librarian", "oracle"].includes(role))
          throw new Error("Conductor may only consult advisory roles");
        const workId = parent.metadata?.[workKey];
        if (parentRole === "orchestrator" && typeof workId === "string" && ["archived", "completed"].includes(showWork(parent.cwd, workId).status))
          throw new Error("Work Item is closed");
        const primary = nodeSchema.safeParse(parent.metadata?.[roleConfigKey]).data;
        if (primary) await checkPrimaryPolicy(primary, parent.cwd, paseo);
        const selected = parent.metadata?.[projectTeamKey];
        const manifest = parentRole === "orchestrator" ? deploymentNodes(parent) : undefined;
        const team = !manifest && selected ? readProjectTeam(parent.cwd) : undefined;
        if (team && (team.id !== selected || !team.overridden)) throw new Error("Selected project team is unavailable");
        const node = roleNode(role, manifest ?? team?.nodes ?? readTeam());
        const options = await checkWorkerPolicy(node, parent.cwd, paseo);
        if ((!manifest && JSON.stringify(node) !== JSON.stringify(advertisedTeam.find(member => member.role === role))) ||
          (manifest && z.record(z.string(), z.string()).safeParse(parent.metadata?.[deployedRolesKey]).data?.[role] !== child.id) ||
          JSON.stringify(node) !== JSON.stringify(child.metadata?.[roleConfigKey]) ||
          child.provider !== node.provider || child.model !== node.model ||
          (child.metadata?.[projectTeamKey] ?? null) !== (selected ?? null) ||
          (node.modeId && child.currentModeId !== node.modeId) || !matchesNativeWorkerOptions(options, child.options))
          throw new Error("Collaborator configuration changed; create a new session");
        if (child.status !== "idle" || child.pendingPermissions.length || child.backgroundWork?.count)
          throw new Error("Wait for the collaborator to finish");
        const queue = await handle.queue.list();
        if (queue.held || queue.items.length) throw new Error("Resolve the collaborator queue first");
        await handle.send(assignment, { activeTurnBehavior: "queue" });
        return { text: `Follow-up assigned to ${role}.`, structuredContent: { agentId, role } };
       } catch (error) { return { isError: true, text: String(error) }; }
      });
    },
  });
}
