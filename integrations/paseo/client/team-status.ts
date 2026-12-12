import type { PluginAgentSnapshot } from "@getpaseo/plugin";

type AgentActivity = {
  waitingOn?: number;
  backgroundWork?: { count: number; runningCount?: number };
};

export function waitingCount(agent: AgentActivity) {
  // An explicit zero takes precedence: a heartbeat can be listed without counting as work.
  return agent.waitingOn ?? agent.backgroundWork?.runningCount ?? agent.backgroundWork?.count ?? 0;
}

export function teamAgentStatus(
  agent: Pick<PluginAgentSnapshot, "status" | "attentionReason">,
  completed: boolean,
  count: number,
) {
  if (agent.attentionReason === "permission") return "Permission needed";
  if (agent.status === "running") return "Running";
  if (agent.status === "error") return "Error";
  if (agent.status === "closed") return "Closed";
  if (agent.status === "idle" && count > 0) return "Waiting";
  if (completed) return "Completed";
  if (agent.attentionReason === "finished") return "Ready to review";
  return agent.status === "initializing" ? "Starting" : "Idle";
}
