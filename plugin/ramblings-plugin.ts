import { Plugin } from "@opencode/plugin"
import { resolveAgentConfigPath } from "./agent-config"
import { setupRamblings } from "./create-ramblings-plugin"

export default Plugin.define({
  id: "ramblings-core",
  setup: (ctx) => setupRamblings(ctx, resolveAgentConfigPath()),
})
