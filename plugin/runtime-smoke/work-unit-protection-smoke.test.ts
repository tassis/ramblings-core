import assert from "node:assert/strict"
import { test } from "bun:test"
import { readFileSync } from "node:fs"

test("protection smoke uses isolated paths and both protected/product mutations", () => {
  const source = readFileSync(new URL("./work-unit-protection-smoke.ts", import.meta.url), "utf8")
  assert.match(source, /\.ramblings\/work\/protected-unit\/state\.yaml/)
  assert.match(source, /product-edit-marker\.txt/)
  assert.match(source, /product-bash-marker\.txt/)
  assert.match(source, /tool-events\.jsonl/)
  assert.match(source, /Protected Work Unit file was modified/)
})
