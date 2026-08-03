import { z } from "zod"
import { recordBlockedTask, resolveStartWorkLoop } from "../start-work/index"
import { readChecklistStateDetailed, writeChecklistState } from "../start-work/checklist"
import type {
  StartWorkRecordBlockedToolMetadata,
  StartWorkToolErrorMetadata,
} from "../start-work/types"

function okToolResult<T extends object>(content: string, metadata?: T) {
  return {
    content: metadata ? `${content}\n${JSON.stringify(metadata)}` : content,
    metadata,
  }
}

function errorToolResult(code: StartWorkToolErrorMetadata["code"], message: string, metadata?: Omit<StartWorkToolErrorMetadata, "ok" | "code">) {
  return {
    content: `${code}: ${message}`,
    metadata: {
      ok: false,
      code,
      ...metadata,
    },
  }
}

const projectRootArgs = {
  project_root: z.string().describe("Project root path")
} as const

const projectRootChecklistArgs = {
  project_root: z.string().describe("Project root path"),
  checklist_path: z.string().describe("Checklist path relative to the project root")
} as const

export const startWorkTools = {
  ramblings_start_work_resolve: {
    name: "ramblings_start_work_resolve",
    options: { codemode: false },
    description: "Resolve the active start-work candidate and continuation outcome.",
    input: z.object(projectRootArgs),
    async execute({ project_root }: { project_root: string }) {
      const resolution = await resolveStartWorkLoop(project_root)

      if ("checklistPath" in resolution) {
        const metadata = {
          ok: true,
          artifactResolutionKind: "resolved",
          checklistPath: resolution.checklistPath,
          planPath: resolution.checklist.plan,
          missionPath: resolution.missionPath,
          taskSelectionKind: resolution.taskSelection.kind,
          continuationKind: resolution.continuation.kind,
          activeTaskId: resolution.continuation.activeTaskId,
          reason: resolution.continuation.reason,
          note: resolution.continuation.note ?? null,
          archiveActions: resolution.archiveActions ?? [],
        }

        return okToolResult(`Resolved start-work state for ${project_root}.`, metadata)
      }

      if ("artifactResolutionKind" in resolution) {
        const metadata = {
          ok: true,
          artifactResolutionKind: resolution.artifactResolutionKind,
          checklistPath: null,
          planPath: null,
          missionPath: null,
          continuationKind: resolution.continuation.kind,
          activeTaskId: resolution.continuation.activeTaskId,
          reason: resolution.continuation.reason,
          note: resolution.continuation.note ?? null,
          archiveActions: [],
        }

        return okToolResult(`Resolved start-work state for ${project_root}.`, metadata)
      }

      const metadata = {
        ok: true,
        artifactResolutionKind: "resolved",
        checklistPath: null,
        planPath: null,
        missionPath: null,
        continuationKind: resolution.kind,
        activeTaskId: resolution.activeTaskId,
        reason: resolution.reason,
        note: resolution.note ?? null,
        archiveActions: [],
      }

      return okToolResult(`Resolved start-work state for ${project_root}.`, metadata)
    }
  },

  ramblings_start_work_record_blocked: {
    name: "ramblings_start_work_record_blocked",
    options: { codemode: false },
    description: "Mark a checklist task blocked with required blocker metadata.",
    input: z.object({
      ...projectRootChecklistArgs,
      task_id: z.string().describe("Task identifier to mark blocked"),
      blocked_by: z.string().describe("Concrete blocker"),
      unblock_when: z.string().describe("Observable condition that clears the blocker"),
      next_action: z.string().describe("Immediate next action to resolve or route around the blocker"),
      note: z.string().describe("Update note written to checklist state")
    }),
    async execute({ project_root, checklist_path, task_id, blocked_by, unblock_when, next_action, note }: { project_root: string; checklist_path: string; task_id: string; blocked_by: string; unblock_when: string; next_action: string; note: string }) {
      const readResult = await readChecklistStateDetailed(project_root, checklist_path)
      if (readResult.kind !== "ok") {
        return checklistReadErrorToolResult(readResult, {
          checklistPath: checklist_path,
          taskId: task_id,
        })
      }
      const checklist = readResult.checklist
      const updated = recordBlockedTask(checklist, task_id, blocked_by, unblock_when, next_action, note)
      await writeChecklistState(project_root, checklist_path, updated)
      const metadata: StartWorkRecordBlockedToolMetadata = {
        ok: true,
        taskId: task_id,
        checklistPath: checklist_path,
        executionState: updated.execution_state,
        blockedBy: blocked_by,
        unblockWhen: unblock_when,
        nextAction: next_action,
      }

      return okToolResult(`Marked ${task_id} blocked in ${checklist_path}.`, metadata)
    }
  },
} as const

function checklistReadErrorToolResult(
  readResult: Exclude<Awaited<ReturnType<typeof readChecklistStateDetailed>>, { kind: "ok" }>,
  metadata?: Omit<StartWorkToolErrorMetadata, "ok" | "code">,
) {
  switch (readResult.kind) {
    case "not-found":
      return errorToolResult("CHECKLIST_NOT_FOUND", readResult.message, metadata)
    case "validation-failed":
      return errorToolResult("CHECKLIST_VALIDATION_FAILED", readResult.message, metadata)
    case "parse-failed":
      return errorToolResult("CHECKLIST_PARSE_FAILED", readResult.message, metadata)
  }
}
