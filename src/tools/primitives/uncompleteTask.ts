import { runOmniJs } from '../../utils/scriptExecution.js';
import { OMNIJS_LOOKUP_HELPERS, OMNIJS_REOPEN_HELPER } from '../../utils/omniJsHelpers.js';
import { OMNIJS_UNDO_SNAPSHOT } from '../../utils/undoSnapshot.js';
import { saveUndo, type UndoSummary } from '../../utils/undoLog.js';

export interface ReopenBlocker {
  kind: 'parent task' | 'project' | 'folder';
  id: string | null;
  name: string;
  state: 'dropped' | 'completed';
}

export interface UncompleteTaskResult {
  success: boolean;
  id?: string;
  name?: string;
  alreadyIncomplete?: boolean;
  /** Status before the call ('Completed', 'Dropped', 'Available', ...). */
  previousStatus?: string;
  /** Status read back after the call. */
  status?: string;
  verified?: boolean;
  /** The dropped (or completed) container that keeps the task closed. */
  blockedBy?: ReopenBlocker;
  /** The open repeating series this closed occurrence belongs to (reopen refused). */
  series?: { id: string; name: string; dueDate: string | null };
  /**
   * Set when the task was a closed occurrence of a repeating task: the close
   * was undone by moving the open series back and deleting the occurrence.
   */
  foldedBack?: {
    undid: 'completion' | 'drop';
    deletedOccurrenceId: string;
    seriesId: string;
    seriesName: string;
    dueDate: string | null;
    recompletedSubtasks: number;
  };
  /** For an open repeating task: its newest closed occurrence, if any. */
  latestClosedOccurrence?: { id: string; closedAt: string } | null;
  warnings?: string[];
  undo?: UndoSummary;
  error?: string;
}

/**
 * Reopen a completed or dropped task (see OMNIJS_REOPEN_HELPER). Idempotent: a
 * task that is already open is a success with `alreadyIncomplete: true`, not an
 * error — mirrors completeTask so a retry after a timeout does not read as a
 * failure. The status is read back; a reopen that did not take is a failure.
 * A closed occurrence of a repeating task is folded back into its series; the
 * deleted occurrence and the series' old dates go to the undo log.
 */
export const UNCOMPLETE_TASK_SCRIPT = `
  ${OMNIJS_LOOKUP_HELPERS}
  ${OMNIJS_UNDO_SNAPSHOT}
  ${OMNIJS_REOPEN_HELPER}

  // OmniJS enum members have no .name — they stringify as
  // "[object Task.Status: Available]", so pull the member name out of that.
  function __statusName(status) {
    const str = String(status);
    const start = str.indexOf(': ');
    const end = str.lastIndexOf(']');
    return (start >= 0 && end > start) ? str.slice(start + 2, end) : str;
  }

  const task = __findById(flattenedTasks, args.task_id, 'Task');
  if (!task) return JSON.stringify({ success: false, error: 'Task not found with ID: ' + args.task_id });

  const taskId = task.id.primaryKey;
  const taskName = task.name;
  const reopen = __reopenTask(task);
  if (reopen.foldedBack) {
    return JSON.stringify({
      success: reopen.verified === true,
      id: taskId,
      name: taskName,
      alreadyIncomplete: false,
      previousStatus: reopen.previousStatus,
      status: 'Deleted',
      verified: reopen.verified === true,
      foldedBack: reopen.foldedBack,
      warnings: reopen.warnings,
      undo: __undoResult(reopen.undoItems),
      error: reopen.verified === true ? undefined
        : 'The occurrence was folded back, but the read-back did not match: check "' + reopen.foldedBack.seriesName + '" (id ' + reopen.foldedBack.seriesId + ').'
    });
  }
  if (reopen.error) {
    return JSON.stringify({
      success: false,
      verified: false,
      id: task.id.primaryKey,
      name: task.name,
      previousStatus: reopen.previousStatus,
      status: __statusName(task.taskStatus),
      blockedBy: reopen.blockedBy,
      series: reopen.series,
      error: reopen.error
    });
  }
  if (reopen.alreadyOpen) {
    return JSON.stringify({
      success: true,
      id: task.id.primaryKey,
      name: task.name,
      alreadyIncomplete: true,
      previousStatus: reopen.previousStatus,
      status: __statusName(task.taskStatus),
      latestClosedOccurrence: __latestClosedOccurrence(task),
      verified: true
    });
  }
  return JSON.stringify({
    success: true,
    id: task.id.primaryKey,
    name: task.name,
    alreadyIncomplete: false,
    previousStatus: reopen.previousStatus,
    status: __statusName(task.taskStatus),
    verified: true
  });
`;

export async function uncompleteTask(taskId: string): Promise<UncompleteTaskResult> {
  const result = await runOmniJs(UNCOMPLETE_TASK_SCRIPT, { task_id: taskId });
  if (result && typeof result === 'object' && result.foldedBack) {
    result.undo = saveUndo('uncomplete_task', { task_id: taskId }, result);
  }
  return result;
}
