import { useEffect, useRef, useState } from "react";
import { Modal, Icon, ProviderIcon, SettingsSelect, copyText } from "@getpaseo/plugin/client/ui";
import { WorkEditorFields, type WorkEditorValue } from "./work-editor";
import { TeamDashboard } from "./team-dashboard";
import { MissionList, MissionSection, MissionEntry, MissionDetailHeader, StatusLight, statusColor } from "./missions-panel";
import { MissionReviewDetails } from "./mission-review";
import { QueueReorderHandle } from "./queue-reorder";
import { missionStartBlocker, missionStatus, type MissionWork } from "../shared/mission-state";
import { ActivityIndicator, Animated, Modal as NativeModal, View, Text, Pressable, ScrollView, TextInput } from "react-native";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  useAgent,
  useAgents,
  usePaseo,
  useRpc,
  useWorkspace,
  useWorkspaceLayout,
  type PluginWorkspacePanelProps,
  type PluginAgentPanelProps,
} from "@getpaseo/plugin/client";
import {
  teamRpc,
  teamAvailabilityRpc,
  saveTeamRpc,
  workRpc,
  previewRpc,
  roleKey,
  workKey,
  defaultTeam,
  defaultRolePolicy,
  roleSkills,
  changedBuiltInRoles,
  isBuiltInRole,
  builtInRoleHarnesses,
  roleCapabilities,
  supportedProviders,
  portableTeamSchema,
  presetNameSchema,
  presetListRpc,
  presetReadRpc,
  presetSaveRpc,
  legacyPresetsRpc,
  migratePresetRpc,
  deployPresetRpc,
  teamHealthRpc,
  recoverRoleRpc,
  abandonDeploymentRpc,
  pendingDeploymentKey,
  permissionCheckRpc,
  prepareRestrictedProviderRpc,
  preparePrimaryProviderRpc,
  retiredExecutionKey,
  activatePresetRpc,
  projectTeamRpc,
  projectTeamSaveRpc,
  missionControlRpc,
  missionExecutionsRpc,
  missionPreferenceRpc,
  missionHandoffRpc,
  missionReviewRpc,
  missionQueueRpc,
  executionAgentKey,
  workBindRpc,
  workLifecycleRpc,
  missionConfirmRpc,
  missionRunKey,
  missionRunSchema,
  type RoleNode,
  draftEditRpc,
  objectiveSchema,
  pendingTaskSchema,
} from "../shared/contract";

export function TeamPanel(
  props: (PluginWorkspacePanelProps | PluginAgentPanelProps) & { openReview?: (params: { agentId: string; workId: string; workspaceId: string }) => void },
) {
  const { theme, layout, workspaceId } = props;
  const cwd = useWorkspace(workspaceId, (w) => w.directory);
  const paseo = usePaseo();
  const rpcTeam = useRpc(teamRpc);
  const rpcSave = useRpc(saveTeamRpc);
  const rpcProject = useRpc(projectTeamRpc);
  const rpcProjectSave = useRpc(projectTeamSaveRpc);
  const rpcMission = useRpc(missionControlRpc);
  const rpcExecutions = useRpc(missionExecutionsRpc);
  const rpcPreference = useRpc(missionPreferenceRpc);
  const rpcHandoff = useRpc(missionHandoffRpc);
  const rpcReviewMission = useRpc(missionReviewRpc);
  const rpcQueue = useRpc(missionQueueRpc);
  const rpcBind = useRpc(workBindRpc);
  const rpcLifecycle = useRpc(workLifecycleRpc);
  const rpcConfirm = useRpc(missionConfirmRpc);
  const rpcDraftEdit = useRpc(draftEditRpc);
  const rpcWork = useRpc(workRpc);
  const rpcPreview = useRpc(previewRpc);
  const rpcPresetList = useRpc(presetListRpc);
  const rpcPresetRead = useRpc(presetReadRpc);
  const rpcPresetSave = useRpc(presetSaveRpc);
  const rpcDeploy = useRpc(deployPresetRpc);
  const rpcHealth = useRpc(teamHealthRpc);
  const rpcRecoverRole = useRpc(recoverRoleRpc);
  const rpcAbandonDeployment = useRpc(abandonDeploymentRpc);
  const rpcPermissionCheck = useRpc(permissionCheckRpc);
  const rpcPrepareProvider = useRpc(prepareRestrictedProviderRpc);
  const rpcPreparePrimary = useRpc(preparePrimaryProviderRpc);
  const rpcActivate = useRpc(activatePresetRpc);
  const cache = useQueryClient();
  const team = useQuery({
    queryKey: ["ramblings-team", props.host.id],
    queryFn: () => rpcTeam({}),
  });
  const savedScope = props.tab.state as { projectMode?: boolean } | undefined;
  const configurationKey = ["ramblings-current-configuration", props.host.id, cwd ?? workspaceId];
  type ConfigurationState = { projectMode: boolean; draft: RoleNode[] | null };
  const initialConfiguration: ConfigurationState = { projectMode: savedScope?.projectMode ?? true, draft: null };
  const configuration = useQuery({
    queryKey: configurationKey,
    queryFn: () => initialConfiguration,
    initialData: initialConfiguration,
    enabled: false,
    gcTime: Infinity,
  }).data;
  const { projectMode, draft } = configuration;
  const setProjectMode = (project: boolean) => cache.setQueryData<ConfigurationState>(configurationKey, current => ({ ...(current ?? initialConfiguration), projectMode: project }));
  const setDraft = (update: RoleNode[] | null | ((current: RoleNode[] | null) => RoleNode[] | null)) =>
    cache.setQueryData<ConfigurationState>(configurationKey, current => ({
      ...(current ?? initialConfiguration),
      draft: typeof update === "function" ? update(current?.draft ?? null) : update,
    }));
  const savedView = props.tab.state as { mode?: string; selected?: string } | undefined;
  const mode = "graph";
  const [overlay, setOverlay] = useState(false);
  const [drawerVisible, setDrawerVisible] = useState(false);
  const [panelWidth, setPanelWidth] = useState(0);
  const drawerSlide = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (overlay) setDrawerVisible(true);
    const animation = Animated.timing(drawerSlide, { toValue: overlay ? 0 : 1, duration: 180, useNativeDriver: false });
    animation.start(({ finished }) => {
      if (finished && !overlay) setDrawerVisible(false);
    });
    return () => animation.stop();
  }, [overlay, drawerSlide]);
  const workspaceLayout = useWorkspaceLayout(workspaceId);
  const projectTeam = useQuery({
    queryKey: ["ramblings-project-team", props.host.id, cwd],
    queryFn: () => rpcProject({ cwd: cwd! }),
    enabled: !!cwd,
  });
  const works = useQuery({
    queryKey: ["ramblings-work", props.host.id, cwd],
    queryFn: () => rpcWork({ cwd: cwd! }),
    enabled: !!cwd,
    refetchInterval: 3000,
    notifyOnChangeProps: ["data", "error"],
  });
  const preferenceKey = ["ramblings-mission-preference", props.host.id, cwd];
  const preference = useQuery({
    queryKey: preferenceKey,
    queryFn: () => rpcPreference({ cwd: cwd! }),
    enabled: !!cwd,
    refetchInterval: 3000,
    notifyOnChangeProps: ["data", "error"],
  });
  const changePreference = useMutation({
    mutationFn: (enabled: boolean) => rpcPreference({ cwd: cwd!, enabled }),
    onSuccess: value => cache.setQueryData(preferenceKey, value),
    onError: error => setError(String(error)),
  });
  const providers = useQuery({
    queryKey: ["ramblings-providers", props.host.id, cwd],
    queryFn: () => paseo.providers.snapshot(cwd ? { cwd } : {}),
    enabled: !!cwd,
  });
  const [editing, setEditing] = useState<string | null>(null);
  const [showAdvancedPolicy, setShowAdvancedPolicy] = useState(false);
  useEffect(() => setShowAdvancedPolicy(false), [editing]);
  const [filter, setFilter] = useState("");
  const [modelPicker, setModelPicker] = useState(false);
  const [pickerProvider, setPickerProvider] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(savedView?.selected ?? null);
  const [missionListFilter, setMissionListFilter] = useState("All");
  const [missionHistoryPage, setMissionHistoryPage] = useState(0);
  const [expandedSections, setExpandedSections] = useState<Record<string, boolean>>({});
  const sectionState = (workId: string, section: string) => {
    const key = `${workId}:${section}`;
    return {
      open: expandedSections[key] ?? false,
      onToggle: (open: boolean) => setExpandedSections(previous => ({ ...previous, [key]: open })),
    };
  };
  const [preview, setPreview] = useState("");
  const [error, setError] = useState("");
  const [presetName, setPresetName] = useState("");
  const [portableText, setPortableText] = useState("");
  const [showPresets, setShowPresets] = useState(false);
  const [presetSource, setPresetSource] = useState<"project" | "user" | "builtin">(projectMode ? "project" : "user");
  const [presetFilter, setPresetFilter] = useState("");
  const [showAddRole, setShowAddRole] = useState(false);
  const [showSave, setShowSave] = useState(false);
  const [saveKind, setSaveKind] = useState<"current" | "named">("current");
  const [saveToProject, setSaveToProject] = useState(projectMode);
  const [exchangeMode, setExchangeMode] = useState<"import" | "export" | null>(null);
  const [presetBusy, setPresetBusy] = useState(false);
  const [presetError, setPresetError] = useState("");
  const rpcLegacyPresets = useRpc(legacyPresetsRpc);
  const rpcMigratePreset = useRpc(migratePresetRpc);
  const legacyPresets = useQuery({
    queryKey: ["ramblings-legacy-presets", props.host.id, cwd],
    queryFn: () => rpcLegacyPresets({ cwd: cwd! }),
    enabled: showPresets && !!cwd,
  });
  const [migrationDestination, setMigrationDestination] = useState("");
  async function migrateLegacy(name?: string) {
    setPresetBusy(true);
    setPresetError("");
    try {
      await rpcMigratePreset({ cwd: cwd!, name, destination: migrationDestination.trim() || undefined });
      await Promise.all([projectTeam.refetch(), projectPresets.refetch(), legacyPresets.refetch()]);
      setMigrationDestination("");
      setPresetError("Copied into repository. Original local data retained.");
    } catch (error) {
      setPresetError(String(error));
    } finally {
      setPresetBusy(false);
    }
  }
  const [editorDraft, setEditorDraft] = useState<RoleNode[] | null>(null);
  const presets = useQuery({
    queryKey: ["ramblings-presets", props.host.id],
    queryFn: () => rpcPresetList({}),
    enabled: showPresets,
  });
  const projectPresets = useQuery({
    queryKey: ["ramblings-presets", props.host.id, cwd],
    queryFn: () => rpcPresetList({ cwd: cwd! }),
    enabled: showPresets && !!cwd,
  });
  const sourcePresets = presetSource === "project" ? projectPresets : presets;
  const nodes =
    draft ?? (projectMode ? projectTeam.data?.nodes : team.data?.nodes) ?? [];
  const rpcAvailability = useRpc(teamAvailabilityRpc);
  const availability = useQuery({
    queryKey: ["ramblings-team-availability", props.host.id, cwd, nodes],
    queryFn: () => rpcAvailability({ cwd: cwd!, nodes }),
    enabled: !!cwd && nodes.length > 0,
    refetchInterval: 10000,
  });
  const availabilityBlocker = !availability.data || availability.error || availability.isFetching
    ? "Waiting for daemon harness and model catalog verification."
    : availability.data.some(role => role.status !== "ready") ? "Resolve unavailable harnesses or models first." : "";
  const currentSource = projectMode && cwd && !projectTeam.data ? "Loading…" :
    projectMode && projectTeam.data?.source === "legacy" ? "Project (legacy local · migrate to share)" :
    projectMode && projectTeam.data?.overridden ? "Project" :
    team.data?.source === "builtin" ? "Built-in default" :
    team.data?.source === "user" ? projectMode ? "User default (inherited)" : "User default" : "Loading…";
  const needsRoleAccess = nodes.some(node => isBuiltInRole(node.role) &&
    node.role !== "orchestrator" && node.role !== "conductor" && !node.permissionPolicy);
  const saveDestinationNodes = saveToProject ? projectTeam.data?.nodes : team.data?.nodes;
  const accessUpdates = changedBuiltInRoles(nodes, saveDestinationNodes ?? []).filter(node => {
    const expected = defaultRolePolicy(node.role, node.provider);
    return node.permissionPolicy !== expected.permissionPolicy ||
      (expected.permissionPolicy !== "managed-orchestration" && node.modeId !== expected.modeId) ||
      ["opencode", "omp", "pi"].includes(node.provider);
  });
  const incompatibleAccess = changedBuiltInRoles(nodes, saveDestinationNodes ?? []).filter(node =>
    node.provider && supportedProviders.includes(node.provider) && !builtInRoleHarnesses(node.role).includes(node.provider));
  const remainingRoles = team.data?.roles.filter(role => role.id !== "conductor" && !nodes.some(node => node.role === role.id)) ?? [];
  const active = nodes.find((n) => n.role === editing);
  const fixedRole = !!active && isBuiltInRole(active.role);
  const fixedPolicy = active && fixedRole ? defaultRolePolicy(active.role, active.provider) : undefined;
  const displayedProvider = fixedRole ? active?.provider.replace(/^ramblings-(codex|opencode|omp|pi|claude)-(primary|worker)$/, "$1") : active?.provider;
  const roleAccessMismatch = !!fixedPolicy && (active?.permissionPolicy !== fixedPolicy.permissionPolicy ||
    (fixedPolicy.permissionPolicy !== "managed-orchestration" && active?.modeId !== fixedPolicy.modeId));
  const choosePolicy = (permissionPolicy: NonNullable<RoleNode["permissionPolicy"]>) => {
    if (!active) return;
    if (permissionPolicy === active.permissionPolicy) return;
    const modeId = permissionPolicy === "known-tool-read-only" ? "plan" : permissionPolicy === "known-tool-workspace-write" ? "build" : permissionPolicy === "approval-gated" ? "ask" : undefined;
    change(active.role, { permissionPolicy, modeId, ...(permissionPolicy === "native" && !supportedProviders.includes(active.provider) ? { provider: "", model: "" } : {}) });
    setModelPicker(false);
  };
  const commonPolicies: { value: NonNullable<RoleNode["permissionPolicy"]>; label: string; description: string }[] = active?.role === "orchestrator" ? [
    { value: "managed-orchestration", label: "Managed team", description: "Dispatch configured roles through Ramblings" },
    { value: "native", label: "Native", description: "Use provider permissions" },
  ] : [
    { value: "known-tool-read-only", label: "Read only", description: "No native edit or shell" },
    { value: "known-tool-workspace-write", label: "Edit + approve", description: "Edit files; ask before commands" },
    { value: "native", label: "Native", description: "Use provider permissions" },
  ];
  const advancedPolicies: { value: NonNullable<RoleNode["permissionPolicy"]>; label: string }[] = [
    { value: "approval-gated", label: "OMP approval" },
    { value: "restricted-read-only", label: "Codex read-only" },
    { value: "restricted-workspace-write", label: "Codex workspace" },
    { value: "isolated-read-only", label: "Host isolated read-only" },
    { value: "isolated-workspace-write", label: "Host isolated workspace" },
  ];
  const permissionCheck = useQuery({
    queryKey: ["ramblings-permission-check", props.host.id, cwd, active?.role, active?.provider, active?.permissionPolicy, active?.modeId],
    queryFn: () => rpcPermissionCheck({ cwd: cwd!, node: active! }),
    enabled: !!cwd && !!active && (!fixedRole || (!!active.provider && !supportedProviders.includes(active.provider) && !roleAccessMismatch)),
    staleTime: 0,
  });
  const prepareProvider = useMutation({
    mutationFn: ({ provider }: { provider: "codex" | "omp" | "opencode"; role: string; policy: RoleNode["permissionPolicy"] }) => rpcPrepareProvider({ provider }),
    onSuccess: async (id, { provider, role, policy }) => {
      await providers.refetch();
      setDraft(current => (current ?? nodes).map(node => node.role === role && node.permissionPolicy === policy
        ? { ...node, provider: id, model: node.provider === provider || node.provider === id ? node.model : "",
            modeId: policy === "known-tool-read-only" ? "plan" : policy === "known-tool-workspace-write" ? "build" : policy === "approval-gated" ? "ask" : node.modeId }
        : node));
      setModelPicker(false);
    },
  });
  const preparePrimary = useMutation({
    mutationFn: ({ provider }: { provider: "codex" | "opencode" | "omp" | "pi" | "claude"; role: string }) => rpcPreparePrimary({ provider }),
    onSuccess: async (id, { provider, role }) => {
      await providers.refetch();
      setDraft(current => (current ?? nodes).map(node => node.role === role && node.permissionPolicy === "managed-orchestration"
        ? { ...node, provider: id, model: node.provider === provider || node.provider === id ? node.model : "", modeId: provider === "opencode" ? "build" : undefined }
        : node));
      setModelPicker(false);
    },
  });
  const preparingAccess = prepareProvider.isPending || preparePrimary.isPending;
  const isolatedPolicy = active?.permissionPolicy?.startsWith("isolated-");
  const restrictedPolicy = active?.permissionPolicy?.startsWith("restricted-");
  const approvalPolicy = active?.permissionPolicy === "approval-gated";
  const knownToolPolicy = active?.permissionPolicy?.startsWith("known-tool-");
  const requiredMode = active?.permissionPolicy === "known-tool-read-only" ? "plan" : active?.permissionPolicy === "known-tool-workspace-write" ? "build" : approvalPolicy ? "ask" : undefined;
  const managedPrimary = active?.permissionPolicy === "managed-orchestration";
  const availableProviders = providers.data?.entries.filter(p => p.enabled && p.status === "ready" && (fixedRole
    ? builtInRoleHarnesses(active!.role).includes(p.provider) || (p.source === "custom" && p.provider === displayedProvider && permissionCheck.data?.status === "configured")
    : isolatedPolicy || restrictedPolicy || approvalPolicy || knownToolPolicy || managedPrimary ? p.source === "custom" : supportedProviders.includes(p.provider))) ?? [];
  const fixedModelReady = !fixedRole || (!!active?.model && availableProviders.some(provider => provider.provider === displayedProvider));
  const activeProvider = providers.data?.entries.find(p => p.provider === active?.provider);
  const defaultPermissionMode = activeProvider?.modes?.find(mode => mode.id === activeProvider.defaultModeId);
  const currentPermissionMode = active?.modeId ? activeProvider?.modes?.find(mode => mode.id === active.modeId) : defaultPermissionMode;
  const catalogProvider = pickerProvider ?? availableProviders.find(p => p.provider === displayedProvider)?.provider ?? availableProviders[0]?.provider;
  const models = useQuery({
    queryKey: ["ramblings-models", props.host.id, catalogProvider, cwd],
    queryFn: () =>
      paseo.providers.listModels(catalogProvider!, cwd ? { cwd } : {}),
    enabled: modelPicker && !!catalogProvider,
  });
  const save = useMutation({
    mutationFn: (project: boolean) =>
      project ? rpcProjectSave({ cwd: cwd!, nodes }) : rpcSave({ nodes }),
    onMutate: () => setError(""),
    onSuccess: async (_, project) => {
      setProjectMode(project);
      props.tab.setState({ mode, selected, projectMode: project });
      setDraft(null);
      setEditing(null);
      await cache.invalidateQueries({
        queryKey: ["ramblings-team", props.host.id],
      });
      await cache.invalidateQueries({
        queryKey: ["ramblings-project-team", props.host.id],
      });
      await cache.invalidateQueries({
        queryKey: ["ramblings-project-teams", props.host.id],
      });
      if (agentRole === "conductor" && agentId && agentStatus === "idle") {
        try { await rpcActivate({ agentId, project }); }
        catch (error) { setError(`Preset saved; save and apply again to refresh the Conductor: ${String(error)}`); }
      }
      setShowSave(false);
    },
    onError: (e) => setError(String(e)),
  });
  const openSave = () => {
    save.reset();
    setError("");
    setSaveToProject(projectMode);
    setSaveKind("current");
    setPresetError("");
    setShowSave(true);
  };
  const change = (role: string, patch: Partial<RoleNode>) =>
    setDraft(nodes.map((n) => (n.role === role ? { ...n, ...patch } : n)));
  const conductors = useAgents({
    hosts: [props.host.id],
    where: agent => agent.workspaceId === workspaceId && !agent.background && agent.status !== "closed" && agent.metadata[roleKey] === "conductor",
  });
  const agentId = "agentId" in props ? props.params.agentId : conductors.length === 1 ? conductors[0].id : undefined;
  const agentRole = useAgent(agentId ?? "", (agent) => agent.metadata[roleKey]);
  const boundWork = useAgent(agentId ?? "", (agent) => agent.metadata[workKey]);
  const rawRun = useAgent(agentId ?? "", (agent) => agent.metadata[missionRunKey]);
  const agentStatus = useAgent(agentId ?? "", (agent) => agent.status);
  const agentAttention = useAgent(agentId ?? "", (agent) => agent.attentionReason);
  const storedLinkedId = useAgent(agentId ?? "", (agent) => agent.metadata[executionAgentKey]);
  const storedPendingDeployment = useAgent(agentId ?? "", (agent) => agent.metadata[pendingDeploymentKey]);
  const linkedAgent = useAgent(typeof storedLinkedId === "string" ? storedLinkedId : "");
  const linkedWorkspace = useWorkspace(linkedAgent?.workspaceId ?? "");
  const linkedId = linkedAgent && linkedWorkspace && !linkedWorkspace.archivingAt && !linkedAgent.metadata[retiredExecutionKey] ? linkedAgent.id : null;
  const [showTeamEditor, setShowTeamEditor] = useState(false);
  const linkedWorkspaceId = useAgent(typeof linkedId === "string" ? linkedId : "", (agent) => agent.workspaceId);
  const parentId = useAgent(agentId ?? "", (agent) => agent.parentAgentId);
  const parentRole = useAgent(parentId ?? "", (agent) => agent.metadata[roleKey]);
  const parentWorkspaceId = useAgent(parentId ?? "", (agent) => agent.workspaceId);
  const agentGroups = useAgents({
    hosts: [props.host.id],
    where: agent => agent.workspaceId === workspaceId && !agent.background,
    groupBy: agent => agent.parentAgentId ?? "",
    orderBy: "createdAt",
  });
  const ownRun = missionRunSchema.safeParse(rawRun).data;
  const item = works.data?.find((w) => w.id === selected);
  // Work IDs are project-scoped by the Core list. Native execution metadata
  // remains attached to its original session even when another Mission starts.
  const executionQuery = useQuery({
    queryKey: ["ramblings-executions", props.host.id, cwd],
    queryFn: () => rpcExecutions({ cwd: cwd! }),
    enabled: !!cwd,
    refetchInterval: 1500,
  });
  const executions = executionQuery.data ?? [];
  const currentExecution = executions.find(entry => entry.run.status === "running" || entry.run.cleanupPending || entry.agent.status === "running") ??
    executions.find(entry => entry.agent.id === (agentRole === "conductor" ? linkedId : agentId));
  const currentRun = currentExecution?.run;
  const currentWork = works.data?.find(work => work.id === currentRun?.workId);
  const currentStatus = currentWork && currentRun ? missionStatus(currentWork, currentRun) : undefined;
  const selectedExecutions = executions.filter(entry => entry.run.workId === item?.id);
  const selectedExecution = item ? selectedExecutions.length === 1 ? selectedExecutions[0] : undefined : currentExecution;
  const missionRun = selectedExecution?.run;
  const executionId = selectedExecution?.agent.id ?? agentId;
  const liveExecution = useAgent(selectedExecution?.agent.id ?? "");
  const executionStatus = liveExecution?.status ?? selectedExecution?.agent.status ?? agentStatus;
  const executionAttention = liveExecution?.attentionReason ?? selectedExecution?.agent.attentionReason ?? agentAttention;
  const currentBusy = !!currentRun && (currentRun.status === "running" || !!currentRun.cleanupPending || currentExecution?.agent.status === "running");
  const unconfiguredRoles = nodes.filter(node => node.role !== "conductor" && (!node.provider || !node.model)).map(node => node.role);
  const deployBlocker = agentStatus !== "idle" ? `Wait for the Conductor to become idle (currently ${agentStatus ?? "loading"}).` :
    currentRun?.cleanupPending ? "Resolve pending Mission cleanup first." :
    currentBusy ? "Pause the current Mission before deploying a new team." :
    !nodes.some(node => node.role === "orchestrator") ? "Add an Orchestrator to the team." :
    unconfiguredRoles.length ? `Choose a harness and model for: ${unconfiguredRoles.join(", ")}.` : availabilityBlocker;
  const permissionPending = (!!missionRun?.pendingPermissionIds?.length && executionStatus === "running") || executionAttention === "permission";
  const executingWork = (id: string) => executions.some(({ agent, run }) => run.workId === id &&
    (run.status === "running" || !!run.cleanupPending || agent.status === "running"));
  const canEditChecklist = !!item && agentRole === "conductor" && boundWork === item.id &&
    ["draft", "active"].includes(item.status) && !executingWork(item.id);
  const missionControl = useMutation({
    mutationFn: (action: "start" | "pause" | "cancel" | "recover" | "cleanup") =>
      rpcMission({ agentId: executionId!, action, workId: item?.id, revision: action === "start" ? item?.revision : undefined, runId: missionRun?.id }),
    onSuccess: () => { void executionQuery.refetch(); },
    onError: (e) => setError(String(e)),
  });
  const mission = item?.mission?.confirmed?.at(-1);
  const proposal = item?.mission?.proposal;
  const canControlMission = !!agentId && (agentRole === "conductor" || agentRole === "orchestrator");
  const previousWork = works.data?.find(work => work.id === missionRun?.workId);
  const previousClosed = previousWork?.status === "archived" || previousWork?.status === "completed";
  const [reassessment, setReassessment] = useState<string | null>(null);
  const executionBlocker = item && (missionStartBlocker(item, reassessment !== null) ??
    (executionQuery.isPending || executionQuery.error ? "Wait for the project execution state to load." :
      selectedExecutions.length > 1 ? "Multiple execution sessions match this Mission; review its original session." :
      currentBusy && currentRun?.workId !== item.id ? "Stop the current Mission and resolve its execution cleanup first." :
      missionRun?.cleanupPending ? "Resolve pending Mission cleanup first." :
      permissionPending && missionRun?.workId === item.id ? "Resolve the native provider permission request first." :
      (agentRole === "orchestrator" ? !["idle", "closed", "error"].includes(agentStatus ?? "") : agentStatus !== "idle") ? "Wait until the current agent is idle." :
      selectedExecution && !["idle", "closed", "error"].includes(executionStatus ?? "") ? "Wait until the Orchestrator is idle." : undefined));
  const [workEditor, setWorkEditor] = useState<(WorkEditorValue & { workId: string; revision: number }) | null>(null);
  const [workEditorError, setWorkEditorError] = useState("");
  const openWorkEditor = (editor: WorkEditorValue) => {
    if (!item) return;
    setWorkEditorError("");
    setWorkEditor({ ...editor, workId: item.id, revision: item.revision });
  };
  const editWork = useMutation({
    mutationFn: async () => {
      const editor = workEditor!;
      const lines = (value?: string[]) => value?.map(line => line.trim()).filter(Boolean);
      const edit = editor.operation === "propose_mission" ? { operation: editor.operation, objective: objectiveSchema.parse({
        ...editor.value, constraints: lines(editor.value.constraints), non_goals: lines(editor.value.non_goals), decisions: lines(editor.value.decisions),
      }) }
        : editor.operation === "remove_task" ? { operation: editor.operation, taskId: pendingTaskSchema.shape.id.parse(editor.value) }
        : { operation: editor.operation, task: pendingTaskSchema.parse({ ...editor.value, acceptance: lines(editor.value.acceptance) }) };
      return rpcDraftEdit({ agentId: agentId!, workId: editor.workId, revision: editor.revision, edit });
    },
    onSuccess: () => {
      setWorkEditor(null);
      void cache.invalidateQueries({ queryKey: ["ramblings-work", props.host.id, cwd] });
    },
    onError: error => setWorkEditorError(String(error)),
  });
  const [launchReview, setLaunchReview] = useState<MissionWork | null>(null);
  const reviewQuery = useQuery({
    queryKey: ["ramblings-review", props.host.id, agentId, launchReview?.id, launchReview?.revision],
    queryFn: () => rpcReviewMission({ agentId: agentId!, workId: launchReview!.id }),
    enabled: !!agentId && !!launchReview,
    staleTime: 0,
    refetchInterval: 10000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const reviewAvailabilityBlocked = !reviewQuery.data?.availability ||
    reviewQuery.data.availability.some(role => role.status !== "ready");
  const queueQuery = useQuery({
    queryKey: ["ramblings-queue", props.host.id, agentId],
    queryFn: () => rpcQueue({ agentId: agentId!, action: { kind: "read" } }),
    enabled: canControlMission,
    refetchInterval: 2000,
  });
  const [showQueue, setShowQueue] = useState(false);
  const [queueError, setQueueError] = useState("");
  const queueLayouts = useRef(new Map<string, { y: number; height: number }>());
  const queueAction = useMutation({
    mutationFn: (action: Parameters<typeof rpcQueue>[0]["action"]) => rpcQueue({ agentId: agentId!, action }),
    onMutate: () => setQueueError(""),
    onSuccess: (_, action) => {
      void queueQuery.refetch();
      if (action.kind === "add") { setLaunchReview(null); setShowQueue(true); }
    },
    onError: error => { setQueueError(String(error)); void queueQuery.refetch(); },
  });
  const [lifecycleReview, setLifecycleReview] = useState<{ work: MissionWork; kind: "archive" | "complete" | "manual"; criterionId?: string } | null>(null);
  const [observation, setObservation] = useState("");
  const [lifecycleError, setLifecycleError] = useState("");
  const openLifecycle = (work: MissionWork, kind: "archive" | "complete" | "manual", criterionId?: string) => {
    setLifecycleError("");
    setObservation("");
    setLifecycleReview({ work, kind, criterionId });
  };
  const lifecycle = useMutation({
    mutationFn: async (result?: "passed" | "failed") => {
      const reviewed = lifecycleReview!;
      const action = reviewed.kind === "manual"
        ? { kind: "manual" as const, criterionId: reviewed.criterionId!, result: result!, observation: observation.trim() }
        : { kind: reviewed.kind };
      await rpcLifecycle({ agentId: agentId!, workId: reviewed.work.id, revision: reviewed.work.revision, action });
    },
    onSuccess: () => { setLifecycleReview(null); void works.refetch(); },
    onError: error => { setLifecycleError(String(error)); void works.refetch(); },
  });
  const [evidenceDetail, setEvidenceDetail] = useState<{ title: string; text: string } | null>(null);
  const [launchError, setLaunchError] = useState("");
  const launch = useMutation({
    mutationFn: async (action: "confirm" | "start") => {
      const reviewed = launchReview!;
      if (item?.id !== reviewed.id || item.revision !== reviewed.revision)
        throw new Error("Mission changed. Close and reopen the review.");
      const separateExecution = agentRole === "conductor" || !!ownRun && (ownRun.workId !== reviewed.id || agentStatus === "closed" || agentStatus === "error") ||
        !!selectedExecution && selectedExecution.agent.id !== agentId;
      if (boundWork !== reviewed.id && (agentRole === "conductor" || !separateExecution))
        await rpcBind({ agentId: agentId!, workId: reviewed.id });
      if (action === "confirm") {
        const revision = await rpcConfirm({ agentId: agentId!, workId: reviewed.id, revision: reviewed.revision, fingerprint: reviewQuery.data!.fingerprint });
        const refreshed = await works.refetch();
        const confirmed = refreshed.data?.find(work => work.id === reviewed.id);
        if (!confirmed || confirmed.revision !== revision || confirmed.mission?.proposal)
          throw new Error("Mission changed after confirmation. Close and reopen the review.");
        setLaunchReview(confirmed);
        return;
      }
      const changedPrerequisites = reassessment?.trim() || undefined;
      if (separateExecution)
        await rpcHandoff({ agentId: agentId!, workId: reviewed.id, revision: reviewed.revision, reassessment: changedPrerequisites, fingerprint: reviewQuery.data!.fingerprint });
      else
        await rpcMission({ agentId: executionId!, action: changedPrerequisites ? "reassess" : "start", workId: reviewed.id, revision: reviewed.revision, runId: missionRun?.id, reassessment: changedPrerequisites, fingerprint: reviewQuery.data!.fingerprint });
      setLaunchReview(null);
      setReassessment(null);
      void executionQuery.refetch();
    },
    onMutate: () => setLaunchError(""),
    onError: error => setLaunchError(String(error)),
  });
  const deploy = useMutation({
    mutationFn: async ({ replace, expectedAgentId, saveProject }: { replace: boolean; expectedAgentId?: string; saveProject?: boolean }) => {
      if (draft && saveProject === undefined) throw new Error("Save the current configuration before deploying");
      const project = saveProject ?? projectMode;
      const configuration = saveProject !== undefined || needsRoleAccess ? await save.mutateAsync(project) : nodes;
      return rpcDeploy({ agentId: agentId!, nodes: configuration, project, replace, expectedAgentId });
    },
    onMutate: () => setError(""),
    onSuccess: () => { setShowTeamEditor(false); setShowHealth(true); void health.refetch(); },
    onError: (e) => { setError(String(e)); setHealthError(String(e)); setShowTeamEditor(false); setShowHealth(true); void health.refetch(); },
  });
  const [showHealth, setShowHealth] = useState(false);
  const [healthError, setHealthError] = useState("");
  const health = useQuery({
    queryKey: ["ramblings-team-health", props.host.id, agentId],
    queryFn: () => rpcHealth({ agentId: agentId! }),
    enabled: !!agentId && (agentRole === "conductor" || agentRole === "orchestrator"),
    refetchInterval: showHealth ? 2000 : 5000,
  });
  const pendingDeployment = storedPendingDeployment ??
    (agentRole === "conductor" && health.data?.rootId !== storedLinkedId ? health.data?.rootId : null);
  const recover = useMutation({
    mutationFn: (role: string) => rpcRecoverRole({ agentId: agentId!, rootId: health.data!.rootId!, role }),
    onMutate: () => setHealthError(""),
    onSuccess: () => { void health.refetch(); },
    onError: error => { setHealthError(String(error)); void health.refetch(); },
  });
  const abandon = useMutation({
    mutationFn: () => rpcAbandonDeployment({ agentId: agentId!, rootId: String(pendingDeployment) }),
    onSuccess: () => { setHealthError(""); void health.refetch(); },
    onError: error => setHealthError(String(error)),
  });
  const text = { color: theme.colors.foreground };
  const muted = { color: theme.colors.foregroundMuted };
  const button = (label: string, action: () => void, disabled = false, light?: string) => (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={action}
      style={{
        padding: 8,
        opacity: disabled ? 0.5 : 1,
        backgroundColor: theme.colors.surface1,
        borderRadius: 5,
        margin: 3,
        flexDirection: "row",
        alignItems: "center",
        gap: 7,
      }}
    >
      {light ? <StatusLight color={light} /> : null}
      <Text style={text}>{label}</Text>
    </Pressable>
  );
  const run = async (action: () => Promise<void>) => {
    setError("");
    try {
      await action();
    } catch (e) {
      setError(String(e));
    }
  };
  const loadPreset = async (name: string) => {
    if (presetSource === "builtin") {
      setDraft(structuredClone(defaultTeam));
      setShowPresets(false);
      return;
    }
    setPresetBusy(true);
    setPresetError("");
    try {
      const preset = await rpcPresetRead({ name, cwd: presetSource === "project" ? cwd! : undefined });
      setDraft(preset.nodes);
      setShowPresets(false);
    } catch (error) { setPresetError(String(error)); }
    finally { setPresetBusy(false); }
  };
  const openImplementation = (targetId = currentExecution?.agent.id ?? linkedId ?? agentId, targetWorkspaceId = currentExecution?.agent.workspaceId ?? linkedWorkspaceId) => {
    if (!targetId || !agentId) return;
    try {
      if (targetWorkspaceId && targetWorkspaceId !== workspaceId) {
        if (!props.navigation) throw new Error("This client does not support workspace navigation");
        props.navigation.openWorkspace({ workspaceId: targetWorkspaceId });
        return;
      }
      const discussion = workspaceLayout.get().tabs.find(tab => tab.panelId === "paseo/agent" && tab.params.agentId === agentId);
      const root = workspaceLayout.get().tabs.find(tab => tab.panelId === "paseo/agent" && tab.params.agentId === targetId);
      const target = { panelId: "paseo/agent", params: { agentId: targetId } };
      const separate = agentRole === "conductor" && !!discussion?.paneId;
      const location = separate && root?.paneId === discussion.paneId
        ? workspaceLayout.move(root.id, { type: "split", paneId: discussion.paneId!, side: "right" })
        : workspaceLayout.open(target, { placement: separate ? { type: "split", paneId: discussion.paneId!, side: "right" } : { type: "beside" }, intent: "background" });
      const descendants = new Set<string>([targetId]);
      const visit = (id: string) => {
        for (const child of agentGroups.find(group => group.key === id)?.items ?? []) {
          if (descendants.has(child.id)) continue;
          descendants.add(child.id);
          visit(child.id);
        }
      };
      visit(targetId);
      for (const id of descendants) {
        if (id === targetId) continue;
        const existing = workspaceLayout.get().tabs.find(tab => tab.panelId === "paseo/agent" && tab.params.agentId === id);
        if (location.paneId && existing && existing.paneId !== location.paneId)
          workspaceLayout.move(existing.id, { type: "pane", paneId: location.paneId });
        else if (!existing)
          workspaceLayout.open({ panelId: "paseo/agent", params: { agentId: id } }, { placement: location.paneId ? { type: "pane", paneId: location.paneId } : { type: "focused" }, intent: "background" });
      }
      if (separate && discussion) {
        const workTab = workspaceLayout.get().tabs.find(tab => tab.id === props.tab.id);
        if (workTab && workspaceLayout.get().panes.find(pane => pane.id === workTab.paneId)?.kind !== "explorer")
          workspaceLayout.move(workTab.id, { type: "explorer" });
        else workspaceLayout.open({ panelId: "work", params: { agentId } }, { placement: { type: "explorer" } });
        workspaceLayout.explorer.show();
        workspaceLayout.focus(discussion.id);
      }
    } catch (error) {
      setError(String(error));
    }
  };
  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.surface0, padding: layout.compact ? 10 : 16 }} onLayout={event => setPanelWidth(event.nativeEvent.layout.width)}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", rowGap: 6, marginBottom: 12 }}>
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", flexShrink: 1 }}>
        {deploy.isPending ? <View style={{ flexDirection: "row", alignItems: "center", gap: 6, padding: 8 }}>
          <ActivityIndicator size="small" color={theme.colors.accent} />
          <Text style={text}>Deploying…</Text>
        </View> : button(agentRole === "conductor" ? linkedId ? "Deploy new team" : "Deploy team" : "Configure team", () => { setSaveToProject(projectMode); setShowTeamEditor(true); }, save.isPending)}
        {agentRole === "conductor" && (linkedId || currentExecution) ? button("Open implementation", () => openImplementation()) : null}
        {agentId && (agentRole === "conductor" || agentRole === "orchestrator") ? button(
          pendingDeployment ? "Team health · Partial deployment" : health.error || health.data?.partial ? "Team health · Attention" : health.data?.rootId ? "Team health · Ready" : "Team health",
          () => { setHealthError(""); setShowHealth(true); void health.refetch(); },
          false,
          pendingDeployment || health.error || health.data?.partial ? theme.colors.statusWarning : health.data?.rootId ? theme.colors.statusSuccess : theme.colors.foregroundMuted,
        ) : null}
        {canControlMission ? button(`Project Queue${queueQuery.data?.paused ? " · Paused" : ""} (${queueQuery.data?.entries.length ?? 0})`, () => { setQueueError(""); setShowQueue(true); }, false,
          queueQuery.error || queueQuery.data?.paused ? theme.colors.statusWarning : queueQuery.data?.entries.length ? theme.colors.accent : theme.colors.foregroundMuted) : null}
        {agentRole === "orchestrator" && parentRole === "conductor" && parentWorkspaceId && parentWorkspaceId !== workspaceId && props.navigation
          ? button("Back to Conductor", () => props.navigation!.openWorkspace({ workspaceId: parentWorkspaceId })) : null}
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel={overlay ? "Hide Missions" : "Show Missions"} accessibilityState={{ expanded: overlay }}
          onPress={() => setOverlay(value => !value)} style={{ flexDirection: "row", alignItems: "center", gap: 6, padding: 8, margin: 3, borderRadius: 6, backgroundColor: overlay ? theme.colors.surface2 : theme.colors.surface1 }}>
          <Icon name={overlay ? "PanelRightClose" : "PanelRightOpen"} size={15} color={theme.colors.foreground} />
          <Text style={text}>Missions{currentRun ? ` · ${currentRun.status}` : ""}</Text>
        </Pressable>
      </View>
      <View style={{ padding: 14, gap: 8, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 8, marginBottom: 12 }}>
        <Text style={{ ...muted, fontSize: 12, fontWeight: "600" }}>Current Mission</Text>
        <Text style={{ ...text, fontWeight: "600" }}>{currentWork?.title ?? (executionQuery.isPending ? "Loading execution…" : executionQuery.error ? "Execution state unavailable" : "No current Mission")}</Text>
        {currentStatus ? <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
          <StatusLight color={statusColor(currentStatus, theme)} />
          <Text style={{ color: statusColor(currentStatus, theme), fontWeight: "600", flexShrink: 1 }}>{currentStatus}</Text>
        </View> : null}
        {item && item.id !== currentWork?.id ? <Text style={muted}>Viewing: {item.title}</Text> : null}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, paddingHorizontal: 8, marginBottom: 6 }}>
        <Icon name={currentSource === "Project" ? "Folder" : currentSource === "Built-in default" ? "Layers" : "User"} size={13} color={theme.colors.foregroundMuted} />
        <Text style={{ ...muted, fontSize: 12 }}>Current: {currentSource}</Text>
        {draft ? <Text style={{ color: theme.colors.statusWarning, fontSize: 12 }}>· Unsaved changes</Text> : null}
      </View>
      {error || team.error || works.error || executionQuery.error ? (
        <Text style={text}>{error || String(team.error || works.error || executionQuery.error)}</Text>
      ) : null}
      <View style={{ flex: 1, minHeight: 0, marginTop: 10, position: "relative", overflow: "hidden" }}>
        {linkedId || agentRole === "orchestrator" ? <View style={{ flex: 1, minHeight: 0 }}>
          <TeamDashboard {...props} rootAgentId={agentId} linkedExecutionId={linkedId ?? undefined} linkedWorkspaceId={linkedWorkspaceId ?? undefined} />
        </View> : <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 8 }}>
          <Text style={muted}>No implementation team deployed.</Text>
          {button("Configure team", () => { setSaveToProject(projectMode); setShowTeamEditor(true); })}
        </View>}
        <Modal title={linkedId ? "Deploy new team" : "Team configuration"} open={showTeamEditor && !editing && !showAddRole && !showPresets && !showSave && !exchangeMode && !preview} onOpenChange={open => { if (!open && !deploy.isPending && !save.isPending) setShowTeamEditor(false); }}>
          <Modal.Content>
            {deploy.isPending ? <View accessibilityRole="progressbar" style={{ flexDirection: "row", alignItems: "center", gap: 12, padding: 12, borderRadius: 8, backgroundColor: theme.colors.surface1 }}>
              <ActivityIndicator color={theme.colors.accent} />
              <View style={{ flex: 1, gap: 3 }}>
                <Text style={{ ...text, fontWeight: "600" }}>{save.isPending ? "Saving configuration…" : "Deploying team…"}</Text>
                <Text style={muted}>{save.isPending ? "Preparing role access and saving models." : "Checking the current team, creating sessions and switching execution."}</Text>
              </View>
            </View> : null}
            <Text style={muted}>Current: {currentSource}{draft ? " · Unsaved changes" : ""}</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
              {button("Load preset", () => { setPresetError(""); setPresetSource(projectMode && cwd ? "project" : "user"); setPresetFilter(""); setShowPresets(true); }, deploy.isPending || save.isPending)}
              {button("Save preset", openSave, !nodes.length || save.isPending || deploy.isPending)}
              {button("Import / export", () => { setPresetError(""); setPortableText(""); setExchangeMode("import"); }, deploy.isPending || save.isPending)}
              {button("+ Role", () => setShowAddRole(true), !remainingRoles.length || save.isPending || deploy.isPending)}
            </View>
            <View style={{ gap: 10 }}>
          {nodes.filter(node => node.role !== "conductor").map((node) => (
            <View
              key={node.role}
              style={{
                padding: 10,
                width: "100%",
                gap: 5,
                backgroundColor: theme.colors.surface1,
                borderRadius: 8,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                {node.provider ? <ProviderIcon provider={node.provider} size={18} color={theme.colors.foreground} /> : null}
                <Text style={{ ...text, fontSize: 16, fontWeight: "600", flex: 1 }}>{node.role}</Text>
                {button("Edit", () => { setEditorDraft(draft); setEditing(node.role); setFilter(""); }, deploy.isPending || save.isPending)}
              </View>
              <Text style={muted}>
                {node.provider || "No provider"} / {node.model || "No model"}
              </Text>
              <Text style={{ color: availability.data?.find(role => role.role === node.role)?.status === "ready" ? theme.colors.foregroundMuted : theme.colors.statusWarning }}>
                {availability.data?.find(role => role.role === node.role)?.detail ?? "Checking daemon catalog…"}
              </Text>
              <Text style={muted}>{Object.entries(roleCapabilities(node)).map(([capability, access]) => `${capability}: ${access}`).join(" · ")}</Text>
                  <Text style={muted}>{roleSkills(node).join(", ") || "Role instructions only"}</Text>
                  {node.prompt ? <Text numberOfLines={2} style={muted}>{node.prompt}</Text> : null}
              <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
                {button("Remove", () =>
                  setDraft(nodes.filter((n) => n.role !== node.role)),
                  deploy.isPending || save.isPending,
                )}
                {button(
                  "Preview",
                  () =>
                    void run(async () => {
                      if (cwd)
                        setPreview(
                          (
                            await rpcPreview({
                              projectTeam: projectMode,
                              cwd,
                              role: node.role,
                              workId: item?.id,
                            })
                          ).text,
                        );
                    }),
                  !!draft || !node.model || !cwd || deploy.isPending || save.isPending,
                )}
              </View>

            </View>
          ))}
            </View>
            {error ? <Text style={{ color: theme.colors.statusDanger }}>{error}</Text> : null}
            {agentRole === "conductor" ? <>
              {draft ? <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                <Text style={muted}>Save configuration to:</Text>
                {button(`${saveToProject ? "✓ " : ""}Project`, () => setSaveToProject(true), !cwd)}
                {button(`${!saveToProject ? "✓ " : ""}User default`, () => setSaveToProject(false))}
              </View> : null}
              {deployBlocker ? <Text style={{ color: theme.colors.statusWarning }}>{deployBlocker}</Text> : null}
              <Text style={muted}>Deploy stages every configured role. Starting a Mission without deploying creates collaborators only when needed.</Text>
              {linkedId ? <Text style={muted}>Deploy creates fresh sessions and retains the previous workspace.</Text> : null}
              {button(deploy.isPending ? "Deploying…" : linkedId ? "Deploy new team" : "Deploy", () => deploy.mutate({ replace: !!linkedId, expectedAgentId: linkedId ?? undefined, saveProject: draft ? saveToProject : undefined }), !!pendingDeployment || !!deployBlocker || deploy.isPending || save.isPending || (!!draft && saveToProject && !cwd))}
            </> : null}
          </Modal.Content>
        </Modal>
        {overlay || drawerVisible ? <Animated.View pointerEvents={overlay ? "auto" : "none"} accessibilityElementsHidden={!overlay} importantForAccessibility={overlay ? "auto" : "no-hide-descendants"} style={{ position: "absolute", right: 0, top: 4, bottom: 4, width: Math.min(380, Math.max(0, panelWidth - 24)), borderWidth: 1, borderColor: theme.colors.border, borderRadius: 12, backgroundColor: theme.colors.surface0, elevation: 8, shadowColor: theme.colors.foreground, shadowOpacity: 0.13, shadowRadius: 12, zIndex: 20, transform: [{ translateX: drawerSlide.interpolate({ inputRange: [0, 1], outputRange: [0, Math.min(400, panelWidth)] }) }] }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: 12, borderBottomWidth: 1, borderColor: theme.colors.border }}>
          <Pressable accessibilityRole="button" disabled={!item} onPress={() => { setSelected(null); props.tab.setState({ mode, selected: null, projectMode }); }}>
            <Text style={{ ...text, fontSize: 15, fontWeight: "600" }}>{item ? "‹ Missions" : "Missions"}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="Close Missions" onPress={() => setOverlay(false)} style={{ padding: 5 }}><Icon name="X" size={17} color={theme.colors.foregroundMuted} /></Pressable>
        </View>
        {item ? <MissionDetailHeader work={item} runs={executions.map(entry => entry.run)} queue={queueQuery.data} theme={theme} /> : null}
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 10 }}>
        <View style={{ minWidth: 0 }}>
          <View style={{ gap: 4, marginBottom: 10 }}>
            {button(`Auto execution: ${preference.data === undefined ? "…" : preference.data ? "ON" : "OFF"}`,
              () => changePreference.mutate(!preference.data), !cwd || preference.data === undefined || changePreference.isPending)}
            <Text style={muted}>{preference.data ? "Continue the explicitly started Mission after each turn." : "Start or resume a selected Mission for one turn."} Each new Mission requires your review and start.</Text>
          </View>
          {agentId && missionRun && (item?.id === missionRun.workId || !works.data?.some(work => work.id === missionRun.workId)) ? (
            <View style={{ gap: 4, padding: 8 }}>
              {!item ? <Text style={text}>Mission execution: {previousClosed && !missionRun.cleanupPending ? previousWork!.status : missionRun.status === "cancelled" && missionRun.cleanupPending ? "cancellation pending" : missionRun.status}</Text> : null}
              {missionRun.reason ? <Text style={muted}>{missionRun.reason}</Text> : null}
              {missionRun.cleanupPending ? <>
                <Text style={muted}>{missionRun.status === "cancelled" ? "Stopping the execution team is incomplete. Retry cancellation." : "Queued continuation cleanup is pending."}</Text>
                {button(missionRun.status === "cancelled" ? "Retry cancellation" : "Retry continuation cleanup", () => missionControl.mutate("cleanup"), missionControl.isPending)}
              </> : null}
              {missionRun.status === "running" ? <>
                {button("Pause after current turn", () => missionControl.mutate("pause"), missionControl.isPending)}
                {button("Recover interrupted run", () => missionControl.mutate("recover"), missionControl.isPending || !["idle", "closed", "error"].includes(executionStatus ?? ""))}
              </> : null}
              {(!previousClosed || missionRun.cleanupPending) && (missionRun.status === "running" || missionRun.status === "paused")
                ? button("Cancel Mission", () => missionControl.mutate("cancel"), missionControl.isPending)
                : null}
            </View>
          ) : null}
          {!item ? <MissionList works={works.data ?? []} runs={executions.map(entry => entry.run)} boundWork={boundWork} theme={theme} queue={queueQuery.data}
            filter={missionListFilter} historyPage={missionHistoryPage} setFilter={setMissionListFilter} setHistoryPage={setMissionHistoryPage}
            onSelect={id => { setSelected(id); props.tab.setState({ mode, selected: id, projectMode }); }} /> : null}
          {item ? (
            <View key={item.id} style={{ padding: 8, gap: 6 }}>
              {selectedExecution && selectedExecution.agent.id !== agentId ? button("Open this Mission's execution", () => openImplementation(selectedExecution.agent.id, selectedExecution.agent.workspaceId)) : null}
              {canControlMission && queueQuery.data?.entries.some(entry => entry.workId === item.id && entry.status !== "dispatching") ?
                button("Remove from Queue", () => {
                  const entry = queueQuery.data?.entries.find(candidate => candidate.workId === item.id && candidate.status !== "dispatching");
                  if (entry) queueAction.mutate({ kind: "remove", entryId: entry.id });
                }, queueAction.isPending || executingWork(item.id)) : null}
              {queueError ? <Text style={{ color: theme.colors.statusDanger }}>{queueError}</Text> : null}
              {missionRun?.workId === item.id && permissionPending ? <Text style={{ color: theme.colors.statusWarning }}>Provider permission request: resolve it in the native agent session before resuming. Ramblings does not approve permissions.</Text> : null}
              {missionRun?.workId === item.id && executionStatus === "error" ? <Text style={{ color: theme.colors.statusDanger }}>Runtime failure: inspect the native session and reopen it before resuming.</Text> : null}
              {agentId && boundWork !== item.id && !(ownRun && ownRun.workId !== item.id)
                ? button(
                    "Bind only (for editing)",
                    () =>
                      void run(async () => {
                        if (typeof agentRole !== "string")
                          throw new Error("Activate a Ramblings role first");
                         await rpcBind({ agentId, workId: item.id });
                      }),
                     missionRun?.status === "running" || !!missionRun?.cleanupPending || agentStatus !== "idle",
                  )
                : null}
              {canControlMission && ["draft", "active"].includes(item.status) && (proposal || mission) ?
                button(proposal ? "Review & confirm Mission" : "Review Mission / Plan", () => {
                   if (layout.compact && props.openReview && agentId) props.openReview({ agentId, workId: item.id, workspaceId });
                  else { setLaunchError(""); setQueueError(""); setReassessment(null); setLaunchReview(item); }
                }) : null}
              {canControlMission && item.status === "active" && !proposal && item.checklist?.some(task => task.status === "blocked") ?
                button("Reassess blockers & resume", () => { setLaunchError(""); setReassessment(""); setLaunchReview(item); }, executingWork(item.id)) : null}
              {canControlMission && item.status === "active" && mission && !proposal &&
                mission.acceptance.every(c => !!item.mission?.evidence?.[c.id]) &&
                (item.checklist ?? []).every(t => ["completed", "skipped"].includes(t.status))
                ? button("Complete verified Mission", () => openLifecycle(item, "complete"), executingWork(item.id)) : null}
              {canControlMission && item.status !== "archived" ?
                button("Archive Work Item", () => openLifecycle(item, "archive"), executingWork(item.id)) : null}
              {executingWork(item.id) ? <Text style={muted}>Stop execution and resolve pending cleanup before archiving or submitting verification.</Text> : null}
              <Text style={{ ...text, fontWeight: "600", marginTop: 8 }}>
                Mission
              </Text>
              <Text style={text}>
                {mission?.objective ??
                  item.mission?.proposal?.objective ??
                  "No mission"}
              </Text>
              {agentRole === "conductor" && boundWork === item.id && ["draft", "active"].includes(item.status) ? button("Edit Mission proposal", () => openWorkEditor({ operation: "propose_mission", value: proposal ?? mission ?? { objective: "", acceptance: [{ id: "A1", text: "" }] } })) : null}
               {proposal ? (
                 <View style={{ gap: 4, paddingVertical: 8 }}>
                   <Text style={text}>Pending Mission proposal: {proposal.objective}</Text>
                   {([["Constraints", proposal.constraints], ["Non-goals", proposal.non_goals], ["Decisions", proposal.decisions]] as const).map(([label, values]) => (
                     <MissionSection key={label} title={`Proposed ${label.toLowerCase()}`} theme={theme}>
                       <Text style={muted}>{values?.join("; ") || "None"}</Text>
                     </MissionSection>
                   ))}
                   <MissionSection title="Proposed acceptance criteria" theme={theme}>
                     {proposal.acceptance.map(c => <Text key={c.id} style={muted}>{c.id}: {c.text}</Text>)}
                   </MissionSection>
                 </View>
               ) : null}
              {(
                [
                  ["Constraints", mission?.constraints],
                  ["Non-goals", mission?.non_goals],
                  ["Decisions", mission?.decisions],
                ] as const
              ).map(([label, values]) =>
                values?.length ? (
                  <MissionSection key={label} title={label} theme={theme}>
                    {values.map((value, index) => (
                      <Text key={index} style={muted}>
                        {value}
                      </Text>
                    ))}
                  </MissionSection>
                ) : null,
              )}
              {mission ? <MissionSection key="acceptance" {...sectionState(item.id, "acceptance")} title={`Acceptance · ${mission.acceptance.filter(c => !!item.mission?.evidence?.[c.id]).length}/${mission.acceptance.length} verified`} theme={theme}>
              {mission.acceptance.map((c) => {
                const check = item.mission?.manual_checks?.[c.id];
                return (
                <MissionEntry key={c.id} title={c.text} theme={theme}
                  status={check?.status === "pending" ? "Waiting for user verification" : check?.status === "failed" ? "User verification failed" : check?.status === "passed" ? "✓ User verified" : item.mission?.evidence?.[c.id] ? "✓ Verified" : "○ Pending"}
                  color={item.mission?.evidence?.[c.id] ? theme.colors.statusSuccess : theme.colors.foregroundMuted}
                  onEvidence={item.mission?.evidence?.[c.id] ? () => setEvidenceDetail({ title: c.text, text: item.mission!.evidence![c.id] }) : undefined}>
                  {check ? <>
                    <Text style={muted}>Reason: {check.reason}</Text>
                    <Text selectable style={text}>Steps: {check.steps}</Text>
                    <Text selectable style={text}>Expected: {check.expected}</Text>
                    <Text selectable style={muted}>Prior evidence: {check.prior_evidence}</Text>
                    {check.observation ? <Text selectable style={text}>User observation: {check.observation}</Text> : null}
                    {canControlMission && check.status === "pending" && item.status === "active" && !proposal ?
                      button("Submit user verification", () => openLifecycle(item, "manual", c.id), executingWork(item.id)) : null}
                  </> : null}
                </MissionEntry>);
              })}
              </MissionSection> : null}
              <MissionSection key="checklist" {...sectionState(item.id, "checklist")} title={`Checklist · ${item.checklist?.filter(t => t.status === "completed" || t.status === "skipped").length ?? 0}/${item.checklist?.length ?? 0} settled`} theme={theme}>
              {canEditChecklist ? button("Add pending task", () => openWorkEditor({ operation: "add_task", value: { id: "", title: "" } })) : null}
              {item.checklist?.map((t) => (
                <MissionEntry key={t.id} title={t.title} theme={theme}
                  status={t.status === "completed" ? "✓ Completed" : t.status === "blocked" ? "⚠ Blocked" : t.status === "working" ? "● In progress" : t.status === "skipped" ? "— Skipped" : "○ Pending"}
                  color={t.status === "completed" ? theme.colors.statusSuccess : t.status === "blocked" ? theme.colors.statusWarning : t.status === "working" ? theme.colors.accent : theme.colors.foregroundMuted}
                  onEvidence={t.evidence ? () => setEvidenceDetail({ title: t.title, text: t.evidence! }) : undefined}>
                  {t.blocker ? <Text style={{ color: theme.colors.statusWarning }}>{t.blocker}</Text> : null}
                  {canEditChecklist && t.status === "pending" && !t.evidence ? <>
                    {button("Edit task", () => openWorkEditor({ operation: "edit_task", value: pendingTaskSchema.parse(t) }))}
                    {button("Remove task", () => openWorkEditor({ operation: "remove_task", value: t.id }))}
                  </> : null}
                </MissionEntry>
              ))}
              </MissionSection>
              <MissionSection key="metadata" title="Metadata" theme={theme}>
                <Text style={muted}>{item.id}</Text>
                <Text style={muted}>Revision {item.revision}</Text>
              </MissionSection>
            </View>
          ) : null}
          {agentId && item && boundWork === item.id
            ? button(
                "Clear agent Work Item",
                () =>
                  void run(async () => {
                     await rpcBind({ agentId, workId: null });
                  }),
                 missionRun?.status === "running" || !!missionRun?.cleanupPending || agentStatus !== "idle",
              )
            : null}
        </View>
        </ScrollView></Animated.View> : null}
      </View>
      <Modal title="Team health" open={showHealth} onOpenChange={open => { if (!open && !recover.isPending) setShowHealth(false); }}>
        <Modal.Content>
          <Text style={text}>{pendingDeployment ? "Partial deployment — successful sessions retained" : health.data?.rootId ? health.data.partial ? "Team needs attention" : "Team ready" : "No implementation team deployed"}</Text>
          {health.isPending ? <ActivityIndicator color={theme.colors.accent} /> : null}
          {healthError || health.error ? <Text style={{ color: theme.colors.statusDanger }}>{healthError || String(health.error)}</Text> : null}
          {health.data?.roles.map(role => <View key={role.role} style={{ gap: 4, padding: 8, borderBottomWidth: 1, borderColor: theme.colors.border }}>
            <Text style={{ ...text, fontWeight: "600" }}>{role.role} · {role.status}</Text>
            <Text style={muted}>{role.detail}</Text>
            {role.agentId ? <Text selectable style={muted}>{role.agentId}</Text> : null}
            {role.canRecover ? button(`Recover ${role.role}`, () => recover.mutate(role.role), recover.isPending || currentBusy) : null}
          </View>)}
          {pendingDeployment && health.data && !health.data.partial && health.data.rootId ? button("Finish deployment", () => recover.mutate("orchestrator"), recover.isPending || currentBusy) : null}
          {pendingDeployment ? <>
            <Text style={muted}>Abandoning this attempt keeps its sessions and history. You can explicitly deploy again.</Text>
            {button("Abandon partial deployment", () => abandon.mutate(), abandon.isPending || recover.isPending || currentBusy)}
          </> : null}
          {button("Refresh", () => void health.refetch(), recover.isPending)}
          {button("Close", () => setShowHealth(false), recover.isPending)}
        </Modal.Content>
      </Modal>
              {active ? (
                <Modal title={`Edit ${active.role}`} open onOpenChange={open => { if (!open && !save.isPending && !preparingAccess) { setDraft(editorDraft); setEditing(null); setModelPicker(false); } }}>
                  <Modal.Content>
                  <Text style={muted}>Changes update the current configuration. Save to keep them.</Text>
                  {save.error ? <Text style={{ color: theme.colors.statusDanger }}>{String(save.error)}</Text> : null}
                  <Text style={{ ...text, fontWeight: "600" }}>Access</Text>
                  {fixedPolicy ? <>
                    <Text style={muted}>Defined by the {active.role} role.</Text>
                    {roleAccessMismatch ? <Text style={muted}>Role access will be updated when saved.</Text> : null}
                  </> : <>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                    {commonPolicies.map(policy => {
                      const selected = active.permissionPolicy === policy.value || (!active.permissionPolicy && active.role === "orchestrator" && policy.value === "native");
                      return <Pressable key={policy.value} accessibilityRole="button" accessibilityState={{ selected }} disabled={preparingAccess} onPress={() => choosePolicy(policy.value)}
                        style={{ flexGrow: 1, flexBasis: 105, borderWidth: 1, borderColor: selected ? theme.colors.accent : theme.colors.border, borderRadius: 8, padding: 10, gap: 4, backgroundColor: selected ? theme.colors.surface2 : theme.colors.surface1 }}>
                        <Text style={{ ...text, fontWeight: "600" }}>{policy.label}</Text>
                        <Text style={{ ...muted, fontSize: 11 }}>{policy.description}</Text>
                      </Pressable>;
                    })}
                  </View>
                  {active.role !== "orchestrator" ? <>
                    {button(showAdvancedPolicy || advancedPolicies.some(policy => policy.value === active.permissionPolicy) ? "Other access policies" : "Advanced access policies", () => setShowAdvancedPolicy(value => !value))}
                    {showAdvancedPolicy || advancedPolicies.some(policy => policy.value === active.permissionPolicy) ? <SettingsSelect
                      label="Advanced"
                      value={advancedPolicies.some(policy => policy.value === active.permissionPolicy) ? active.permissionPolicy! : ""}
                      options={[{ value: "", label: "Select policy" }, ...advancedPolicies]}
                      disabled={preparingAccess}
                      onValueChange={policy => { if (policy) choosePolicy(policy); }}
                    /> : null}
                  </> : null}
                  </>}
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                    {Object.entries(roleCapabilities(fixedPolicy ? { ...active, ...fixedPolicy } : active)).map(([capability, access]) =>
                      <View key={capability} style={{ borderWidth: 1, borderColor: theme.colors.border, borderRadius: 6, padding: 8, flexGrow: 1 }}>
                        <Text style={{ ...muted, fontSize: 11 }}>{capability}</Text>
                        <Text style={{ color: access.toLowerCase().includes("denied") ? theme.colors.statusDanger : access === "Ask" ? theme.colors.statusWarning : theme.colors.foreground }}>{access}</Text>
                      </View>)}
                  </View>
                  {fixedRole && (!active.provider || supportedProviders.includes(active.provider) || roleAccessMismatch) ?
                    <Text style={muted}>The matching provider profile is configured automatically on Save.</Text> :
                    <Text style={{ color: permissionCheck.data?.status === "blocked" ? theme.colors.statusDanger : theme.colors.foregroundMuted }}>
                      {permissionCheck.isPending ? "Checking execution prerequisites…" : permissionCheck.error ? String(permissionCheck.error) : permissionCheck.data?.detail}
                    </Text>}
                  {!fixedRole && (restrictedPolicy || approvalPolicy || knownToolPolicy) && permissionCheck.data?.status !== "configured" ? <>
                    {button(prepareProvider.isPending ? "Preparing…" : "Set up worker access", () => prepareProvider.mutate({ provider: approvalPolicy ? "omp" : knownToolPolicy ? "opencode" : "codex", role: active.role, policy: active.permissionPolicy }), preparingAccess)}
                    <Text style={muted}>Creates or selects the dedicated provider for this policy.</Text>
                    {prepareProvider.error ? <Text style={{ color: theme.colors.statusDanger }}>{String(prepareProvider.error)}</Text> : null}
                  </> : null}
                  {!fixedRole && managedPrimary && permissionCheck.data?.status !== "configured" ? <>
                    <Text style={muted}>Set up a dedicated provider for the managed team.</Text>
                    <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
                      {(["opencode", "omp", "codex", "pi", "claude"] as const).filter(id => providers.data?.entries.some(p => p.provider === id && p.enabled && p.status === "ready")).map(id =>
                        <View key={id}>{button(`Set up ${id}`, () => preparePrimary.mutate({ provider: id, role: active.role }), preparingAccess)}</View>)}
                    </View>
                    {preparePrimary.error ? <Text style={{ color: theme.colors.statusDanger }}>{String(preparePrimary.error)}</Text> : null}
                  </> : null}
                  <Text style={muted}>Harness / Model</Text>
                  <Pressable accessibilityRole="button" accessibilityLabel="Select model" accessibilityState={{ expanded: modelPicker }}
                    disabled={preparingAccess}
                    onPress={() => {
                      setPickerProvider(availableProviders.find(p => p.provider === displayedProvider)?.provider ?? availableProviders[0]?.provider ?? null);
                      setFilter("");
                      setModelPicker(!modelPicker);
                    }} style={{ padding: 10, borderRadius: 7, borderWidth: 1, borderColor: modelPicker ? theme.colors.accent : theme.colors.border, backgroundColor: theme.colors.surface1, flexDirection: "row", alignItems: "center", gap: 8 }}>
                    {displayedProvider ? <ProviderIcon provider={displayedProvider} size={16} color={theme.colors.foreground} /> : null}
                    <Text style={{ ...text, flex: 1 }} numberOfLines={1}>{active.model || "Select model"}</Text>
                    <Icon name="ChevronDown" size={15} color={theme.colors.foregroundMuted} />
                  </Pressable>
                  {displayedProvider && !providers.isPending && !availableProviders.some(p => p.provider === displayedProvider) ? <Text style={{ color: theme.colors.statusWarning }}>This harness cannot use the role's required access. Select a supported harness and model.</Text> : null}
                  {modelPicker ? <View style={{ borderRadius: 8, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface0, overflow: "hidden" }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, padding: 10, borderBottomWidth: 1, borderColor: theme.colors.border }}>
                      <Icon name="Search" size={15} color={theme.colors.foregroundMuted} />
                      <TextInput value={filter} onChangeText={setFilter} placeholder="Search models..." placeholderTextColor={theme.colors.foregroundMuted} style={{ ...text, flex: 1, padding: 3 }} />
                    </View>
                    <View style={{ flexDirection: "row", minHeight: 220 }}>
                      <View style={{ width: layout.compact ? 100 : 138, borderRightWidth: 1, borderColor: theme.colors.border }}>
                        {availableProviders.map(provider => <Pressable key={provider.provider} accessibilityRole="button" accessibilityState={{ selected: catalogProvider === provider.provider }}
                          onPress={() => setPickerProvider(provider.provider)}
                          style={{ padding: 10, flexDirection: "row", gap: 6, alignItems: "center", backgroundColor: catalogProvider === provider.provider ? theme.colors.surface2 : theme.colors.surface0 }}>
                          <ProviderIcon provider={provider.provider} size={15} color={theme.colors.foreground} />
                          <Text numberOfLines={1} style={{ ...text, flex: 1, fontSize: 12 }}>{provider.label ?? provider.provider}</Text>
                        </Pressable>)}
                      </View>
                      <ScrollView style={{ flex: 1, maxHeight: 300 }} contentContainerStyle={{ padding: 5 }}>
                        {providers.error || models.error || models.data?.error ? <Text style={{ color: theme.colors.statusDanger, padding: 8 }}>{String(providers.error || models.error || models.data?.error)}</Text> : null}
                        {providers.isPending || (catalogProvider && models.isPending) ? <Text style={muted}>Loading models…</Text> : null}
                        {!providers.isPending && !availableProviders.length ? <Text style={muted}>{isolatedPolicy || restrictedPolicy ? "No dedicated custom provider is available." : "No available supported providers."}</Text> : null}
                        {(models.error || models.data?.error ? [] : models.data?.models ?? []).filter(m => m.isSelectable !== false && (m.label + " " + m.id + " " + (m.description ?? "")).toLowerCase().includes(filter.toLowerCase())).map(model => <Pressable key={model.id} accessibilityRole="button" accessibilityLabel={model.label}
                          onPress={() => {
                            if (!catalogProvider) return;
                            change(active.role, { provider: catalogProvider, model: model.id,
                              ...(fixedPolicy ? { ...defaultRolePolicy(active.role, catalogProvider), ...(active.role === "orchestrator" && catalogProvider !== "opencode" ? { modeId: undefined } : {}) } :
                                active.provider !== catalogProvider ? { modeId: requiredMode ?? (managedPrimary && catalogProvider === "ramblings-opencode-primary" ? "build" : undefined) } : {}) });
                            setModelPicker(false);
                          }} style={{ padding: 8, gap: 3, borderRadius: 5, backgroundColor: displayedProvider === catalogProvider && active.model === model.id ? theme.colors.surface2 : theme.colors.surface0 }}>
                          <Text style={text} numberOfLines={1}>{displayedProvider === catalogProvider && active.model === model.id ? "✓ " : ""}{model.label}</Text>
                          <Text style={{ ...muted, fontSize: 11 }} numberOfLines={2}>{model.description || model.id}</Text>
                        </Pressable>)}
                      </ScrollView>
                    </View>
                  </View> : null}
                  {!fixedRole ? <SettingsSelect
                    label="Permission mode"
                    value={active.modeId ?? ""}
                    options={[
                      { value: "", label: `Provider default${defaultPermissionMode ? ` (${defaultPermissionMode.label})` : ""}` },
                      ...(activeProvider?.modes ?? []).map(mode => ({ value: mode.id, label: mode.label })),
                      ...(active.modeId && !activeProvider?.modes?.some(mode => mode.id === active.modeId) ? [{ value: active.modeId, label: `${active.modeId} (saved)` }] : []),
                    ]}
                    onValueChange={modeId => change(active.role, { modeId: modeId || undefined })}
                    disabled={!active.provider || !!requiredMode}
                    hint={currentPermissionMode?.description ?? "Native provider permission mode for newly created sessions. Enforcement depends on the provider."}
                  /> : null}
                  {currentPermissionMode?.colorTier === "dangerous" ? <Text style={{ color: theme.colors.statusDanger }}>This mode permits broad execution without approval prompts.</Text> : null}
                  {fixedRole ? <Text style={muted}>Only harnesses supporting this role's access are shown.</Text> :
                    <Text style={muted}>Skills and role instructions guide behavior; they do not restrict tool access. Choose the provider's permission mode to control execution permissions.</Text>}
                  <Text style={text}>Ramblings Skills</Text>
                  {fixedRole ? <Text style={muted}>{roleSkills(active).join(", ") || "Role instructions only"}</Text> : <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
                    {team.data?.skills.map((s) => (
                      <View key={s.id}>
                        {button(
                          (active.skills.includes(s.id) ? "✓ " : "") + s.id,
                          () =>
                            change(active.role, {
                              skills: active.skills.includes(s.id)
                                ? active.skills.filter((id) => id !== s.id)
                                : [...active.skills, s.id],
                            }),
                        )}
                      </View>
                    ))}
                  </View>}
                  <Text style={muted}>Your harness's own skills remain available.</Text>
                  <Text style={text}>Additional role instructions</Text>
                  <TextInput multiline value={active.prompt ?? ""} onChangeText={prompt => change(active.role, { prompt })}
                    placeholder="Optional instructions for this role"
                    placeholderTextColor={theme.colors.foregroundMuted}
                    style={{ ...text, minHeight: 90, padding: 8, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 6 }} />
                  {button("Apply", () => {
                    if (roleAccessMismatch && fixedPolicy) change(active.role, fixedPolicy);
                    setModelPicker(false); setEditing(null);
                  }, save.isPending || preparingAccess || !fixedModelReady)}
                  {button("Remove role from preset", () => { setDraft(nodes.filter(node => node.role !== active.role)); setEditing(null); setModelPicker(false); }, save.isPending || preparingAccess)}
                  {button("Cancel", () => { setDraft(editorDraft); setEditing(null); setModelPicker(false); }, save.isPending || preparingAccess)}
                  </Modal.Content>
                </Modal>
              ) : null}
      <Modal title="Add role" open={showAddRole} onOpenChange={setShowAddRole}>
        <Modal.Content>
          {remainingRoles.map(role => <View key={role.id}>{button(role.id, () => {
            setEditorDraft(draft);
            setDraft([...nodes, { role: role.id, provider: "", model: "", skills: roleSkills({ role: role.id, skills: [] }), ...defaultRolePolicy(role.id) }]);
            setShowAddRole(false);
            setFilter("");
            setEditing(role.id);
          })}</View>)}
        </Modal.Content>
      </Modal>
      <Modal title="Load preset" open={showPresets} onOpenChange={open => { if (!presetBusy) setShowPresets(open); }}>
        <Modal.Content>
          <Text style={muted}>Current: {currentSource}</Text>
          {draft ? <Text style={{ color: theme.colors.statusWarning }}>Selecting another preset replaces your unsaved configuration.</Text> : null}
          {presetError ? <Text style={{ color: theme.colors.statusDanger }}>{presetError}</Text> : null}
          {presetSource === "project" && legacyPresets.data && (legacyPresets.data.team || legacyPresets.data.names.length > 0) ? <View style={{ gap: 6 }}>
            <Text style={muted}>Legacy local configurations can be copied into this checkout. Existing repository files will never be overwritten; originals remain on this machine.</Text>
            <TextInput value={migrationDestination} onChangeText={setMigrationDestination} placeholder="Optional new named preset" placeholderTextColor={theme.colors.foregroundMuted} style={{ ...text, padding: 8, borderWidth: 1, borderColor: theme.colors.border }} />
            {legacyPresets.data.team ? button(migrationDestination.trim() ? "Copy legacy team as named preset" : "Copy legacy project team", () => void migrateLegacy(), presetBusy || (!!migrationDestination.trim() && !presetNameSchema.safeParse(migrationDestination.trim()).success)) : null}
            {legacyPresets.data.names.length ? <>
              {legacyPresets.data.names.map(name => <View key={name}>{button(`Copy legacy preset: ${name}`, () => void migrateLegacy(name), presetBusy || (!!migrationDestination.trim() && !presetNameSchema.safeParse(migrationDestination.trim()).success))}</View>)}
            </> : null}
          </View> : null}
          <View style={{ borderWidth: 1, borderColor: theme.colors.border, borderRadius: 8, overflow: "hidden" }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, padding: 10, borderBottomWidth: 1, borderColor: theme.colors.border }}>
              <Icon name="Search" size={15} color={theme.colors.foregroundMuted} />
              <TextInput value={presetFilter} onChangeText={setPresetFilter} placeholder="Search presets…" placeholderTextColor={theme.colors.foregroundMuted} style={{ ...text, flex: 1, padding: 3 }} />
            </View>
            <View style={{ flexDirection: "row", minHeight: 185 }}>
              <View style={{ width: layout.compact ? 96 : 126, borderRightWidth: 1, borderColor: theme.colors.border }}>
                {([{ id: "project", label: "Project", icon: "Folder" }, { id: "user", label: "User", icon: "User" }, { id: "builtin", label: "Built-in", icon: "Layers" }] as const)
                  .filter(source => source.id !== "project" || cwd).map(source =>
                    <Pressable key={source.id} accessibilityRole="button" accessibilityState={{ selected: presetSource === source.id }} disabled={presetBusy}
                      onPress={() => { setPresetSource(source.id); setPresetFilter(""); setPresetError(""); }}
                      style={{ flexDirection: "row", gap: 7, alignItems: "center", padding: 10, backgroundColor: presetSource === source.id ? theme.colors.surface2 : theme.colors.surface0 }}>
                      <Icon name={source.icon} size={15} color={theme.colors.foreground} />
                      <Text style={{ ...text, fontSize: 12 }}>{source.label}</Text>
                    </Pressable>)}
              </View>
              <ScrollView style={{ flex: 1, maxHeight: 300 }} contentContainerStyle={{ padding: 5 }}>
                <Text style={{ ...muted, fontSize: 11, padding: 8 }}>{presetSource === "builtin" ? "Built-in templates" : presetSource === "project" ? "Project presets" : "User presets"}</Text>
                {presetSource !== "builtin" && sourcePresets.error ? <Text style={{ color: theme.colors.statusDanger, padding: 8 }}>{String(sourcePresets.error)}</Text> : null}
                {presetSource !== "builtin" && sourcePresets.isPending ? <Text style={{ ...muted, padding: 8 }}>Loading presets…</Text> : null}
                {presetSource !== "builtin" && sourcePresets.data?.length === 0 ? <Text style={{ ...muted, padding: 8 }}>No saved presets yet.</Text> : null}
                {(presetSource === "builtin"
                  ? [{ name: "@default", label: "Default team", detail: "Six built-in execution roles with predefined access" }]
                  : (sourcePresets.data ?? []).map(name => ({ name, label: name, detail: presetSource === "project" && legacyPresets.data
                    ? legacyPresets.data.repositoryNames.includes(name) ? "Repository preset" : "Legacy local preset · migrate to share"
                    : "Saved preset" }))
                ).filter(preset => preset.label.toLowerCase().includes(presetFilter.trim().toLowerCase())).map(preset => (
                    <Pressable key={preset.name} accessibilityRole="button" accessibilityLabel={preset.label}
                      disabled={presetBusy || save.isPending}
                      onPress={() => void loadPreset(preset.name)}
                      style={{ padding: 8, gap: 3, borderRadius: 5, opacity: presetBusy ? 0.5 : 1, backgroundColor: theme.colors.surface0 }}>
                      <Text style={text} numberOfLines={1}>{preset.label}</Text>
                      <Text style={{ ...muted, fontSize: 11 }} numberOfLines={2}>{preset.detail}</Text>
                    </Pressable>
                  ))}
              </ScrollView>
            </View>
          </View>
          <Text style={{ ...muted, fontSize: 12 }}>{presetBusy ? "Loading preset…" : "Select a preset to open it. Templates and saved copies become editable drafts."}</Text>
        </Modal.Content>
      </Modal>
      <Modal title="Import / export preset" open={exchangeMode !== null} onOpenChange={open => { if (!open) setExchangeMode(null); }}>
        <Modal.Content>
          <View style={{ flexDirection: "row", gap: 6 }}>
            {button(`${exchangeMode === "import" ? "✓ " : ""}Import`, () => { setPresetError(""); setExchangeMode("import"); })}
            {button(`${exchangeMode === "export" ? "✓ " : ""}Export`, () => { setPresetError(""); setExchangeMode("export"); })}
          </View>
          {presetError ? <Text style={{ color: theme.colors.statusDanger }}>{presetError}</Text> : null}
          {exchangeMode === "import" ? <>
            <Text style={muted}>{draft ? "Import replaces your unsaved configuration." : "Import a portable JSON preset into the current configuration."}</Text>
            <TextInput multiline value={portableText} onChangeText={setPortableText} placeholder="Paste preset JSON" placeholderTextColor={theme.colors.foregroundMuted} style={{ ...text, minHeight: 140, padding: 8, borderWidth: 1, borderColor: theme.colors.border }} />
            {button("Import preset", () => { try { setDraft(portableTeamSchema.parse(JSON.parse(portableText)).nodes); setExchangeMode(null); } catch (error) { setPresetError(String(error)); } }, !portableText.trim())}
          </> : <>
            <Text style={muted}>Export the current configuration, including unsaved changes.</Text>
            <TextInput multiline editable={false} value={JSON.stringify({ version: 1, nodes }, null, 2)} style={{ ...text, minHeight: 140, padding: 8, borderWidth: 1, borderColor: theme.colors.border }} />
            {button("Copy JSON", async () => { try { await copyText(JSON.stringify({ version: 1, nodes }, null, 2)); setExchangeMode(null); } catch (error) { setPresetError(String(error)); } }, !nodes.length)}
          </>}
        </Modal.Content>
      </Modal>
      <Modal title="Save preset" open={showSave} onOpenChange={open => { if (!save.isPending && !presetBusy && !deploy.isPending) setShowSave(open); }}>
        <Modal.Content>
          <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
            {button(`${saveKind === "current" ? "✓ " : ""}Current configuration`, () => setSaveKind("current"), save.isPending || presetBusy)}
            {button(`${saveKind === "named" ? "✓ " : ""}Named preset`, () => setSaveKind("named"), save.isPending || presetBusy)}
          </View>
          <Text style={muted}>{saveKind === "current" ? "Keep these settings as the active configuration." : "Save a reusable copy for later loading."}</Text>
          <Text style={text}>Save to</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
            {button(`${saveToProject ? "✓ " : ""}Project preset`, () => setSaveToProject(true), !cwd || save.isPending || presetBusy)}
            {button(`${!saveToProject ? "✓ " : ""}User preset`, () => setSaveToProject(false), save.isPending || presetBusy)}
          </View>
          <Text style={muted}>{saveKind === "named" ? (saveToProject ? "Available in this project." : "Available across projects.") : saveToProject ? "Only this project uses this configuration." : "Updates the shared default configuration for projects without an override."}</Text>
          {saveKind === "current" ? <>
          {accessUpdates.length ? <Text style={muted}>Role access will be applied automatically to: {accessUpdates.map(node => node.role).join(", ")}. Selected models are retained through their dedicated provider.</Text> : null}
          {incompatibleAccess.map(node => <View key={node.role}>
            <Text style={{ color: theme.colors.statusWarning }}>{node.role} requires a supported harness.</Text>
            {button(`Choose model for ${node.role}`, () => { setShowSave(false); setEditorDraft(draft); setEditing(node.role); setFilter(""); })}
          </View>)}
          </> : <TextInput value={presetName} onChangeText={setPresetName} placeholder="Preset name (e.g. engineering)" placeholderTextColor={theme.colors.foregroundMuted} style={{ ...text, padding: 8, borderWidth: 1, borderColor: theme.colors.border }} />}
          {save.error || presetError ? <Text style={{ color: theme.colors.statusDanger }}>{presetError || String(save.error)}</Text> : null}
          {button(save.isPending || presetBusy ? "Saving…" : "Save", async () => {
            if (saveKind === "current") { save.mutate(saveToProject); return; }
            setPresetBusy(true);
            setPresetError("");
            try {
              await rpcPresetSave({ name: presetName, team: { version: 1, nodes }, cwd: saveToProject ? cwd! : undefined });
              await cache.invalidateQueries({ queryKey: ["ramblings-presets", props.host.id] });
              setPresetName("");
              setShowSave(false);
            } catch (error) { setPresetError(String(error)); }
            finally { setPresetBusy(false); }
          }, (saveKind === "named" ? !presetNameSchema.safeParse(presetName).success : !!incompatibleAccess.length) || presetBusy || save.isPending || deploy.isPending || (saveToProject && !cwd))}
          {button("Cancel", () => setShowSave(false), save.isPending || presetBusy || deploy.isPending)}
        </Modal.Content>
      </Modal>
      <Modal title="Instruction preview" open={!!preview} onOpenChange={open => { if (!open) setPreview(""); }}>
        <Modal.Content>
          <Text selectable style={muted}>{preview}</Text>
          {button("Close preview", () => setPreview(""))}
        </Modal.Content>
      </Modal>
      <Modal title="Evidence" open={!!evidenceDetail} onOpenChange={open => { if (!open) setEvidenceDetail(null); }}>
        <Modal.Content>
          <Text style={{ ...text, fontWeight: "600" }}>{evidenceDetail?.title}</Text>
          <Text selectable style={muted}>{evidenceDetail?.text}</Text>
          {button("Close", () => setEvidenceDetail(null))}
        </Modal.Content>
      </Modal>
      <Modal title="Project Queue" open={showQueue} onOpenChange={setShowQueue}>
        <Modal.Content>
          <Text style={text}>{currentRun?.status === "running" ? `Running · ${works.data?.find(work => work.id === currentRun.workId)?.title ?? currentRun.workId}` : "No Mission running"}</Text>
          {queueQuery.data?.paused ? <Text style={muted}>{queueQuery.data.paused}</Text> : null}
          {!queueQuery.data?.paused && queueQuery.data?.waiting ? <Text style={muted}>{queueQuery.data.waiting}</Text> : null}
          {queueError || queueQuery.error ? <Text style={{ color: theme.colors.statusDanger }}>{queueError || String(queueQuery.error)}</Text> : null}
          <View style={{ gap: 8 }}>
          {queueQuery.data?.entries.map((entry, index) => <View key={entry.id} onLayout={event => queueLayouts.current.set(entry.id, event.nativeEvent.layout)} style={{ gap: 6, borderBottomWidth: 1, borderColor: theme.colors.border, paddingBottom: 8 }}>
            <Text style={{ ...text, fontWeight: "600" }}>{index + 1}. {entry.title} · {entry.status === "needs-review" ? "Needs review" : entry.status === "dispatching" ? "Dispatching" : "Queued"}</Text>
            {entry.reason ? <Text style={muted}>{entry.reason}</Text> : null}
            {!layout.compact ? <QueueReorderHandle id={entry.id} ids={queueQuery.data!.entries.map(candidate => candidate.id)} layouts={queueLayouts.current}
              disabled={queueAction.isPending || queueQuery.data!.entries.some(candidate => candidate.status === "dispatching")} theme={theme}
              onReorder={(expectedEntryIds, entryIds) => queueAction.mutate({ kind: "reorder", expectedEntryIds, entryIds })} /> : null}
            <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
              {button("Move up", () => queueAction.mutate({ kind: "up", entryId: entry.id }), index === 0 || queueAction.isPending || entry.status === "dispatching")}
              {button("Move down", () => queueAction.mutate({ kind: "down", entryId: entry.id }), index === (queueQuery.data?.entries.length ?? 0) - 1 || queueAction.isPending || entry.status === "dispatching")}
              {button("Remove", () => queueAction.mutate({ kind: "remove", entryId: entry.id }), queueAction.isPending || entry.status === "dispatching")}
            </View>
          </View>)}
          </View>
          {button(queueQuery.data?.paused ? "Resume Queue" : "Pause Queue", () => queueAction.mutate({ kind: queueQuery.data?.paused ? "resume" : "pause" }), queueAction.isPending)}
          {button("Close", () => setShowQueue(false))}
        </Modal.Content>
      </Modal>
      <NativeModal transparent visible={!!launchReview} onRequestClose={() => { if (!launch.isPending && !queueAction.isPending) { setLaunchReview(null); setReassessment(null); } }}>
        <View style={{ flex: 1, justifyContent: "center", alignItems: "center", padding: layout.compact ? 0 : 28, backgroundColor: "rgba(0,0,0,0.55)" }}>
        <View accessibilityViewIsModal style={{ width: "100%", maxWidth: 1000, height: layout.compact ? "100%" : "92%", borderRadius: layout.compact ? 0 : 12, backgroundColor: theme.colors.surface0, padding: 20, gap: 12 }}>
          <Text accessibilityRole="header" style={{ ...text, fontSize: 20, fontWeight: "600" }}>Review Mission / Plan</Text>
          {launchReview ? <>
            <Text style={{ ...text, fontSize: 18, fontWeight: "600" }}>{launchReview.title}</Text>
            <Text style={muted}>Revision {launchReview.revision} · {launchReview.mission?.proposal ? "Proposed changes" : "Confirmed"}</Text>
            <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: 16, paddingBottom: 16 }}>
            <MissionReviewDetails work={launchReview} review={reviewQuery.isFetching ? undefined : reviewQuery.data} theme={theme} />
            {reviewQuery.error ? <Text style={{ color: theme.colors.statusDanger }}>{String(reviewQuery.error)}</Text> : null}
            {!launchReview.mission?.proposal && reviewAvailabilityBlocked ? <Text style={{ color: theme.colors.statusWarning }}>{reviewQuery.data?.availability ? "Resolve unavailable harnesses or models first." : "Checking daemon harness and model catalog…"}</Text> : null}
            <Text style={muted}>Execution · {preference.data ? "Automatic continuation enabled" : "One turn at a time"}</Text>
            {launchReview.mission?.proposal ? <Text style={muted}>Confirming replaces the current objective and clears previous acceptance evidence. Execution requires a separate Start.</Text> : null}
            {!launchReview.mission?.proposal && reassessment === null ? <Text style={muted}>Add to Queue reuses a compatible team. Queue with New Team explicitly authorizes a new team when this Mission reaches the queue head.</Text> : null}
            {reassessment !== null ? <>
              <Text style={muted}>Describe what changed. The Orchestrator will verify prerequisites and retain any unresolved blockers.</Text>
              <TextInput multiline value={reassessment} onChangeText={setReassessment} style={{ ...text, minHeight: 80, padding: 8, borderWidth: 1, borderColor: theme.colors.border }} />
            </> : null}
            </ScrollView>
            {launchError ? <Text style={{ color: theme.colors.statusDanger }}>{launchError}</Text> : null}
            {queueError ? <Text style={{ color: theme.colors.statusDanger }}>{queueError}</Text> : null}
            {!launchReview.mission?.proposal && executionBlocker ? <Text style={{ color: theme.colors.statusWarning }}>{executionBlocker}</Text> : null}
            <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end" }}>
              {button("Cancel", () => { setLaunchReview(null); setReassessment(null); }, launch.isPending || queueAction.isPending)}
              {button(launch.isPending ? "Please wait…" : launchReview.mission?.proposal ? "Confirm" : reassessment !== null ? "Reassess & resume" : "Start now", () => launch.mutate(launchReview.mission?.proposal ? "confirm" : "start"), launch.isPending || reviewQuery.isFetching || !!reviewQuery.error || reviewQuery.data?.work.revision !== launchReview.revision || (launchReview.mission?.proposal && agentStatus !== "idle") || missionRun?.status === "running" || !!missionRun?.cleanupPending || (!launchReview.mission?.proposal && (!!executionBlocker || reviewAvailabilityBlocked)) || (reassessment !== null && !reassessment.trim()))}
              {!launchReview.mission?.proposal && reassessment === null ? ([false, true] as const).map(freshSession => button(freshSession ? "Queue with New Team" : "Add to Queue", () => queueAction.mutate({ kind: "add", workId: launchReview.id, fingerprint: reviewQuery.data!.fingerprint, freshSession }), queueAction.isPending || launch.isPending || reviewQuery.isFetching || !!reviewQuery.error || !reviewQuery.data || reviewAvailabilityBlocked || reviewQuery.data.work.revision !== launchReview.revision || !!reviewQuery.data.blocker || executingWork(launchReview.id))) : null}
            </View>
          </> : null}
        </View>
        </View>
      </NativeModal>
      <Modal title={lifecycleReview?.kind === "archive" ? "Archive Work Item" : lifecycleReview?.kind === "complete" ? "Complete Mission" : "User verification"} open={!!lifecycleReview} onOpenChange={open => { if (!open && !lifecycle.isPending) setLifecycleReview(null); }}>
        <Modal.Content>
          {lifecycleReview ? <>
            <Text style={text}>{lifecycleReview.work.title} · revision {lifecycleReview.work.revision}</Text>
            {lifecycleReview.kind === "archive" ? <Text style={muted}>Archive closes this Work Item without implying successful verification. History, documents and agent sessions are retained.</Text> : lifecycleReview.kind === "complete" ? <Text style={muted}>Complete only after every acceptance criterion and checklist task is settled.</Text> : <>
              <Text style={text}>{lifecycleReview.work.mission?.confirmed?.at(-1)?.acceptance.find(c => c.id === lifecycleReview.criterionId)?.text}</Text>
              {(() => {
                const check = lifecycleReview.work.mission?.manual_checks?.[lifecycleReview.criterionId!];
                return check ? <>
                  <Text style={muted}>Reason: {check.reason}</Text>
                  <Text selectable style={text}>Steps: {check.steps}</Text>
                  <Text selectable style={text}>Expected: {check.expected}</Text>
                  <Text selectable style={muted}>Prior evidence: {check.prior_evidence}</Text>
                </> : null;
              })()}
              <Text style={muted}>Enter your actual observation, including what failed if applicable.</Text>
              <TextInput multiline value={observation} onChangeText={setObservation} style={{ ...text, minHeight: 80, padding: 8, borderWidth: 1, borderColor: theme.colors.border }} />
            </>}
            {lifecycleError ? <Text style={{ color: theme.colors.statusDanger }}>{lifecycleError}</Text> : null}
            {lifecycleReview.kind === "manual" ? <>
              {button("Submit passed", () => lifecycle.mutate("passed"), lifecycle.isPending || !observation.trim())}
              {button("Submit failed", () => lifecycle.mutate("failed"), lifecycle.isPending || !observation.trim())}
            </> : button(lifecycleReview.kind === "archive" ? "Confirm archive" : "Confirm completion", () => lifecycle.mutate(undefined), lifecycle.isPending)}
            {button("Cancel", () => setLifecycleReview(null), lifecycle.isPending)}
          </> : null}
        </Modal.Content>
      </Modal>
      <Modal title={workEditor?.operation === "propose_mission" ? "Edit Mission proposal" : "Edit pending task"} open={!!workEditor} onOpenChange={open => { if (!open && !editWork.isPending) setWorkEditor(null); }}>
        <Modal.Content>
          <Text style={muted}>Work revision {workEditor?.revision}. Changes require an exact revision match.</Text>
          {workEditor ? <WorkEditorFields editor={workEditor} theme={theme} disabled={editWork.isPending}
            onChange={editor => setWorkEditor(current => current ? { ...editor, workId: current.workId, revision: current.revision } : null)} /> : null}
          {workEditorError ? <Text style={{ color: theme.colors.statusDanger }}>{workEditorError}</Text> : null}
          {workEditor && workEditor.operation !== "propose_mission" && executingWork(workEditor.workId) ? <Text style={{ color: theme.colors.statusWarning }}>Pause the Mission and wait for execution to stop before editing tasks.</Text> : null}
          {button(editWork.isPending ? "Saving…" : "Save", () => editWork.mutate(), editWork.isPending || (!!workEditor && workEditor.operation !== "propose_mission" && executingWork(workEditor.workId)))}
          {button("Cancel", () => setWorkEditor(null), editWork.isPending)}
        </Modal.Content>
      </Modal>
    </View>
  );
}
