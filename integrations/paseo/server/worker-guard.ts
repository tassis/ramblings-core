import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PluginLaunchWrap } from "@getpaseo/plugin/server";
import { z } from "zod";
import { core } from "./core";

const discussionToolNames = [
  "ramblings_draft_work", "ramblings_create_collaborator", "ramblings_followup_collaborator",
  "get_agent_status", "get_agent_activity", "list_agents",
];

// OMP supports the tool_call extension event. Keep this source independent of
// the plugin runtime: the native harness loads it itself. Pi workers load no
// guard: native --tools restricts exposure and the pi-permission-system
// extension in the managed agent directory adjudicates bash.
export function workerGuardSource(readOnly: boolean, discussion = false) {
  const discussionTools = discussion ? discussionToolNames.flatMap(name => [name, `paseo_${name}`]) : [];
  return `export default function ramblingsWorkerGuard(pi) {
  const readTools = new Set(["read", "grep", "find", "glob", "ls"]);
  const discussionTools = new Set(${JSON.stringify(discussionTools)});
  const writeTools = new Set(["edit", "write"]);
  const readOnly = ${readOnly};
  const allowed = new Set([...readTools, ...discussionTools, ...(!readOnly ? [...writeTools, "bash"] : [])]);
  pi.on("before_agent_start", async () => {
    const active = pi.getActiveTools().filter(name => allowed.has(name));
    if (discussionTools.size) {
      for (const tool of pi.getAllTools()) {
        if (discussionTools.has(tool.name) && !active.includes(tool.name)) active.push(tool.name);
      }
    }
    await pi.setActiveTools(active);
  });
  pi.on("tool_call", async (event) => {
    const name = event.toolName;
    if (readTools.has(name) || discussionTools.has(name)) return;
    if (!readOnly && writeTools.has(name)) return;
    if (!readOnly && name === "bash") {
      if (nativeApproval) return;
      if (!ctx.hasUI) return { block: true, reason: "Ramblings requires command approval" };
      const approved = await ctx.ui.confirm("Ramblings command approval", String(event.input.command ?? ""));
      if (approved) return;
      return { block: true, reason: "Command approval denied" };
    }
    return { block: true, reason: "Tool is not permitted for this Ramblings worker role" };
  });
}
`;
}

function guardFile(directory: string, source: string, extension: string) {
  const digest = createHash("sha256").update(source).digest("hex");
  const file = join(directory, `${digest}.${extension}`);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  try {
    writeFileSync(file, source, { mode: 0o600, flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if (readFileSync(file, "utf8") !== source) throw new Error("Ramblings worker guard source differs from the required policy");
  }
  return file;
}

export function workerGuardWrap(harness: "pi" | "omp", readOnly: boolean, discussion = false): PluginLaunchWrap {
  if (harness === "pi" && discussion)
    throw new Error("Pi Conductor requires verified direct exposure of Ramblings tools");
  const tools = (harness === "omp" ? ["read", "grep", "glob"] : ["read", "grep", "find", "ls"])
    .concat(readOnly ? [] : ["edit", "write", "bash"]).join(",");
  // Pi loads no Ramblings guard: native --tools restricts exposure and the
  // pi-permission-system extension in the managed agent directory adjudicates
  // bash. Vanilla Pi never prompts, so an unmigrated agent directory leaves
  // Pi bash ungated; integrations/paseo/README.md documents the migration.
  if (harness === "pi")
    return ["/bin/sh", "-c", 'tools=$1; shift 1; exec "$@" --tools "$tools" --no-mcp', "ramblings-worker-guard", tools];
  const config = z.object({ config: z.string() }).parse(core(["paths"])).config;
  const directory = join(config, "presets", "paseo", "worker-guards");
  const file = guardFile(directory, workerGuardSource(readOnly, discussion), "ts");
  // Append the extension to the host's complete native argv, including any
  // executable prefix. No arguments or paths are interpolated into shell code.
  const approval = readOnly ? { bash: "deny", edit: "deny", write: "deny" } : { bash: "prompt" };
  const overlay = guardFile(directory, JSON.stringify({ tools: { approval: {
    ...approval,
    ...(discussion ? Object.fromEntries(discussionToolNames.map(name => [name, "allow"])) : {}),
  } } }), "yml");
  if (discussion)
    return ["/bin/sh", "-c", 'guard=$1; config=$2; shift 2; exec "$@" --config "$config" --extension "$guard"', "ramblings-worker-guard", file, overlay];
  return ["/bin/sh", "-c", 'guard=$1; config=$2; tools=$3; shift 3; exec "$@" --config "$config" --tools "$tools" --extension "$guard"', "ramblings-worker-guard", file, overlay, tools];
}
