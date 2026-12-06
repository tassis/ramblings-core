import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import contribute from "../index.server";
import { draftWork, draftingTool } from "../server/drafting";
import { createCollaborationTool, createCollaboratorFollowupTool } from "../server/collaboration";
import { authorizeEntry, queuedProjects, readMissionQueue, reviewMission, saveMissionQueue } from "../server/mission-queue";
import { registerMissionExecution } from "../server/mission";
import {
  instructions,
  listWork,
  readTeam,
  roleNode,
  saveTeam,
  listPresets,
  readPreset,
  savePreset,
  readProjectTeam,
  saveProjectTeam,
  missionPreference,
  listProjectTeams,
  normalizeRoleAccessChanges,
  core,
  projectIdentity,
  legacyProjectPresets,
  migrateProjectPreset,
} from "../server/core";
import { teamAvailability, assertTeamAvailable } from "../server/team-availability";
import { coreStatus } from "../server/core-status";
import { releaseVersion } from "../shared/release";
import {
  roleKey,
  coreStatusRpc,
  teamRpc,
  roleOptOutKey,
  roleConfigKey,
  workKey,
  projectTeamKey,
  missionRunKey,
  missionControlRpc,
  missionPreferenceRpc,
  missionConfirmRpc,
  missionHandoffRpc,
  missionQueueRpc,
  missionReviewRpc,
  deployPresetRpc,
  teamHealthRpc,
  recoverRoleRpc,
  pendingDeploymentKey,
  deploymentAttemptKey,
  deploymentNodesKey,
  executionTeamKey,
  stagedMissionKey,
  abandonDeploymentRpc,
  deployedRolesKey,
  retiredExecutionKey,
  primaryDisabledTools,
  saveTeamRpc,
  projectTeamSaveRpc,
  executionAgentKey,
  workBindRpc,
  workLifecycleRpc,
  type MissionRun,
} from "../shared/contract";

const root = mkdtempSync(join(tmpdir(), "ramblings-paseo-test-"));
const project = join(root, "project");
const binary = join(root, "ramblings");
const envKeys = [
  "RAMBLINGS_BIN",
  "XDG_CONFIG_HOME",
  "XDG_STATE_HOME",
  "XDG_CACHE_HOME",
] as const;
const original = Object.fromEntries(
  envKeys.map((key) => [key, process.env[key]]),
);
let workId: string;
const availableProviders = {
  snapshot: async () => ({ entries: [{ provider: "opencode", enabled: true, status: "ready" }] }),
  listModels: async () => ({ models: ["expected", "vendor/model"].map(id => ({ id, isSelectable: true })) }),
};

before(() => {
  mkdirSync(project);
  execFileSync("go", ["build", "-o", binary, "./cmd/ramblings"], {
    cwd: resolve(import.meta.dirname, "../../.."),
  });
  Object.assign(process.env, {
    RAMBLINGS_BIN: binary,
    XDG_CONFIG_HOME: join(root, "config"),
    XDG_STATE_HOME: join(root, "state"),
    XDG_CACHE_HOME: join(root, "cache"),
  });
  workId = JSON.parse(
    execFileSync(
      binary,
      ["work", "create", "Probe", "--project", project, "--json"],
      { encoding: "utf8" },
    ),
  ).id;
});

test("daemon Core status remains available while dependent operations fail closed", async () => {
  const handlers = new Map<unknown, (input: any, context: any) => Promise<any>>();
  const cleanup = contribute({
    handle(contract: unknown, handler: (input: any, context: any) => Promise<any>) { handlers.set(contract, handler); },
    addHook() {},
  } as unknown as PluginServerContext);
  const probe = join(root, "setup-probe");
  try {
    process.env.RAMBLINGS_BIN = probe;
    const missing = await handlers.get(coreStatusRpc)!({}, {});
    assert.equal(missing.status, "missing");
    assert.equal(missing.platform, process.platform);
    assert.equal(missing.required, releaseVersion);
    assert.match(missing.command, /SHA256SUMS/);
    await assert.rejects(handlers.get(teamRpc)!({}, {}), /Setup required/);
    assert.throws(() => core(["paths"]), /Setup required/);
    writeFileSync(probe, "#!/bin/sh\nprintf '9.9.9\\n'\n", { mode: 0o755 });
    assert.equal(coreStatus().status, "incompatible");
    writeFileSync(probe, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    assert.equal(coreStatus().status, "unavailable");
    process.env.RAMBLINGS_BIN = binary;
    assert.equal(coreStatus().status, "ready");
    assert.ok(core(["paths"]));
  } finally {
    process.env.RAMBLINGS_BIN = binary;
    await cleanup?.();
  }
});

test("Queue authorization binds confirmed objective, plan and team independently of progress", () => {
  const item = core(["work", "create", "Queue authorization"], project) as { id: string };
  const objective = { objective: "Verify a fixture", acceptance: [{ id: "A1", text: "Verified" }] };
  core(["mission", "propose", item.id, JSON.stringify(objective), "--revision", "1"], project);
  core(["mission", "confirm", item.id, "--revision", "2"], project);
  const team = readTeam();
  const reviewed = reviewMission(project, item.id, team);
  const other = core(["work", "create", "Same objective, different Work Item"], project) as { id: string };
  core(["mission", "propose", other.id, JSON.stringify(objective), "--revision", "1"], project);
  core(["mission", "confirm", other.id, "--revision", "2"], project);
  assert.throws(() => authorizeEntry(project, "conductor", other.id, reviewed.fingerprint, team), /review again/);
  const id = projectIdentity(project).id;
  assert.deepEqual(readMissionQueue(id), { entries: [] });
  const entry = authorizeEntry(project, "conductor", item.id, reviewed.fingerprint, team);
  saveMissionQueue(id, { entries: [entry] });
  assert.deepEqual(readMissionQueue(id), { entries: [entry] });
  assert.ok(queuedProjects().includes(id));
  core(["checklist", "add", item.id, JSON.stringify({ id: "T1", title: "Verify", status: "pending" }), "--revision", "3"], project);
  assert.equal(reviewMission(project, item.id, team).fingerprint, reviewed.fingerprint);
  core(["artifact", "write", item.id, "plan", "Changed plan"], project);
  assert.throws(() => authorizeEntry(project, "conductor", item.id, reviewed.fingerprint, team), /review again/);
  const updated = reviewMission(project, item.id, team);
  assert.equal(updated.plan, "Changed plan");
  core(["mission", "propose", item.id, JSON.stringify({ ...objective, objective: "Changed" }), "--revision", "4"], project);
  assert.throws(() => authorizeEntry(project, "conductor", item.id, updated.fingerprint, team), /pending proposal/);
  saveMissionQueue(id, { entries: [] });
});

test("Queue restart requires explicit resume and uncertain dispatch is never resent", async () => {
  saveTeam([{ role: "orchestrator", provider: "opencode", model: "expected", skills: [] }]);
  const item = core(["work", "create", "Restart queue"], project) as { id: string };
  core(["mission", "propose", item.id, '{"objective":"Verify","acceptance":[{"id":"A1","text":"Verified"}]}', "--revision", "1"], project);
  core(["mission", "confirm", item.id, "--revision", "2"], project);
  const id = projectIdentity(project).id;
  const conductor = { id: "conductor", cwd: project, status: "idle", pendingPermissions: [], metadata: { [roleKey]: "conductor" } };
  const nativeRun = { id: "previous-run", workId: "previous-work", status: "paused", revision: 3, unchangedTurns: 0, reason: "Provider permission request", pendingPermissionIds: ["request"] };
  const previous = { id: "previous", cwd: project, status: "idle", pendingPermissions: [], metadata: { [roleKey]: "orchestrator", [missionRunKey]: nativeRun } };
  const worker = { id: "worker", cwd: project, title: "QA worker", status: "idle", pendingPermissions: [], metadata: { [roleKey]: "librarian" }, labels: { "paseo.parent-agent-id": previous.id } };
  let listed: any[] = [];
  const context = { paseo: {
    providers: { ...availableProviders },
    agents: { ref: (id: string) => ({ refresh: async () => ({ agent: id === worker.id ? worker : id === previous.id ? previous : conductor }) }), list: async () => ({ entries: listed.map(agent => ({ agent })), pageInfo: {} }) },
  } };
  const handlers = new Map<unknown, (input: any, context: any) => Promise<any>>();
  const hooks = new Map<string, (input: any, context: any) => Promise<any>>();
  const register = () => registerMissionExecution({
    handle(contract: unknown, handler: (input: any, context: any) => Promise<any>) { handlers.set(contract, handler); },
    addHook(name: string, handler: (input: any, context: any) => Promise<any>) { hooks.set(name, handler); },
  } as unknown as PluginServerContext);
  let runtime = register();
  const rpc = (action: any) => handlers.get(missionQueueRpc)!({ agentId: conductor.id, action }, context);
  try {
    const reviewed = await handlers.get(missionReviewRpc)!({ agentId: conductor.id, workId: item.id }, context);
    const added = await rpc({ kind: "add", workId: item.id, fingerprint: reviewed.fingerprint });
    assert.equal(added.entries.length, 1);
    assert.equal(added.paused, undefined);
    const first = added.entries[0];
    context.paseo.providers.listModels = async () => ({ models: [] });
    await assert.rejects(rpc({ kind: "add", workId: item.id, fingerprint: reviewed.fingerprint }), /Model absent/);
    await runtime.reconcileQueues(context.paseo as any);
    assert.equal(readMissionQueue(id).entries[0].status, "needs-review");
    assert.match(readMissionQueue(id).entries[0].reason!, /Model absent/);
    context.paseo.providers.listModels = availableProviders.listModels;
    const brokenCheckout = join(root, "broken-checkout");
    mkdirSync(brokenCheckout);
    writeFileSync(join(brokenCheckout, ".git"), "gitdir: missing\n");
    saveMissionQueue(id, { ...added, entries: [{ ...first, cwd: brokenCheckout }] });
    await runtime.reconcileQueues(context.paseo as any);
    assert.equal(readMissionQueue(id).entries[0].status, "needs-review");
    assert.match(readMissionQueue(id).entries[0].reason!, /Checkout unavailable/);
    const second = { ...first, id: "second", workId: "second-work" };
    const third = { ...first, id: "third", workId: "third-work" };
    saveMissionQueue(id, { ...added, entries: [first, second, third] });
    const expectedEntryIds = [first.id, second.id, third.id];
    const entryIds = [third.id, first.id, second.id];
    const reordered = await rpc({ kind: "reorder", expectedEntryIds, entryIds });
    assert.deepEqual(reordered.entries.map((entry: any) => entry.id), entryIds);
    assert.deepEqual(readMissionQueue(id).entries.map(entry => entry.id), entryIds);
    await assert.rejects(rpc({ kind: "reorder", expectedEntryIds, entryIds }), /Queue changed/);
    await assert.rejects(rpc({ kind: "reorder", expectedEntryIds: entryIds, entryIds: [first.id, first.id, second.id] }), /Invalid Queue order/);
    saveMissionQueue(id, { ...reordered, entries: [{ ...third, status: "dispatching" }, first, second] });
    await assert.rejects(rpc({ kind: "reorder", expectedEntryIds: entryIds, entryIds: expectedEntryIds }), /pending dispatch/);
    await assert.rejects(rpc({ kind: "remove", entryId: third.id }), /pending dispatch/);
    const removed = await rpc({ kind: "remove", entryId: second.id });
    assert.deepEqual(removed.entries.map((entry: any) => entry.id), [third.id, first.id]);
    await assert.rejects(rpc({ kind: "reorder", expectedEntryIds: entryIds, entryIds: expectedEntryIds }), /Queue changed/);
    saveMissionQueue(id, added);
    runtime.cleanup();
    runtime = register();
    const restarted = await rpc({ kind: "read" });
    assert.match(restarted.paused, /Service restarted/);
    assert.deepEqual(restarted.entries, added.entries);
    assert.notEqual(restarted.runtimeId, added.runtimeId);
    await runtime.reconcileQueues(context.paseo as any);
    assert.equal(readMissionQueue(id).entries[0].status, "queued");
    const resumed = await rpc({ kind: "resume" });
    assert.equal(resumed.paused, undefined);
    resumed.entries[0].status = "dispatching";
    saveMissionQueue(id, resumed);
    await runtime.reconcileQueues(context.paseo as any);
    assert.match(readMissionQueue(id).paused!, /outcome is unknown/);
    assert.equal((await rpc({ kind: "resume" })).entries[0].status, "needs-review");
    listed = [previous];
    await rpc({ kind: "add", workId: item.id, fingerprint: reviewed.fingerprint });
    await runtime.reconcileQueues(context.paseo as any);
    assert.match(readMissionQueue(id).waiting!, /permission decision/);
    nativeRun.pendingPermissionIds = [];
    nativeRun.reason = "Provider permission denied";
    await runtime.reconcileQueues(context.paseo as any);
    assert.match(readMissionQueue(id).paused!, /permission denied/);
    assert.equal(readMissionQueue(id).entries[0].status, "queued");
    nativeRun.status = "running";
    await rpc({ kind: "resume" });
    nativeRun.status = "paused";
    nativeRun.reason = "Agent turn failed: fixture runtime error";
    await runtime.reconcileQueues(context.paseo as any);
    assert.match(readMissionQueue(id).paused!, /fixture runtime error/);
    nativeRun.status = "running";
    await rpc({ kind: "resume" });
    listed = [];
    await runtime.reconcileQueues(context.paseo as any);
    assert.match(readMissionQueue(id).paused!, /execution is unavailable/);
    assert.equal(readMissionQueue(id).entries[0].status, "queued");
    listed = [previous];
    nativeRun.status = "paused";
    await rpc({ kind: "resume" });
    await Promise.all([
      hooks.get("agent.permission.after")!({ agent: worker, requestId: "denied-worker", resolution: { behavior: "deny" } }, context),
      runtime.reconcileQueues(context.paseo as any),
    ]);
    assert.match(readMissionQueue(id).paused!, /Native collaborator permission denied/);
    assert.equal(readMissionQueue(id).entries[0].status, "queued");
  } finally {
    runtime.cleanup();
    saveMissionQueue(id, { entries: [] });
  }
});

test("Mission continuation requests another turn only for the active run", async () => {
  assert.equal(missionPreference(project), false);
  missionPreference(project, true);
  const item = core(["work", "create", "Continuation", "--project", project], project) as { id: string };
  core(["mission", "propose", item.id, JSON.stringify({
    objective: "Verify a fixture", acceptance: [{ id: "A1", text: "Verified" }],
  }), "--revision", "1", "--project", project], project);
  core(["mission", "confirm", item.id, "--revision", "2", "--project", project], project);
  const metadata: Record<string, unknown> = { [roleKey]: "orchestrator", [workKey]: item.id };
  const agent = { id: "agent", cwd: project, status: "idle", pendingPermissions: [], metadata };
  const messages: string[] = [];
  const queued: { id: string }[] = [];
  const withdrawn: string[] = [];
  let withdrawRace = false;
  let withdrawFailure = false;
  let sendFailure = false;
  let metadataFailure = false;
  let afterMetadataWrite: (() => void) | undefined;
  let failNextMetadata = false;
  let timelineRead = () => ({ error: null, entries: [
    { turnId: "turn-1", item: { type: "compaction", status: "completed" } },
    { turnId: "turn-1", item: { type: "compaction", status: "completed" } },
  ] });
  let reloads = 0;
  const handle = {
    current: () => agent,
    refresh: async () => ({ agent }),
    reload: async () => {
      reloads++;
      agent.status = "idle";
      return { agent };
    },
    backgroundWork: { list: async () => [], stop: async () => {} },
    timeline: { refetch: async () => timelineRead() },
    respondToPermission: async () => { Object.assign(agent, { pendingPermissions: [] }); },
    setMetadata: async (patch: Record<string, unknown>) => {
      if (metadataFailure) throw new Error("Native metadata unavailable");
      if (failNextMetadata) {
        failNextMetadata = false;
        throw new Error("Transient metadata failure");
      }
      Object.assign(metadata, patch);
      afterMetadataWrite?.();
    },
    queue: {
      list: async () => ({ held: false, items: queued }),
      withdraw: async (id: string) => {
        if (withdrawFailure) throw new Error("Native queue unavailable");
        withdrawn.push(id);
        queued.splice(queued.findIndex(item => item.id === id), 1);
        if (withdrawRace) throw new Error("Message already left queue");
      },
    },
    send: async (text: string) => {
      messages.push(text);
      if (sendFailure) {
        metadataFailure = true;
        throw new Error("Ambiguous native send");
      }
    },
  };
  const otherAgents: { agent: any }[] = [];
  const context = { paseo: { providers: { ...availableProviders }, agents: {
    ref: () => handle,
    list: async (options?: any) => ({
      entries: options?.filter?.labels?.["paseo.parent-agent-id"] ? [] : [{ agent }, ...otherAgents],
      pageInfo: {},
    }),
  } } };
  const hooks = new Map<string, (payload: any, context: any) => Promise<any>>();
  let control!: (payload: any, context: any) => Promise<MissionRun>;
  let confirm!: (payload: any, context: any) => Promise<number>;
  let bind!: (payload: any, context: any) => Promise<boolean>;
  let preference!: (payload: any, context: any) => Promise<boolean>;
  const cleanup = contribute({
    handle(contract: unknown, handler: typeof control) {
      if (contract === missionControlRpc) control = handler;
      if (contract === missionConfirmRpc) confirm = handler as unknown as typeof confirm;
      if (contract === workBindRpc) bind = handler as unknown as typeof bind;
      if (contract === missionPreferenceRpc) preference = handler as unknown as typeof preference;
    },
    addHook(name: string, handler: typeof control) { hooks.set(name, handler); },
  } as unknown as PluginServerContext);
  try {
    Object.assign(agent, { provider: "opencode", model: "wrong" });
    metadata[roleConfigKey] = { role: "orchestrator", provider: "opencode", model: "expected", skills: [] };
    saveTeam([metadata[roleConfigKey] as any]);
    metadata[roleConfigKey] = roleNode("orchestrator");
    await assert.rejects(control({ agentId: agent.id, action: "start", workId: item.id }, context), /provider\/model/);
    Object.assign(agent, { model: "expected" });
    otherAgents.push({ agent: { ...agent, id: "other", metadata: {
      [roleKey]: "orchestrator", [missionRunKey]: { id: "other-run", workId: item.id, status: "running", revision: 3, unchangedTurns: 0 },
    } } });
    await assert.rejects(control({ agentId: agent.id, action: "start", workId: item.id }, context), /Another Mission/);
    assert.equal(messages.length, 0);
    otherAgents.length = 0;
    await assert.rejects(control({ agentId: agent.id, action: "start", workId: item.id, revision: 2 }, context), /Review the current/);
    assert.equal(messages.length, 0);
    context.paseo.providers.listModels = async () => ({ models: [] });
    await assert.rejects(control({ agentId: agent.id, action: "start", workId: item.id }, context), /Model absent/);
    assert.equal(messages.length, 0);
    context.paseo.providers.listModels = availableProviders.listModels;
    await control({ agentId: agent.id, action: "start", workId: item.id }, context);
    await assert.rejects(bind({ agentId: agent.id, workId: null }, context), /Pause execution/);
    assert.equal(messages.length, 1);
    const after = hooks.get("agent.turn.after")!;
    const beforeTurn = hooks.get("agent.turn.before")!;
    const finish = async (event: any) => {
      await beforeTurn(event, context);
      await after(event, context);
    };
    const turn = { agent, turnId: "turn-1", outcome: { kind: "completed" } };
    await finish(turn);
    assert.equal(messages.length, 2);
    assert.match(messages[1], /previous native turn reported compaction/);
    assert.match(messages[1], /ramblings_current_context/);
    await after(turn, context);
    assert.equal(messages.length, 2);
    assert.equal(await preference({ cwd: project, enabled: false }, context), false);
    assert.equal(reloads, 0);
    await finish({ ...turn, turnId: "turn-2" });
    assert.equal((metadata[missionRunKey] as MissionRun).status, "paused");
    assert.match((metadata[missionRunKey] as MissionRun).reason!, /Auto execution is off/);
    assert.equal(messages.length, 2);
    assert.equal(await preference({ cwd: project, enabled: true }, context), true);
    context.paseo.providers.listModels = async () => ({ models: [] });
    await assert.rejects(control({ agentId: agent.id, action: "start", workId: item.id }, context), /Model absent/);
    assert.equal(messages.length, 2);
    context.paseo.providers.listModels = availableProviders.listModels;
    saveTeam([{ ...roleNode("orchestrator"), model: "unavailable/new-preset" }]);
    const snapshot = metadata[executionTeamKey];
    metadata[executionTeamKey] = "malformed";
    await assert.rejects(control({ agentId: agent.id, action: "start", workId: item.id }, context), /Saved Team snapshot is invalid/);
    metadata[executionTeamKey] = snapshot;
    const restarted = await control({ agentId: agent.id, action: "start", workId: item.id }, context);
    saveTeam([metadata[roleConfigKey] as any]);
    await after({ ...turn, turnId: "turn-2" }, context);
    assert.equal(messages.length, 3);
    assert.equal((metadata[missionRunKey] as MissionRun).id, restarted.id);
    queued.push({ id: restarted.continuationMessageId! }, { id: "human-message" });
    await control({ agentId: agent.id, action: "cancel" }, context);
    assert.deepEqual(withdrawn.sort(), [restarted.continuationMessageId!, "human-message"].sort());
    assert.equal(queued.length, 0);
    queued.length = 0;
    await after({ ...turn, turnId: "turn-3" }, context);
    assert.equal(messages.length, 3);
    assert.equal((metadata[missionRunKey] as MissionRun).status, "cancelled");
    await assert.rejects(control({ agentId: agent.id, action: "pause" }, context), /No unfinished/);
    await control({ agentId: agent.id, action: "start", workId: item.id }, context);
    const proposal = core(["mission", "propose", item.id, JSON.stringify({
      objective: "Verify revised fixture", acceptance: [{ id: "A2", text: "Reverified" }],
    }), "--revision", "3", "--project", project], project) as { revision: number };
    await assert.rejects(confirm({ agentId: agent.id, workId: item.id, revision: proposal.revision }, context), /Pause execution/);
    await finish({ ...turn, turnId: "turn-4" });
    assert.match((metadata[missionRunKey] as MissionRun).reason!, /awaits confirmation/);
    await assert.rejects(confirm({ agentId: agent.id, workId: item.id, revision: 3 }, context));
    assert.equal(await confirm({ agentId: agent.id, workId: item.id, revision: proposal.revision }, context), 5);
    await control({ agentId: agent.id, action: "start", workId: item.id }, context);
    await hooks.get("agent.close.after")!({ agent }, context);
    assert.match((metadata[missionRunKey] as MissionRun).reason!, /session closed/);
    await control({ agentId: agent.id, action: "start", workId: item.id }, context);
    await finish({ ...turn, turnId: "turn-5", outcome: { kind: "failed", error: { message: "fixture failure" } } });
    assert.match((metadata[missionRunKey] as MissionRun).reason!, /fixture failure/);
    await control({ agentId: agent.id, action: "start", workId: item.id }, context);
    const permissionTurn = { ...turn, turnId: "native-permission-turn" };
    await beforeTurn(permissionTurn, context);
    Object.assign(agent, { pendingPermissions: [{ id: "native-denial", name: "shell" }] });
    await hooks.get("agent.permission.before")!({ agent, request: { id: "native-denial", name: "shell" } }, context);
    assert.equal((metadata[missionRunKey] as MissionRun).status, "paused");
    assert.deepEqual((metadata[missionRunKey] as MissionRun).pendingPermissionIds, ["native-denial"]);
    assert.match((metadata[missionRunKey] as MissionRun).reason!, /Provider permission request/);
    await assert.rejects(control({ agentId: agent.id, action: "start", workId: item.id }, context), /idle/);
    Object.assign(agent, { pendingPermissions: [{ id: "native-denial", name: "shell" }, { id: "native-allow", name: "read" }] });
    await hooks.get("agent.permission.before")!({ agent, request: { id: "native-allow", name: "read" } }, context);
    assert.deepEqual((metadata[missionRunKey] as MissionRun).pendingPermissionIds, ["native-denial", "native-allow"]);
    Object.assign(agent, { pendingPermissions: [{ id: "native-allow", name: "read" }] });
    await hooks.get("agent.permission.after")!({ agent, requestId: "native-denial", resolution: { behavior: "deny" } }, context);
    assert.deepEqual((metadata[missionRunKey] as MissionRun).pendingPermissionIds, ["native-allow"]);
    Object.assign(agent, { pendingPermissions: [] });
    await hooks.get("agent.permission.after")!({ agent, requestId: "native-allow", resolution: { behavior: "allow" } }, context);
    assert.deepEqual((metadata[missionRunKey] as MissionRun).pendingPermissionIds, []);
    const beforeDenial = messages.length;
    await after(permissionTurn, context);
    assert.equal(messages.length, beforeDenial);
    assert.match((metadata[missionRunKey] as MissionRun).reason!, /Provider permission denied/);
    const deniedRun = metadata[missionRunKey] as MissionRun;
    await control({ agentId: agent.id, action: "start", workId: item.id }, context);
    await hooks.get("agent.permission.after")!({ agent: { ...agent, metadata: { ...metadata, [missionRunKey]: deniedRun } }, requestId: "native-denial", resolution: { behavior: "deny" } }, context);
    assert.equal((metadata[missionRunKey] as MissionRun).status, "running");
    Object.assign(agent, { pendingPermissions: [{ id: "cancelled-permission", name: "shell" }] });
    await hooks.get("agent.permission.before")!({ agent, request: { id: "cancelled-permission", name: "shell" } }, context);
    const cancelledPermission = await control({ agentId: agent.id, action: "cancel" }, context);
    assert.equal(cancelledPermission.status, "cancelled");
    assert.equal(cancelledPermission.cleanupPending, false);
    assert.equal(cancelledPermission.pendingPermissionIds, undefined);
    await control({ agentId: agent.id, action: "start", workId: item.id }, context);
    Object.assign(agent, { pendingPermissions: [{ id: "close-permission", name: "shell" }] });
    await hooks.get("agent.permission.before")!({ agent, request: { id: "close-permission", name: "shell" } }, context);
    Object.assign(agent, { pendingPermissions: [] });
    await hooks.get("agent.close.after")!({ agent }, context);
    assert.equal((metadata[missionRunKey] as MissionRun).pendingPermissionIds, undefined);
    assert.match((metadata[missionRunKey] as MissionRun).reason!, /session closed during permission review/);
    await control({ agentId: agent.id, action: "start", workId: item.id }, context);
    const interruptedPermissionTurn = { ...turn, turnId: "interrupted-permission-turn" };
    await beforeTurn(interruptedPermissionTurn, context);
    Object.assign(agent, { pendingPermissions: [{ id: "interrupted-permission", name: "shell" }] });
    await hooks.get("agent.permission.before")!({ agent, request: { id: "interrupted-permission", name: "shell" } }, context);
    Object.assign(agent, { pendingPermissions: [] });
    await after(interruptedPermissionTurn, context);
    assert.deepEqual((metadata[missionRunKey] as MissionRun).pendingPermissionIds, []);
    assert.match((metadata[missionRunKey] as MissionRun).reason!, /review ended with the native turn/);
    await control({ agentId: agent.id, action: "start", workId: item.id }, context);
    const active = metadata[missionRunKey] as MissionRun;
    const beforeDuplicate = messages.length;
    metadata[missionRunKey] = { ...active, handledTurnIds: ["old-turn", "new-turn"], lastTurnId: "new-turn" };
    await after({ ...turn, turnId: "old-turn" }, context);
    assert.equal(messages.length, beforeDuplicate);
    Object.assign(agent, { pendingPermissions: [{ id: "permission" }] });
    await finish({ ...turn, turnId: "permission-turn" });
    assert.match((metadata[missionRunKey] as MissionRun).reason!, /Permission decision required/);
    await assert.rejects(control({ agentId: agent.id, action: "start", workId: item.id }, context), /idle/);
    Object.assign(agent, { pendingPermissions: [] });
    const live = await control({ agentId: agent.id, action: "start", workId: item.id }, context);
    Object.assign(agent, { status: "running" });
    await assert.rejects(control({ agentId: agent.id, action: "recover", runId: live.id }, context), /native agent stops/);
    Object.assign(agent, { status: "idle" });
    await assert.rejects(control({ agentId: agent.id, action: "pause", runId: "stale-run" }, context), /execution changed/);
    metadata[missionRunKey] = { ...live, runtimeId: "previous-runtime" };
    queued.push({ id: live.continuationMessageId! }, { id: "human-prompt" });
    const recovered = await control({ agentId: agent.id, action: "recover", runId: live.id }, context);
    assert.equal(recovered.status, "paused");
    assert.deepEqual(queued, [{ id: "human-prompt" }]);
    queued.length = 0;
    const racing = await control({ agentId: agent.id, action: "start", workId: item.id }, context);
    queued.push({ id: racing.continuationMessageId! }, { id: "human-prompt" });
    withdrawRace = true;
    assert.equal((await control({ agentId: agent.id, action: "cancel", runId: racing.id }, context)).status, "cancelled");
    assert.equal(queued.length, 0);
    queued.length = 0;
    const interrupted = await control({ agentId: agent.id, action: "start", workId: item.id }, context);
    queued.push({ id: interrupted.continuationMessageId! });
    withdrawFailure = true;
    const failedCleanup = await control({ agentId: agent.id, action: "cancel", runId: interrupted.id }, context);
    assert.equal(failedCleanup.cleanupPending, true);
    assert.match(failedCleanup.reason!, /Native queue unavailable/);
    await assert.rejects(control({ agentId: agent.id, action: "start", workId: item.id }, context), /cleanup/);
    withdrawFailure = false;
    withdrawRace = false;
    assert.equal((await control({ agentId: agent.id, action: "cleanup", runId: interrupted.id }, context)).cleanupPending, false);
    const stranded = await control({ agentId: agent.id, action: "start", workId: item.id }, context);
    queued.push({ id: "human-prompt" });
    await finish({ ...turn, turnId: "queued-user-turn" });
    assert.equal((metadata[missionRunKey] as MissionRun).status, "paused");
    assert.equal((metadata[missionRunKey] as MissionRun).id, stranded.id);
    assert.deepEqual(queued, [{ id: "human-prompt" }]);
    queued.length = 0;
    await control({ agentId: agent.id, action: "start", workId: item.id }, context);
    await finish({ ...turn, turnId: "missing-compaction" });
    assert.match(messages.at(-1)!, /ramblings_current_context/);
    assert.doesNotMatch(messages.at(-1)!, /previous native turn reported compaction/);
    await control({ agentId: agent.id, action: "pause" }, context);
    await control({ agentId: agent.id, action: "start", workId: item.id }, context);
    timelineRead = () => { throw new Error("Timeline unavailable"); };
    const beforeTimelineFailure = messages.length;
    await finish({ ...turn, turnId: "timeline-unavailable" });
    assert.equal(messages.length, beforeTimelineFailure + 1);
    assert.match(messages.at(-1)!, /ramblings_current_context/);
    await control({ agentId: agent.id, action: "pause" }, context);
    await control({ agentId: agent.id, action: "start", workId: item.id }, context);
    timelineRead = () => {
      missionPreference(project, false);
      return { error: null, entries: [] };
    };
    const beforePreferenceRace = messages.length;
    await finish({ ...turn, turnId: "preference-race" });
    assert.equal(messages.length, beforePreferenceRace);
    assert.equal((metadata[missionRunKey] as MissionRun).status, "paused");
    missionPreference(project, true);
    await control({ agentId: agent.id, action: "start", workId: item.id }, context);
    timelineRead = () => {
      Object.assign(agent, { backgroundWork: { count: 1 } });
      return { error: null, entries: [] };
    };
    const beforeBackgroundRace = messages.length;
    await finish({ ...turn, turnId: "background-race" });
    assert.equal(messages.length, beforeBackgroundRace);
    assert.equal(reloads, 0);
    assert.equal((metadata[missionRunKey] as MissionRun).status, "paused");
    Object.assign(agent, { backgroundWork: { count: 0 } });
    timelineRead = () => ({ error: null, entries: [] });
    await control({ agentId: agent.id, action: "start", workId: item.id }, context);
    context.paseo.providers.listModels = async () => ({ models: [] });
    const beforeMissingCatalog = messages.length;
    await finish({ ...turn, turnId: "catalog-disappeared" });
    assert.equal(messages.length, beforeMissingCatalog);
    assert.equal((metadata[missionRunKey] as MissionRun).status, "paused");
    assert.match((metadata[missionRunKey] as MissionRun).reason!, /Model absent/);
    context.paseo.providers.listModels = availableProviders.listModels;
    await control({ agentId: agent.id, action: "start", workId: item.id }, context);
    const queueRaceTurn = { ...turn, turnId: "queue-race-after-persist" };
    await beforeTurn(queueRaceTurn, context);
    afterMetadataWrite = () => {
      afterMetadataWrite = undefined;
      queued.push({ id: "user-during-dispatch" });
    };
    const beforeQueueRace = messages.length;
    await after(queueRaceTurn, context);
    assert.equal(messages.length, beforeQueueRace);
    assert.equal((metadata[missionRunKey] as MissionRun).status, "paused");
    assert.deepEqual(queued, [{ id: "user-during-dispatch" }]);
    queued.length = 0;
    await control({ agentId: agent.id, action: "start", workId: item.id }, context);
    const metadataRaceTurn = { ...turn, turnId: "metadata-write-failure" };
    await beforeTurn(metadataRaceTurn, context);
    failNextMetadata = true;
    const beforeMetadataFailure = messages.length;
    await after(metadataRaceTurn, context);
    assert.equal(messages.length, beforeMetadataFailure);
    assert.equal((metadata[missionRunKey] as MissionRun).status, "paused");
    assert.match((metadata[missionRunKey] as MissionRun).reason!, /Transient metadata failure/);
    const ambiguous = await control({ agentId: agent.id, action: "start", workId: item.id }, context);
    // Advance Core so the next boundary attempts a fresh dispatch.
    core(["checklist", "add", item.id, '{"id":"T","title":"Fixture","status":"completed","evidence":"checked"}', "--revision", "5", "--project", project], project);
    sendFailure = true;
    await assert.rejects(finish({ ...turn, turnId: "ambiguous-send" }), /metadata unavailable/);
    const persisted = metadata[missionRunKey] as MissionRun;
    assert.notEqual(persisted.continuationMessageId, ambiguous.continuationMessageId);
    assert.equal(persisted.status, "running");
    sendFailure = false;
    metadataFailure = false;
    await control({ agentId: agent.id, action: "recover", runId: persisted.id }, context);
    const finalRun = await control({ agentId: agent.id, action: "start", workId: item.id }, context);
    core(["acceptance", "record", item.id, "A2", "fixture verified", "--revision", "6", "--project", project], project);
    core(["work", "complete", item.id, "--revision", "7", "--project", project], project);
    metadata[missionRunKey] = { ...finalRun, runtimeId: "previous-runtime" };
    const completed = await control({ agentId: agent.id, action: "recover", runId: finalRun.id }, context);
    assert.equal(completed.status, "completed");
    assert.equal(completed.revision, 8);
  } finally {
    await cleanup?.();
  }
});
after(() => {
  for (const key of envKeys) {
    if (original[key] === undefined) delete process.env[key];
    else process.env[key] = original[key];
  }
  rmSync(root, { recursive: true, force: true });
});

test("team and state use external Core directories", () => {
  assert.equal(readTeam()[0].role, "orchestrator");
  const nodes = [
    {
      role: "conductor",
      provider: "opencode",
      model: "test-model",
      skills: ["brainstorming"],
    },
  ];
  assert.deepEqual(saveTeam(nodes), nodes);
  assert.deepEqual(readTeam(), nodes);
  assert.ok(listWork(project).some(item => item.id === workId));
  const text = instructions(roleNode("conductor"), project, workId);
  assert.match(text, /# Conductor/);
  assert.match(text, /brainstorming\/SKILL.md/);
  assert.match(text, /brief-writing\/SKILL.md/);
  const leadInstructions = instructions({ role: "orchestrator", provider: "opencode", model: "test-model", skills: [] }, project);
  assert.match(leadInstructions, /delegation\/SKILL.md/);
  const librarianInstructions = instructions({ role: "librarian", provider: "opencode", model: "test-model", skills: ["implementation"] }, project);
  assert.doesNotMatch(librarianInstructions, /implementation\/SKILL.md/);
  assert.ok(text.includes(workId));
  assert.throws(
    () => saveTeam([{ ...nodes[0], provider: "custom-acp" }]),
    /Unsupported provider/,
  );
});

test("open hooks activate only explicit role metadata", async () => {
  const hooks = new Map<string, (payload: any, context?: any) => Promise<any>>();
  const server = {
    handle() {},
    addHook(name: string, fn: (payload: any, context?: any) => Promise<any>) {
      hooks.set(name, fn);
    },
  } as unknown as PluginServerContext;
  contribute(server);
  const open = hooks.get("agent.open.before")!;
  const create = hooks.get("agent.create.before")!;
  const request = {
    provider: "opencode",
    cwd: project,
    purpose: "interactive",
    metadata: {},
    env: {},
    appendSystemPrompt: ["existing"],
    tools: [],
  };
  assert.equal(await open({ request }), undefined);
  const selected = {
    ...request,
    metadata: { [roleKey]: "conductor", [workKey]: workId },
  };
  const result = await open({ request: selected });
  assert.equal(result.env.RAMBLINGS_OWNER, "paseo");
  assert.equal(result.appendSystemPrompt[0], "existing");
  assert.ok(!result.appendSystemPrompt[1].includes(workId));
  assert.match(result.appendSystemPrompt[1], /ramblings_current_context/);
  assert.ok(result.tools.some((tool: any) => tool.name === "ramblings_draft_work"));
  const contextTool = result.tools.find((tool: any) => tool.name === "ramblings_current_context");
  const contextResult = await contextTool.execute({}, {
    agent: { id: "conductor" },
    paseo: { agents: { ref: () => ({ refresh: async () => ({ agent: { cwd: project, metadata: selected.metadata } }) }) } },
  });
  assert.equal(JSON.parse(contextResult.text).work.id, workId);
  const unboundResult = await contextTool.execute({}, {
    agent: { id: "conductor" },
    paseo: { agents: { ref: () => ({ refresh: async () => ({ agent: { cwd: project, metadata: { [roleKey]: "conductor" } } }) }) } },
  });
  assert.equal(JSON.parse(unboundResult.text).work, undefined);
  const readContext = (metadata: Record<string, unknown>) => contextTool.execute({}, {
    agent: { id: "primary" },
    paseo: { agents: { ref: () => ({ refresh: async () => ({ agent: { cwd: project, metadata } }) }) } },
  });
  const priorRun = { id: "old-run", workId: "old-work", status: "completed", revision: 3, unchangedTurns: 0 };
  const rebound = await readContext({ [roleKey]: "orchestrator", [workKey]: workId, [missionRunKey]: priorRun });
  assert.equal(JSON.parse(rebound.text).work.id, workId);
  assert.equal(JSON.parse(rebound.text).run, undefined);
  const mismatch = await readContext({ [roleKey]: "orchestrator", [workKey]: workId, [missionRunKey]: { ...priorRun, status: "running" } });
  assert.equal(mismatch.isError, true);
  const invalid = await readContext({ [roleKey]: "orchestrator", [workKey]: workId, [missionRunKey]: {} });
  assert.equal(invalid.isError, true);
  const missing = await readContext({ [roleKey]: "conductor", [workKey]: "00000000-0000-4000-8000-000000000000" });
  assert.equal(missing.isError, true);
  assert.equal((await readContext({ [roleKey]: "librarian" })).isError, true);
  let lookup = 0;
  const changed = await contextTool.execute({}, {
    agent: { id: "conductor" },
    paseo: { agents: { ref: () => ({ refresh: async () => ({
      agent: { cwd: project, metadata: { [roleKey]: "conductor", [workKey]: lookup++ === 0 ? workId : null } },
    }) }) } },
  });
  assert.equal(changed.isError, true);
  assert.match(changed.text, /Context changed during recovery/);
  assert.equal(
    await open({ request: { ...selected, purpose: "history" } }),
    undefined,
  );
  const primaryContext = { paseo: {
    config: { get: async () => ({ config: { providers: { "ramblings-opencode-primary": { extends: "opencode", paseoTools: { disabledTools: primaryDisabledTools } } } } }) },
    providers: {
      snapshot: async () => ({ entries: [{ provider: "ramblings-opencode-primary", status: "ready", enabled: true }] }),
      listModels: async () => ({ models: [{ id: "user-selected-model" }] }),
    },
  } };
  const converted = await create({ request: {
    metadata: selected.metadata, config: { cwd: project, provider: "opencode", model: "user-selected-model", thinkingOptionId: "high" },
  } }, primaryContext);
  assert.equal(converted.config.provider, "ramblings-opencode-primary");
  assert.equal(converted.config.model, "user-selected-model");
  assert.equal(converted.config.thinkingOptionId, "high");
  await assert.rejects(create({ request: {
    metadata: selected.metadata, config: { cwd: project, provider: "opencode", model: "unavailable" },
  } }, primaryContext), /unavailable on the managed Conductor provider/);
  const freelySelected = await create({
      request: {
        metadata: selected.metadata,
        config: { cwd: project, provider: "ramblings-opencode-primary", model: "user-selected-model", modeId: "build" },
      },
    }, primaryContext);
  assert.equal(freelySelected.metadata[roleConfigKey].model, "user-selected-model");
  assert.equal(freelySelected.config.modeId, "plan");
  assert.equal(freelySelected.config.providerOptions.permission.edit, "deny");
  assert.equal(freelySelected.config.providerOptions.permission.bash, "deny");
  const inferred = await create({
    request: {
      metadata: {},
      config: { cwd: project, provider: "ramblings-opencode-primary", model: "user-selected-model", modeId: "build" },
    },
  }, primaryContext);
  assert.equal(inferred.metadata[roleKey], "conductor");
  assert.equal(inferred.config.model, "user-selected-model");
  assert.equal(inferred.config.modeId, "plan");
  assert.deepEqual(inferred.config.providerOptions, freelySelected.config.providerOptions);
  await assert.rejects(create({
    request: { metadata: { [roleOptOutKey]: true }, config: inferred.config },
  }, primaryContext), /Choose a native provider/);
  for (const provider of ["opencode", "ramblings-opencode-worker"]) {
    assert.equal(await create({
      request: { metadata: {}, config: { cwd: project, provider, model: "user-selected-model" } },
    }), undefined);
  }
  const managed = await open({ request: { ...selected, provider: "ramblings-opencode-primary", reason: "create", metadata: freelySelected.metadata } }, primaryContext);
  assert.ok(managed.tools.some((tool: any) => tool.name === "ramblings_draft_work"));
  assert.ok(managed.tools.some((tool: any) => tool.name === "ramblings_create_collaborator"));
  for (const base of ["omp", "pi"]) {
    const provider = `ramblings-${base}-primary`;
    const context = { paseo: {
      config: { get: async () => ({ config: { providers: { [provider]: { extends: base, paseoTools: { disabledTools: primaryDisabledTools } } } } }) },
      providers: {
        snapshot: async () => ({ entries: [{ provider, status: "ready", enabled: true, launchWrap: true }] }),
        listModels: async () => ({ models: [{ id: "local/model" }] }),
      },
    } };
    if (base === "pi") {
      await assert.rejects(create({ request: { metadata: selected.metadata, config: { cwd: project, provider: base, model: "local/model" } } }), /Pi Conductor is not yet supported/);
      await assert.rejects(create({ request: { metadata: selected.metadata, config: { cwd: project, provider, model: "local/model" } } }, context), /verified direct exposure/);
      continue;
    }
    const created = await create({ request: { metadata: selected.metadata, config: { cwd: project, provider, model: "local/model" } } }, context);
    const converted = await create({ request: { metadata: selected.metadata, config: { cwd: project, provider: base, model: "local/model" } } }, context);
    assert.equal(converted.config.provider, provider);
    assert.equal(converted.config.model, "local/model");
    assert.equal(created.config.modeId, base === "omp" ? "ask" : undefined);
    const opened = await open({ request: { ...selected, provider, reason: "create", metadata: created.metadata } }, context);
    assert.ok(opened.wrap?.length);
    assert.ok(opened.tools.some((tool: any) => tool.name === "ramblings_draft_work"));
    assert.ok(opened.tools.some((tool: any) => tool.name === "ramblings_create_collaborator"));
  }
  const originalTeam = readTeam();
  saveTeam([{ role: "orchestrator", provider: "opencode", model: "fixed-model", skills: [] }]);
  try {
    const orchestrator = await open({ request: {
      ...request, metadata: { [roleKey]: "orchestrator" },
    } });
    assert.match(orchestrator.appendSystemPrompt[1], /Default to direct implementation/);
    assert.match(orchestrator.appendSystemPrompt[1], /delegation: read .*\/delegation\/SKILL\.md/);
    assert.match(orchestrator.appendSystemPrompt[1], /implementation: read .*\/implementation\/SKILL\.md/);
    await assert.rejects(create({ request: {
      metadata: { [roleKey]: "orchestrator" },
      config: { provider: "opencode", model: "wrong" },
    } }), /configured Ramblings provider/);
  } finally {
    saveTeam(originalTeam);
  }
  const created = await create({
    request: {
      metadata: selected.metadata,
      config: { cwd: project, provider: "codex", model: "test-model" },
    },
  });
  assert.equal(created.metadata[roleConfigKey].model, "test-model");
  saveTeam([]);
  try {
    const reopened = await open({
      request: { ...selected, provider: "codex", metadata: created.metadata },
    });
    assert.match(reopened.appendSystemPrompt[1], /# Conductor/);
  } finally {
    saveTeam([created.metadata[roleConfigKey]]);
  }
});

test("discussion work tool handles draft artifacts without shell or execution authority", async () => {
  const created = draftWork(
    { operation: "create", title: "-- literal title" },
    project,
  ) as { id: string; revision: number };
  const markdown = "-- example\n# Discussion";
  assert.equal(
    draftWork(
      { operation: "write_document", id: created.id, kind: "brief", markdown },
      project,
    ),
    markdown,
  );
  assert.equal(
    draftWork(
      { operation: "read_document", id: created.id, kind: "brief" },
      project,
    ),
    markdown,
  );
  const proposed = draftWork(
    {
      operation: "propose_mission",
      id: created.id,
      revision: created.revision,
      objective: {
        objective: "Draft a design",
        acceptance: [{ id: "A1", text: "Review the design" }],
      },
    },
    project,
  ) as { mission: { proposal: unknown; confirmed?: unknown } };
  assert.ok(proposed.mission.proposal);
  assert.equal(proposed.mission.confirmed, undefined);
  const added = draftWork({ operation: "add_task", id: created.id, revision: 2, task: { id: "T1", title: "Initial task" } }, project) as { revision: number };
  const edited = draftWork({ operation: "edit_task", id: created.id, revision: added.revision, task: { id: "T1", title: "Revised task" } }, project) as { revision: number };
  assert.throws(() => draftWork({ operation: "remove_task", id: created.id, revision: added.revision, taskId: "T1" }, project), /revision changed/);
  const working = core(["checklist", "update", created.id, '{"id":"T1","title":"Revised task","status":"working"}', "--revision", String(edited.revision), "--project", project], project) as { revision: number };
  assert.throws(() => draftWork({ operation: "remove_task", id: created.id, revision: working.revision, taskId: "T1" }, project), /only edit or remove pending/);
  assert.equal(
    draftingTool.input.safeParse({
      action: { operation: "confirm", id: created.id },
    }).success,
    false,
  );
  const denied = await draftingTool.execute(
    { action: { operation: "show", id: created.id } },
    {
      agent: { metadata: { [roleKey]: "orchestrator" }, cwd: project },
    } as unknown as Parameters<typeof draftingTool.execute>[1],
  );
  assert.equal(denied.isError, true);
});

test("named presets are portable copies and never overwrite existing presets", () => {
  const team = { version: 1 as const, nodes: readTeam() };
  assert.deepEqual(listPresets(), []);
  assert.deepEqual(savePreset("engineering", team), team);
  assert.deepEqual(listPresets(), ["engineering"]);
  assert.deepEqual(readPreset("engineering"), team);
  const projectPreset = { version: 1 as const, nodes: [] };
  assert.deepEqual(savePreset("engineering", projectPreset, project), projectPreset);
  assert.deepEqual(listPresets(project), ["engineering"]);
  assert.deepEqual(readPreset("engineering", project), projectPreset);
  assert.deepEqual(readPreset("engineering"), team);
  assert.throws(
    () => savePreset("engineering", { version: 1, nodes: [] }),
    /EEXIST/,
  );
  assert.throws(() => readPreset("../outside"));
  assert.deepEqual(readTeam(), team.nodes);
  assert.deepEqual(readPreset("engineering"), team);
});

test("repository presets follow Git checkout files across worktrees and clones, with non-destructive legacy migration", async () => {
  const repo = join(root, "portable-repo");
  const worktree = join(root, "portable-worktree");
  const clone = join(root, "portable-clone");
  mkdirSync(repo);
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { stdio: "pipe" });
  git(repo, "init");
  git(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-m", "Initial");
  const identity = projectIdentity(repo);
  const nodes = [{ role: "orchestrator", provider: "opencode", model: "vendor/model", skills: [] }];
  const portable = { version: 1 as const, nodes };
  const config = join(root, "config", "ramblings", "presets", "paseo");
  const legacyTeam = join(config, "projects", identity.id + ".json");
  const legacyNamed = join(config, "teams", "projects", identity.id, "legacy.json");
  mkdirSync(join(config, "projects"), { recursive: true });
  mkdirSync(join(config, "teams", "projects", identity.id), { recursive: true });
  writeFileSync(legacyTeam, JSON.stringify({ id: identity.id, name: identity.name, nodes }));
  writeFileSync(legacyNamed, JSON.stringify(portable));
  assert.deepEqual(legacyProjectPresets(repo), { team: true, names: ["legacy"], repositoryNames: [] });
  assert.equal(readProjectTeam(repo).source, "legacy");
  assert.deepEqual(readProjectTeam(repo).nodes, nodes);
  assert.deepEqual(readPreset("legacy", repo), portable);
  migrateProjectPreset(repo);
  migrateProjectPreset(repo, "legacy");
  assert.equal(readProjectTeam(repo).source, "repository");
  assert.deepEqual(legacyProjectPresets(repo).repositoryNames, ["legacy"]);
  assert.throws(() => migrateProjectPreset(repo), /EEXIST/);
  assert.throws(() => migrateProjectPreset(repo, "legacy"), /EEXIST/);
  migrateProjectPreset(repo, undefined, "old-team");
  assert.deepEqual(readPreset("old-team", repo), portable);
  assert.deepEqual(JSON.parse(readFileSync(legacyTeam, "utf8")).nodes, nodes);
  assert.deepEqual(JSON.parse(readFileSync(legacyNamed, "utf8")), portable);
  const local = join(repo, ".ramblings", "presets", "paseo");
  assert.deepEqual(JSON.parse(readFileSync(join(local, "team.json"), "utf8")), nodes);
  assert.deepEqual(JSON.parse(readFileSync(join(local, "teams", "legacy.json"), "utf8")), portable);
  git(repo, "add", ".ramblings");
  git(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "Portable presets");
  git(repo, "worktree", "add", "-b", "other", worktree);
  git(root, "clone", repo, clone);
  assert.equal(projectIdentity(worktree).id, identity.id);
  assert.notEqual(projectIdentity(clone).id, identity.id);
  assert.deepEqual(readProjectTeam(clone).nodes, nodes);
  assert.deepEqual(readPreset("legacy", clone), portable);
  const subdir = join(worktree, "nested");
  mkdirSync(subdir);
  const changed = [{ ...nodes[0], model: "expected" }];
  saveProjectTeam(subdir, changed);
  assert.deepEqual(readProjectTeam(worktree).nodes, changed);
  assert.deepEqual(readProjectTeam(repo).nodes, nodes);
  assert.deepEqual(readProjectTeam(clone).nodes, nodes);
  const item = core(["work", "create", "Bound checkout fixture"], repo) as { id: string };
  core(["work", "bind", item.id, worktree, "--revision", "1"], repo);
  core(["mission", "propose", item.id, '{"objective":"Verify","acceptance":[{"id":"A1","text":"Verified"}]}', "--revision", "2"], repo);
  core(["mission", "confirm", item.id, "--revision", "3"], repo);
  const conductor = { id: "bound-conductor", cwd: repo, status: "idle", metadata: { [roleKey]: "conductor", [projectTeamKey]: identity.id } };
  const catalogDirectories: string[] = [];
  const stagedAgents: any[] = [];
  const context = { paseo: {
    agents: { ref: () => ({ refresh: async () => ({ agent: conductor }) }), list: async () => ({ entries: stagedAgents.map(agent => ({ agent })), pageInfo: {} }) },
    providers: { snapshot: availableProviders.snapshot, listModels: async (_provider: string, { cwd }: { cwd: string }) => {
      catalogDirectories.push(cwd);
      return { models: cwd === worktree ? [] : [{ id: "expected", isSelectable: true }] };
    } },
  } };
  const handlers = new Map<unknown, (input: any, context: any) => Promise<any>>();
  const execution = registerMissionExecution({
    handle(contract: unknown, handler: (input: any, context: any) => Promise<any>) { handlers.set(contract, handler); },
    addHook() {},
  } as unknown as PluginServerContext);
  try {
    const review = await handlers.get(missionReviewRpc)!({ agentId: conductor.id, workId: item.id }, context);
    assert.deepEqual(review.team, changed);
    assert.equal(review.availability[0].status, "missing");
    await assert.rejects(handlers.get(missionQueueRpc)!({ agentId: conductor.id, action: { kind: "add", workId: item.id, fingerprint: review.fingerprint } }, context), /Model absent/);
    assert.ok(catalogDirectories.length > 0 && catalogDirectories.every(cwd => cwd === worktree));
    stagedAgents.push({ id: "staged", cwd: worktree, status: "idle", metadata: {
      [roleKey]: "orchestrator", [stagedMissionKey]: { workId: item.id, sourceId: conductor.id, fresh: true },
      [executionTeamKey]: changed,
    } });
    saveProjectTeam(worktree, nodes);
    const stagedReview = await handlers.get(missionReviewRpc)!({ agentId: conductor.id, workId: item.id }, context);
    assert.deepEqual(stagedReview.team, changed);
    await assert.rejects(handlers.get(missionQueueRpc)!({ agentId: conductor.id, action: { kind: "add", workId: item.id, fingerprint: stagedReview.fingerprint } }, context), /another execution mode/);
    await assert.rejects(handlers.get(missionQueueRpc)!({ agentId: conductor.id, action: { kind: "add", workId: item.id, fingerprint: stagedReview.fingerprint, freshSession: true } }, context), /Model absent/);
  } finally {
    execution.cleanup();
  }
});

test("provider/model availability fails closed, distinguishes reasons and rechecks fixed bindings", async () => {
  const node = { role: "orchestrator", provider: "opencode", model: "vendor/model", skills: [] };
  let entries: any[] = [];
  let models: any[] | undefined;
  let error: string | undefined;
  const paseo = { providers: {
    snapshot: async () => ({ entries }),
    waitForReady: async () => ({ entries }),
    listModels: async () => ({ models, error }),
  } } as any;
  const status = async () => (await teamAvailability([node], project, paseo))[0].status;
  assert.equal(await status(), "missing");
  entries = [{ provider: "opencode", enabled: false, status: "ready" }];
  assert.equal(await status(), "disabled");
  entries = [{ provider: "opencode", enabled: true, status: "loading" }];
  assert.equal(await status(), "unknown");
  entries[0].status = "ready";
  assert.equal(await status(), "unknown");
  models = [{ id: "another/model" }];
  assert.equal(await status(), "missing");
  await assert.rejects(assertTeamAvailable([node], project, paseo), /orchestrator.*vendor\/model/);
  models = [{ id: node.model, isSelectable: false }];
  assert.equal(await status(), "disabled");
  models[0].isSelectable = true;
  error = "catalog unavailable";
  assert.equal(await status(), "unknown");
  error = undefined;
  assert.equal(await status(), "ready");
  await assertTeamAvailable([node], project, paseo);
  assert.equal(node.model, "vendor/model");
});

test("built-in role access is fixed on edited or new entries while legacy and custom entries are preserved", () => {
  const legacy = { role: "librarian", provider: "opencode", model: "vendor/model", skills: [], permissionPolicy: "native" as const };
  assert.deepEqual(normalizeRoleAccessChanges([legacy], [legacy]), [legacy]);
  assert.deepEqual(normalizeRoleAccessChanges([{ ...legacy, model: "another/model" }], [legacy]), [
    { ...legacy, model: "another/model", permissionPolicy: "known-tool-read-only", modeId: "plan" },
  ]);
  assert.deepEqual(normalizeRoleAccessChanges([legacy], []), [
    { ...legacy, permissionPolicy: "known-tool-read-only", modeId: "plan" },
  ]);
  const implementer = { role: "implementer", provider: "opencode", model: "vendor/model", skills: [] };
  assert.deepEqual(normalizeRoleAccessChanges([implementer], [implementer]), [
    { ...implementer, permissionPolicy: "known-tool-workspace-write", modeId: "build" },
  ]);
  const custom = { ...legacy, role: "custom-reference" };
  assert.deepEqual(normalizeRoleAccessChanges([custom], []), [custom]);
});

test("both save destinations normalize built-in role access and retain the selected model", async () => {
  const original = readTeam();
  const other = join(root, "role-access-save");
  mkdirSync(other);
  const handlers = new Map<unknown, (input: any, context: any) => Promise<any>>();
  const cleanup = contribute({
    handle(contract: unknown, handler: (input: any, context: any) => Promise<any>) { handlers.set(contract, handler); },
    addHook() {},
  } as unknown as PluginServerContext);
  const profiles: Record<string, unknown> = {};
  const context = { paseo: {
    config: { get: async () => ({ config: { providers: profiles } }), patch: async (patch: any) => Object.assign(profiles, patch.providers) },
    providers: { snapshot: async () => ({ entries: ["opencode", "omp", "pi"].map(provider => ({ provider, enabled: true, status: "ready" })) }) },
  } };
  const node = { role: "librarian", provider: "opencode", model: "vendor/model", skills: [], permissionPolicy: "native" as const };
  const expected = { ...node, provider: "ramblings-opencode-worker", permissionPolicy: "known-tool-read-only", modeId: "plan" };
  try {
    const implementer = { role: "implementer", provider: "opencode", model: "vendor/model", skills: [] };
    saveProjectTeam(other, [implementer]);
    assert.deepEqual(await handlers.get(projectTeamSaveRpc)!({ cwd: other, nodes: [implementer] }, context), [
      { ...implementer, provider: "ramblings-opencode-worker", permissionPolicy: "known-tool-workspace-write", modeId: "build" },
    ]);
    assert.deepEqual(await handlers.get(projectTeamSaveRpc)!({ cwd: other, nodes: [node] }, context), [expected]);
    assert.deepEqual(readProjectTeam(other).nodes, [expected]);
    assert.deepEqual(await handlers.get(saveTeamRpc)!({ nodes: [node] }, context), [expected]);
    assert.deepEqual(readTeam(), [expected]);
    for (const provider of ["omp", "pi"]) {
      const reader = { ...node, provider };
      const writer = { ...implementer, provider };
      const result = await handlers.get(projectTeamSaveRpc)!({ cwd: other, nodes: [reader, writer] }, context);
      assert.deepEqual(result, [
        { ...reader, provider: `ramblings-${provider}-worker`, permissionPolicy: "known-tool-read-only", modeId: provider === "omp" ? "ask" : undefined },
        { ...writer, provider: `ramblings-${provider}-worker`, permissionPolicy: "known-tool-workspace-write", modeId: provider === "omp" ? "write" : undefined },
      ]);
    }
  } finally {
    saveTeam(original);
    await cleanup?.();
  }
});

test("project teams remain isolated and cannot activate in another project", async () => {
  const other = join(root, "other");
  mkdirSync(other);
  const user = readTeam();
  const nodes = user.map((node) => ({ ...node, model: "project-model" }));
  assert.equal(readProjectTeam(project).overridden, false);
  saveProjectTeam(project, nodes);
  const saved = readProjectTeam(project);
  assert.deepEqual(saved.nodes, nodes);
  assert.equal(saved.overridden, true);
  assert.deepEqual(readProjectTeam(other).nodes, user);
  assert.deepEqual(readTeam(), user);
  assert.equal(listProjectTeams(project)[0].id, saved.id);
  const hooks = new Map<string, (payload: any) => Promise<any>>();
  contribute({
    handle() {},
    addHook(name: string, fn: (payload: any) => Promise<any>) {
      hooks.set(name, fn);
    },
  } as unknown as PluginServerContext);
  const create = hooks.get("agent.create.before")!;
  const request = {
    metadata: { [roleKey]: "conductor", [projectTeamKey]: saved.id },
    config: { cwd: project, provider: "codex", model: "project-model" },
  };
  const created = await create({ request });
  assert.equal(created.metadata[roleConfigKey].model, "project-model");
  const automatic = await create({ request: { ...request, metadata: { [roleKey]: "conductor" } } });
  assert.equal(automatic.metadata[projectTeamKey], saved.id);
  const inherited = await create({ request: { ...request, metadata: { [roleKey]: "conductor" }, config: { ...request.config, cwd: other } } });
  assert.equal(inherited.metadata[projectTeamKey], null);
  await assert.rejects(
    create({
      request: { ...request, config: { ...request.config, cwd: other } },
    }),
    /different project/,
  );
});

test("configured collaboration uses native parent, exact role binding and selected project team", async () => {
  const nodes = [
    { role: "explorer", provider: "opencode", model: "vendor/model", permissionPolicy: "native" as const, skills: ["verification"] },
    { role: "implementer", provider: "opencode", model: "vendor/model", permissionPolicy: "native" as const, skills: ["implementation"] },
    { role: "librarian", provider: "opencode", model: "vendor/reference", permissionPolicy: "native" as const, skills: ["verification"] },
  ];
  saveProjectTeam(project, nodes);
  const selected = readProjectTeam(project);
  const collaborationTool = createCollaborationTool(nodes);
  const metadata: Record<string, unknown> = { [roleKey]: "orchestrator", [projectTeamKey]: selected.id };
  const parent = { refresh: async () => ({ agent: { cwd: project, metadata } }), setMetadata: async (patch: Record<string, unknown>) => Object.assign(metadata, patch) };
  const calls: unknown[] = [];
  const context = {
    agent: { id: "parent" },
    paseo: { agents: {
      ref: () => parent,
      list: async () => ({ entries: [], pageInfo: {} }),
      create: async (input: unknown) => { calls.push(input); return { id: "child" }; },
    } },
  } as unknown as Parameters<typeof collaborationTool.execute>[1];
  const result = await collaborationTool.execute({ role: "explorer", title: "Inspect fixture", assignment: "Review arithmetic" }, context);
  assert.equal(result.isError, undefined);
  assert.deepEqual(calls, [{
    parent, cwd: project, title: "Inspect fixture",
    config: { provider: "opencode/vendor/model" },
    metadata: { [roleKey]: "explorer", [roleConfigKey]: nodes[0], [projectTeamKey]: selected.id },
    prompt: "Review arithmetic",
  }]);
  const denied = await collaborationTool.execute({ role: "orchestrator", title: "Nested", assignment: "Review" }, context);
  assert.equal(denied.isError, true);
  metadata[missionRunKey] = { id: "cancelled", workId: "work", status: "cancelled", revision: 1, unchangedTurns: 0, cleanupPending: true };
  const cancelled = await collaborationTool.execute({ role: "explorer", title: "Late assignment", assignment: "Review" }, context);
  assert.match(cancelled.text!, /Mission cancelled/);
  delete metadata[missionRunKey];
  metadata[roleKey] = "conductor";
  const advisory = await collaborationTool.execute({ role: "explorer", title: "Advice", assignment: "Read and summarize" }, context);
  assert.equal(advisory.isError, undefined);
  const reference = await collaborationTool.execute({ role: "librarian", title: "References", assignment: "Review documentation" }, context);
  assert.equal(reference.isError, undefined);
  assert.deepEqual(calls[2], {
    parent, cwd: project, title: "References", config: { provider: "opencode/vendor/reference" },
    metadata: { [roleKey]: "librarian", [roleConfigKey]: nodes[2], [projectTeamKey]: selected.id },
    prompt: "Review documentation",
  });
  const implementation = await collaborationTool.execute({ role: "implementer", title: "Implement", assignment: "Change code" }, context);
  assert.match(implementation.text!, /only consult/);
  metadata[roleKey] = "orchestrator";
  saveProjectTeam(project, [{ ...nodes[0], skills: [] }]);
  const changed = await collaborationTool.execute({ role: "explorer", title: "Changed", assignment: "Review" }, context);
  assert.match(changed.text!, /configuration changed/);
  metadata[roleKey] = "explorer";
  assert.equal((await collaborationTool.execute({ role: "explorer", title: "Nested", assignment: "Review" }, context)).isError, true);
  assert.equal(calls.length, 3);
});

test("follow-up only reaches the caller's configured idle collaborator", async () => {
  const node = { role: "librarian", provider: "opencode", model: "vendor/model", skills: [], permissionPolicy: "native" as const };
  saveProjectTeam(project, [node]);
  const team = readProjectTeam(project);
  const parent = { id: "parent", cwd: project, workspaceId: "discussion", metadata: { [roleKey]: "conductor", [projectTeamKey]: team.id } };
  const child = { id: "child", cwd: project, workspaceId: "discussion", provider: node.provider, model: node.model, labels: { "paseo.parent-agent-id": "parent" },
    metadata: { [roleKey]: "librarian", [roleConfigKey]: team.nodes[0], [projectTeamKey]: team.id }, status: "idle", pendingPermissions: [] };
  const messages: string[] = [];
  const handles = {
    parent: { refresh: async () => ({ agent: parent }) },
    child: { refresh: async () => ({ agent: child }), queue: { list: async () => ({ held: false, items: [] }) }, send: async (text: string) => { messages.push(text); } },
  };
  const tool = createCollaboratorFollowupTool(team.nodes);
  const context = { agent: { id: parent.id }, paseo: { agents: { ref: (id: keyof typeof handles) => handles[id] } } } as unknown as Parameters<typeof tool.execute>[1];
  const input = { agentId: "child", assignment: "Review the documented API" };
  assert.equal((await tool.execute(input, context)).isError, undefined);
  child.labels["paseo.parent-agent-id"] = "another-parent";
  assert.equal((await tool.execute(input, context)).isError, true);
  child.labels["paseo.parent-agent-id"] = parent.id;
  child.model = "vendor/different";
  assert.equal((await tool.execute(input, context)).isError, true);
  child.model = node.model;
  child.status = "running";
  assert.equal((await tool.execute(input, context)).isError, true);
  assert.deepEqual(messages, [input.assignment]);
});

test("Conductor handoff requires the displayed confirmed revision and verifies all idle roles before sending the first prompt", async () => {
  const nodes = [
    { role: "orchestrator", provider: "opencode", model: "vendor/model", skills: ["implementation"] },
    { role: "librarian", provider: "opencode", model: "vendor/model", modeId: "plan", permissionPolicy: "native" as const, skills: ["verification"] },
  ];
  saveProjectTeam(project, nodes);
  const team = readProjectTeam(project);
  const item = core(["work", "create", "Handoff"], project) as { id: string };
  core(["mission", "propose", item.id, '{"objective":"Verify","acceptance":[{"id":"A1","text":"Verified"}]}', "--revision", "1"], project);
  const metadata: Record<string, unknown> = { [roleKey]: "conductor", [workKey]: item.id, [projectTeamKey]: team.id };
  const parent = {
    refresh: async () => ({ agent: { id: "parent", cwd: project, status: "idle", pendingPermissions: [], metadata } }),
    queue: { list: async () => ({ held: false, items: [] }) },
    setMetadata: async (patch: Record<string, unknown>) => Object.assign(metadata, patch),
  };
  const calls: any[] = [];
  const workspaceCalls: unknown[] = [];
  const native = new Map<string, any>();
  const handles = new Map<string, any>();
  const sent: string[] = [];
  const workspace = { id: "implementation", agents: { create: async (input: any) => {
    calls.push(input);
    const id = calls.length === 1 ? "child" : `child-${calls.length}`;
    const config = input.metadata[roleConfigKey];
    const snapshot = { id, cwd: project, workspaceId: "implementation", status: "idle", pendingPermissions: [],
      provider: config.provider, model: config.model, currentModeId: config.modeId,
      labels: { "paseo.parent-agent-id": id === "child" ? "parent" : "child" }, metadata: { ...input.metadata } };
    native.set(id, snapshot);
    const handle = { id, refresh: async () => ({ agent: snapshot }), queue: { list: async () => ({ held: false, items: [] }) },
      setMetadata: async (patch: Record<string, unknown>) => Object.assign(snapshot.metadata, patch),
      send: async (prompt: string) => { assert.equal(native.size, 2); sent.push(prompt); snapshot.status = "running"; } };
    handles.set(id, handle);
    return handle;
  } } };
  const context = { paseo: {
    providers: availableProviders,
    agents: { ref: (id: string) => handles.get(id) ?? parent, list: async (options?: any) => ({
      entries: [...native.values()].filter(agent => !options?.filter?.labels || agent.labels["paseo.parent-agent-id"] === options.filter.labels["paseo.parent-agent-id"]).map(agent => ({ agent })),
      pageInfo: {},
    }) },
    workspaces: { create: async (input: unknown) => {
      workspaceCalls.push(input);
      return workspace;
    }, ref: () => ({ ...workspace, refresh: async () => workspace }) },
  } };
  let handoff!: (input: any, context: any) => Promise<string>;
  const cleanup = contribute({
    handle(contract: unknown, handler: typeof handoff) { if (contract === missionHandoffRpc) handoff = handler; },
    addHook() {},
  } as unknown as PluginServerContext);
  try {
    await assert.rejects(handoff({ agentId: "parent", workId: item.id, revision: 2 }, context), /confirmed Mission/);
    core(["mission", "confirm", item.id, "--revision", "2"], project);
    await assert.rejects(handoff({ agentId: "parent", workId: item.id, revision: 2 }, context), /confirmed Mission/);
    assert.equal(await handoff({ agentId: "parent", workId: item.id, revision: 3 }, context), "child");
    assert.equal(metadata[executionAgentKey], "child");
    assert.equal(await handoff({ agentId: "parent", workId: item.id, revision: 3 }, context), "child");
    assert.equal(calls.length, 2);
    assert.equal(sent.length, 1);
    assert.deepEqual(workspaceCalls, [{
      source: { kind: "directory", path: project },
      callerAgentId: "parent",
      title: "Implementation — Handoff",
      idempotencyKey: `ramblings-implementation:parent:${item.id}`,
    }]);
    assert.equal(calls[0].parent, parent);
    assert.equal(calls[0].metadata[roleKey], "orchestrator");
    assert.equal(calls[0].metadata[workKey], item.id);
    assert.equal(calls[0].prompt, undefined);
    assert.equal(calls[1].prompt, undefined);
    assert.equal(native.get("child").metadata[missionRunKey].status, "running");
  } finally {
    await cleanup?.();
  }
});

test("Lifecycle actions preserve blockers, verify user observations and archive only stopped work", async () => {
  const item = core(["work", "create", "Lifecycle"], project) as { id: string };
  const objective = '{"objective":"Verify","acceptance":[{"id":"A1","text":"Device"},{"id":"A2","text":"Automated"}]}';
  const change = (args: string[], revision: number) => core([...args, "--revision", String(revision)], project) as { revision: number };
  change(["mission", "propose", item.id, objective], 1);
  change(["mission", "confirm", item.id], 2);
  const blocked = { id: "T1", title: "Device prerequisite", status: "blocked", blocker: "Missing device" };
  change(["checklist", "add", item.id, JSON.stringify(blocked)], 3);
  const metadata: Record<string, unknown> = {
    [roleKey]: "orchestrator", [workKey]: item.id,
    [roleConfigKey]: { role: "orchestrator", provider: "opencode", model: "vendor/model", skills: [] },
  };
  saveProjectTeam(project, [metadata[roleConfigKey] as any]);
  metadata[projectTeamKey] = readProjectTeam(project).id;
  metadata[roleConfigKey] = roleNode("orchestrator", readProjectTeam(project).nodes);
  const agent = { id: "lifecycle", cwd: project, provider: "opencode", model: "vendor/model", status: "idle", pendingPermissions: [], metadata };
  const worker = { id: "worker", cwd: project, status: "idle", pendingPermissions: [], metadata: { [roleKey]: "reviewer" }, labels: { "paseo.parent-agent-id": agent.id } };
  const other = { id: "other", cwd: root, status: "running", pendingPermissions: [], metadata: { [roleKey]: "orchestrator", [workKey]: "other" } };
  const messages: string[] = [];
  const handles = new Map([agent, worker, other].map(snapshot => [snapshot.id, {
    refresh: async () => ({ agent: snapshot }),
    queue: { list: async () => ({ held: false, items: [] }) },
    setMetadata: async (patch: Record<string, unknown>) => Object.assign(metadata, patch),
    send: async (message: string) => { messages.push(message); },
  }]));
  const context = { paseo: { providers: availableProviders, agents: {
    ref: (id: string) => handles.get(id),
    list: async (opts?: any) => ({ entries: (opts?.filter?.labels ? opts.filter.labels["paseo.parent-agent-id"] === agent.id ? [worker] : [] : [agent, worker, other]).map(agent => ({ agent })), pageInfo: {} }),
  } } };
  const handlers = new Map<unknown, (input: any, context: any) => Promise<any>>();
  const hooks = new Map<string, (input: any, context: any) => Promise<any>>();
  const cleanup = contribute({
    handle(contract: unknown, handler: (input: any, context: any) => Promise<any>) { handlers.set(contract, handler); },
    addHook(name: string, handler: (input: any, context: any) => Promise<any>) { hooks.set(name, handler); },
  } as unknown as PluginServerContext);
  const control = handlers.get(missionControlRpc)!;
  const lifecycle = handlers.get(workLifecycleRpc)!;
  const input = { agentId: agent.id, workId: item.id };
  const archive = { kind: "archive" };
  try {
    await assert.rejects(control({ ...input, action: "start", revision: 4 }, context), /blocked/);
    await assert.rejects(control({ ...input, action: "reassess", reassessment: "Device connected" }, context), /revision/);
    await assert.rejects(control({ ...input, action: "reassess", revision: 3, reassessment: "Device connected" }, context), /Review the current/);
    await assert.rejects(control({ ...input, action: "reassess", revision: 4 }, context), /explicit description/);
    const run = await control({ ...input, action: "reassess", revision: 4, reassessment: "Device connected" }, context);
    worker.status = "running";
    assert.match(messages[0], /Device connected/);
    assert.deepEqual(core(["checklist", "list", item.id], project), [blocked]);
    await assert.rejects(control({ ...input, action: "reassess", revision: 4, reassessment: "Retry" }, context), /already running/);
    await assert.rejects(lifecycle({ ...input, revision: 4, action: archive }, context), /Stop the Mission/);
    const turn = { agent, turnId: "reassess-turn", outcome: { kind: "completed" } };
    await hooks.get("agent.turn.before")!(turn, context);
    await hooks.get("agent.turn.after")!(turn, context);
    assert.equal((metadata[missionRunKey] as MissionRun).status, "paused");
    assert.equal(messages.length, 1);
    assert.equal(run.status, "running");
    Object.assign(agent, { pendingPermissions: [{ id: "unresolved-approval" }] });
    await assert.rejects(control({ ...input, action: "reassess", revision: 4, reassessment: "Retry" }, context), /idle/);
    Object.assign(agent, { pendingPermissions: [] });
    const foreign = core(["work", "create", "Foreign fixture"], root) as { id: string };
    await assert.rejects(lifecycle({ agentId: agent.id, workId: foreign.id, revision: 1, action: archive }, context));
    await assert.rejects(lifecycle({ ...input, revision: 4, action: archive }, context), /Stop the Mission/);
    worker.status = "idle";
    change(["checklist", "update", item.id, JSON.stringify({ ...blocked, status: "completed", blocker: undefined, evidence: "Device connected" })], 4);
    change(["acceptance", "record", item.id, "A2", "Automated passed"], 5);
    change(["acceptance", "request-manual", item.id, "A1", '{"reason":"No device access","steps":"Open app","expected":"Page renders","prior_evidence":"Unit test"}'], 6);
    await assert.rejects(control({ ...input, action: "start", revision: 7 }, context), /Waiting for user verification/);
    await assert.rejects(lifecycle({ ...input, revision: 6, action: archive }, context), /revision changed/);
    await assert.rejects(lifecycle({ ...input, revision: 7, action: { kind: "complete" } }, context), /missing acceptance/);
    assert.equal(await lifecycle({ ...input, revision: 7, action: { kind: "manual", criterionId: "A1", result: "failed", observation: "Blank page" } }, context), 8);
    assert.deepEqual(core(["acceptance", "show", item.id], project), { A2: "Automated passed" });
    change(["acceptance", "request-manual", item.id, "A1", '{"reason":"Retest","steps":"Open app","expected":"Page renders","prior_evidence":"Unit test"}'], 8);
    assert.equal(await lifecycle({ ...input, revision: 9, action: { kind: "manual", criterionId: "A1", result: "passed", observation: "-- Page rendered" } }, context), 10);
    core(["artifact", "write", item.id, "brief", "Preserve brief"], project);
    core(["artifact", "write", item.id, "plan", "Preserve plan"], project);
    assert.equal(await lifecycle({ ...input, revision: 10, action: { kind: "complete" } }, context), 11);
    const before = core(["work", "export", item.id], project) as any;
    assert.equal(await lifecycle({ ...input, revision: 11, action: archive }, context), 12);
    const after = core(["work", "export", item.id], project) as any;
    assert.equal(after.work.status, "archived");
    assert.deepEqual(after.work.mission, before.work.mission);
    assert.deepEqual(after.work.checklist, before.work.checklist);
    assert.equal(after.brief, before.brief);
    assert.equal(after.plan, before.plan);
    await assert.rejects(control({ ...input, action: "start", revision: 12 }, context), /active confirmed Mission/);
    assert.equal(other.status, "running");
  } finally {
    await cleanup?.();
  }
});

test("Deploy creates idle native sessions once and handoff reuses the orchestrator", async () => {
  const project = join(root, "dirty-checkout");
  mkdirSync(project);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: project });
  git("init", "-q");
  writeFileSync(join(project, "tracked"), "original\n");
  writeFileSync(join(project, "staged"), "original\n");
  git("add", "tracked", "staged");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "fixture");
  writeFileSync(join(project, "tracked"), "previous Mission\n");
  writeFileSync(join(project, "staged"), "staged change\n");
  git("add", "staged");
  writeFileSync(join(project, "untracked"), "user change\n");
  const snapshot = () => ["tracked", "staged", "untracked", ".git/index"].map(file => readFileSync(join(project, file)));
  const dirty = snapshot();
  const nodes = [
    { role: "orchestrator", provider: "opencode", model: "vendor/model", skills: ["implementation"] },
    { role: "librarian", provider: "opencode", model: "vendor/model", modeId: "plan", permissionPolicy: "native" as const, skills: ["verification"] },
  ];
  saveProjectTeam(project, nodes);
  const team = readProjectTeam(project);
  const item = core(["work", "create", "Deployment"], project) as { id: string };
  core(["mission", "propose", item.id, '{"objective":"Review","acceptance":[{"id":"A1","text":"Verified"}]}', "--revision", "1"], project);
  core(["mission", "confirm", item.id, "--revision", "2"], project);
  const handles = new Map<string, any>();
  const queued = new Map<string, { id: string }[]>();
  const calls: any[] = [];
  const messages: string[] = [];
  function handle(id: string, workspaceId: string, metadata: Record<string, unknown>) {
    const agent = { id, workspaceId, cwd: project, status: "idle", pendingPermissions: [], metadata, currentModeId: (metadata[roleConfigKey] as { modeId?: string } | undefined)?.modeId, archivedAt: null as string | null };
    const result = {
      id, refresh: async () => ({ agent }),
      reload: async () => { agent.status = "idle"; return { agent }; },
      queue: { list: async () => ({ held: false, items: queued.get(id) ?? [] }) },
      setMetadata: async (patch: Record<string, unknown>) => Object.assign(metadata, patch),
      send: async (message: string) => { messages.push(message); },
    };
    handles.set(id, result);
    return result;
  }
  const parent = handle("conductor", "discussion", { [roleKey]: "conductor", [workKey]: item.id, [projectTeamKey]: team.id });
  let failCollaboratorCreation = false;
  const createdByKey = new Map<string, any>();
  const workspace = { refresh: async () => ({ id: "implementation" }), agents: { create: async (input: any) => {
    if (createdByKey.has(input.idempotencyKey)) return createdByKey.get(input.idempotencyKey);
    if (failCollaboratorCreation && input.metadata[roleKey] === "librarian") throw new Error("Simulated collaborator creation failure");
    calls.push(input);
    const created = handle(`child-${calls.length}`, "implementation", input.metadata);
    Object.assign((await created.refresh()).agent, {
      labels: { "paseo.parent-agent-id": input.parent.id },
      provider: input.metadata[roleConfigKey].provider,
      model: input.metadata[roleConfigKey].model,
    });
    createdByKey.set(input.idempotencyKey, created);
    return created;
  } } };
  let workspaceCount = 0;
  const workspaceKeys = new Set<string>();
  const listAgents = async (options?: any) => {
    const snapshots = await Promise.all([...handles.values()].map(handle => handle.refresh()));
    const parentId = options?.filter?.labels?.["paseo.parent-agent-id"];
    return { entries: snapshots.filter(({ agent }) => !parentId || agent.labels?.["paseo.parent-agent-id"] === parentId), pageInfo: {} };
  };
  const context = { paseo: {
    providers: { ...availableProviders },
    agents: { ref: (id: string) => handles.get(id), list: listAgents },
    workspaces: { create: async (input: any) => { if (!workspaceKeys.has(input.idempotencyKey)) workspaceCount++; workspaceKeys.add(input.idempotencyKey); return workspace; }, ref: () => workspace },
  } };
  const handlers = new Map<unknown, (input: any, context: any) => Promise<string>>();
  const execution = registerMissionExecution({
    handle(contract: unknown, handler: (input: any, context: any) => Promise<string>) { handlers.set(contract, handler); },
    addHook() {},
  } as unknown as PluginServerContext);
  const cleanup = execution.cleanup;
  try {
    const deploy = handlers.get(deployPresetRpc)!;
    const handoff = handlers.get(missionHandoffRpc)!;
    const health = handlers.get(teamHealthRpc)!;
    const recover = handlers.get(recoverRoleRpc)!;
    const abandon = handlers.get(abandonDeploymentRpc)!;
    const blockedNodes = nodes.map(node => node.role === "librarian" ? { ...node, permissionPolicy: "isolated-read-only" as const } : node);
    saveProjectTeam(project, blockedNodes);
    await assert.rejects(deploy({ agentId: "conductor", nodes: readProjectTeam(project).nodes, project: true }, context), /dedicated custom provider/);
    assert.equal(workspaceCount, 0);
    assert.equal(calls.length, 0);
    saveProjectTeam(project, nodes);
    context.paseo.providers.listModels = async () => ({ models: [] });
    await assert.rejects(deploy({ agentId: "conductor", nodes, project: true }, context), /Model absent/);
    await assert.rejects(handoff({ agentId: "conductor", workId: item.id, revision: 3 }, context), /Model absent/);
    assert.equal(workspaceCount, 0);
    assert.equal(calls.length, 0);
    assert.equal(messages.length, 0);
    context.paseo.providers.listModels = availableProviders.listModels;
    assert.equal(await deploy({ agentId: "conductor", nodes, project: true }, context), "child-1");
    assert.equal(await deploy({ agentId: "conductor", nodes, project: true }, context), "child-1");
    assert.equal(workspaceCount, 1);
    assert.equal(calls.length, 2);
    assert.equal((await health({ agentId: "conductor" }, context) as any).partial, false);
    writeFileSync(join(project, ".ramblings/presets/paseo/team.json"), "invalid JSON");
    assert.equal((await health({ agentId: "conductor" }, context) as any).partial, false);
    saveProjectTeam(project, nodes);
    assert.equal(calls[0].parent, parent);
    assert.equal(calls[1].parent.id, "child-1");
    assert.equal(calls[1].config.modeId, "plan");
    assert.ok(calls.every(call => !call.prompt));
    assert.equal(messages.length, 0);
    assert.deepEqual((await handles.get("child-1").refresh()).agent.metadata[deployedRolesKey], { librarian: "child-2" });
    assert.equal(await handoff({ agentId: "conductor", workId: item.id, revision: 3 }, context), "child-1");
    assert.equal(calls.length, 2);
    assert.equal(messages.length, 1);
    const tool = createCollaborationTool(nodes);
    const worker = (await handles.get("child-2").refresh()).agent;
    worker.status = "closed";
    const lead = (await handles.get("child-1").refresh()).agent;
    delete lead.metadata[deployedRolesKey];
    context.paseo.agents.list = async () => ({ entries: [{ agent: worker }], pageInfo: {} });
    const result = await tool.execute({ role: "librarian", title: "Reference", assignment: "Review the API documentation" }, { ...context, agent: { id: "child-1" } } as unknown as Parameters<typeof tool.execute>[1]);
    assert.equal(result.isError, undefined);
    assert.equal(messages.length, 2);
    assert.equal(calls.length, 2);
    assert.equal(worker.status, "idle");
    assert.deepEqual(result.structuredContent, { agentId: "child-2", role: "librarian" });
    assert.deepEqual(lead.metadata[deployedRolesKey], { librarian: "child-2" });
    worker.model = "vendor/different";
    const mismatched = await tool.execute({ role: "librarian", title: "Reference", assignment: "Review again" }, { ...context, agent: { id: "child-1" } } as unknown as Parameters<typeof tool.execute>[1]);
    assert.equal(mismatched.isError, true);
    worker.model = nodes[1].model;
    assert.equal(messages.length, 2);
    context.paseo.agents.list = listAgents;
    await assert.rejects(deploy({ agentId: "conductor", nodes, project: true, replace: true, expectedAgentId: "child-1" }, context), /Another Mission/);
    const old = handles.get("child-1");
    const oldAgent = (await old.refresh()).agent;
    await old.setMetadata({ [missionRunKey]: { ...oldAgent.metadata[missionRunKey], status: "paused", cleanupPending: false } });
    failCollaboratorCreation = true;
    await assert.rejects(deploy({ agentId: "conductor", nodes, project: true, replace: true, expectedAgentId: "child-1" }, context), /Simulated collaborator/);
    assert.equal(oldAgent.metadata[retiredExecutionKey], undefined);
    assert.equal((await parent.refresh()).agent.metadata[executionAgentKey], "child-1");
    const partial = await health({ agentId: "conductor" }, context) as any;
    assert.equal(partial.rootId, "child-3");
    assert.equal(partial.partial, true);
    assert.deepEqual(partial.roles.map((role: any) => [role.role, role.status]), [["orchestrator", "Ready"], ["librarian", "Failed"]]);
    assert.equal((await parent.refresh()).agent.metadata[pendingDeploymentKey], "child-3");
    const partialRoot = (await handles.get("child-3").refresh()).agent;
    const manifest = partialRoot.metadata[deploymentNodesKey];
    delete partialRoot.metadata[deploymentNodesKey];
    await assert.rejects(health({ agentId: "conductor" }, context), /manifest is missing/);
    await assert.rejects(recover({ agentId: "conductor", rootId: "child-3", role: "orchestrator" }, context), /manifest is missing/);
    partialRoot.metadata[deploymentNodesKey] = manifest;
    failCollaboratorCreation = false;
    assert.equal((await recover({ agentId: "conductor", rootId: "child-3", role: "librarian" }, context) as any).partial, false);
    assert.equal((await parent.refresh()).agent.metadata[executionAgentKey], "child-3");
    assert.equal((await parent.refresh()).agent.metadata[pendingDeploymentKey], null);
    await recover({ agentId: "conductor", rootId: "child-3", role: "librarian" }, context);
    assert.equal(calls.length, 4);
    assert.equal(oldAgent.metadata[retiredExecutionKey], undefined);
    assert.equal(workspaceCount, 2);
    assert.equal(messages.length, 2);
    assert.equal(await handoff({ agentId: "conductor", workId: item.id, revision: 3 }, context), "child-1");
    assert.equal(messages.length, 3);
    const replacement = (await handles.get("child-1").refresh()).agent;
    const next = core(["work", "create", "Next Mission"], project) as { id: string };
    core(["mission", "propose", next.id, '{"objective":"Review","acceptance":[{"id":"A1","text":"Verified"}]}', "--revision", "1"], project);
    core(["mission", "confirm", next.id, "--revision", "2"], project);
    replacement.metadata[missionRunKey] = { ...replacement.metadata[missionRunKey], status: "paused" };
    await parent.setMetadata({ [workKey]: next.id });
    const nextInput = { agentId: "conductor", workId: next.id, revision: 3 };
    const originalRun = structuredClone(replacement.metadata[missionRunKey]);
    const originalTeam = structuredClone(replacement.metadata[deployedRolesKey]);
    const replacementWorker = (await handles.get("child-2").refresh()).agent;
    const stagedWorker = (await handles.get("child-4").refresh()).agent;
    stagedWorker.status = "running";
    await assert.rejects(handoff(nextInput, context), /child-4.*running/);
    stagedWorker.status = "idle";
    replacement.metadata[missionRunKey].cleanupPending = true;
    await assert.rejects(handoff(nextInput, context), /Another Mission/);
    replacement.metadata[missionRunKey].cleanupPending = false;
    replacementWorker.status = "running";
    await assert.rejects(handoff(nextInput, context), /child-2.*running/);
    replacementWorker.status = "idle";
    replacementWorker.pendingPermissions = [{ id: "permission" }];
    await assert.rejects(handoff(nextInput, context), /pending permissions/);
    replacementWorker.pendingPermissions = [];
    replacementWorker.backgroundWork = { count: 1 };
    await assert.rejects(handoff(nextInput, context), /background work/);
    replacementWorker.backgroundWork = { count: 0 };
    queued.set("child-2", [{ id: "queued" }]);
    await assert.rejects(handoff(nextInput, context), /queued work/);
    queued.delete("child-2");
    core(["acceptance", "request-manual", item.id, "A1", '{"reason":"Await user","steps":"Inspect fixture","expected":"Ready","prior_evidence":"Fixture"}', "--revision", "3"], project);
    const originalWork = core(["work", "show", item.id], project);
    const competing = core(["work", "create", "Competing Mission"], project) as { id: string };
    core(["mission", "propose", competing.id, '{"objective":"Compete","acceptance":[{"id":"A1","text":"Verified"}]}', "--revision", "1"], project);
    core(["mission", "confirm", competing.id, "--revision", "2"], project);
    await assert.rejects(handoff(nextInput, context), /unfinished Mission/);
    const review = await handlers.get(missionReviewRpc)!({ agentId: "conductor", workId: next.id }, context) as any;
    await handlers.get(missionQueueRpc)!({ agentId: "conductor", action: { kind: "add", workId: next.id, fingerprint: review.fingerprint, freshSession: true } }, context);
    assert.equal(calls.length, 4);
    const projectId = projectIdentity(project).id;
    writeFileSync(join(project, ".git/index"), "invalid index");
    await execution.reconcileQueues(context.paseo as any);
    assert.match(readMissionQueue(projectId).paused!, /index file|index signature/);
    assert.equal(readMissionQueue(projectId).entries[0].status, "queued");
    assert.equal(calls.length, 4);
    assert.equal(readFileSync(join(project, ".git/index"), "utf8"), "invalid index");
    writeFileSync(join(project, ".git/index"), dirty[3]);
    await handlers.get(missionQueueRpc)!({ agentId: "conductor", action: { kind: "resume" } }, context);
    const blob = git("rev-parse", "HEAD:tracked").toString().trim();
    execFileSync("git", ["update-index", "--index-info"], {
      cwd: project,
      input: `0 ${"0".repeat(blob.length)}\ttracked\n100644 ${blob} 1\ttracked\n100644 ${blob} 2\ttracked\n`,
    });
    const conflicted = snapshot();
    await execution.reconcileQueues(context.paseo as any);
    const conflictQueue = readMissionQueue(projectId);
    assert.match(conflictQueue.paused!, /Unresolved Git conflicts/);
    assert.equal(conflictQueue.entries[0].status, "queued");
    assert.equal(calls.length, 4);
    assert.deepEqual(snapshot(), conflicted);
    // Restore only this disposable fixture's known index, preserving dirty files.
    writeFileSync(join(project, ".git/index"), dirty[3]);
    saveMissionQueue(projectId, { ...conflictQueue, paused: "Error: Uncommitted changes in the next Mission checkout" });
    await handlers.get(missionQueueRpc)!({ agentId: "conductor", action: { kind: "resume" } }, context);
    await execution.reconcileQueues(context.paseo as any);
    assert.equal((await parent.refresh()).agent.metadata[executionAgentKey], "child-5");
    assert.deepEqual(snapshot(), dirty);
    assert.match(messages.at(-1)!, /Inspect and preserve existing changes/);
    await assert.rejects(handoff({ agentId: "child-1", workId: competing.id, revision: 3 }, context), /Another Mission/);
    assert.equal(replacement.metadata[workKey], item.id);
    assert.deepEqual(replacement.metadata[missionRunKey], { ...originalRun, cleanupPending: false });
    assert.deepEqual(replacement.metadata[deployedRolesKey], originalTeam);
    assert.deepEqual(core(["work", "show", item.id], project), originalWork);
    assert.equal(calls.length, 6);
    const nextAgent = (await handles.get("child-5").refresh()).agent;
    const nextRun = structuredClone(nextAgent.metadata[missionRunKey]);
    await parent.setMetadata({ [workKey]: item.id });
    await assert.rejects(handoff({ agentId: "conductor", workId: item.id, revision: 4 }, context), /confirmed Mission/);
    nextAgent.metadata[missionRunKey] = { ...nextRun, status: "paused" };
    core(["acceptance", "submit-manual", item.id, "A1", "passed", "Fixture observed", "--revision", "4"], project);
    await assert.rejects(handoff({ agentId: "conductor", workId: item.id, revision: 4 }, context), /confirmed Mission/);
    core(["mission", "propose", item.id, '{"objective":"Review updated goal","acceptance":[{"id":"A1","text":"Reverified"}]}', "--revision", "5"], project);
    await assert.rejects(handoff({ agentId: "conductor", workId: item.id, revision: 6 }, context), /confirmed Mission/);
    core(["mission", "confirm", item.id, "--revision", "6"], project);
    assert.equal(await handoff({ agentId: "conductor", workId: item.id, revision: 7 }, context), "child-1");
    assert.equal(replacement.metadata[missionRunKey].revision, 7);
    assert.equal(replacement.metadata[missionRunKey].confirmedRevisions, 2);
    assert.deepEqual(replacement.metadata[deployedRolesKey], originalTeam);
    assert.equal(nextAgent.metadata[workKey], next.id);
    assert.equal((await parent.refresh()).agent.metadata[executionAgentKey], "child-1");
    const staged = (await handles.get("child-3").refresh()).agent;
    const stagedDenied = await tool.execute({ role: "librarian", title: "Forbidden overlap", assignment: "Review fixture" },
      { ...context, agent: { id: staged.id } } as unknown as Parameters<typeof tool.execute>[1]);
    assert.match(stagedDenied.text!, /Another Mission/);
    replacement.metadata[missionRunKey].status = "paused";
    replacement.status = "closed";
    assert.equal(await handoff({ agentId: "child-1", workId: item.id, revision: 7 }, context), "child-1");
    assert.equal(replacement.status, "idle");
    assert.equal(workspaceCount, 3);
    assert.equal(messages.length, 6);
    replacement.metadata[missionRunKey].status = "paused";
    const stagedHealth = await health({ agentId: "child-3" }, context) as any;
    assert.equal(stagedHealth.partial, false);
    stagedWorker.status = "closed";
    assert.equal((await health({ agentId: "child-3" }, context) as any).roles.find((r: any) => r.role === "librarian").status, "Closed");
    assert.equal((await recover({ agentId: "child-3", rootId: "child-3", role: "librarian" }, context) as any).partial, false);
    assert.equal(stagedWorker.status, "idle");
    assert.equal(calls.length, 6);
    stagedWorker.model = "vendor/wrong";
    assert.equal((await health({ agentId: "child-3" }, context) as any).roles.find((r: any) => r.role === "librarian").status, "Mismatch");
    stagedWorker.model = nodes[1].model;
    stagedWorker.archivedAt = "archived";
    assert.equal((await health({ agentId: "child-3" }, context) as any).roles.find((r: any) => r.role === "librarian").status, "Archived");
    assert.equal((await recover({ agentId: "child-3", rootId: "child-3", role: "librarian" }, context) as any).partial, false);
    assert.equal(calls.length, 7);
    await recover({ agentId: "child-3", rootId: "child-3", role: "librarian" }, context);
    assert.equal(calls.length, 7);
    assert.equal(stagedWorker.archivedAt, "archived");
    const recoveredWorker = (await handles.get("child-7").refresh()).agent;
    recoveredWorker.labels["paseo.parent-agent-id"] = "foreign-parent";
    const wrongParent = (await health({ agentId: "child-3" }, context) as any).roles.find((r: any) => r.role === "librarian");
    assert.equal(wrongParent.status, "Mismatch");
    assert.equal(wrongParent.canRecover, false);
    recoveredWorker.labels["paseo.parent-agent-id"] = "child-3";
    await parent.setMetadata({ [pendingDeploymentKey]: "unavailable-root" });
    await assert.rejects(health({ agentId: "conductor" }, context));
    assert.equal(await abandon({ agentId: "conductor", rootId: "unavailable-root" }, context) as any, true);
    assert.equal((await parent.refresh()).agent.metadata[pendingDeploymentKey], null);
    const discovered = await workspace.agents.create({
      parent, idempotencyKey: "discovered-partial", metadata: {
        [roleKey]: "orchestrator", [roleConfigKey]: roleNode("orchestrator", nodes),
        [projectTeamKey]: team.id, [deploymentNodesKey]: nodes.map(node => roleNode(node.role, nodes)),
        [deploymentAttemptKey]: "discovered-partial",
      },
    });
    assert.equal((await health({ agentId: "conductor" }, context) as any).rootId, discovered.id);
    const originalSetMetadata = parent.setMetadata;
    const beforeAttempt = (await parent.refresh()).agent.metadata[deploymentAttemptKey];
    parent.setMetadata = async patch => {
      if (patch[pendingDeploymentKey] === null) throw new Error("Simulated final metadata failure");
      return originalSetMetadata(patch);
    };
    await assert.rejects(abandon({ agentId: "conductor", rootId: discovered.id }, context), /Simulated final metadata failure/);
    assert.equal((await discovered.refresh()).agent.metadata[retiredExecutionKey], true);
    assert.equal((await health({ agentId: "conductor" }, context) as any).rootId, discovered.id);
    parent.setMetadata = originalSetMetadata;
    assert.equal(await abandon({ agentId: "conductor", rootId: discovered.id }, context) as any, true);
    assert.equal((await discovered.refresh()).agent.metadata[retiredExecutionKey], true);
    assert.notEqual((await parent.refresh()).agent.metadata[deploymentAttemptKey], beforeAttempt);
    const interrupted = await workspace.agents.create({
      parent, idempotencyKey: "interrupted-abandonment", metadata: {
        [roleKey]: "orchestrator", [roleConfigKey]: roleNode("orchestrator", nodes),
        [projectTeamKey]: team.id, [deploymentNodesKey]: nodes.map(node => roleNode(node.role, nodes)),
        [deploymentAttemptKey]: "interrupted-abandonment", [retiredExecutionKey]: true,
      },
    });
    await parent.setMetadata({ [pendingDeploymentKey]: interrupted.id });
    assert.equal((await health({ agentId: "conductor" }, context) as any).rootId, interrupted.id);
    assert.equal(await abandon({ agentId: "conductor", rootId: interrupted.id }, context) as any, true);
    assert.equal((await parent.refresh()).agent.metadata[pendingDeploymentKey], null);

    // Queue while A is running; ordinary dirty changes must survive automatic
    // dispatch once A completes and all native workers stop.
    saveMissionQueue(projectId, { entries: [] });
    replacement.metadata[missionRunKey].status = "running";
    const competingReview = await handlers.get(missionReviewRpc)!({ agentId: "conductor", workId: competing.id }, context) as any;
    const queueRpc = handlers.get(missionQueueRpc)!;
    await queueRpc({ agentId: "conductor", action: { kind: "add", workId: competing.id, fingerprint: competingReview.fingerprint } }, context);
    await execution.reconcileQueues(context.paseo as any);
    assert.match(readMissionQueue(projectId).waiting!, /running Mission/);
    core(["acceptance", "record", item.id, "A1", "Fixture passed", "--revision", "7"], project);
    core(["work", "complete", item.id, "--revision", "8"], project);
    replacement.metadata[missionRunKey].status = "completed";
    replacementWorker.backgroundWork = { count: 1 };
    await execution.reconcileQueues(context.paseo as any);
    assert.match(readMissionQueue(projectId).waiting!, /background work/);
    replacementWorker.backgroundWork = { count: 0 };
    const completedWork = core(["work", "show", item.id], project);
    const countBefore = messages.length;
    await execution.reconcileQueues(context.paseo as any);
    assert.equal(readMissionQueue(projectId).paused, undefined);
    assert.equal(readMissionQueue(projectId).entries.length, 0);
    assert.equal(replacement.metadata[missionRunKey].workId, competing.id);
    assert.equal(messages.length, countBefore + 1);
    assert.deepEqual(snapshot(), dirty);
    assert.deepEqual(core(["work", "show", item.id], project), completedWork);
  } finally {
    await cleanup?.();
  }
});
