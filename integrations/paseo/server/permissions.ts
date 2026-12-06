import { access, constants, stat } from "node:fs/promises";
import { execFile } from "node:child_process";
import { isAbsolute } from "node:path";
import { promisify } from "node:util";
import { isDeepStrictEqual } from "node:util";
import type { PaseoApi } from "./paseo-types";
import type { PluginLaunchWrap } from "@getpaseo/plugin/server";
import { primaryDisabledTools, supportedProviders, type RoleNode } from "../shared/contract";
import { workerGuardWrap } from "./worker-guard";

async function readyProvider(id: string, cwd: string, paseo: PaseoApi) {
  let snapshot = await paseo.providers.snapshot({ cwd });
  let provider = snapshot.entries.find(entry => entry.provider === id);
  if (!provider || provider.status === "loading") {
    snapshot = await paseo.providers.waitForReady({ cwd, timeoutMs: 10000 });
    provider = snapshot.entries.find(entry => entry.provider === id);
  }
  return provider?.enabled && provider.status === "ready" ? provider : undefined;
}

export async function checkPrimaryPolicy(node: RoleNode, cwd: string, paseo: PaseoApi) {
  if (node.permissionPolicy !== "managed-orchestration") return;
  if (node.role !== "conductor" && node.role !== "orchestrator")
    throw new Error("Managed orchestration is only supported for Conductor and Orchestrator");
  if (supportedProviders.includes(node.provider))
    throw new Error("Managed orchestration requires a dedicated primary provider");
  const { config } = await paseo.config.get();
  const profile = config.providers?.[node.provider];
  if (config.tools?.groups?.browser)
    throw new Error("Managed primary policy requires Paseo browser tools to be disabled on this host");
  if (typeof profile?.extends !== "string" || !supportedProviders.includes(profile.extends) ||
      config.tools?.enabled === false || profile.paseoTools?.enabled === false ||
      profile.paseoTools?.disabledTools?.includes("ramblings_current_context") ||
      !primaryDisabledTools.every(tool => profile.paseoTools?.disabledTools?.includes(tool)))
    throw new Error("Primary provider must retain Ramblings tools and disable unrestricted Paseo mutations");
  if (!await readyProvider(node.provider, cwd, paseo))
    throw new Error("Managed primary provider is unavailable");
  return profile.extends;
}

export function openCodeKnownOptions(readOnly: boolean, discussion = false) {
  return {
    auto_accept: false,
    permission: {
      read: "allow", glob: "allow", grep: "allow", list: "allow", skill: "allow",
      edit: readOnly ? "deny" : "allow", bash: readOnly ? "deny" : "ask", external_directory: "deny", task: "deny",
      webfetch: "allow", websearch: "allow", codesearch: "allow",
      repo_clone: "deny", repo_overview: "deny", lsp: "deny",
      todowrite: "deny", question: discussion ? "allow" : "deny", doom_loop: "deny",
    },
  };
}

export async function restrictedProvider(node: RoleNode, cwd: string, paseo: PaseoApi) {
  if (node.role === "conductor" || node.role === "orchestrator")
    throw new Error("Restricted worker policies are only supported for collaborator roles");
  if (supportedProviders.includes(node.provider))
    throw new Error("Restricted workers require a dedicated custom provider with Paseo tools disabled");
  const { config } = await paseo.config.get();
  const profile = config.providers?.[node.provider];
  if (typeof profile?.extends !== "string" || !supportedProviders.includes(profile.extends) || profile.paseoTools?.enabled !== false)
    throw new Error("Restricted worker provider must extend a supported provider and explicitly disable Paseo tools");
  const provider = await readyProvider(node.provider, cwd, paseo);
  if (!provider)
    throw new Error("Selected restricted worker provider is unavailable");
  return { base: profile.extends, provider };
}

/** Native controls are separate from a verified host sandbox. */
export async function nativeWorkerOptions(node: RoleNode, cwd: string, paseo: PaseoApi): Promise<Record<string, unknown> | undefined> {
  if (!node.permissionPolicy?.startsWith("restricted-") && !node.permissionPolicy?.startsWith("known-tool-")) return;
  const { base, provider } = await restrictedProvider(node, cwd, paseo);
  if (node.permissionPolicy?.startsWith("known-tool-")) {
    const readOnly = node.permissionPolicy === "known-tool-read-only";
    if (base === "omp" || base === "pi") {
      const mode = base === "omp" ? readOnly ? "ask" : "write" : undefined;
      if (node.modeId !== mode || (mode && !provider.modes?.some(entry => entry.id === mode)))
        throw new Error(`${base} worker requires its configured role mode`);
      if (!provider.launchWrap) throw new Error(`${base} worker requires native launch wrapping`);
      return {};
    }
    const mode = readOnly ? "plan" : "build";
    if (base !== "opencode" || node.modeId !== mode || !provider.modes?.some(entry => entry.id === mode))
      throw new Error(`Known-tool policy requires an OpenCode worker profile with ${readOnly ? "Plan" : "Build"} mode selected`);
    return openCodeKnownOptions(readOnly);
  }
  const readOnly = node.permissionPolicy === "restricted-read-only";
  if (base === "codex") return {
    approval_policy: "never",
    sandbox_mode: readOnly ? "read-only" : "workspace-write",
    sandbox_workspace_write: {
      writable_roots: readOnly ? [] : [cwd],
      network_access: false,
      exclude_slash_tmp: true,
      exclude_tmpdir_env_var: true,
    },
    web_search: "disabled",
    features: { multi_agent_v2: false },
  };
  if (base === "opencode")
    throw new Error("OpenCode on this integration does not yet have a verified default-deny permission mapping");
  throw new Error(`Native restricted policy is not supported for ${base}; choose a supported provider or a host isolation launcher`);
}

export async function checkWorkerPolicy(node: RoleNode, cwd: string, paseo: PaseoApi) {
  requireExplicitWorkerPolicy(node);
  await checkPrimaryPolicy(node, cwd, paseo);
  if (node.permissionPolicy === "approval-gated") {
    const { base, provider } = await restrictedProvider(node, cwd, paseo);
    if (base !== "omp" || node.modeId !== "ask" || !provider.modes?.some(mode => mode.id === "ask"))
      throw new Error("Approval-gated workers require an OMP profile with Always Ask mode selected");
  }
  const options = await nativeWorkerOptions(node, cwd, paseo);
  await roleLaunchWrap(node, cwd, paseo);
  return options;
}

export function matchesNativeWorkerOptions(expected: Record<string, unknown> | undefined, actual: Record<string, unknown> | undefined) {
  return !expected || Object.entries(expected).every(([key, value]) => isDeepStrictEqual(value, actual?.[key]));
}

// Listing reads persisted agent snapshots without asking an opening provider
// for conversation history (which may not exist yet).
export async function findWorkerSnapshot(agentId: string, paseo: PaseoApi) {
  let cursor: string | undefined;
  do {
    const page = await paseo.agents.list({ includeBackground: true, page: { limit: 100, cursor } });
    const entry = page.entries.find(entry => entry.agent.id === agentId);
    if (entry) return entry.agent;
    cursor = page.pageInfo.nextCursor ?? undefined;
  } while (cursor);
}

export function requireExplicitWorkerPolicy(node: RoleNode) {
  if (node.role !== "conductor" && node.role !== "orchestrator" && !node.permissionPolicy)
    throw new Error(`Choose an execution policy for ${node.role} before creating or assigning a worker`);
}

/**
 * Strict worker policies require an operator-installed confinement launcher
 * and a dedicated provider with no Paseo host tool catalog. The launcher is
 * the enforcement boundary, not the role prompt or the permission mode.
 */
export async function roleLaunchWrap(node: RoleNode, cwd: string, paseo: PaseoApi, agentId?: string): Promise<PluginLaunchWrap | undefined> {
  const policy = node.permissionPolicy;
  if (node.role === "conductor" && policy === "managed-orchestration") {
    const base = await checkPrimaryPolicy(node, cwd, paseo);
    if (base === "omp" || base === "pi") {
      const provider = await readyProvider(node.provider, cwd, paseo);
      if (!provider?.launchWrap) throw new Error(`${base} Conductor requires native launch wrapping`);
      return workerGuardWrap(base, true, true);
    }
    return undefined;
  }
  if (policy?.startsWith("known-tool-")) {
    const { base, provider } = await restrictedProvider(node, cwd, paseo);
    if (base === "omp" || base === "pi") {
      if (!provider.launchWrap) throw new Error(`${base} worker requires native launch wrapping`);
      return workerGuardWrap(base, policy === "known-tool-read-only");
    }
    return undefined;
  }
  if (!policy?.startsWith("isolated-")) return;
  const { provider } = await restrictedProvider(node, cwd, paseo);
  if (!provider.launchWrap)
    throw new Error("Selected provider is unavailable or does not support enforced launch wrapping");
  const launcher = process.env.RAMBLINGS_SANDBOX_LAUNCHER;
  if (!launcher || !isAbsolute(launcher))
    throw new Error("Isolated workers require an administrator-configured absolute RAMBLINGS_SANDBOX_LAUNCHER");
  try {
    const file = await stat(launcher);
    if (!file.isFile()) throw new Error("Not a regular file");
    await access(launcher, constants.X_OK);
  } catch {
    throw new Error("Configured sandbox launcher is not executable");
  }
  const args = ["--profile", policy, "--provider", node.provider, "--workspace", cwd];
  try {
    await promisify(execFile)(launcher, ["--check", ...args], { timeout: 15000, maxBuffer: 4096 });
  } catch {
    throw new Error("Sandbox launcher preflight failed; check the host isolation configuration");
  }
  return [launcher, ...args, ...(agentId ? ["--agent", agentId] : []), "--"];
}
