import type { infer as Infer } from "@oh-my-pi/omptype/zod"

export function draftInput(z: typeof import("@oh-my-pi/omptype/zod")) {
const id = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
return z.object({ action: z.union([
  z.object({ operation: z.literal("list") }),
  z.object({ operation: z.literal("show"), id }),
  z.object({ operation: z.literal("create"), title: z.string().min(1) }),
  z.object({ operation: z.literal("read_document"), id, kind: z.enum(["brief", "plan"]) }),
  z.object({ operation: z.literal("write_document"), id, kind: z.enum(["brief", "plan"]), markdown: z.string() }),
  z.object({ operation: z.literal("propose_mission"), id, revision: z.number().int().positive(), objective: z.object({
    objective: z.string().min(1), constraints: z.array(z.string()).optional(), non_goals: z.array(z.string()).optional(), decisions: z.array(z.string()).optional(), acceptance: z.array(z.object({id:z.string().min(1), text:z.string().min(1)})).min(1),
  }) }),
]) })
}

export function draftArgs(input: Infer<ReturnType<typeof draftInput>>, cwd: string): string[] {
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
