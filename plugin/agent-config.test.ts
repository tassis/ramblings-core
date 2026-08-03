import { test } from "bun:test"
import * as assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { DEFAULT_AGENT_CONFIG, loadAgentConfig, resolveAgentConfigPath } from "./agent-config"

const agents = {
  conductor: { model: "openai/gpt-5.6-luna" },
  orchestrator: { model: "openai/gpt-5.6-sol" },
  explorer: { model: "openai/gpt-5.6-sol" },
  librarian: { model: "openai/gpt-5.6-sol" },
  oracle: { model: "openai/gpt-5.6-sol" },
}

const nativeDelegation = {
  explorer: "native",
  librarian: "native",
  oracle: "native",
  implementation: "orchestrator",
}

function withConfig(value: string, callback: (filePath: string) => void) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ramblings-agent-config-"))
  const filePath = path.join(root, "ramblings.config.json")
  fs.writeFileSync(filePath, value)
  try {
    callback(filePath)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

function parse(value: unknown) {
  let result: ReturnType<typeof loadAgentConfig> | undefined
  withConfig(JSON.stringify(value), (filePath) => {
    result = loadAgentConfig(filePath)
  })
  return result!
}

function expectConfigError(value: unknown, pattern: RegExp) {
  withConfig(JSON.stringify(value), (filePath) => {
    assert.throws(() => loadAgentConfig(filePath), pattern)
  })
}

test("resolves a strict native-only configuration", () => {
  assert.deepEqual(parse({ version: 1, agents, delegation: nativeDelegation }), {
    version: 1,
    agentModels: {
      conductor: "openai/gpt-5.6-luna",
      orchestrator: "openai/gpt-5.6-sol",
      explorer: "openai/gpt-5.6-sol",
      librarian: "openai/gpt-5.6-sol",
      oracle: "openai/gpt-5.6-sol",
    },
    delegation: nativeDelegation,
    paseoWorkers: {},
    goal: { enabled: false },
  })
})

test("creates and loads the default configuration when the file is missing", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ramblings-agent-config-default-"))
  const filePath = path.join(root, "nested", "opencode", "ramblings.config.json")

  try {
    const config = loadAgentConfig(filePath)

    assert.deepEqual(JSON.parse(fs.readFileSync(filePath, "utf8")), DEFAULT_AGENT_CONFIG)
    assert.deepEqual(config, {
      version: 1,
      agentModels: {
        conductor: "openai/gpt-5.6-sol",
        orchestrator: "openai/gpt-5.6-sol",
        explorer: "openai/gpt-5.6-luna",
        librarian: "openai/gpt-5.6-luna",
        oracle: "openai/gpt-5.6-sol",
      },
      delegation: nativeDelegation,
      paseoWorkers: {},
      goal: { enabled: false },
    })
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test("resolves mixed native and Paseo routes", () => {
  const config = parse({
    version: 1,
    agents,
    delegation: {
      explorer: "paseo",
      librarian: "native",
      oracle: "disabled",
      implementation: "paseo",
    },
    paseo: {
      workers: {
        explorer: {
          provider: "opencode",
          model: "openai/gpt-5.6-sol",
          mode: "plan",
          thinking: "high",
        },
        implementation: {
          provider: "pi",
          model: "omlx/Qwen3.8-27B-oQ4e-mtp",
          thinking: "medium",
          workspace: "shared",
        },
      },
    },
  })

  assert.equal(config.delegation.explorer, "paseo")
  assert.equal(config.paseoWorkers.explorer?.mode, "plan")
  assert.deepEqual(config.paseoWorkers.implementation, {
    provider: "pi",
    model: "omlx/Qwen3.8-27B-oQ4e-mtp",
    thinking: "medium",
    workspace: "shared",
  })
  assert.deepEqual(config.goal, { enabled: false })
})

test("strictly resolves optional Goal coordination", () => {
  assert.deepEqual(parse({
    version: 1,
    agents,
    delegation: nativeDelegation,
    goal: { enabled: true },
  }).goal, { enabled: true })

  expectConfigError({
    version: 1,
    agents,
    delegation: nativeDelegation,
    goal: { enabled: "yes" },
  }, /goal\.enabled must be a boolean/)
  expectConfigError({
    version: 1,
    agents,
    delegation: nativeDelegation,
    goal: { enabled: true, fallback: true },
  }, /goal\.fallback is not allowed/)
})

test("permits inactive valid Paseo worker profiles", () => {
  const config = parse({
    version: 1,
    agents,
    delegation: nativeDelegation,
    paseo: {
      workers: {
        explorer: { provider: "opencode", model: "openai/gpt-5.6-sol", mode: "plan" },
      },
    },
  })

  assert.equal(config.delegation.explorer, "native")
  assert.equal(config.paseoWorkers.explorer?.provider, "opencode")
})

test("rejects unsupported versions and unknown fields", () => {
  expectConfigError({ version: 2, agents, delegation: nativeDelegation }, /version must be 1/)
  expectConfigError({ version: 1, agents, delegation: nativeDelegation, fallback: true }, /fallback is not allowed/)
  expectConfigError({
    version: 1,
    agents: { ...agents, conductor: { model: "openai/gpt-5.6-luna", temperature: 0 } },
    delegation: nativeDelegation,
  }, /agents\.conductor\.temperature is not allowed/)
})

test("requires every built-in agent with a non-empty model", () => {
  const { oracle: _oracle, ...missingOracle } = agents
  expectConfigError({ version: 1, agents: missingOracle, delegation: nativeDelegation }, /agents\.oracle is required/)
  expectConfigError({
    version: 1,
    agents: { ...agents, oracle: { model: " " } },
    delegation: nativeDelegation,
  }, /agents\.oracle\.model must be a non-empty string/)
})

test("requires every route and rejects invalid route values", () => {
  const { oracle: _oracle, ...missingOracleRoute } = nativeDelegation
  expectConfigError({ version: 1, agents, delegation: missingOracleRoute }, /delegation\.oracle is required/)
  expectConfigError({
    version: 1,
    agents,
    delegation: { ...nativeDelegation, explorer: "automatic" },
  }, /delegation\.explorer must be one of: native, paseo, disabled/)
  expectConfigError({
    version: 1,
    agents,
    delegation: { ...nativeDelegation, implementation: "native" },
  }, /delegation\.implementation must be one of: orchestrator, paseo, disabled/)
})

test("requires a matching worker for every Paseo route", () => {
  expectConfigError({
    version: 1,
    agents,
    delegation: { ...nativeDelegation, explorer: "paseo" },
  }, /paseo\.workers\.explorer is required when delegation\.explorer is 'paseo'/)
})

test("validates Paseo worker fields and shared implementation workspace", () => {
  expectConfigError({
    version: 1,
    agents,
    delegation: nativeDelegation,
    paseo: { workers: { explorer: { provider: "opencode", model: "model", workspace: "shared" } } },
  }, /workers\.explorer\.workspace is not allowed/)
  expectConfigError({
    version: 1,
    agents,
    delegation: nativeDelegation,
    paseo: { workers: { implementation: { provider: "pi", model: "model" } } },
  }, /workers\.implementation\.workspace must be one of: shared/)
})

test("rejects arrays, null, and malformed JSON", () => {
  expectConfigError({ version: 1, agents: [], delegation: nativeDelegation }, /agents must be an object/)
  expectConfigError({ version: 1, agents, delegation: null }, /delegation must be an object/)
  withConfig("{", (filePath) => {
    assert.throws(() => loadAgentConfig(filePath), /Unable to load ramblings\.config\.json/)
  })
})

test("RAMBLINGS_CONFIG_PATH deterministically overrides XDG config home", () => {
  const previousOverride = process.env.RAMBLINGS_CONFIG_PATH
  const previousConfigHome = process.env.XDG_CONFIG_HOME

  try {
    process.env.XDG_CONFIG_HOME = path.resolve("alternate-config-home")
    process.env.RAMBLINGS_CONFIG_PATH = path.resolve("custom/ramblings.config.json")
    assert.equal(resolveAgentConfigPath(), path.resolve("custom/ramblings.config.json"))

    delete process.env.RAMBLINGS_CONFIG_PATH
    assert.equal(
      resolveAgentConfigPath(),
      path.resolve("alternate-config-home/opencode/ramblings.config.json"),
    )
  } finally {
    if (previousOverride === undefined) delete process.env.RAMBLINGS_CONFIG_PATH
    else process.env.RAMBLINGS_CONFIG_PATH = previousOverride
    if (previousConfigHome === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = previousConfigHome
  }
})
