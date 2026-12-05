import { z } from 'zod';
import { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js';
import { listUndo } from '../../utils/undoLog.js';
import { recordToolData } from '../../utils/toolResult.js';
import { restoreItem } from '../primitives/restoreItem.js';

export const listUndoSchema = z.object({
  limit: z.number().int().min(1).max(200).optional().describe('Entries to return (default 20).'),
  query: z.string().optional().describe('Item name text, or exact item id.')
}).strict();

export async function listUndoHandler(args: z.infer<typeof listUndoSchema>, _extra: RequestHandlerExtra<any, any>) {
  try {
    const result = recordToolData({ success: true, ...listUndo(args) });
    if (!result.path) {
      return { content: [{ type: 'text' as const, text: 'Undo copies are off (OMNIFOCUS_UNDO_LOG=off).' }] };
    }
    if (result.entries.length === 0) {
      return { content: [{ type: 'text' as const, text: `No undo entries${args.query ? ` matching "${args.query}"` : ''} in ${result.path}.` }] };
    }
    const lines = result.entries.map(entry => {
      const items = entry.items.map(item =>
        `${item.kind} "${item.name}"${item.nestedCount ? ` (+${item.nestedCount} inside)` : ''}${item.error ? ` [copy failed: ${item.error}]` : ''}`
      ).join('; ');
      const restored = entry.restores.length > 0 ? ` — restored ${entry.restores.length}×, last ${entry.restores[entry.restores.length - 1].restoredAt}` : '';
      return `${entry.id}  ${entry.savedAt}  ${entry.tool}: ${items}${entry.truncated ? ' (partial copy)' : ''}${restored}`;
    });
    return { content: [{ type: 'text' as const, text: `${result.entries.length} of ${result.total} undo entries, newest first:\n${lines.join('\n')}` }] };
  } catch (err) {
    return { content: [{ type: 'text' as const, text: `Error: ${(err as Error).message}` }], isError: true };
  }
}

export const restoreItemSchema = z.object({
  undo_id: z.string().min(1).describe('Undo entry id (from list_undo or the "Undo copy saved as" line).'),
  ids: z.array(z.string().min(1)).optional().describe('Only these item ids from the entry (default: all).'),
  dryRun: z.boolean().optional().describe('Preview only.'),
  force: z.boolean().optional().describe('Rebuild again after an earlier restore (makes a second copy).')
}).strict();

export async function restoreItemHandler(args: z.infer<typeof restoreItemSchema>, _extra: RequestHandlerExtra<any, any>) {
  try {
    const result = recordToolData(await restoreItem(args));
    const warnings: string[] = result?.warnings || [];
    const warningText = warnings.length > 0 ? `\nWarnings:\n- ${warnings.join('\n- ')}` : '';
    if (!result?.success) {
      return { content: [{ type: 'text' as const, text: `Error: ${result?.error || 'restore failed'}${warningText}` }], isError: true };
    }
    const where = (into: any) => into?.name ? `${into.kind} "${into.name}"` : (into?.kind || 'its old place');
    if (result.dryRun) {
      const lines = [
        ...(result.wouldRestore || []).map((r: any) => `Would rebuild ${r.kind} "${r.name}" (${r.items} item${r.items === 1 ? '' : 's'}) in ${where(r.into)}`),
        ...(result.wouldPutBack || []).map((r: any) => `Would put back ${r.fields.join(', ')} on ${r.kind} "${r.name}"`)
      ];
      return { content: [{ type: 'text' as const, text: `Dry run of ${result.undoId}:\n${lines.join('\n')}${warningText}` }] };
    }
    const lines = [
      ...(result.restored || []).map((r: any) => `Rebuilt ${r.kind} "${r.name}" (${r.items} item${r.items === 1 ? '' : 's'}) in ${where(r.into)} — new id ${r.newId}`),
      ...(result.putBack || []).map((r: any) => `Put back ${r.fields.join(', ') || 'nothing'} on ${r.kind} "${r.name}"`)
    ];
    const newIds = (result.restored || []).length > 0 ? '\nRebuilt items have new ids; old links to them will not work.' : '';
    return { content: [{ type: 'text' as const, text: `Restored ${result.undoId}:\n${lines.join('\n')}${newIds}${warningText}` }] };
  } catch (err) {
    return { content: [{ type: 'text' as const, text: `Error: ${(err as Error).message}` }], isError: true };
  }
}
