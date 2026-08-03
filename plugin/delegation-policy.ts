import type {
  AdvisorRole,
  AdvisorRoute,
  ImplementationRoute,
  ResolvedAgentConfig,
} from "./agent-config"

export type NativeTaskPermission = {
  "*": "deny"
  explorer: "allow" | "deny"
  librarian: "allow" | "deny"
  oracle: "allow" | "deny"
}

export type DelegationPolicyProjection = {
  taskPermission: NativeTaskPermission
  implementationPermission: {
    edit: typeof PRODUCT_EDIT_PERMISSION | typeof RAMBLINGS_ARTIFACT_EDIT_PERMISSION
    bash: "allow" | "deny"
  }
  reminder: string
}

export const RAMBLINGS_ARTIFACT_EDIT_PERMISSION = {
  "*": "deny",
  "*/.ramblings/plans/*": "allow",
  "*/.ramblings/briefs/*": "allow",
  "*/.ramblings/missions/*": "allow",
  "*/.ramblings/checklists/*": "allow",
  "*/.ramblings/handoffs/*": "allow",
  "*/.ramblings/archive/*": "allow",
  ".ramblings/plans/*": "allow",
  ".ramblings/briefs/*": "allow",
  ".ramblings/missions/*": "allow",
  ".ramblings/checklists/*": "allow",
  ".ramblings/handoffs/*": "allow",
  ".ramblings/archive/*": "allow",
} as const

export const PRODUCT_EDIT_PERMISSION = {
  "*": "allow",
  "*/.ramblings/work/*": "deny",
  "*/.ramblings/work/**": "deny",
  ".ramblings/work/*": "deny",
  ".ramblings/work/**": "deny",
} as const

const ADVISOR_LABELS: Record<AdvisorRole, string> = {
  explorer: "explorer",
  librarian: "librarian",
  oracle: "oracle",
}

export function compileDelegationPolicy(config: ResolvedAgentConfig): DelegationPolicyProjection {
  const { delegation } = config

  return {
    taskPermission: {
      "*": "deny",
      explorer: nativeTaskAction(delegation.explorer),
      librarian: nativeTaskAction(delegation.librarian),
      oracle: nativeTaskAction(delegation.oracle),
    },
    implementationPermission: delegation.implementation === "orchestrator"
      ? { edit: PRODUCT_EDIT_PERMISSION, bash: "allow" }
      : { edit: RAMBLINGS_ARTIFACT_EDIT_PERMISSION, bash: "deny" },
    reminder: [
      "<ramblings_delegation_policy>",
      "Ramblings delegation policy was resolved at plugin startup and is immutable until plugin reload.",
      `- explorer: ${describeAdvisorRoute("explorer", delegation.explorer)}`,
      `- librarian: ${describeAdvisorRoute("librarian", delegation.librarian)}`,
      `- oracle: ${describeAdvisorRoute("oracle", delegation.oracle)}`,
      `- implementation: ${describeImplementationRoute(delegation.implementation)}`,
      "Routes are authoritative; unavailable routes fail visibly without fallback.",
      "</ramblings_delegation_policy>",
    ].join("\n"),
  }
}

function nativeTaskAction(route: AdvisorRoute): "allow" | "deny" {
  return route === "native" ? "allow" : "deny"
}

function describeAdvisorRoute(role: AdvisorRole, route: AdvisorRoute): string {
  if (route === "native") {
    return `native OpenCode subagent @${ADVISOR_LABELS[role]}`
  }
  if (route === "paseo") {
    return "Paseo worker; unavailable until the Phase 3 adapter is available"
  }
  return "disabled; fail visibly if requested"
}

function describeImplementationRoute(route: ImplementationRoute): string {
  if (route === "orchestrator") {
    return "orchestrator direct implementation authorized"
  }
  if (route === "paseo") {
    return "Paseo worker; unavailable until the Phase 3 adapter is available"
  }
  return "disabled; implementation is unavailable"
}
