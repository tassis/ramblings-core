import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { PaseoApi } from "./server/paseo-types";
import { draftingTool } from "./server/drafting";
import { registerMissionExecution } from "./server/mission";
import { currentContextTool } from "./server/context";
import { teamAvailability } from "./server/team-availability";
import { executionTeamSnapshot } from "./server/team-health";
import { assertCoreAvailable, coreStatus } from "./server/core-status";
import { createCollaborationTool, createCollaboratorFollowupTool } from "./server/collaboration";
import { checkPrimaryPolicy, checkWorkerPolicy, findWorkerSnapshot, matchesNativeWorkerOptions, nativeWorkerOptions, openCodeKnownOptions, requireExplicitWorkerPolicy, roleLaunchWrap } from "./server/permissions";
import {
  roleKey,
  roleOptOutKey,
  isManagedPrimary,
  roleConfigKey,
  deploymentRootKey,
  deploymentNodesKey,
  executionTeamKey,
  teamSchema,
  nodeSchema,
  workKey,
  teamRpc,
  coreStatusRpc,
  teamAvailabilityRpc,
  saveTeamRpc,
  workRpc,
  previewRpc,
  presetListRpc,
  presetReadRpc,
  presetSaveRpc,
  projectTeamKey,
  projectTeamRpc,
  projectTeamSaveRpc,
  projectTeamsRpc,
  legacyPresetsRpc,
  migratePresetRpc,
  permissionCheckRpc,
  prepareRestrictedProviderRpc,
  preparePrimaryProviderRpc,
  primaryDisabledTools,
  supportedProviders,
  changedBuiltInRoles,
  defaultRolePolicy,
  type RoleNode,
} from "./shared/contract";
import {
  binary,
  instructions,
  listWork,
  readAssets,
  readTeam,
  readTeamSnapshot,
  roleNode,
  conductorNode,
  saveTeam,
  listPresets,
  readPreset,
  savePreset,
  readProjectTeam,
  saveProjectTeam,
  listProjectTeams,
  legacyProjectPresets,
  migrateProjectPreset,
  normalizeRoleAccessChanges,
} from "./server/core";

export default function contribute(server: PluginServerContext) {
  server.handle(coreStatusRpc, async () => coreStatus());
  const missionExecution = registerMissionExecution(server);
  const harnessLabels: Record<string, string> = { opencode: "OC", omp: "OMP", pi: "Pi", codex: "Codex", claude: "Claude" };
  const profileLabel = (base: string, primary: boolean) => `${primary ? "Conductor" : "Worker"} · ${harnessLabels[base] ?? base}`;
  let reconcileLabels: Promise<void> | undefined;
  function reconcileManagedLabels(paseo: PaseoApi) {
    if (!reconcileLabels) {
      reconcileLabels = (async () => {
        const { config } = await paseo.config.get();
        const updates: Record<string, { label: string }> = {};
        for (const base of supportedProviders) {
          for (const kind of ["primary", "worker"] as const) {
            const id = `ramblings-${base}-${kind}`;
            const profile = config.providers[id];
            const primary = kind === "primary";
            const legacyLabel = `Ramblings ${base} ${primary ? "Primary" : "Worker"}`;
            if (profile?.extends !== base || profile.label !== legacyLabel) continue;
            const matchesPolicy = primary
              ? profile.paseoTools?.enabled !== false && primaryDisabledTools.every(tool => profile.paseoTools?.disabledTools?.includes(tool))
              : profile.paseoTools?.enabled === false;
            if (matchesPolicy) updates[id] = { label: profileLabel(base, primary) };
          }
        }
        if (Object.keys(updates).length) await paseo.config.patch({ providers: updates });
      })().finally(() => { reconcileLabels = undefined; });
    }
    return reconcileLabels;
  }
  server.handle(teamRpc, async (_, { paseo }) => {
    assertCoreAvailable();
    try {
      await reconcileManagedLabels(paseo);
    } catch (error) {
      console.warn("Ramblings could not update managed provider labels", error);
    }
    return { ...readTeamSnapshot(), ...readAssets() };
  });
  server.handle(saveTeamRpc, async ({ nodes }, { paseo }) => {
    return saveTeam(await prepareRoleAccess(nodes, readTeam(), paseo));
  });
  server.handle(projectTeamRpc, async ({ cwd }) => readProjectTeam(cwd));
  server.handle(teamAvailabilityRpc, async ({ cwd, nodes }, { paseo }) => teamAvailability(nodes, cwd, paseo));
  server.handle(projectTeamSaveRpc, async ({ cwd, nodes }, { paseo }) => {
    return saveProjectTeam(cwd, await prepareRoleAccess(nodes, readProjectTeam(cwd).nodes, paseo));
  });
  server.handle(projectTeamsRpc, async ({ cwd }) => listProjectTeams(cwd));
  server.handle(legacyPresetsRpc, async ({ cwd }) => legacyProjectPresets(cwd));
  server.handle(migratePresetRpc, async ({ cwd, name, destination }) => migrateProjectPreset(cwd, name, destination));
  async function preparePrimary(provider: string, paseo: PaseoApi) {
    const id = `ramblings-${provider}-primary`;
    const { config } = await paseo.config.get();
    const existing = config.providers[id];
    if (!existing) {
      const catalog = await paseo.providers.snapshot();
      if (!catalog.entries.some(entry => entry.provider === provider && entry.enabled && entry.status === "ready"))
        throw new Error("Selected base provider is unavailable");
      await paseo.config.patch({ providers: { [id]: {
        extends: provider, label: profileLabel(provider, true), paseoTools: { enabled: true, disabledTools: [...primaryDisabledTools] },
      } } });
    } else if (existing.extends !== provider || existing.paseoTools?.enabled === false ||
      !primaryDisabledTools.every(tool => existing.paseoTools?.disabledTools?.includes(tool))) {
      throw new Error("Existing primary provider does not have the required restrictions");
    }
    return id;
  }
  server.handle(preparePrimaryProviderRpc, async ({ provider }, { paseo }) => preparePrimary(provider, paseo));
  async function prepareRestricted(provider: string, paseo: PaseoApi) {
    const id = `ramblings-${provider}-worker`;
    const { config } = await paseo.config.get();
    const existing = config.providers[id];
    if (existing) {
      if (existing.extends !== provider || existing.paseoTools?.enabled !== false)
        throw new Error("Existing Ramblings worker provider does not have the required configuration");
    } else {
      const catalog = await paseo.providers.snapshot();
      if (!catalog.entries.some(entry => entry.provider === provider && entry.enabled && entry.status === "ready"))
        throw new Error("Selected provider is not available on this host");
      await paseo.config.patch({ providers: { [id]: { extends: provider, label: profileLabel(provider, false), paseoTools: { enabled: false } } } });
    }
    return id;
  }
  server.handle(prepareRestrictedProviderRpc, async ({ provider }, { paseo }) => prepareRestricted(provider, paseo));
  async function prepareRoleAccess(nodes: RoleNode[], previous: RoleNode[], paseo: PaseoApi) {
    const changed = new Set(changedBuiltInRoles(nodes, previous).map(node => node.role));
    const normalized = normalizeRoleAccessChanges(nodes, previous);
    for (const node of normalized) {
      if (!changed.has(node.role)) continue;
      const original = nodes.find(entry => entry.role === node.role)!;
      if (node.permissionPolicy === "managed-orchestration" && supportedProviders.includes(node.provider)) {
        node.provider = await preparePrimary(node.provider, paseo);
        if (original.provider !== "opencode") node.modeId = original.modeId;
        continue;
      }
      const base = node.provider.replace(/^ramblings-(opencode|omp|pi)-(primary|worker)$/, "$1");
      if (["opencode", "omp", "pi"].includes(base) && node.permissionPolicy?.startsWith("known-tool-")) {
        node.provider = await prepareRestricted(base, paseo);
        Object.assign(node, defaultRolePolicy(node.role, base));
      } else if (["opencode", "ramblings-opencode-worker", "ramblings-opencode-primary"].includes(node.provider)) {
        node.provider = node.permissionPolicy === "managed-orchestration"
          ? await preparePrimary("opencode", paseo)
          : await prepareRestricted("opencode", paseo);
      } else if (node.permissionPolicy === "managed-orchestration") {
        node.modeId = original.modeId;
      } else if (node.provider && node.permissionPolicy?.startsWith("known-tool-")) {
        const { config } = await paseo.config.get();
        const profile = config.providers[node.provider];
        if (typeof profile?.extends !== "string" || !["opencode", "omp", "pi"].includes(profile.extends) || profile.paseoTools?.enabled !== false)
          throw new Error(`${node.role} requires a supported worker harness for its fixed role access`);
        Object.assign(node, defaultRolePolicy(node.role, profile.extends));
      }
    }
    return normalized;
  }
  server.handle(permissionCheckRpc, async ({ cwd, node }, { paseo }) => {
    try {
      requireExplicitWorkerPolicy(node);
      if (node.permissionPolicy === "approval-gated") {
        await checkWorkerPolicy(node, cwd, paseo);
        return { status: "configured" as const, detail: "OMP Always Ask and disabled Paseo host tools configured. This requires approval for write and exec; it is not read-only." };
      }
      await checkPrimaryPolicy(node, cwd, paseo);
      if (node.permissionPolicy === "managed-orchestration")
        return { status: "configured" as const, detail: "Primary profile disables unrestricted Paseo mutations; native harness permissions still apply." };
      const options = await nativeWorkerOptions(node, cwd, paseo);
      const wrap = await roleLaunchWrap(node, cwd, paseo);
      if (options && wrap && node.permissionPolicy?.startsWith("known-tool-"))
        return { status: "configured" as const, detail: "Native worker guard and disabled Paseo host tools configured. This restricts model tool calls, not operating-system access." };
      if (options) return { status: "configured" as const, detail: node.permissionPolicy?.startsWith("known-tool-")
        ? "Known OpenCode tools are restricted. Unlisted extensions are not covered; this is not host isolation."
        : "Native restricted provider options and disabled Paseo tool catalog are configured. This is not independent host isolation." };
      return wrap
        ? { status: "configured" as const, detail: "Required launcher and disabled Paseo tool catalog are configured. Runtime isolation must be verified separately." }
        : { status: "native" as const, detail: "Native permissions only. Ramblings does not enforce an independent execution boundary." };
    } catch (error) {
      return { status: "blocked" as const, detail: String(error) };
    }
  });
  server.handle(presetListRpc, async ({ cwd }) => listPresets(cwd));
  server.handle(presetReadRpc, async ({ name, cwd }) => readPreset(name, cwd));
  server.handle(presetSaveRpc, async ({ name, team, cwd }) =>
    savePreset(name, team, cwd),
  );
  server.handle(workRpc, async ({ cwd }) => listWork(cwd));
  server.handle(previewRpc, async ({ cwd, role, workId, projectTeam }) => {
    const nodes = projectTeam ? readProjectTeam(cwd).nodes : readTeam();
    return { text: instructions(roleNode(role, nodes), cwd, workId, nodes) };
  });
  server.addHook("agent.create.before", async ({ request }, context) => {
    const managedPrimary = isManagedPrimary(request.config.provider);
    const explicit = request.metadata?.[roleKey];
    if (managedPrimary && typeof explicit !== "string" && request.metadata?.[roleOptOutKey] === true)
      throw new Error("Choose a native provider to start without a Ramblings role");
    const role = typeof explicit === "string" ? explicit : managedPrimary ? "conductor" : undefined;
    if (typeof role !== "string") return;
    assertCoreAvailable();
    if (role === "conductor" && request.config.provider === "pi")
      throw new Error("Pi Conductor is not yet supported; choose OpenCode or OMP");
    if (role === "conductor" && ["opencode", "omp"].includes(request.config.provider)) {
      const model = request.config.model;
      if (!model) throw new Error("Select a model before starting a managed Conductor");
      const provider = await preparePrimary(request.config.provider, context.paseo);
      const catalog = await context.paseo.providers.listModels(provider, { cwd: request.config.cwd });
      if (catalog.error || !catalog.models?.some(entry => entry.id === model && entry.isSelectable !== false))
        throw new Error(`Selected model ${model} is unavailable on the managed Conductor provider; select it directly in the model menu`);
      request = { ...request, config: { ...request.config, provider } };
    }
    const projectTeam = request.metadata?.[projectTeamKey];
    const selectedTeam = (projectTeam && !request.metadata?.[deploymentRootKey]) || role === "conductor"
      ? readProjectTeam(request.config.cwd)
      : undefined;
    if (
      projectTeam && selectedTeam && !request.metadata?.[deploymentRootKey] &&
      (selectedTeam.id !== projectTeam || !selectedTeam.overridden)
    )
      throw new Error(
        "Selected Ramblings team belongs to a different project or no longer exists",
      );
    const customConductor = role === "conductor" && !supportedProviders.includes(request.config.provider);
    const deploymentRoot = request.metadata?.[deploymentRootKey];
    let deploymentTeam: RoleNode[] | undefined;
    if (typeof deploymentRoot === "string") {
      const root = (await context.paseo.agents.ref(deploymentRoot).refresh())?.agent;
      if (!root || root.archivedAt || root.metadata?.[roleKey] !== "orchestrator" ||
          root.cwd !== request.config.cwd || root.workspaceId !== request.workspaceId ||
          (root.metadata?.[projectTeamKey] ?? null) !== (projectTeam ?? null))
        throw new Error("Reviewed deployment root is unavailable or inconsistent");
      deploymentTeam = teamSchema.parse(root.metadata?.[deploymentNodesKey]);
    }
    const node = role === "conductor"
      ? conductorNode(request.config.provider, request.config.model ?? "", customConductor)
      : roleNode(role, deploymentTeam ?? selectedTeam?.nodes);
    const expected = request.metadata?.[roleConfigKey];
    if (expected !== undefined && JSON.stringify(nodeSchema.parse(expected)) !== JSON.stringify(node))
      throw new Error("Role configuration changed during agent creation; refresh the team");
    if (role !== "conductor" && (
      request.config.provider !== node.provider ||
      request.config.model !== node.model
    ))
      throw new Error(
        "Select the configured Ramblings provider and model before starting",
      );
    requireExplicitWorkerPolicy(node);
    if (node.permissionPolicy === "approval-gated") await checkWorkerPolicy(node, request.config.cwd, context.paseo);
    const primaryBase = node.permissionPolicy === "managed-orchestration" ? await checkPrimaryPolicy(node, request.config.cwd, context.paseo) : undefined;
    const discussionOptions = role === "conductor" && primaryBase === "opencode" ? openCodeKnownOptions(true, true) : undefined;
    if (discussionOptions) node.modeId = "plan";
    if (role === "conductor" && primaryBase === "omp") node.modeId = "ask";
    const options = node.permissionPolicy?.startsWith("restricted-") || node.permissionPolicy?.startsWith("known-tool-")
      ? await nativeWorkerOptions(node, request.config.cwd, context.paseo) : undefined;
    if (node.permissionPolicy && node.permissionPolicy !== "native")
      await roleLaunchWrap(node, request.config.cwd, context.paseo);
    return {
      ...request,
      config: {
        ...request.config,
        ...(node.modeId ? { modeId: node.modeId } : {}),
        ...(options || discussionOptions ? { providerOptions: options ?? discussionOptions } : {}),
        ...(options || node.permissionPolicy === "approval-gated" ? { toolPolicy: undefined, mcpServers: {} } : {}),
      },
      metadata: { ...request.metadata, [roleKey]: role, ...(role === "conductor" ? { [projectTeamKey]: selectedTeam?.overridden ? selectedTeam.id : null } : {}), [roleConfigKey]: node },
    };
  });
  server.addHook("agent.open.before", async ({ request }, context) => {
    const role = request.metadata[roleKey];
    if (typeof role !== "string") return;
    if (request.purpose === "history") {
      const saved = nodeSchema.safeParse(request.metadata[roleConfigKey]).data;
      if (!saved) return;
      if (!saved.permissionPolicy || saved.permissionPolicy === "native" || saved.permissionPolicy === "managed-orchestration") return;
      const wrap = await roleLaunchWrap(saved, request.cwd, context.paseo, request.agentId);
      return wrap ? { ...request, wrap } : undefined;
    }
    assertCoreAvailable();
    if (role === "conductor" && ["omp", "pi"].includes(request.provider))
      throw new Error("Create a managed Conductor to apply the required discussion access; the previous session remains available in history");
    const saved = request.metadata[roleConfigKey];
    const projectTeam = request.metadata[projectTeamKey];
    const snapshot = role === "orchestrator"
      ? executionTeamSnapshot(request.metadata)
      : undefined;
    const selectedTeam = projectTeam && !snapshot && !request.metadata[deploymentRootKey] ? readProjectTeam(request.cwd) : undefined;
    if (selectedTeam && (selectedTeam.id !== projectTeam || !selectedTeam.overridden) &&
        !request.metadata[executionTeamKey] && !request.metadata[deploymentNodesKey] && !request.metadata[deploymentRootKey])
      throw new Error("Selected Ramblings project team is unavailable");
    const node = role === "conductor"
      ? conductorNode(request.provider, saved === undefined ? "" : nodeSchema.parse(saved).model, !supportedProviders.includes(request.provider))
      :
      saved === undefined
        ? roleNode(role, snapshot ?? selectedTeam?.nodes)
        : nodeSchema.parse(saved);
    if (node.role !== role)
      throw new Error("Saved Ramblings role differs from selection");
    if (request.provider !== node.provider)
      throw new Error("Ramblings role provider differs from this session");
    requireExplicitWorkerPolicy(node);
    if (node.permissionPolicy === "approval-gated") {
      await checkWorkerPolicy(node, request.cwd, context.paseo);
      if (request.reason !== "create") {
        const current = await findWorkerSnapshot(request.agentId, context.paseo);
        if (current?.currentModeId !== "ask") throw new Error("OMP approval mode changed; restore Always Ask or replace the worker");
      }
    }
    const primaryBase = node.permissionPolicy === "managed-orchestration" ? await checkPrimaryPolicy(node, request.cwd, context.paseo) : undefined;
    if (role === "conductor" && primaryBase === "opencode" && request.reason !== "create") {
      const current = await findWorkerSnapshot(request.agentId, context.paseo);
      if (!current || current.currentModeId !== "plan" ||
          !matchesNativeWorkerOptions(openCodeKnownOptions(true, true), current.options))
        throw new Error("Managed Conductor requires Plan mode and its read-only native options; create a new Conductor");
    }
    if (role === "conductor" && primaryBase === "omp" && request.reason !== "create") {
      const current = await findWorkerSnapshot(request.agentId, context.paseo);
      if (!current || current.currentModeId !== "ask")
        throw new Error("Managed OMP Conductor requires Always Ask mode; create a new Conductor");
    }
    if (node.permissionPolicy?.startsWith("restricted-") || node.permissionPolicy?.startsWith("known-tool-")) {
      const options = await nativeWorkerOptions(node, request.cwd, context.paseo);
      if (request.reason !== "create") {
        const current = await findWorkerSnapshot(request.agentId, context.paseo);
        if (!current || (node.modeId && current.currentModeId !== node.modeId) || !matchesNativeWorkerOptions(options, current.options))
          throw new Error("Restricted worker options changed; replace the session before continuing");
      }
    }
    const wrap = node.permissionPolicy && node.permissionPolicy !== "native"
      ? await roleLaunchWrap(node, request.cwd, context.paseo, request.agentId) : undefined;
    if (wrap && request.wrap && JSON.stringify(wrap) !== JSON.stringify(request.wrap))
      throw new Error("Conflicting execution wrappers; refusing isolated worker launch");
    const workId = request.metadata[workKey];
    const nodes = snapshot ?? selectedTeam?.nodes ?? readTeam();
    return {
      ...request,
      ...(wrap ? { wrap } : {}),
      env: {
        ...request.env,
        RAMBLINGS_OWNER: "paseo",
        RAMBLINGS_BIN: binary(),
      },
      appendSystemPrompt: [
        ...(request.appendSystemPrompt ?? []),
        instructions(
          node,
          request.cwd,
          role !== "conductor" && role !== "orchestrator" && typeof workId === "string" ? workId : undefined,
          nodes,
        ),
      ],
      tools:
        role === "conductor" ? [...request.tools, currentContextTool, draftingTool, createCollaborationTool(nodes), createCollaboratorFollowupTool(nodes)] :
        role === "orchestrator" ? [...request.tools, currentContextTool, missionExecution.pauseTool, createCollaborationTool(nodes), createCollaboratorFollowupTool(nodes)] : request.tools,
    };
  });
  return missionExecution.cleanup;
}
