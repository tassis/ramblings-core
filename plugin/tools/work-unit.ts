import type { Plugin } from "@opencode/plugin"
import { z } from "zod"
import { createWorkUnit } from "../work-unit/create"
import { getWorkUnit } from "../work-unit/get"
import type { WorkUnitPlanInput } from "../work-unit/types"

type SessionContext = Parameters<Plugin.Context["session"]["get"]>[0]

const optionalStrings = z.array(z.string()).optional()
const taskSchema = z.object({
  id: z.string(),
  title: z.string(),
  files: optionalStrings,
  steps: z.array(z.string()),
  verification: z.array(z.string()),
  completion_criteria: z.array(z.string()),
  reentry: optionalStrings,
})

export function createWorkUnitTools(goalEnabled: boolean, sessionRoot: (context: SessionContext) => Promise<string>) {
  return {
    ramblings_work_unit_create: {
      name: "ramblings_work_unit_create",
      options: { codemode: false },
      description: "Create one complete canonical Work Unit from structured plan content without overwriting an existing reservation.",
      input: z.object({
        id: z.string(),
        goal: z.string(),
        risk: z.string(),
        approach: z.string(),
        verification: z.array(z.string()),
        completion_criteria: z.array(z.string()),
        tasks: z.array(taskSchema),
        parent_mission: z.string().optional(),
        parent_phase: z.string().optional(),
        bootstrap_history: z.object({
          legacy_plan: z.string(),
          legacy_checklist: z.string(),
        }).optional(),
      }),
      async execute(args: WorkUnitPlanInput & { bootstrap_history?: { legacy_plan: string; legacy_checklist: string } }, context: SessionContext) {
        const projectRoot = await sessionRoot(context)
        const { bootstrap_history, ...plan } = args
        const created = await createWorkUnit({ projectRoot, plan, goalEnabled, bootstrapHistory: bootstrap_history })
        return {
          content: `Created Work Unit ${args.id}.`,
          metadata: { ok: true, id: args.id, basedir: created.basedir, revision: created.state.revision },
        }
      },
    },
    ramblings_work_unit_get: {
      name: "ramblings_work_unit_get",
      options: { codemode: false },
      description: "Purely resolve and validate an exact or sole active Work Unit.",
      input: z.object({ id: z.string().optional() }),
      async execute({ id }: { id?: string }, context: SessionContext) {
        const projectRoot = await sessionRoot(context)
        const result = await getWorkUnit(projectRoot, id)
        return { content: JSON.stringify(result), metadata: result }
      },
    },
  } as const
}
