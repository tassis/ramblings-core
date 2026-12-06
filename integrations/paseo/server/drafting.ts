import { defineAgentTool } from "@getpaseo/plugin/server";
import { z } from "zod";
import { roleKey } from "../shared/contract";
import { core } from "./core";

const workId = z.uuid();
const action = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("list") }),
  z.object({ operation: z.literal("show"), id: workId }),
  z.object({ operation: z.literal("create"), title: z.string().min(1) }),
  z.object({
    operation: z.literal("read_document"),
    id: workId,
    kind: z.enum(["brief", "plan"]),
  }),
  z.object({
    operation: z.literal("write_document"),
    id: workId,
    kind: z.enum(["brief", "plan"]),
    markdown: z.string(),
  }),
  z.object({
    operation: z.literal("propose_mission"),
    id: workId,
    revision: z.number().int().positive(),
    objective: z.object({
      objective: z.string().min(1),
      constraints: z.array(z.string()).optional(),
      non_goals: z.array(z.string()).optional(),
      decisions: z.array(z.string()).optional(),
      acceptance: z
        .array(z.object({ id: z.string().min(1), text: z.string().min(1) }))
        .min(1),
    }),
  }),
  z.object({
    operation: z.enum(["add_task", "edit_task"]),
    id: workId,
    revision: z.number().int().positive(),
    task: z.object({
      id: z.string().min(1),
      title: z.string().trim().min(1),
      phase: z.string().optional(),
      notes: z.string().optional(),
      acceptance: z.array(z.string()).optional(),
    }),
  }),
  z.object({
    operation: z.literal("remove_task"),
    id: workId,
    revision: z.number().int().positive(),
    taskId: z.string().min(1),
  }),
]);

export function draftWork(input: z.infer<typeof action>, cwd: string): unknown {
  const options = ["--project", cwd];
  switch (input.operation) {
    case "list":
      return core(["work", "list", ...options], cwd);
    case "show":
      return core(["work", "show", input.id, ...options], cwd);
    case "create":
      return core(["work", "create", ...options, "--", input.title], cwd);
    case "read_document":
      return core(["artifact", "show", input.id, input.kind, ...options], cwd);
    case "write_document":
      return core(
        [
          "artifact",
          "write",
          ...options,
          "--",
          input.id,
          input.kind,
          input.markdown,
        ],
        cwd,
      );
    case "propose_mission":
      return core(
        [
          "mission",
          "propose",
          input.id,
          JSON.stringify(input.objective),
          "--revision",
          String(input.revision),
          ...options,
        ],
        cwd,
      );
    case "add_task":
      return core(["checklist", "add", input.id, JSON.stringify({ ...input.task, status: "pending" }), "--revision", String(input.revision), ...options], cwd);
    case "edit_task":
    case "remove_task": {
      const current = z.object({
        revision: z.number(),
        checklist: z.array(z.object({ id: z.string(), status: z.string(), evidence: z.string().optional() })).optional(),
      }).parse(core(["work", "show", input.id, ...options], cwd));
      if (current.revision !== input.revision) throw new Error("Work Item revision changed; reload before editing");
      const taskId = "task" in input ? input.task.id : input.taskId;
      const task = current.checklist?.find(entry => entry.id === taskId);
      if (!task || task.status !== "pending" || task.evidence)
        throw new Error("Conductor may only edit or remove pending tasks without evidence");
      const args = input.operation === "edit_task"
        ? ["checklist", "update", input.id, JSON.stringify({ ...input.task, status: "pending" })]
        : ["checklist", "remove", input.id, taskId];
      return core([...args, "--revision", String(input.revision), ...options], cwd);
    }
  }
}

export const draftingTool = defineAgentTool({
  name: "ramblings_draft_work",
  description:
    "List, create or read this project's Work Items, read/write Brief and Plan drafts, propose a Mission revision, or add/edit/remove pending checklist tasks agreed with the user. Cannot confirm objectives or change execution progress/evidence.",
  input: z.object({ action }),
  async execute({ action: input }, { agent }) {
    if (agent.metadata[roleKey] !== "conductor") {
      return {
        isError: true,
        text: "Select the Ramblings conductor role first.",
      };
    }
    try {
      const result = draftWork(input, agent.cwd);
      return { text: JSON.stringify(result), structuredContent: result };
    } catch (error) {
      return { isError: true, text: String(error) };
    }
  },
});
