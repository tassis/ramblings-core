import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const coreStatusSchema = z.object({
  status: z.enum(["ready", "missing", "incompatible", "unavailable"]),
  required: z.string(), version: z.string().nullable(), executable: z.string(),
  platform: z.string(), arch: z.string(), detail: z.string(), command: z.string().nullable(),
});
export type CoreStatus = z.infer<typeof coreStatusSchema>;
export const coreStatusRpc = defineRpc({
  name: "core.status",
  input: z.object({}),
  output: coreStatusSchema,
});

export const roleKey = "ramblings-paseo.role";
export const roleOptOutKey = "ramblings-paseo.role-opt-out";
export const workKey = "ramblings-paseo.work";
export const roleConfigKey = "ramblings-paseo.role-config";
export const projectTeamKey = "ramblings-paseo.project-team";
export const missionRunKey = "ramblings-paseo.mission-run";
export const executionAgentKey = "ramblings-paseo.execution-agent";
export const deployedRolesKey = "ramblings-paseo.deployed-roles";
export const deploymentNodesKey = "ramblings-paseo.deployment-nodes";
export const executionTeamKey = "ramblings-paseo.execution-team";
export const deploymentRootKey = "ramblings-paseo.deployment-root";
export const stagedMissionKey = "ramblings-paseo.staged-mission";
export const deploymentErrorsKey = "ramblings-paseo.deployment-errors";
export const pendingDeploymentKey = "ramblings-paseo.pending-deployment";
export const deploymentAttemptKey = "ramblings-paseo.deployment-attempt";
export const retiredExecutionKey = "ramblings-paseo.retired-execution";
export const missionRunSchema = z.object({
  id: z.string(),
  workId: z.string(),
  status: z.enum(["running", "paused", "completed", "cancelled"]),
  revision: z.number().int().positive(),
  unchangedTurns: z.number().int().nonnegative(),
  lastTurnId: z.string().optional(),
  confirmedRevisions: z.number().int().positive().optional(),
  continuationMessageId: z.string().optional(),
  handledTurnIds: z.array(z.string()).optional(),
  runtimeId: z.string().optional(),
  cleanupPending: z.boolean().optional(),
  activeTurnId: z.string().optional(),
  pendingPermissionIds: z.array(z.string()).optional(),
  permissionDenied: z.boolean().optional(),
  dispatchAccepted: z.boolean().optional(),
  queueAdvance: z.boolean().optional(),
  reason: z.string().optional(),
});
export type MissionRun = z.infer<typeof missionRunSchema>;
export const missionExecutionsRpc = defineRpc({
  name: "mission.executions",
  input: z.object({ cwd: z.string() }),
  output: z.array(z.object({
    agent: z.object({
      id: z.string(), workspaceId: z.string().nullable(),
      status: z.string(), attentionReason: z.string().nullable(),
    }),
    run: missionRunSchema,
  })),
});
export const missionPreferenceRpc = defineRpc({
  name: "mission.preference",
  input: z.object({ cwd: z.string(), enabled: z.boolean().optional() }),
  output: z.boolean(),
});
export const missionControlRpc = defineRpc({
  name: "mission.control",
  input: z.object({
    agentId: z.string(),
    action: z.enum(["start", "reassess", "pause", "cancel", "recover", "cleanup"]),
    workId: z.string().optional(),
    revision: z.number().int().positive().optional(),
    runId: z.string().optional(),
    reassessment: z.string().trim().min(1).optional(),
    fingerprint: z.string().optional(),
  }),
  output: missionRunSchema,
});
export const workBindRpc = defineRpc({
  name: "work.bind",
  input: z.object({ agentId: z.string(), workId: z.string().nullable() }),
  output: z.boolean(),
});
export const missionHandoffRpc = defineRpc({
  name: "mission.handoff",
  input: z.object({ agentId: z.string(), workId: z.string(), revision: z.number().int().positive(), reassessment: z.string().trim().min(1).optional(), fingerprint: z.string().optional() }),
  output: z.string(),
});
export const workLifecycleRpc = defineRpc({
  name: "work.lifecycle",
  input: z.object({
    agentId: z.string(),
    workId: z.uuid(),
    revision: z.number().int().positive(),
    action: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("archive") }),
      z.object({ kind: z.literal("complete") }),
      z.object({ kind: z.literal("manual"), criterionId: z.string().min(1), result: z.enum(["passed", "failed"]), observation: z.string().trim().min(1) }),
    ]),
  }),
  output: z.number().int().positive(),
});
export const missionConfirmRpc = defineRpc({
  name: "mission.confirm",
  input: z.object({
    agentId: z.string(),
    workId: z.string(),
    revision: z.number().int().positive(),
    fingerprint: z.string().optional(),
  }),
  output: z.number().int().positive(),
});
// These providers use native/direct prompt delivery. ACP is not supported.
export const supportedProviders = ["claude", "codex", "opencode", "pi", "omp"];
export function isManagedPrimary(provider: string | null | undefined) {
  return supportedProviders.some(base => provider === `ramblings-${base}-primary`);
}
export const permissionPolicySchema = z.enum(["native", "managed-orchestration", "approval-gated", "known-tool-read-only", "known-tool-workspace-write", "restricted-read-only", "restricted-workspace-write", "isolated-read-only", "isolated-workspace-write"]);
export const primaryDisabledTools = [
  "create_agent", "send_agent_prompt", "cancel_agent", "archive_agent", "kill_agent",
  "update_agent", "set_agent_mode", "create_workspace", "update_workspace",
  "rename_workspace", "archive_workspace", "start_workspace_script", "stop_workspace_script",
  "create_terminal", "kill_terminal", "send_terminal_keys", "create_schedule",
  "pause_schedule", "resume_schedule", "update_schedule", "run_schedule_once",
  "delete_schedule", "create_heartbeat", "delete_heartbeat", "respond_to_permission",
] as const;
export const assetSchema = z.object({
  id: z.string(),
  description: z.string().optional(),
});
export const nodeSchema = z.object({
  role: z.string().min(1),
  provider: z.string(),
  model: z.string(),
  modeId: z.string().min(1).optional(),
  permissionPolicy: permissionPolicySchema.optional(),
  skills: z.array(z.string()),
  prompt: z.string().max(20000).optional(),
});
export type RoleNode = z.infer<typeof nodeSchema>;
export const builtInRoles = ["conductor", "orchestrator", "implementer", "explorer", "librarian", "reviewer", "oracle"] as const;
export function isBuiltInRole(role: string) {
  return builtInRoles.some(member => member === role);
}
export function builtInRoleHarnesses(role: string): readonly string[] {
  return role === "orchestrator" || role === "conductor" ? supportedProviders : ["opencode", "omp", "pi"];
}
export function defaultRolePolicy(role: string, provider = "opencode"): Pick<RoleNode, "permissionPolicy" | "modeId"> {
  if (role === "orchestrator" || role === "conductor") return { permissionPolicy: "managed-orchestration", modeId: role === "conductor" ? "plan" : "build" };
  const harness = provider.replace(/^ramblings-(opencode|omp|pi)-(primary|worker)$/, "$1");
  const writable = role === "implementer";
  return { permissionPolicy: writable ? "known-tool-workspace-write" : "known-tool-read-only",
    modeId: harness === "omp" ? writable ? "write" : "ask" : harness === "pi" ? undefined : writable ? "build" : "plan" };
}

export function changedBuiltInRoles(nodes: RoleNode[], previous: RoleNode[]) {
  return nodes.filter(node => isBuiltInRole(node.role) &&
    (!node.permissionPolicy && node.role !== "orchestrator" && node.role !== "conductor" ||
      !previous.some(old => JSON.stringify(nodeSchema.parse(old)) === JSON.stringify(nodeSchema.parse(node)))));
}

export function roleCapabilities(node: RoleNode): Record<string, string> {
  if (!node.permissionPolicy && node.role !== "orchestrator" && node.role !== "conductor")
    return { Read: "Unconfigured", Edit: "Unconfigured", Execute: "Unconfigured", Delegate: "Unconfigured" };
  switch (node.permissionPolicy) {
    case "known-tool-read-only":
      return { Read: "Allowed", Edit: "Native denied", Execute: "Native denied", Delegate: "Paseo denied" };
    case "known-tool-workspace-write":
      return { Read: "Allowed", Edit: "Allowed", Execute: "Ask", Delegate: "Paseo denied" };
    case "restricted-read-only":
      return { Read: "Allowed", Edit: "Denied", Execute: "Read-only sandbox", Delegate: "Denied" };
    case "restricted-workspace-write":
      return { Read: "Allowed", Edit: "Workspace", Execute: "Workspace sandbox", Delegate: "Denied" };
    case "approval-gated":
      return { Read: "Allowed", Edit: "Ask", Execute: "Ask", Delegate: "Provider-controlled" };
    case "isolated-read-only":
    case "isolated-workspace-write":
      return { Read: "Host policy", Edit: node.permissionPolicy === "isolated-read-only" ? "Read-only host policy" : "Workspace host policy", Execute: "Host policy", Delegate: "Paseo disabled" };
    case "managed-orchestration":
      return { Read: "Provider", Edit: "Provider", Execute: "Provider", Delegate: "Configured roles" };
    default:
      return { Read: "Provider", Edit: "Provider", Execute: "Provider", Delegate: "Provider" };
  }
}
export const teamSchema = z
  .array(nodeSchema)
  .refine(
    (nodes) => new Set(nodes.map((n) => n.role)).size === nodes.length,
    "Duplicate role",
  );
export const teamAvailabilitySchema = z.array(z.object({
  role: z.string(), provider: z.string(), model: z.string(),
  status: z.enum(["ready", "missing", "disabled", "unsupported", "unknown"]),
  detail: z.string(),
}));
export const teamAvailabilityRpc = defineRpc({
  name: "team.availability",
  input: z.object({ cwd: z.string().min(1), nodes: teamSchema }),
  output: teamAvailabilitySchema,
});
export const permissionCheckRpc = defineRpc({
  name: "permission.check",
  input: z.object({ cwd: z.string().min(1), node: nodeSchema }),
  output: z.object({ status: z.enum(["native", "configured", "blocked"]), detail: z.string() }),
});
export const prepareRestrictedProviderRpc = defineRpc({
  name: "permission.prepare-provider",
  input: z.object({ provider: z.enum(["codex", "omp", "opencode", "pi"]).default("codex") }),
  output: z.string(),
});
export const preparePrimaryProviderRpc = defineRpc({
  name: "permission.prepare-primary-provider",
  input: z.object({ provider: z.enum(["codex", "opencode", "omp", "pi", "claude"]) }),
  output: z.string(),
});
export const deployPresetRpc = defineRpc({
  name: "preset.deploy",
  input: z.object({ agentId: z.string(), nodes: teamSchema, project: z.boolean(), replace: z.boolean().optional(), expectedAgentId: z.string().optional() }),
  output: z.string(),
});
export const teamHealthSchema = z.object({
  rootId: z.string().nullable(),
  partial: z.boolean(),
  roles: z.array(z.object({
    role: z.string(),
    agentId: z.string().optional(),
    status: z.enum(["Ready", "Running", "Starting", "Permission needed", "Closed", "Archived", "Missing", "Failed", "Mismatch", "Not deployed"]),
    detail: z.string(),
    canRecover: z.boolean(),
  })),
});
export const teamHealthRpc = defineRpc({
  name: "team.health",
  input: z.object({ agentId: z.string() }),
  output: teamHealthSchema,
});
export const recoverRoleRpc = defineRpc({
  name: "team.recover-role",
  input: z.object({ agentId: z.string(), rootId: z.string(), role: z.string() }),
  output: teamHealthSchema,
});
export const abandonDeploymentRpc = defineRpc({
  name: "team.abandon-deployment",
  input: z.object({ agentId: z.string(), rootId: z.string() }),
  output: z.boolean(),
});
export const activatePresetRpc = defineRpc({
  name: "preset.activate",
  input: z.object({ agentId: z.string(), project: z.boolean() }),
  output: z.boolean(),
});
export const presetNameSchema = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .max(64);
export const portableTeamSchema = z.object({
  version: z.literal(1),
  nodes: teamSchema,
});
export const presetListRpc = defineRpc({
  name: "preset.list",
  input: z.object({ cwd: z.string().min(1).optional() }),
  output: z.array(presetNameSchema),
});
export const presetReadRpc = defineRpc({
  name: "preset.read",
  input: z.object({ name: presetNameSchema, cwd: z.string().min(1).optional() }),
  output: portableTeamSchema,
});
export const presetSaveRpc = defineRpc({
  name: "preset.save",
  input: z.object({ name: presetNameSchema, team: portableTeamSchema, cwd: z.string().min(1).optional() }),
  output: portableTeamSchema,
});
export const conductorSkills = ["brainstorming", "brief-writing", "mission-writing", "planning", "objective-alignment"];
const builtInRoleSkills: Record<string, string[]> = {
  conductor: conductorSkills,
  orchestrator: ["planning", "implementation", "delegation", "verification", "objective-alignment"],
  implementer: ["implementation", "verification"],
  explorer: [],
  librarian: [],
  reviewer: ["verification"],
  oracle: ["planning", "objective-alignment"],
};
export function roleSkills(node: Pick<RoleNode, "role" | "skills">): string[] {
  return isBuiltInRole(node.role) ? [...builtInRoleSkills[node.role]] : node.skills;
}
export const defaultTeam: RoleNode[] = builtInRoles
  .filter(role => role !== "conductor")
  .map(role => ({
    role,
    provider: "",
    model: "",
    ...defaultRolePolicy(role),
    skills: roleSkills({ role, skills: [] }),
  }));
export const objectiveSchema = z.object({
  objective: z.string(),
  constraints: z.array(z.string()).optional(),
  non_goals: z.array(z.string()).optional(),
  decisions: z.array(z.string()).optional(),
  acceptance: z.array(z.object({ id: z.string(), text: z.string() })),
});
export const pendingTaskSchema = z.object({
  id: z.string().min(1),
  title: z.string().trim().min(1),
  phase: z.string().optional(),
  notes: z.string().optional(),
  acceptance: z.array(z.string()).optional(),
});
export const draftEditRpc = defineRpc({
  name: "work.draft-edit",
  input: z.object({
    agentId: z.string(),
    workId: z.uuid(),
    revision: z.number().int().positive(),
    edit: z.discriminatedUnion("operation", [
      z.object({ operation: z.literal("propose_mission"), objective: objectiveSchema }),
      z.object({ operation: z.enum(["add_task", "edit_task"]), task: pendingTaskSchema }),
      z.object({ operation: z.literal("remove_task"), taskId: z.string().min(1) }),
    ]),
  }),
  output: z.number(),
});
export const workSchema = z.object({
  id: z.string(),
  title: z.string(),
  status: z.string(),
  revision: z.number(),
  created_at: z.string().optional(),
  updated_at: z.string().optional(),
  completed_at: z.string().optional(),
  worktree: z.string().optional(),
  mission: z
    .object({
      confirmed: z
        .array(
          objectiveSchema,
        )
        .optional(),
      proposal: objectiveSchema.optional(),
      evidence: z.record(z.string(), z.string()).optional(),
      manual_checks: z.record(z.string(), z.object({
        reason: z.string(), steps: z.string(), expected: z.string(), prior_evidence: z.string(),
        status: z.enum(["pending", "passed", "failed"]), observation: z.string().optional(),
      })).optional(),
    })
    .optional(),
  checklist: z
    .array(
      z.object({
        id: z.string(),
        title: z.string(),
        status: z.string(),
        evidence: z.string().optional(),
        blocker: z.string().optional(),
        phase: z.string().optional(),
        notes: z.string().optional(),
        acceptance: z.array(z.string()).optional(),
      }),
    )
    .optional(),
});
export const queueEntrySchema = z.object({
  id: z.string(),
  workId: z.string(),
  title: z.string(),
  cwd: z.string(),
  agentId: z.string(),
  fingerprint: z.string(),
  freshSession: z.boolean().optional(),
  status: z.enum(["queued", "needs-review", "dispatching"]),
  reason: z.string().optional(),
});
export const missionQueueSchema = z.object({
  entries: z.array(queueEntrySchema),
  runtimeId: z.string().optional(),
  paused: z.string().optional(),
  waiting: z.string().optional(),
  watchedRunIds: z.array(z.string()).optional(),
  observedRunIds: z.array(z.string()).optional(),
});
export const missionReviewRpc = defineRpc({
  name: "mission.review",
  input: z.object({ agentId: z.string(), workId: z.string() }),
  output: z.object({
    work: workSchema, plan: z.string().optional(), fingerprint: z.string(), blocker: z.string().optional(),
    team: teamSchema, cwd: z.string(), availability: teamAvailabilitySchema.optional(),
  }),
});
export const missionQueueRpc = defineRpc({
  name: "mission.queue",
  input: z.object({
    agentId: z.string(),
    action: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("read") }),
      z.object({ kind: z.literal("add"), workId: z.string(), fingerprint: z.string(), freshSession: z.boolean().optional() }),
      z.object({ kind: z.enum(["remove", "up", "down"]), entryId: z.string() }),
      z.object({ kind: z.literal("reorder"), expectedEntryIds: z.array(z.string()), entryIds: z.array(z.string()) }),
      z.object({ kind: z.enum(["pause", "resume"]) }),
    ]),
  }),
  output: missionQueueSchema,
});
export const teamRpc = defineRpc({
  name: "team.read",
  input: z.object({}),
  output: z.object({
    nodes: teamSchema,
    source: z.enum(["user", "builtin"]),
    roles: z.array(assetSchema),
    skills: z.array(assetSchema),
  }),
});
export const projectTeamRpc = defineRpc({
  name: "team.project.read",
  input: z.object({ cwd: z.string() }),
  output: z.object({
    id: z.string(),
    nodes: teamSchema,
    overridden: z.boolean(),
    source: z.enum(["repository", "legacy", "inherited"]),
  }),
});
export const projectTeamSaveRpc = defineRpc({
  name: "team.project.save",
  input: z.object({ cwd: z.string(), nodes: teamSchema }),
  output: teamSchema,
});
export const projectTeamsRpc = defineRpc({
  name: "team.project.list",
  input: z.object({ cwd: z.string().min(1) }),
  output: z.array(
    z.object({ id: z.string(), name: z.string(), nodes: teamSchema }),
  ),
});
export const legacyPresetsRpc = defineRpc({
  name: "preset.project.legacy",
  input: z.object({ cwd: z.string().min(1) }),
  output: z.object({ team: z.boolean(), names: z.array(presetNameSchema), repositoryNames: z.array(presetNameSchema) }),
});
export const migratePresetRpc = defineRpc({
  name: "preset.project.migrate",
  input: z.object({ cwd: z.string().min(1), name: presetNameSchema.optional(), destination: presetNameSchema.optional() }),
  output: z.boolean(),
});
export const saveTeamRpc = defineRpc({
  name: "team.save",
  input: z.object({ nodes: teamSchema }),
  output: teamSchema,
});
export const workRpc = defineRpc({
  name: "work.list",
  input: z.object({ cwd: z.string() }),
  output: z.array(workSchema),
});
export const previewRpc = defineRpc({
  name: "role.preview",
  input: z.object({
    cwd: z.string(),
    role: z.string(),
    workId: z.string().optional(),
    projectTeam: z.boolean().optional(),
  }),
  output: z.object({ text: z.string() }),
});
