import { test } from "bun:test"
import * as assert from "node:assert/strict"
import { startWork } from "./start-work"
import { archive } from "./archive"
import { handoff } from "./handoff"
import { conductor } from "../agents/conductor"

test("archive command is terminal route-out and halts start-work continuation", () => {
  assert.ok(archive.template.includes("route-out"))
  assert.ok(archive.template.includes("terminal"))
  assert.ok(archive.template.includes("fresh /start-work"))
})

test("handoff command is terminal route-out with resumable checklist truth", () => {
  assert.ok(handoff.template.includes("route-out"))
  assert.ok(handoff.template.includes("preserve unfinished checklist"))
  assert.ok(handoff.template.includes("fresh explicit /start-work"))
})

test("/start-work template includes route-out and mode-reset contracts", () => {
  assert.ok(startWork.template.includes("/archive or /handoff"))
  assert.ok(startWork.template.includes("hard mode reset"))
})

test("conductor workflow blocks posture leakage text", () => {
  const prompt = conductor().prompt
  assert.ok(prompt.includes("hard-mode reset"))
  assert.ok(prompt.includes("Conductor-only posture"))
})
