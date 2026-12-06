import { z } from "zod";
import { deployedRolesKey, deploymentErrorsKey, deploymentNodesKey, executionAgentKey, pendingDeploymentKey, projectTeamKey, retiredExecutionKey, roleConfigKey, roleKey, teamSchema, type RoleNode, type teamHealthSchema } from "../shared/contract";
import { readProjectTeam, readTeam, roleNode } from "./core";
import { checkWorkerPolicy, matchesNativeWorkerOptions } from "./permissions";
import type { PaseoAgent, PaseoApi } from "./paseo-types";
import { assertStoppedTeam } from "./team-stop";

type Health = z.infer<typeof teamHealthSchema>;
type RoleHealth = Health["roles"][number];
const stringMap = z.record(z.string(), z.string());

export function deploymentNodes(root: PaseoAgent) {
  return teamSchema.safeParse(root.metadata?.[deploymentNodesKey]).data;
}

export async function roleHealth(root: PaseoAgent, node: RoleNode, id: string | undefined, required: boolean, paseo: PaseoApi, rootParent?: string): Promise<RoleHealth> {
  const result = (status: RoleHealth["status"], detail: string, canRecover = false): RoleHealth =>
    ({ role: node.role, agentId: id, status, detail, canRecover });
  const failure = stringMap.safeParse(root.metadata?.[deploymentErrorsKey]).data?.[node.role];
  if (!id) return result(failure ? "Failed" : required ? "Missing" : "Not deployed", failure ?? (required ? "Required role has no native session" : "Created only when assigned"), required);
  let candidate: PaseoAgent | undefined;
  try {
    candidate = (await paseo.agents.ref(id).refresh())?.agent;
    if (!candidate) {
      let cursor: string | undefined;
      do {
        const page = await paseo.agents.list({ filter: { includeArchived: true, includeBackground: true }, page: { limit: 100, cursor } });
        candidate = page.entries.find(entry => entry.agent.id === id)?.agent;
        cursor = page.pageInfo.nextCursor ?? undefined;
      } while (!candidate && cursor);
    }
  } catch (error) {
    return result("Failed", String(error));
  }
  if (!candidate) return result("Missing", "Recorded native session is unavailable", true);
  if (candidate.archivedAt) return result("Archived", "Native session was archived", node.role !== "orchestrator");
  const isRoot = node.role === "orchestrator";
  const expectedParent = isRoot ? rootParent : root.id;
  const mismatch = candidate.metadata?.[retiredExecutionKey] ? "Session has been replaced" :
    candidate.cwd !== root.cwd ? "Project directory differs" :
    candidate.workspaceId !== root.workspaceId ? "Implementation workspace differs" :
    expectedParent && candidate.labels?.["paseo.parent-agent-id"] !== expectedParent ? "Native parent differs" :
    candidate.metadata?.[roleKey] !== node.role ? `Expected role ${node.role}` :
    candidate.provider !== node.provider ? `Expected provider ${node.provider}, got ${candidate.provider}` :
    candidate.model !== node.model ? `Expected model ${node.model}, got ${candidate.model}` :
    node.modeId && candidate.currentModeId !== node.modeId ? `Expected mode ${node.modeId}, got ${candidate.currentModeId}` :
    JSON.stringify(candidate.metadata?.[roleConfigKey]) !== JSON.stringify(node) ? "Saved role configuration differs" :
    (candidate.metadata?.[projectTeamKey] ?? null) !== (root.metadata?.[projectTeamKey] ?? null) ? "Project team scope differs" : undefined;
  const canReplace = !isRoot && candidate.cwd === root.cwd && candidate.workspaceId === root.workspaceId &&
    candidate.labels?.["paseo.parent-agent-id"] === root.id && candidate.status === "idle" &&
    !candidate.pendingPermissions.length && !candidate.backgroundWork?.count;
  if (mismatch) return result("Mismatch", mismatch, canReplace);
  try {
    const expected = await checkWorkerPolicy(node, root.cwd, paseo);
    if (!matchesNativeWorkerOptions(expected, candidate.options))
      return result("Mismatch", "Native permission options differ from configured policy", canReplace);
  } catch (error) {
    return result("Mismatch", String(error));
  }
  if (candidate.pendingPermissions.length) return result("Permission needed", "Resolve native permission requests");
  if (candidate.status === "error") return result("Failed", candidate.lastError ?? "Native startup failed", true);
  if (candidate.status === "closed") return result("Closed", "Native session is closed", true);
  if (candidate.status === "initializing") return result("Starting", "Native session is initializing");
  if (candidate.status === "running" || candidate.activeTurn || candidate.backgroundWork?.count) return result("Running", "Native work is in progress");
  if (candidate.status !== "idle") return result("Failed", `Unexpected native status: ${candidate.status}`);
  try {
    const queue = await paseo.agents.ref(id).queue.list();
    if (queue.held || queue.items.length) return result("Running", "Native queue is not empty");
  } catch (error) {
    return result("Failed", `Native queue unavailable: ${String(error)}`, true);
  }
  return result("Ready", "Native session and configured policy verified");
}

export async function inspectTeam(root: PaseoAgent, paseo: PaseoApi, rootParent?: string): Promise<Health> {
  const manifest = deploymentNodes(root);
  const selected = root.metadata?.[projectTeamKey] ? readProjectTeam(root.cwd).nodes : readTeam();
  const configured = manifest ?? selected.filter(node => node.role !== "conductor" && node.provider && node.model).map(node => roleNode(node.role, selected));
  const saved = stringMap.safeParse(root.metadata?.[deployedRolesKey]).data ?? {};
  const roles = await Promise.all(configured.map(node => roleHealth(root, node, node.role === "orchestrator" ? root.id : saved[node.role],
    !!manifest || node.role === "orchestrator" || !!saved[node.role], paseo, rootParent)));
  return { rootId: root.id, partial: roles.some(role => role.status !== "Ready" && role.status !== "Not deployed"), roles };
}

export async function resolveHealthRoot(agent: PaseoAgent, paseo: PaseoApi) {
  if (agent.metadata?.[roleKey] === "orchestrator") return agent;
  if (agent.metadata?.[roleKey] !== "conductor") throw new Error("Select a Ramblings Conductor or Orchestrator");
  const id = agent.metadata?.[pendingDeploymentKey] ?? agent.metadata?.[executionAgentKey];
  if (typeof id !== "string") return undefined;
  const root = (await paseo.agents.ref(id).refresh())?.agent;
  if (!root || root.metadata?.[retiredExecutionKey] || root.cwd !== agent.cwd ||
      root.metadata?.[roleKey] !== "orchestrator" || root.labels?.["paseo.parent-agent-id"] !== agent.id)
    throw new Error("Associated implementation session is unavailable or inconsistent");
  return root;
}

export async function recoverRole(root: PaseoAgent, node: RoleNode, paseo: PaseoApi) {
  const lead = paseo.agents.ref(root.id);
  const saved = stringMap.safeParse(root.metadata?.[deployedRolesKey]).data ?? {};
  const errors = stringMap.safeParse(root.metadata?.[deploymentErrorsKey]).data ?? {};
  const id = node.role === "orchestrator" ? root.id : saved[node.role];
  const health = await roleHealth(root, node, id, true, paseo);
  if (health.status === "Ready") return;
  if (!health.canRecover) throw new Error(`${node.role}: ${health.detail}`);
  try {
    await checkWorkerPolicy(node, root.cwd, paseo);
    const current = id ? (await paseo.agents.ref(id).refresh())?.agent : undefined;
    if (current && !current.archivedAt) {
      if (current.cwd !== root.cwd || current.workspaceId !== root.workspaceId ||
          (node.role !== "orchestrator" && current.labels?.["paseo.parent-agent-id"] !== root.id))
        throw new Error("Recorded session identity differs; no unrelated session was changed");
      await assertStoppedTeam(current, paseo);
    }
    let replacementId: string | undefined;
    if (current && !current.archivedAt && (health.status === "Closed" || health.status === "Failed")) {
      await paseo.agents.ref(current.id).reload();
    } else {
      if (node.role === "orchestrator") throw new Error("The original Orchestrator must be reopened, not replaced");
      if (!root.workspaceId || root.archivedAt) throw new Error("The original implementation workspace is unavailable");
      const child = await paseo.workspaces.ref(root.workspaceId).agents.create({
        parent: lead, title: node.role,
        idempotencyKey: !id && deploymentNodes(root) ? `ramblings-deploy:${root.id}:${node.role}:initial` : `ramblings-role-recover:${root.id}:${node.role}:${id ?? "initial"}`,
        config: { provider: `${node.provider}/${node.model}`, ...(node.modeId ? { modeId: node.modeId } : {}) },
        metadata: { [roleKey]: node.role, [roleConfigKey]: node, ...(root.metadata?.[projectTeamKey] ? { [projectTeamKey]: root.metadata[projectTeamKey] } : {}) },
      });
      replacementId = child.id;
    }
    const updated = (await lead.refresh())?.agent;
    if (!updated) throw new Error("Implementation session unavailable after recovery");
    let verified = await roleHealth(updated, node, replacementId ?? id, true, paseo);
    if (replacementId && (verified.status === "Closed" || (verified.status === "Failed" && verified.canRecover))) {
      const replacement = (await paseo.agents.ref(replacementId).refresh())?.agent;
      if (replacement && !replacement.archivedAt) {
        await assertStoppedTeam(replacement, paseo);
        await paseo.agents.ref(replacementId).reload();
        verified = await roleHealth(updated, node, replacementId, true, paseo);
      }
    }
    if (verified.status !== "Ready") throw new Error(verified.detail);
    if (replacementId) {
      if (current && !current.archivedAt && replacementId !== current.id)
        await paseo.agents.ref(current.id).setMetadata({ [retiredExecutionKey]: true });
      saved[node.role] = replacementId;
      await lead.setMetadata({ [deployedRolesKey]: saved });
    }
    delete errors[node.role];
    await lead.setMetadata({ [deploymentErrorsKey]: errors });
  } catch (error) {
    errors[node.role] = String(error);
    await lead.setMetadata({ [deploymentErrorsKey]: errors });
    throw error;
  }
}
