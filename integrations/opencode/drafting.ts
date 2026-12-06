import { z } from "zod"

const id = z.uuid()
export const draftInput = z.object({ action: z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("list") }),
  z.object({ operation: z.literal("show"), id }),
  z.object({ operation: z.literal("create"), title: z.string().min(1) }),
  z.object({ operation: z.literal("read_document"), id, kind: z.enum(["brief", "plan"]) }),
  z.object({ operation: z.literal("write_document"), id, kind: z.enum(["brief", "plan"]), markdown: z.string() }),
  z.object({ operation: z.literal("propose_mission"), id, revision: z.number().int().positive(), objective: z.object({
    objective: z.string().min(1), constraints: z.array(z.string()).optional(), non_goals: z.array(z.string()).optional(), decisions: z.array(z.string()).optional(), acceptance: z.array(z.object({id:z.string().min(1), text:z.string().min(1)})).min(1),
  }) }),
]) })

export function draftArgs(input: z.infer<typeof draftInput>, cwd: string): string[] {
  const a = input.action
  const scope = ["--project", cwd]
  switch(a.operation) {
    case "list": return ["work", "list", ...scope]
    case "show": return ["work", "show", a.id, ...scope]
    case "create": return ["work", "create", ...scope, "--", a.title]
    case "read_document": return ["artifact", "show", a.id, a.kind, ...scope]
    case "write_document": return ["artifact", "write", ...scope, "--", a.id, a.kind, a.markdown]
    case "propose_mission": return ["mission", "propose", a.id, JSON.stringify(a.objective), "--revision", String(a.revision), ...scope]
  }
}
