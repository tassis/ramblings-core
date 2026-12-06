import { execFileSync } from "node:child_process";
import {
  readFileSync,
  readdirSync,
  mkdirSync,
  writeFileSync,
  renameSync,
  linkSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { join, dirname } from "node:path";
import {
  assetSchema,
  defaultTeam,
  defaultRolePolicy,
  changedBuiltInRoles,
  conductorSkills,
  roleSkills,
  supportedProviders,
  teamSchema,
  presetNameSchema,
  portableTeamSchema,
  workSchema,
  type RoleNode,
} from "../shared/contract";
import { z } from "zod";
import { assertCoreAvailable, binary } from "./core-status";

export { binary } from "./core-status";
export function core(args: string[], cwd?: string): unknown {
  assertCoreAvailable();
  return JSON.parse(
    execFileSync(binary(), ["--json", ...args], {
      cwd,
      encoding: "utf8",
      timeout: 4000,
      maxBuffer: 4 * 1024 * 1024,
    }),
  );
}
function configPath(): string {
  const paths = z.object({ config: z.string() }).parse(core(["paths"]));
  return join(paths.config, "presets", "paseo", "config.json");
}
export function readTeamSnapshot(): { nodes: RoleNode[]; source: "user" | "builtin" } {
  try {
    return { nodes: teamSchema.parse(JSON.parse(readFileSync(configPath(), "utf8"))), source: "user" };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return { nodes: structuredClone(defaultTeam), source: "builtin" };
    throw error;
  }
}
export function readTeam(): RoleNode[] {
  return readTeamSnapshot().nodes;
}
export function readAssets() {
  return {
    roles: z.array(assetSchema).parse(core(["role", "list"])),
    skills: z.array(assetSchema).parse(core(["skill", "list"])),
  };
}
function validateTeam(nodes: RoleNode[]): RoleNode[] {
  const checked = teamSchema.parse(nodes);
  const { roles, skills } = readAssets();
  for (const node of checked) {
    if (
      !roles.some((r) => r.id === node.role) ||
      roleSkills(node).some((id) => !skills.some((s) => s.id === id))
    )
      throw new Error(`Unknown asset in ${node.role}`);
    if (node.provider && !supportedProviders.includes(node.provider) && (!node.permissionPolicy || node.permissionPolicy === "native"))
      throw new Error(`Unsupported provider: ${node.provider}`);
  }
  return checked;
}

// Preserve unchanged legacy entries, but require built-in access on new or
// edited entries. Saved portable copies are still readable for migration.
export function normalizeRoleAccessChanges(nodes: RoleNode[], previous: RoleNode[]) {
  const changed = new Set(changedBuiltInRoles(nodes, previous).map(node => node.role));
  return nodes.map(node => changed.has(node.role) ? { ...node, ...defaultRolePolicy(node.role, node.provider) } : node);
}

function writeTeamFile(file: string, value: unknown, createOnly = false) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temp = mkdtempSync(join(dirname(file), ".team-"));
  try {
    const source = join(temp, "config.json");
    writeFileSync(source, JSON.stringify(value, null, 2) + "\n", {
      mode: 0o600,
    });
    if (createOnly) {
      linkSync(source, file);
    } else {
      renameSync(source, file);
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
export function saveTeam(nodes: RoleNode[]): RoleNode[] {
  const checked = validateTeam(nodes);
  writeTeamFile(configPath(), checked);
  return checked;
}

const projectTeamSchema = z.object({
  id: z.string().regex(/^[a-f0-9]{64}$/),
  name: z.string(),
  nodes: teamSchema,
});
export function projectIdentity(cwd: string) {
  return projectTeamSchema
    .pick({ id: true, name: true })
    .extend({ root: z.string() })
    .parse(core(["project", "resolve", "--project", cwd], cwd));
}
function repositoryPresetDirectory(cwd: string) {
  return join(projectIdentity(cwd).root, ".ramblings", "presets", "paseo");
}
function projectTeamDirectory() {
  return join(dirname(configPath()), "projects");
}
export function missionQueueDirectory() {
  const paths = z.object({ state: z.string() }).parse(core(["paths"]));
  return join(paths.state, "integrations", "paseo", "mission-queues");
}
export function writeMissionQueueFile(file: string, value: unknown) {
  writeTeamFile(file, value);
}
export function missionPreference(cwd: string, enabled?: boolean): boolean {
  const file = join(dirname(configPath()), "execution", projectIdentity(cwd).id + ".json");
  if (enabled !== undefined) {
    writeTeamFile(file, enabled);
    return enabled;
  }
  try {
    return z.boolean().parse(JSON.parse(readFileSync(file, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}
export function readProjectTeam(cwd: string) {
  const project = projectIdentity(cwd);
  try {
    const nodes = teamSchema.parse(JSON.parse(readFileSync(join(repositoryPresetDirectory(cwd), "team.json"), "utf8")));
    return { id: project.id, nodes, overridden: true, source: "repository" as const };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  try {
    const saved = projectTeamSchema.parse(
      JSON.parse(
        readFileSync(
          join(projectTeamDirectory(), project.id + ".json"),
          "utf8",
        ),
      ),
    );
    if (saved.id !== project.id)
      throw new Error("Project team identity mismatch");
    return { id: project.id, nodes: saved.nodes, overridden: true, source: "legacy" as const };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return { id: project.id, nodes: readTeam(), overridden: false, source: "inherited" as const };
  }
}
export function saveProjectTeam(cwd: string, nodes: RoleNode[]) {
  const checked = validateTeam(nodes);
  writeTeamFile(join(repositoryPresetDirectory(cwd), "team.json"), checked);
  return checked;
}
export function listProjectTeams(cwd: string) {
  const team = readProjectTeam(cwd);
  return team.overridden ? [{ id: team.id, name: projectIdentity(cwd).name, nodes: team.nodes }] : [];
}

function presetDirectory(cwd?: string) {
  const root = join(dirname(configPath()), "teams");
  return cwd ? join(repositoryPresetDirectory(cwd), "teams") : root;
}
function legacyPresetDirectory(cwd: string) {
  return join(presetDirectory(), "projects", projectIdentity(cwd).id);
}
function presetPath(name: string, cwd?: string) {
  return join(presetDirectory(cwd), presetNameSchema.parse(name) + ".json");
}
function listPresetDirectory(directory: string): string[] {
  try {
    return readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
      .map((entry) => entry.name.slice(0, -5))
      .filter((name) => presetNameSchema.safeParse(name).success)
      .sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}
export function listPresets(cwd?: string): string[] {
  return [...new Set([...listPresetDirectory(presetDirectory(cwd)), ...(cwd ? listPresetDirectory(legacyPresetDirectory(cwd)) : [])])].sort();
}
export function readPreset(name: string, cwd?: string) {
  try {
    return portableTeamSchema.parse(JSON.parse(readFileSync(presetPath(name, cwd), "utf8")));
  } catch (error) {
    if (!cwd || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return portableTeamSchema.parse(JSON.parse(readFileSync(join(legacyPresetDirectory(cwd), presetNameSchema.parse(name) + ".json"), "utf8")));
  }
}
export function legacyProjectPresets(cwd: string) {
  const project = projectIdentity(cwd);
  let team = false;
  try {
    const saved = projectTeamSchema.parse(JSON.parse(readFileSync(join(projectTeamDirectory(), project.id + ".json"), "utf8")));
    if (saved.id !== project.id) throw new Error("Project team identity mismatch");
    team = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return { team, names: listPresetDirectory(legacyPresetDirectory(cwd)), repositoryNames: listPresetDirectory(presetDirectory(cwd)) };
}
export function migrateProjectPreset(cwd: string, name?: string, destination?: string) {
  const project = projectIdentity(cwd);
  if (name !== undefined) {
    const value = portableTeamSchema.parse(JSON.parse(readFileSync(join(legacyPresetDirectory(cwd), presetNameSchema.parse(name) + ".json"), "utf8")));
    writeTeamFile(presetPath(destination ?? name, cwd), value, true);
  } else {
    const saved = projectTeamSchema.parse(JSON.parse(readFileSync(join(projectTeamDirectory(), project.id + ".json"), "utf8")));
    if (saved.id !== project.id) throw new Error("Project team identity mismatch");
    if (destination) writeTeamFile(presetPath(destination, cwd), { version: 1, nodes: saved.nodes }, true);
    else writeTeamFile(join(repositoryPresetDirectory(cwd), "team.json"), saved.nodes, true);
  }
  return true;
}
export function savePreset(
  name: string,
  team: z.infer<typeof portableTeamSchema>,
  cwd?: string,
) {
  const checked = portableTeamSchema.parse(team);
  validateTeam(checked.nodes);
  writeTeamFile(presetPath(name, cwd), checked, true);
  return checked;
}
export function listWork(cwd: string) {
  return z
    .array(workSchema)
    .parse(core(["work", "list", "--project", cwd], cwd));
}
export function showWork(cwd: string, id: string) {
  return workSchema.parse(core(["work", "show", id, "--project", cwd], cwd));
}
export function roleNode(role: string, nodes = readTeam()) {
  const node = nodes.find((n) => n.role === role);
  if (!node) throw new Error(`Unknown Ramblings role: ${role}`);
  if (
    !node.provider ||
    !node.model ||
    (!supportedProviders.includes(node.provider) && (!node.permissionPolicy || node.permissionPolicy === "native"))
  )
    throw new Error(`Configure a supported provider and model for ${role}`);
  return node;
}
export function conductorNode(provider: string, model: string, managed = false): RoleNode {
  if (!managed && !supportedProviders.includes(provider)) throw new Error("Select a supported Conductor provider");
  return { role: "conductor", provider, model, ...(managed ? { permissionPolicy: "managed-orchestration" as const } : {}), skills: [...conductorSkills] };
}
export function instructions(
  node: RoleNode,
  cwd: string,
  workId?: string,
  nodes = readTeam(),
): string {
  const role = z
    .object({ content: z.string() })
    .parse(core(["role", "show", node.role], cwd));
  const skills = roleSkills(node).map((id) => {
    const path = z
      .object({ entry: z.string() })
      .parse(core(["skill", "path", id], cwd));
    return `- ${id}: read ${path.entry} when relevant.`;
  });
  const item = workId
    ? workSchema.parse(core(["work", "show", workId, "--project", cwd], cwd))
    : undefined;
  const roster = nodes.filter(
    (member) => member.role !== "conductor" && member.role !== node.role && member.provider && member.model,
  );
  return [
    role.content,
    ...(node.prompt?.trim() ? ["User-configured role instructions:", node.prompt] : []),
    "Ramblings role working methods (use alongside your native harness and user-installed skills):",
    ...skills,
    "Configured team roles:",
    ...roster.map(
      (member) => `- ${member.role}: ${member.provider}/${member.model}`,
    ),
    ...(roster.length ? [
      "For native Paseo collaboration, pass the entire configured provider/model string above, including any slash inside the model ID. Give collaborators their bounded role instructions and task; preserve native permission settings.",
      ...(node.role === "orchestrator" ? [
        "Use ramblings_create_collaborator to create a configured Ramblings child role with its selected model and skills. Use ramblings_followup_collaborator for bounded follow-up to your own idle child. Collaborators do not own your Mission or its acceptance evidence.",
      ] : []),
      ...(node.role === "conductor" ? [
        "Use ramblings_create_collaborator and ramblings_followup_collaborator for bounded advisory assignments to configured Explorer, Librarian or Oracle roles. Do not delegate implementation or modify product files.",
      ] : []),
    ] : []),
    "Core CLI: " + binary(),
    (node.role === "conductor" || node.role === "orchestrator") && !item
      ? "The current Work Item binding is dynamic. Use ramblings_current_context when starting Mission work, switching Work Items, or recovering an interaction before relying on a previous binding. If current context cannot be read, do not act on a stale binding. A paused or unconfirmed Mission does not authorize execution."
      : item
      ? `Selected Work Item: ${item.id} (revision ${item.revision}). Read current state before updates.`
      : "No Work Item selected.",
    ...(node.role === "conductor"
      ? [
          "Use ramblings_draft_work for Work Item discovery, discussion documents, proposed objectives and pending checklist tasks agreed with the user. Confirmation and execution progress are outside this tool's scope. When the user wants to execute, ask them to bind and confirm the item in your Ramblings Work panel and choose Start Mission with Orchestrator. Continue discussion while the native Orchestrator owns implementation; the user can directly steer it.",
        ]
      : []),
    "Use existing native collaboration capabilities only within your role and configured permissions. Remain responsible for your assigned work.",
  ].join("\n\n");
}
