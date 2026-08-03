import { hasLegacyDelegationBlocker, setActiveTask, updateChecklistTask } from "./checklist"
import { decideStartWorkContinuation, type StartWorkContinuationInput } from "./continuation"
import { getNextRunnableTask, resolveStartWorkArtifacts } from "./artifacts"
import {
  type StartWorkArtifactResolutionKind,
  type StartWorkChecklistState,
  type StartWorkContinuation,
  type StartWorkTaskSelection,
} from "./types"

export interface StartWorkLoopState {
  checklistPath: string
  checklist: StartWorkChecklistState
  missionPath: string | null
  taskSelection: StartWorkTaskSelection
  continuation: StartWorkContinuation
  archiveActions?: Array<{
    archivePath: string
    archivedFiles: string[]
    removedActiveFiles: string[]
  }>
}

export interface StartWorkLoopContinuationState {
  artifactResolutionKind: Exclude<StartWorkArtifactResolutionKind, "resolved">
  continuation: StartWorkContinuation
}

export type StartWorkLoopResolution =
  | StartWorkLoopState
  | StartWorkLoopContinuationState
  | StartWorkContinuation

export async function resolveStartWorkLoop(
  projectRoot: string,
): Promise<StartWorkLoopResolution> {
  const artifactResolution = await resolveStartWorkArtifacts(projectRoot)

  if (artifactResolution.kind !== "resolved") {
    return {
      artifactResolutionKind: artifactResolution.kind,
      continuation: decideStartWorkContinuation({ artifactResolution }),
    }
  }

  if (!artifactResolution.checklist || !artifactResolution.candidate.checklistPath) {
    return {
      kind: "ask-user",
      reason: "The active plan does not yet have a YAML checklist execution-state artifact. Create or select one before continuing execution.",
      activeTaskId: null,
      note: artifactResolution.candidate.planPath,
    }
  }

  const taskSelection = selectRunnableTask(artifactResolution.checklist)
  const continuation = decideStartWorkContinuation({
    artifactResolution,
    checklist: artifactResolution.checklist,
    taskSelection,
  })

  return {
    checklistPath: artifactResolution.candidate.checklistPath,
    missionPath: artifactResolution.candidate.missionPath ?? null,
    checklist: artifactResolution.checklist,
    taskSelection,
    continuation,
    archiveActions: artifactResolution.archiveActions,
  }
}

function legacyDelegationSelection(taskSelection: StartWorkTaskSelection): StartWorkTaskSelection {
  if (taskSelection.kind !== "task" && taskSelection.kind !== "waiting" && taskSelection.kind !== "blocked") {
    return taskSelection
  }

  const task = taskSelection.task
  if (!task || (task.status !== "in_progress" && task.status !== "blocked") || !hasLegacyDelegationBlocker(task)) {
    return taskSelection
  }

  return {
    kind: "ask-user",
    reason: `Task ${task.id} has legacy delegation-only blocker metadata. Choose: resume, verify-and-complete, or replan.`,
    taskIds: [task.id],
  }
}

function selectRunnableTask(checklist: StartWorkChecklistState): StartWorkTaskSelection {
  const legacyTask = checklist.tasks.find(
    (task) => task.id === checklist.active_task
      && (task.status === "in_progress" || task.status === "blocked")
      && hasLegacyDelegationBlocker(task),
  ) ?? checklist.tasks.find(
    (task) => task.status === "blocked" && hasLegacyDelegationBlocker(task),
  )

  if (legacyTask) {
    return {
      kind: "ask-user",
      reason: `Task ${legacyTask.id} has legacy delegation-only blocker metadata. Choose: resume, verify-and-complete, or replan.`,
      taskIds: [legacyTask.id],
    }
  }

  return legacyDelegationSelection(getNextRunnableTask(checklist))
}

export function recordBlockedTask(
  checklist: StartWorkChecklistState,
  taskId: string,
  blockedBy: string,
  unblockWhen: string,
  nextAction: string,
  note: string,
): StartWorkChecklistState {
  const blockedState = updateChecklistTask(checklist, taskId, {
    status: "blocked",
    blocked_by: blockedBy,
    unblock_when: unblockWhen,
    next_action: nextAction,
    last_update: note,
  })

  return setActiveTask(blockedState, taskId, "blocked")
}

export function rerunContinuation(checklist: StartWorkChecklistState): StartWorkContinuation {
  const taskSelection = selectRunnableTask(checklist)
  const input: StartWorkContinuationInput = { checklist, taskSelection }
  return decideStartWorkContinuation(input)
}
