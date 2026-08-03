import assert from "node:assert/strict"
import { describe, test } from "bun:test"
import { hashWorkUnitPlan, parseWorkUnitPlan, renderWorkUnitPlan } from "./plan"

const input = {
  id: "example-unit",
  goal: "  Ship   canonical plans ",
  risk: "Schema drift",
  approach: "Render one canonical representation",
  verification: ["Run focused tests"],
  completion_criteria: ["Canonical round trip succeeds"],
  parent_mission: ".ramblings/missions/example.md",
  parent_phase: "phase-1",
  tasks: [{
    id: "task-1",
    title: "Define contract",
    files: ["plugin/work-unit/plan.ts"],
    steps: ["Render the plan"],
    verification: ["Run focused tests"],
    completion_criteria: ["Round trip succeeds"],
    reentry: ["Rerun tests"],
  }, {
    id: "task-2",
    title: "Validate contract",
    steps: ["Parse both tasks"],
    verification: ["Assert task order"],
    completion_criteria: ["Both tasks round trip"],
  }],
}

describe("canonical Work Unit plan", () => {
  test("renders stable frontmatter, optional sections, and a stable hash", () => {
    const rendered = renderWorkUnitPlan(input)
    assert.match(rendered, /^---\nversion: 1\n/)
    assert.match(rendered, /goal: Ship canonical plans/)
    assert.match(rendered, /## task-1: Define contract/)
    assert.match(rendered, /### Completion Criteria/)
    assert.equal(hashWorkUnitPlan(rendered), hashWorkUnitPlan(rendered))
    assert.deepEqual(parseWorkUnitPlan(rendered), {
      id: "example-unit",
      goal: "Ship canonical plans",
      risk: "Schema drift",
      approach: "Render one canonical representation",
      verification: ["Run focused tests"],
      completion_criteria: ["Canonical round trip succeeds"],
      parent_mission: ".ramblings/missions/example.md",
      parent_phase: "phase-1",
      tasks: input.tasks,
    })
  })

  test("rejects body/frontmatter task divergence", () => {
    const rendered = renderWorkUnitPlan(input).replace("### task-1: Define contract", "### task-2: Wrong")
    assert.throws(() => parseWorkUnitPlan(rendered), /task task-1 is not canonical/)
  })
})
