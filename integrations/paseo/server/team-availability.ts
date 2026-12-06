import { supportedProviders, type RoleNode } from "../shared/contract";
import type { PaseoApi } from "./paseo-types";

export async function teamAvailability(nodes: RoleNode[], cwd: string, paseo: PaseoApi) {
  // A legacy Conductor entry does not configure the independently selected discussion session.
  const required = nodes.filter(node => node.role !== "conductor");
  if (!required.some(node => node.role === "orchestrator"))
    required.push({ role: "orchestrator", provider: "", model: "", skills: [] });
  return Promise.all(required.map(async node => {
    const result = (status: "ready" | "missing" | "disabled" | "unsupported" | "unknown", detail: string) =>
      ({ role: node.role, provider: node.provider, model: node.model, status, detail });
    if (!node.provider || !node.model) return result("missing", "Select a harness and model");
    if (!supportedProviders.includes(node.provider) && (!node.permissionPolicy || node.permissionPolicy === "native"))
      return result("unsupported", "Unsupported harness");
    try {
      const snapshot = await paseo.providers.snapshot({ cwd });
      const provider = snapshot.entries.find(entry => entry.provider === node.provider);
      if (provider && !provider.enabled) return result("disabled", "Harness disabled");
      if (!provider || provider.status === "loading") {
        const ready = await paseo.providers.waitForReady({ cwd, timeoutMs: 10000 });
        const entry = ready.entries.find(entry => entry.provider === node.provider);
        if (!entry) return ready.entries.some(entry => entry.status === "loading")
          ? result("unknown", "Harness catalog not ready")
          : result("missing", "Harness absent from daemon catalog");
        if (!entry.enabled) return result("disabled", "Harness disabled");
        if (entry.status !== "ready") return result("unknown", "Harness catalog not ready");
      } else {
        if (provider.status !== "ready") return result("unknown", "Harness unavailable");
      }
      const catalog = await paseo.providers.listModels(node.provider, { cwd });
      if (catalog.error || !catalog.models) return result("unknown", "Model catalog unavailable");
      const model = catalog.models.find(entry => entry.id === node.model);
      if (!model) return result("missing", "Model absent from daemon catalog");
      if (model.isSelectable === false) return result("disabled", "Model is not selectable");
      return result("ready", "Harness and model available");
    } catch (error) {
      return result("unknown", `Catalog check failed: ${String(error)}`);
    }
  }));
}

export async function assertTeamAvailable(nodes: RoleNode[], cwd: string, paseo: PaseoApi) {
  const blocked = (await teamAvailability(nodes, cwd, paseo)).filter(role => role.status !== "ready");
  if (blocked.length) throw new Error(`Team unavailable: ${blocked.map(role => `${role.role} (${role.provider}/${role.model}): ${role.detail}`).join("; ")}`);
}
