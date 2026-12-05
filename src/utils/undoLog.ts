import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { stateDirectory } from './processLock.js';

/**
 * Undo log: one JSON line per change that is hard to undo, written before the
 * tool returns. Each `undo` line holds full copies of the affected items (see
 * undoSnapshot.ts); each `restore` line records a restore_item run.
 *
 * Location: OMNIFOCUS_UNDO_LOG, or `undo-log.jsonl` in the server's state
 * folder (OMNIFOCUS_MCP_STATE_DIR, default ~/.omnifocus-mcp). Set
 * OMNIFOCUS_UNDO_LOG=off to stop saving copies. The file holds task names and
 * notes, so it is created readable by the owner only and never leaves the Mac.
 */
const OFF_VALUES = new Set(['off', 'false', '0', 'no', 'none']);

export function undoLogPath(): string | null {
  const raw = process.env.OMNIFOCUS_UNDO_LOG;
  if (raw !== undefined && raw.trim() !== '') {
    return OFF_VALUES.has(raw.trim().toLowerCase()) ? null : raw.trim();
  }
  return join(stateDirectory(), 'undo-log.jsonl');
}

export interface UndoSummary {
  saved: boolean;
  id?: string;
  items?: number;
  truncated?: boolean;
  path?: string;
  reason?: string;
}

function newId(now: Date): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  return `u${stamp}-${randomBytes(2).toString('hex')}`;
}

function append(path: string, record: Record<string, unknown>): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  appendFileSync(path, JSON.stringify(record) + '\n', { mode: 0o600 });
}

/**
 * Move the copies a script returned (`raw.undo`, and `undo` on each entry of
 * `raw.results`) into the undo log, and replace them on `raw` with a short
 * summary. Mutates `raw` in place, because runOmniJs already recorded that
 * object as the tool's structured data. Never throws: the change has already
 * happened, so a failed save is reported, not raised.
 */
export function saveUndo(tool: string, args: unknown, raw: any): UndoSummary | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const items: any[] = [];
  let truncated = false;
  const take = (holder: any) => {
    if (!holder || typeof holder !== 'object' || !('undo' in holder)) return;
    const undo = holder.undo;
    delete holder.undo;
    if (undo && Array.isArray(undo.items)) items.push(...undo.items);
    if (undo?.truncated) truncated = true;
  };
  take(raw);
  if (Array.isArray(raw.results)) raw.results.forEach(take);
  if (items.length === 0) return undefined;

  let summary: UndoSummary;
  const path = undoLogPath();
  if (!path) {
    summary = { saved: false, reason: 'Undo copies are off (OMNIFOCUS_UNDO_LOG=off).' };
  } else {
    const now = new Date();
    const id = newId(now);
    try {
      append(path, { type: 'undo', id, savedAt: now.toISOString(), tool, arguments: args, truncated, items });
      summary = { saved: true, id, items: items.length, path, ...(truncated ? { truncated } : {}) };
    } catch (error: any) {
      summary = { saved: false, reason: `Could not write the undo log: ${error?.message || error}` };
    }
  }
  raw.undo = summary;
  return summary;
}

export interface UndoEntry {
  type: 'undo';
  id: string;
  savedAt: string;
  tool: string;
  arguments: any;
  truncated?: boolean;
  items: any[];
}

export interface RestoreRecord {
  type: 'restore';
  undoId: string;
  restoredAt: string;
  ids?: string[];
  created: Array<{ kind: string; oldId: string; newId: string; name: string }>;
  inPlace: Array<{ kind: string; id: string; name: string; fields: string[] }>;
}

export function readUndoLog(path = undoLogPath()): { entries: UndoEntry[]; restores: RestoreRecord[] } {
  const entries: UndoEntry[] = [];
  const restores: RestoreRecord[] = [];
  if (!path || !existsSync(path)) return { entries, restores };
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const record = JSON.parse(line);
      if (record?.type === 'undo' && typeof record.id === 'string') entries.push(record);
      else if (record?.type === 'restore') restores.push(record);
    } catch { /* a damaged line never hides the others */ }
  }
  return { entries, restores };
}

export function findUndoEntry(id: string): UndoEntry | undefined {
  return readUndoLog().entries.find(entry => entry.id === id);
}

export function recordRestore(record: Omit<RestoreRecord, 'type' | 'restoredAt'>): void {
  const path = undoLogPath();
  if (!path) return;
  try { append(path, { type: 'restore', restoredAt: new Date().toISOString(), ...record }); }
  catch { /* the restore itself already happened and is reported to the caller */ }
}

/** Count items, including everything nested inside them. */
export function countNested(item: any): number {
  if (!item || typeof item !== 'object') return 0;
  const nested = [...(item.children || []), ...(item.projects || []), ...(item.folders || [])];
  return 1 + nested.reduce((sum: number, child: any) => sum + countNested(child), 0);
}

export interface UndoListing {
  id: string;
  savedAt: string;
  tool: string;
  truncated?: boolean;
  items: Array<{ kind: string; id: string | null; name: string | null; nestedCount: number; error?: string }>;
  restores: Array<{ restoredAt: string; created: number; inPlace: number }>;
}

export function listUndo(options: { limit?: number; query?: string } = {}): { path: string | null; total: number; entries: UndoListing[] } {
  const path = undoLogPath();
  const { entries, restores } = readUndoLog(path);
  const query = options.query?.trim().toLowerCase();
  const matching = entries.filter(entry => !query || entry.items.some(item =>
    String(item?.name ?? '').toLowerCase().includes(query) || String(item?.id ?? '').toLowerCase() === query
  ));
  const limit = Math.min(Math.max(options.limit ?? 20, 1), 200);
  return {
    path,
    total: matching.length,
    entries: matching.slice(-limit).reverse().map(entry => ({
      id: entry.id,
      savedAt: entry.savedAt,
      tool: entry.tool,
      ...(entry.truncated ? { truncated: true } : {}),
      items: entry.items.map(item => ({
        kind: item?.kind, id: item?.id ?? null, name: item?.name ?? null,
        nestedCount: Math.max(countNested(item) - 1, 0), ...(item?.error ? { error: item.error } : {})
      })),
      restores: restores.filter(r => r.undoId === entry.id).map(r => ({
        restoredAt: r.restoredAt, created: r.created?.length ?? 0, inPlace: r.inPlace?.length ?? 0
      }))
    }))
  };
}
