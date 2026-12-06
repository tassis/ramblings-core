import { z } from "zod";
import { deployedRolesKey, deploymentErrorsKey, deploymentNodesKey, deploymentRootKey, deploymentAttemptKey, stagedMissionKey, executionAgentKey, executionTeamKey, pendingDeploymentKey, projectTeamKey, retiredExecutionKey, roleConfigKey, roleKey, teamSchema, type RoleNode, type teamHealthSchema } from "../shared/contract";
import { projectIdentity, readProjectTeam, readTeam, roleNode } from "./core";
import { checkWorkerPolicy, matchesNativeWorkerOptions } from "./permissions";
import type { PaseoAgent, PaseoApi } from "./paseo-types";
import { assertStoppedTeam } from "./team-stop";
import { assertTeamAvailable } from "./team-availability";

type Health = z.infer<typeof teamHealthSchema>;
type RoleHealth = Health["roles"][number];
const stringMap = z.record(z.string(), z.string());

export function deploymentNodes(root: PaseoAgent) {
  return parseSavedTeam(root.metadata?.[deploymentNodesKey]);
}

function parseSavedTeam(value: unknown) {
  if (value == null) return undefined;
  const parsed = teamSchema.safeParse(value);
  if (!parsed.success) throw new Error("Saved Team snapshot is invalid; resolve Team Health before execution");
  return parsed.data;
}

export function executionTeamSnapshot(metadata: PaseoAgent["metadata"]) {
  return parseSavedTeam(metadata?.[executionTeamKey] ?? metadata?.[deploymentNodesKey]);
}

export function reviewedDeploymentNodes(nodes: RoleNode[]) {
  return nodes.filter(node => node.role !== "conductor" && node.provider && node.model)
    .map(node => roleNode(node.role, nodes));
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
  const selected = manifest ?? (root.metadata?.[projectTeamKey] ? readProjectTeam(root.cwd).nodes : readTeam());
  const configured = manifest ?? reviewedDeploymentNodes(selected);
  const saved = stringMap.safeParse(root.metadata?.[deployedRolesKey]).data ?? {};
  const roles = await Promise.all(configured.map(node => roleHealth(root, node, node.role === "orchestrator" ? root.id : saved[node.role],
    !!manifest || node.role === "orchestrator" || !!saved[node.role], paseo, rootParent)));
  return { rootId: root.id, partial: roles.some(role => role.status !== "Ready" && role.status !== "Not deployed"), roles };
}

export async function verifyReviewedTeamReady(rootId: string, nodes: RoleNode[], paseo: PaseoApi, rootParent?: string) {
  const root = (await paseo.agents.ref(rootId).refresh())?.agent;
  if (!root || root.archivedAt) throw new Error("Orchestrator unavailable before Mission dispatch");
  await assertTeamAvailable(nodes, root.cwd, paseo);
  const requested = reviewedDeploymentNodes(nodes);
  const manifest = deploymentNodes(root);
  if (!manifest || manifest.length !== requested.length ||
      requested.some(node => JSON.stringify(manifest.find(member => member.role === node.role)) !== JSON.stringify(node)))
    throw new Error("Reviewed deployment manifest changed before Mission dispatch");
  const health = await inspectTeam(root, paseo, rootParent);
  if (health.partial) throw new Error(`Team not ready: ${health.roles.filter(role => role.status !== "Ready").map(role => `${role.role}: ${role.detail}`).join("; ")}`);
}

/** Reconcile the native sessions against the reviewed deployment manifest. */
export async function ensureTeamReady(root: PaseoAgent, nodes: RoleNode[], paseo: PaseoApi, rootParent?: string) {
  await assertTeamAvailable(nodes, root.cwd, paseo);
  const requested = reviewedDeploymentNodes(nodes);
  const lead = requested.find(node => node.role === "orchestrator");
  if (!lead) throw new Error("Configure an Orchestrator before deployment");
  const manifest = deploymentNodes(root);
  if (manifest && (manifest.length !== requested.length ||
      requested.some(node => JSON.stringify(manifest.find(member => member.role === node.role)) !== JSON.stringify(node))))
    throw new Error("Existing Team differs from the reviewed Team; explicitly deploy a new Team");
  const rootHealth = await roleHealth(root, lead, root.id, true, paseo, rootParent);
  if (rootHealth.status !== "Ready") throw new Error(`Orchestrator: ${rootHealth.detail}`);
  const handle = paseo.agents.ref(root.id);
  const saved = stringMap.safeParse(root.metadata?.[deployedRolesKey]).data ?? {};
  // Older executions may have native children but no deployment manifest.
  let cursor: string | undefined;
  const children: PaseoAgent[] = [];
  do {
    const page = await paseo.agents.list({ filter: { labels: { "paseo.parent-agent-id": root.id }, includeBackground: true }, page: { limit: 100, cursor } });
    children.push(...page.entries.map(entry => entry.agent));
    cursor = page.pageInfo.nextCursor ?? undefined;
  } while (cursor);
  for (const node of requested.filter(node => node.role !== "orchestrator")) {
    if (saved[node.role]) continue;
    const matching = children.filter(child => !child.archivedAt && !child.metadata?.[retiredExecutionKey] &&
      child.labels?.["paseo.parent-agent-id"] === root.id && child.metadata?.[roleKey] === node.role);
    if (matching.length > 1) throw new Error(`${node.role}: multiple native sessions; resolve Team Health before starting`);
    if (matching.length === 1) {
      const health = await roleHealth(root, node, matching[0].id, true, paseo);
      if (health.status !== "Ready") throw new Error(`${node.role}: ${health.detail}`);
      saved[node.role] = matching[0].id;
    }
  }
  await handle.setMetadata({ [deploymentNodesKey]: requested, [deployedRolesKey]: saved });
  for (const node of requested.filter(node => node.role !== "orchestrator")) {
    const latest = (await handle.refresh())?.agent;
    if (!latest) throw new Error("Orchestrator unavailable during deployment");
    const health = await roleHealth(latest, node, stringMap.safeParse(latest.metadata?.[deployedRolesKey]).data?.[node.role], true, paseo);
    if (health.status !== "Ready") {
      // Missing roles can be added without replacing a mismatched existing team.
      if (health.status === "Missing" || health.status === "Failed") {
        try { await recoverRole(latest, node, paseo); }
        catch { /* recoverRole records the role-specific failure for the final health check. */ }
      }
    }
  }
  const latest = (await handle.refresh())?.agent;
  if (!latest) throw new Error("Orchestrator unavailable after deployment");
  const health = await inspectTeam(latest, paseo, rootParent);
  if (health.partial) throw new Error(`Partial deployment: ${health.roles.filter(role => role.status !== "Ready").map(role => `${role.role}: ${role.detail}`).join("; ")}`);
  return latest;
}

export async function resolveHealthRoot(agent: PaseoAgent, paseo: PaseoApi) {
  if (agent.metadata?.[roleKey] === "orchestrator") return agent;
  if (agent.metadata?.[roleKey] !== "conductor") throw new Error("Select a Ramblings Conductor or Orchestrator");
  let id = agent.metadata?.[pendingDeploymentKey] ?? agent.metadata?.[executionAgentKey];
  if (!agent.metadata?.[pendingDeploymentKey]) {
    // Native creation can succeed before the Conductor's pointer write.
    const candidates: PaseoAgent[] = [];
    let cursor: string | undefined;
    do {
      const page = await paseo.agents.list({ filter: { labels: { "paseo.parent-agent-id": agent.id }, includeBackground: true }, page: { limit: 100, cursor } });
      candidates.push(...page.entries.map(entry => entry.agent).filter(candidate =>
        candidate.id !== id && !candidate.archivedAt && !candidate.metadata?.[retiredExecutionKey] &&
        candidate.labels?.["paseo.parent-agent-id"] === agent.id &&
        candidate.metadata?.[roleKey] === "orchestrator" &&
        (candidate.metadata?.[stagedMissionKey] || candidate.metadata?.[deploymentAttemptKey]) &&
        projectIdentity(candidate.cwd).id === projectIdentity(agent.cwd).id));
      cursor = page.pageInfo.nextCursor ?? undefined;
    } while (cursor);
    if (candidates.length > 1) throw new Error("Multiple partial deployments found; resolve the associated teams");
    if (candidates.length === 1) id = candidates[0].id;
  }
  if (typeof id !== "string") return undefined;
  const root = (await paseo.agents.ref(id).refresh())?.agent;
  if (!root || (root.metadata?.[retiredExecutionKey] && agent.metadata?.[pendingDeploymentKey] !== root.id) || projectIdentity(root.cwd).id !== projectIdentity(agent.cwd).id ||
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
        metadata: { [roleKey]: node.role, [roleConfigKey]: node, [deploymentRootKey]: root.id, ...(root.metadata?.[projectTeamKey] ? { [projectTeamKey]: root.metadata[projectTeamKey] } : {}) },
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
