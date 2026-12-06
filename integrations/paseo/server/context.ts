import { defineAgentTool } from "@getpaseo/plugin/server";
import { z } from "zod";
import { missionRunSchema, missionRunKey, roleKey, workKey } from "../shared/contract";
import { showWork } from "./core";

export const currentContextTool = defineAgentTool({
  name: "ramblings_current_context",
  description: "Read the current persisted Ramblings role, Work Item and Mission progress. Call at the start of a recovered interaction; previous conversation bindings may be stale.",
  input: z.object({}),
  execute: async (_, { agent, paseo }) => {
    try {
      const current = (await paseo.agents.ref(agent.id).refresh())?.agent;
      const role = current?.metadata?.[roleKey];
      if (!current || current.archivedAt || (role !== "conductor" && role !== "orchestrator"))
        throw new Error("Current Ramblings primary role is unavailable");
      const savedRun = current.metadata?.[missionRunKey];
      const previousRun = role === "orchestrator" && savedRun != null ? missionRunSchema.parse(savedRun) : undefined;
      const workId = current.metadata?.[workKey];
      if (previousRun?.status === "running" && previousRun.workId !== workId)
        throw new Error("Mission execution and Work Item binding disagree");
      const run = previousRun?.workId === workId ? previousRun : undefined;
      const work = typeof workId === "string" ? showWork(current.cwd, workId) : undefined;
      const latest = (await paseo.agents.ref(agent.id).refresh())?.agent;
      if (!latest || latest.archivedAt || latest.cwd !== current.cwd ||
          latest.metadata?.[roleKey] !== role || latest.metadata?.[workKey] !== workId ||
          JSON.stringify(latest.metadata?.[missionRunKey]) !== JSON.stringify(savedRun))
        throw new Error("Context changed during recovery; retry the current context lookup");
      return { text: JSON.stringify({
        role,
        run: run && { id: run.id, status: run.status, reason: run.reason,
          pendingPermissionIds: run.pendingPermissionIds, cleanupPending: run.cleanupPending },
        work: work && {
          ...work,
          mission: work.mission && {
            ...work.mission,
            confirmed: work.mission.confirmed?.slice(-1),
            proposal: work.mission.proposal ? "Pending user confirmation; not execution authorization" : undefined,
          },
        },
        documents: work ? `Read optional Brief and Plan using ramblings artifact show ${work.id} brief|plan` : undefined,
      }) };
    } catch (error) {
      return { isError: true, text: `Current Ramblings context unavailable: ${String(error)}` };
    }
  },
});
