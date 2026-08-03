import { test } from "bun:test"
import * as assert from "node:assert/strict"
import { startWork } from "./start-work"
import { archive } from "./archive"
import { handoff } from "./handoff"

test("archive command is terminal route-out and halts start-work continuation", () => {
  assert.ok(archive.template.includes("route-out"))
  assert.ok(archive.template.includes("fresh explicit /start-work"))
})

test("handoff command is terminal route-out with resumable checklist truth", () => {
  assert.ok(handoff.template.includes("route-out"))
  assert.ok(handoff.template.includes("preserve unfinished checklist truth"))
  assert.ok(handoff.template.includes("fresh explicit /start-work"))
})

test("/start-work keeps route-out without a mode-reset contract", () => {
  assert.ok(startWork.template.includes("/archive or /handoff"))
  assert.ok(!startWork.template.includes("mode reset"))
})
