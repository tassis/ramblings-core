import { createHash } from "node:crypto"
import YAML from "yaml"
import type { WorkUnitPlanInput, WorkUnitPlanTaskInput } from "./types"

export function normalizeGoal(goal: string) {
  return goal.trim().replace(/\s+/g, " ")
}

export function workUnitGoalObjective(id: string, goal: string) {
  return `[Ramblings Work Unit ${id}] ${normalizeGoal(goal)}`
}

export function renderWorkUnitPlan(input: WorkUnitPlanInput) {
  const frontmatter = {
    version: 1,
    work_unit_id: input.id,
    goal: normalizeGoal(input.goal),
    tasks: input.tasks.map(({ id, title }) => ({ id, title: title.trim() })),
    parent_mission: input.parent_mission,
    parent_phase: input.parent_phase,
  }
  const body = [
    `# ${normalizeGoal(input.goal)}`,
    "", "## Risk", input.risk.trim(),
    "", "## Approach", input.approach.trim(),
    "", "## Tasks",
    ...input.tasks.flatMap(renderTask),
    "", "## Verification", ...input.verification.map((value) => `- ${value.trim()}`),
    "", "## Completion Criteria", ...input.completion_criteria.map((value) => `- ${value.trim()}`),
  ].join("\n").trimEnd()
  return `---\n${YAML.stringify(frontmatter, { indent: 2, lineWidth: 0 }).trimEnd()}\n---\n\n${body}\n`
}

export function parseWorkUnitPlan(text: string): WorkUnitPlanInput {
  const match = /^---\n([\s\S]*?)\n---\n\n([\s\S]+)\n?$/.exec(text)
  if (!match) throw new Error("Plan must contain canonical YAML frontmatter and a Markdown body.")
  const raw = YAML.parse(match[1]!) as Record<string, unknown>
  if (!raw || raw.version !== 1 || typeof raw.work_unit_id !== "string" || typeof raw.goal !== "string" || !Array.isArray(raw.tasks)) throw new Error("Plan frontmatter is invalid.")
  rejectUnknown(raw, ["version", "work_unit_id", "goal", "tasks", "parent_mission", "parent_phase"], "Plan frontmatter")
  const indexTasks = raw.tasks.map((task, index) => {
    if (!task || typeof task !== "object") throw new Error(`Plan frontmatter task ${index} is invalid.`)
    const value = task as Record<string, unknown>
    rejectUnknown(value, ["id", "title"], `Plan frontmatter task ${index}`)
    if (typeof value.id !== "string" || typeof value.title !== "string") throw new Error(`Plan frontmatter task ${index} is invalid.`)
    return { id: value.id, title: value.title }
  })
  const parsed = parseBody(match[2]!, { id: raw.work_unit_id, goal: raw.goal, tasks: indexTasks })
  if (typeof raw.parent_mission === "string") parsed.parent_mission = raw.parent_mission
  if (typeof raw.parent_phase === "string") parsed.parent_phase = raw.parent_phase
  if (renderWorkUnitPlan(parsed) !== text) throw new Error("Plan is not in canonical rendered form.")
  return parsed
}

export function hashWorkUnitPlan(text: string) {
  parseWorkUnitPlan(text)
  return createHash("sha256").update(text, "utf8").digest("hex")
}

function renderTask(task: WorkUnitPlanTaskInput) {
  return [
    "", `### ${task.id}: ${task.title.trim()}`,
    ...renderSection("Files", task.files),
    ...renderSection("Steps", task.steps),
    ...renderSection("Verification", task.verification),
    ...renderSection("Completion Criteria", task.completion_criteria),
    ...renderSection("Re-entry", task.reentry),
  ]
}

function renderSection(title: string, values?: string[]) {
  return values?.length ? ["", `#### ${title}`, ...values.map((value) => `- ${value.trim()}`)] : []
}

function parseBody(body: string, index: { id: string; goal: string; tasks: Array<{ id: string; title: string }> }): WorkUnitPlanInput {
  const lines = body.split("\n")
  expect(lines, `# ${normalizeGoal(index.goal)}`, "goal")
  expect(lines, "", "goal spacing")
  expect(lines, "## Risk", "risk")
  const risk = takeParagraph(lines, "risk")
  expect(lines, "## Approach", "approach")
  const approach = takeParagraph(lines, "approach")
  expect(lines, "## Tasks", "tasks")
  const tasks: WorkUnitPlanTaskInput[] = []
  for (const expected of index.tasks) {
    expect(lines, "", `task ${expected.id} spacing`)
    expect(lines, `### ${expected.id}: ${expected.title}`, `task ${expected.id}`)
    const task = { ...expected } as WorkUnitPlanTaskInput
    while (lines[0] === "" && lines[1]?.startsWith("#### ")) {
      lines.shift()
      const heading = lines.shift()!.slice(5)
      const field = SECTION_FIELDS[heading]
      if (!field || task[field]) throw new Error(`Plan task ${expected.id} contains invalid section: ${heading}`)
      task[field] = takeBullets(lines, `task ${expected.id} ${heading}`)
    }
    tasks.push(task)
  }
  expect(lines, "", "verification spacing")
  expect(lines, "## Verification", "verification")
  const verification = takeBullets(lines, "verification")
  expect(lines, "", "completion spacing")
  expect(lines, "## Completion Criteria", "completion criteria")
  const completion_criteria = takeBullets(lines, "completion criteria")
  while (lines.at(-1) === "") lines.pop()
  if (lines.length) throw new Error("Plan body contains unexpected content.")
  return { id: index.id, goal: index.goal, risk, approach, tasks, verification, completion_criteria }
}

const SECTION_FIELDS: Record<string, keyof Pick<WorkUnitPlanTaskInput, "files" | "steps" | "verification" | "completion_criteria" | "reentry">> = {
  Files: "files", Steps: "steps", Verification: "verification", "Completion Criteria": "completion_criteria", "Re-entry": "reentry",
}

function takeParagraph(lines: string[], label: string) {
  const values: string[] = []
  while (lines[0] !== "") values.push(lines.shift() ?? "")
  if (!values.length) throw new Error(`Plan ${label} is empty.`)
  lines.shift()
  return values.join("\n")
}

function takeBullets(lines: string[], label: string) {
  const values: string[] = []
  while (lines[0]?.startsWith("- ")) values.push(lines.shift()!.slice(2))
  if (!values.length) throw new Error(`Plan ${label} is empty.`)
  return values
}

function expect(lines: string[], expected: string, label: string) {
  if (lines.shift() !== expected) throw new Error(`Plan body ${label} is not canonical.`)
}

function rejectUnknown(value: Record<string, unknown>, allowed: string[], label: string) {
  const unknown = Object.keys(value).find((key) => !allowed.includes(key))
  if (unknown) throw new Error(`${label} contains unknown field: ${unknown}`)
}
