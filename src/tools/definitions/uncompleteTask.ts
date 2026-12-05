import { z } from 'zod';
import { uncompleteTask } from '../primitives/uncompleteTask.js';
import { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js';
import { recordToolData } from '../../utils/toolResult.js';

const localTime = (iso: string | null | undefined) => iso ? new Date(iso).toLocaleString() : '(no due date)';

export const schema = z.object({
  task_id: z.string().describe("Completed or dropped task to reopen; an open task is a no-change success. On a closed repeat occurrence: series dates go back, occurrence deleted (undo saved).")
}).strict();

export async function handler(args: z.infer<typeof schema>, extra: RequestHandlerExtra<any, any>) {
  try {
    const result = recordToolData(await uncompleteTask(args.task_id));
    const warnings = result.warnings && result.warnings.length > 0 ? `\nWarnings:\n- ${result.warnings.join('\n- ')}` : '';
    if (result.success) {
      const fold = result.foldedBack;
      const latest = result.latestClosedOccurrence;
      const text = fold
        ? `Undid the ${fold.undid} of "${result.name}": deleted the closed copy ${fold.deletedOccurrenceId}, and "${fold.seriesName}" (${fold.seriesId}) is due ${localTime(fold.dueDate)} again` +
          (fold.recompletedSubtasks > 0 ? `; ${fold.recompletedSubtasks} subtask(s) done before were completed again` : '')
        : result.alreadyIncomplete
          ? `Task "${result.name}" was already incomplete (no change; status: ${result.status})` +
            (latest ? `. Its latest closed occurrence is ${latest.id} (closed ${localTime(latest.closedAt)}); call uncomplete_task on that id to undo it.` : '')
          : result.previousStatus === 'Dropped'
            ? `Reopened dropped task "${result.name}" (status now: ${result.status})`
            : `Marked task "${result.name}" as incomplete`;
      return {
        content: [{ type: "text" as const, text: text + warnings }]
      };
    } else {
      return {
        content: [{ type: "text" as const, text: `Error: ${result.error}${warnings}` }],
        isError: true
      };
    }
  } catch (err: unknown) {
    const error = err as Error;
    return {
      content: [{ type: "text" as const, text: `Error uncompleting task: ${error.message}` }],
      isError: true
    };
  }
}
