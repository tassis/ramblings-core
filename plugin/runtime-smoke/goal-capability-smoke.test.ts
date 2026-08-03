import { test } from "bun:test"
import * as assert from "node:assert/strict"
import { positiveObjective } from "./goal-capability-smoke"

test("positive smoke objective requires an observed two-turn Goal lifecycle", () => {
  const objective = positiveObjective()
  assert.match(objective, /call get_goal/)
  assert.match(objective, /step 1/)
  assert.match(objective, /automatic continuation turn/)
  assert.match(objective, /step 2/)
  assert.match(objective, /close the Goal complete with evidence/)
})
