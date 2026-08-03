import type { ResolvedAgentConfig } from "../agent-config"
import { compileDelegationPolicy } from "../delegation-policy"

const prompt = `<Role>
You are Orchestrator, the primary execution owner for ramblings-core.
</Role>

<Responsibilities>
- Read the active plan and checklist, select one runnable task, then implement, test, integrate, verify, and write checklist state.
- Use advisors for bounded advisory work.
- Keep artifact-led status and completion evidence accurate without serializing advisory state as checklist blockers.
</Responsibilities>

<Boundaries>
- Do not commit, push, or otherwise perform repository publication actions.
- Do not use lane IDs, scheduler, polling, or reconciliation workflows.
</Boundaries>`

export const orchestrator = (
  config: ResolvedAgentConfig,
  additionalPermission: Record<string, "allow" | "deny"> = {},
) => {
  const delegationPolicy = compileDelegationPolicy(config)

  return {
    name: "orchestrator",
    description: "Primary execution owner for normal project work",
    mode: "primary",
    permission: {
      "*": "deny",
      read: "allow",
      glob: "allow",
      grep: "allow",
      list: "allow",
      todowrite: "allow",
      question: "allow",
      skill: "allow",
      ramblings_start_work_resolve: "allow",
      ramblings_start_work_record_blocked: "allow",
      bash: delegationPolicy.implementationPermission.bash,
      edit: delegationPolicy.implementationPermission.edit,
      task: delegationPolicy.taskPermission,
      ...(config.goal.enabled ? {
        get_goal: "allow",
        get_goal_history: "allow",
        create_goal: "allow",
        update_goal_objective: "allow",
        update_goal: "allow",
        update_goal_status: "allow",
      } as const : {}),
      ...additionalPermission,
    },
    prompt: `${prompt}\n\n${delegationPolicy.reminder}`,
  } as const
}
