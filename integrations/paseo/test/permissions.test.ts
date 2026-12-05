import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PaseoApi } from "@getpaseo/client";
import { checkPrimaryPolicy, checkWorkerPolicy, nativeWorkerOptions, requireExplicitWorkerPolicy, roleLaunchWrap } from "../server/permissions";
import { defaultRolePolicy, primaryDisabledTools, roleCapabilities, type RoleNode } from "../shared/contract";
import { workerGuardSource, workerGuardWrap } from "../server/worker-guard";

test("isolated worker policies fail closed without dedicated provider and host launcher", async () => {
  const node: RoleNode = {
    role: "reviewer",
    provider: "opencode-worker",
    model: "vendor/model",
    skills: [],
    permissionPolicy: "isolated-read-only",
  };
  let toolsEnabled = true;
  let supportsWrap = true;
  const paseo = {
    config: { get: async () => ({ config: { providers: {
      "opencode-worker": { extends: "opencode", paseoTools: { enabled: toolsEnabled } },
    } } }) },
    providers: { snapshot: async () => ({ entries: [
      { provider: node.provider, enabled: true, status: "ready", launchWrap: supportsWrap },
    ] }) },
  } as unknown as PaseoApi;
  const previous = process.env.RAMBLINGS_SANDBOX_LAUNCHER;
  const fixture = mkdtempSync(join(tmpdir(), "ramblings-launch-contract-"));
  try {
    delete process.env.RAMBLINGS_SANDBOX_LAUNCHER;
    assert.throws(() => requireExplicitWorkerPolicy({ ...node, permissionPolicy: undefined }), /Choose an execution policy/);
    assert.equal(await roleLaunchWrap({ ...node, permissionPolicy: undefined }, "/project", paseo), undefined);
    await assert.rejects(roleLaunchWrap({ ...node, provider: "opencode" }, "/project", paseo), /dedicated custom provider/);
    await assert.rejects(roleLaunchWrap(node, "/project", paseo), /disable Paseo tools/);
    toolsEnabled = false;
    supportsWrap = false;
    await assert.rejects(roleLaunchWrap(node, "/project", paseo), /launch wrapping/);
    supportsWrap = true;
    await assert.rejects(roleLaunchWrap(node, "/project", paseo), /administrator-configured/);
    process.env.RAMBLINGS_SANDBOX_LAUNCHER = "/nonexistent/ramblings-launcher";
    await assert.rejects(roleLaunchWrap(node, "/project", paseo), /not executable/);
    await assert.rejects(roleLaunchWrap({ ...node, role: "orchestrator" }, "/project", paseo), /collaborator roles/);
    // Verify the launch contract only; this test does not execute a sandbox.
    const launcher = join(fixture, "launcher");
    writeFileSync(launcher, "#!/bin/sh\nexit 1\n", { mode: 0o700 });
    process.env.RAMBLINGS_SANDBOX_LAUNCHER = launcher;
    await assert.rejects(roleLaunchWrap(node, "/project", paseo), /preflight failed/);
    writeFileSync(launcher, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    assert.deepEqual(await roleLaunchWrap(node, "/project", paseo, "test-agent"),
      [launcher, "--profile", "isolated-read-only", "--provider", node.provider, "--workspace", "/project", "--agent", "test-agent", "--"]);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
    if (previous === undefined) delete process.env.RAMBLINGS_SANDBOX_LAUNCHER;
    else process.env.RAMBLINGS_SANDBOX_LAUNCHER = previous;
  }
});

test("native restricted policies map to actual provider controls without a launcher", async () => {
  let base = "opencode";
  let enabled = false;
  const node: RoleNode = { role: "reviewer", provider: "worker", model: "model", skills: [], permissionPolicy: "restricted-read-only" };
  const paseo = {
    config: { get: async () => ({ config: { providers: { worker: { extends: base, paseoTools: { enabled } } } } }) },
    providers: { snapshot: async () => ({ entries: [{ provider: "worker", enabled: true, status: "ready" }] }) },
  } as unknown as PaseoApi;
  await assert.rejects(nativeWorkerOptions(node, "/project", paseo), /verified default-deny/);
  base = "codex";
  const codex = await nativeWorkerOptions(node, "/project", paseo);
  assert.equal(codex?.sandbox_mode, "read-only");
  assert.equal(codex?.approval_policy, "never");
  const writable = await nativeWorkerOptions({ ...node, permissionPolicy: "restricted-workspace-write" }, "/project", paseo);
  assert.deepEqual(writable?.sandbox_workspace_write, { writable_roots: ["/project"], network_access: false, exclude_slash_tmp: true, exclude_tmpdir_env_var: true });
  base = "omp";
  await assert.rejects(nativeWorkerOptions(node, "/project", paseo), /not supported for omp/);
  enabled = true;
  await assert.rejects(nativeWorkerOptions(node, "/project", paseo), /disable Paseo tools/);
});

test("OpenCode known-tool read-only policy requires native Plan mode and explicit denials", async () => {
  const paseo = {
    config: { get: async () => ({ config: { providers: { worker: { extends: "opencode", paseoTools: { enabled: false } } } } }) },
    providers: { snapshot: async () => ({ entries: [{ provider: "worker", enabled: true, status: "ready", modes: [{ id: "plan" }, { id: "build" }] }] }) },
  } as unknown as PaseoApi;
  const node: RoleNode = { role: "reviewer", provider: "worker", model: "model", skills: [], modeId: "plan", permissionPolicy: "known-tool-read-only" };
  const options = await nativeWorkerOptions(node, "/project", paseo);
  const permissions = options?.permission as Record<string, string>;
  assert.equal(options?.auto_accept, false);
  for (const tool of ["edit", "bash", "external_directory", "task", "lsp"])
    assert.equal(permissions[tool], "deny");
  assert.equal(permissions.read, "allow");
  assert.equal(permissions.webfetch, "allow");
  await assert.rejects(nativeWorkerOptions({ ...node, modeId: "build" }, "/project", paseo), /Plan mode/);
  const writer = { ...node, role: "implementer", ...defaultRolePolicy("implementer") };
  const writeOptions = await nativeWorkerOptions(writer, "/project", paseo);
  assert.equal((writeOptions?.permission as Record<string, string>).edit, "allow");
  assert.equal((writeOptions?.permission as Record<string, string>).bash, "ask");
  assert.deepEqual(roleCapabilities(writer), { Read: "Allowed", Edit: "Allowed", Execute: "Ask", Delegate: "Paseo denied" });
  assert.deepEqual(defaultRolePolicy("reviewer"), { permissionPolicy: "known-tool-read-only", modeId: "plan" });
});

test("managed primary and OMP approval policies reject incomplete native controls", async () => {
  let enabled = true;
  let disabledTools: string[] = [...primaryDisabledTools];
  const paseo = {
    config: { get: async () => ({ config: { tools: { enabled: true }, providers: {
      primary: { extends: "omp", paseoTools: { enabled, disabledTools } },
      worker: { extends: "omp", paseoTools: { enabled: false } },
    } } }) },
    providers: { snapshot: async () => ({ entries: [
      { provider: "primary", enabled: true, status: "ready" },
      { provider: "worker", enabled: true, status: "ready", modes: [{ id: "ask" }] },
    ] }) },
  } as unknown as PaseoApi;
  const primary: RoleNode = { role: "orchestrator", provider: "primary", model: "model", skills: [], permissionPolicy: "managed-orchestration" };
  await checkPrimaryPolicy(primary, "/project", paseo);
  disabledTools = disabledTools.filter(tool => tool !== "create_agent");
  await assert.rejects(checkPrimaryPolicy(primary, "/project", paseo), /disable unrestricted/);
  disabledTools = [...primaryDisabledTools];
  enabled = false;
  await assert.rejects(checkPrimaryPolicy(primary, "/project", paseo), /retain Ramblings tools/);
  const worker: RoleNode = { role: "librarian", provider: "worker", model: "model", skills: [], permissionPolicy: "approval-gated", modeId: "ask" };
  await checkWorkerPolicy(worker, "/project", paseo);
  await assert.rejects(checkWorkerPolicy({ ...worker, modeId: "full" }, "/project", paseo), /Always Ask/);
});

test("Pi and OMP worker guards restrict tool exposure and gate command requests", async () => {
  for (const harness of ["pi", "omp"] as const) {
    for (const readOnly of [true, false]) {
      const source = workerGuardSource(harness, readOnly);
      const { default: register } = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
      const handlers = new Map<string, (...args: any[]) => Promise<any>>();
      let tools = ["read", "grep", "edit", "write", "bash", "execute", "custom_tool"];
      register({
        on: (event: string, handler: (...args: any[]) => Promise<any>) => handlers.set(event, handler),
        getActiveTools: () => tools,
        setActiveTools: (active: string[]) => { tools = active; },
      });
      await handlers.get("before_agent_start")!();
      assert.deepEqual(tools, readOnly ? ["read", "grep"] : ["read", "grep", "edit", "write", "bash"]);
      const call = handlers.get("tool_call")!;
      const context = { hasUI: true, ui: { confirm: async () => false } };
      assert.equal(await call({ toolName: "read" }, context), undefined);
      assert.equal((await call({ toolName: "custom_tool" }, context)).block, true);
      assert.equal((await call({ toolName: "execute" }, context)).block, true);
      for (const toolName of ["edit", "write"]) {
        const result = await call({ toolName }, context);
        assert.equal(result?.block ?? false, readOnly);
      }
      const bash = { toolName: "bash", input: { command: "pwd" } };
      const result = await call(bash, context);
      assert.equal(result?.block ?? false, readOnly || harness === "pi");
      if (!readOnly && harness === "pi") {
        assert.equal((await call(bash, { hasUI: false })).block, true);
        assert.equal(await call(bash, { hasUI: true, ui: { confirm: async () => true } }), undefined);
      }
    }
    // OMP native approval modes gate bash; the guard never prompts for it.
    assert.equal((await call({ toolName: "bash", input: { command: "pwd" } }, {}))?.block ?? false, readOnly);
  }
  assert.equal(defaultRolePolicy("implementer", "omp").modeId, "write");
  assert.equal(defaultRolePolicy("reviewer", "omp").modeId, "ask");
  assert.equal(defaultRolePolicy("implementer", "pi").modeId, undefined);
  assert.equal(defaultRolePolicy("reviewer", "pi").modeId, undefined);
});

test("managed discussion guard retains only drafting and advisory tools alongside reads", async () => {
  const source = workerGuardSource(true, true);
  const { default: register } = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
  const handlers = new Map<string, (...args: any[]) => Promise<any>>();
  let tools = ["read", "write", "bash", "paseo_create_agent", "ramblings_draft_work"];
  register({
    on: (event: string, handler: (...args: any[]) => Promise<any>) => handlers.set(event, handler),
    getActiveTools: () => tools,
    getAllTools: () => [...tools, "ramblings_create_collaborator"].map(name => ({ name })),
    setActiveTools: (active: string[]) => { tools = active; },
  });
  await handlers.get("before_agent_start")!();
  assert.deepEqual(tools, ["read", "ramblings_draft_work", "ramblings_create_collaborator"]);
  const call = handlers.get("tool_call")!;
  for (const toolName of ["write", "bash", "paseo_create_agent", "ramblings_pause_mission"])
    assert.equal((await call({ toolName }, {})).block, true);
  assert.equal(await call({ toolName: "ramblings_draft_work" }, {}), undefined);
});
