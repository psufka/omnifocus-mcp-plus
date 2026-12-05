import { AsyncLocalStorage } from 'node:async_hooks';

interface Invocation { data?: unknown }
const invocations = new AsyncLocalStorage<Invocation>();
/** Capture machine data before human formatting. Definitions may replace this with
 * their final sanitized result (e.g. attachments saved to disk). */
export function recordToolData<T>(data: T): T {
  const invocation = invocations.getStore();
  if (invocation) invocation.data = data;
  return data;
}
/** One line telling the caller (and the user) that a copy was saved, or why not. */
export function undoText(undo: any): string | null {
  if (!undo || typeof undo !== 'object') return null;
  if (undo.saved === true && undo.id) {
    return `Undo copy saved as ${undo.id}${undo.truncated ? ' (partial: very large item)' : ''}; restore_item can bring it back.`;
  }
  if (undo.saved === false && undo.reason && !/OMNIFOCUS_UNDO_LOG=off/.test(undo.reason)) {
    return `Warning: no undo copy was saved. ${undo.reason}`;
  }
  return null;
}
export async function collectToolResult(tool: string, run: () => Promise<any>): Promise<any> {
  const invocation: Invocation = {};
  return invocations.run(invocation, async () => {
    let result;
    try { result = await run(); }
    catch (error) {
      result = { content: [{ type: 'text', text: (error as Error).message }], isError: true };
      invocation.data = { error: (error as Error).message };
    }
    const data: any = result.structuredContent?.data ?? invocation.data ?? null;
    const failed = result.isError === true || data?.success === false || data?.verified === false;
    const undoLine = undoText(data?.undo);
    if (undoLine) result = { ...result, content: [...(result.content || []), { type: 'text', text: undoLine }] };
    return { ...result, ...(failed ? { isError: true } : {}), structuredContent: {
      success: !failed, tool, data,
      ...(result.structuredContent?.meta ? { meta: result.structuredContent.meta } : {})
    } };
  });
}
