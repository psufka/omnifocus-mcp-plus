import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { OMNIJS_LOOKUP_HELPERS } from './omniJsHelpers.js';
import { OMNIJS_UNDO_SNAPSHOT } from './undoSnapshot.js';
import { countNested, listUndo, readUndoLog, recordRestore, saveUndo, undoLogPath } from './undoLog.js';
import { undoText } from './toolResult.js';
import { REMOVE_ITEM_SCRIPT } from '../tools/primitives/removeItem.js';
import { planRestore, RESTORE_ITEM_SCRIPT } from '../tools/primitives/restoreItem.js';

import { makeWorld, run, type World } from './fakeOmniFocus.test.js';

// ---------------------------------------------------------------------------
// Undo log harness. The OmniJS sources only reference OmniJS globals, so
// `new Function` plus the fake object model (fakeOmniFocus.test.ts) runs the REAL scripts:
// copy before delete, then rebuild from the copy. Nothing here touches
// OmniFocus, and every log write goes to a temp file.
// ---------------------------------------------------------------------------


function copyOf(world: World, kind: string, item: any): any {
  const script = `${OMNIJS_LOOKUP_HELPERS}\n${OMNIJS_UNDO_SNAPSHOT}\nreturn JSON.stringify(__undoResult([__undoCopy(args.kind, args.item)]));`;
  return run(world, script, { kind, item });
}

function withLog<T>(body: (path: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'of-undo-'));
  const path = join(dir, 'undo-log.jsonl');
  const before = process.env.OMNIFOCUS_UNDO_LOG;
  process.env.OMNIFOCUS_UNDO_LOG = path;
  try { return body(path); }
  finally {
    if (before === undefined) delete process.env.OMNIFOCUS_UNDO_LOG; else process.env.OMNIFOCUS_UNDO_LOG = before;
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A repeating task with a note, a tag, a due date and a completed subtask, in a project. */
function sampleTask(world: World) {
  const errands = world.tag('Errands', undefined);
  const project = world.project('Home', world.library);
  const task = world.task('Change furnace filter', project.ending);
  task.note = 'Use the 16x25 filter.\nCheck the "MERV" rating; cost was $12.';
  task.dueDate = new Date('2026-12-07T13:00:00Z');
  task.flagged = true;
  task.estimatedMinutes = 15;
  task.addTag(errands);
  task.repetitionRule = new world.globals.Task.RepetitionRule('FREQ=MONTHLY;INTERVAL=3', world.RepetitionMethod.DueDate);
  const sub = world.task('Buy filter', task.ending);
  sub.markComplete(new Date('2026-12-01T15:00:00Z'));
  world.task('Write the date on it', task.ending);
  return { errands, project, task, sub };
}

// --- Copy (undoSnapshot) ----------------------------------------------------

test('a task copy keeps note, tags, repeat rule, place and subtasks', () => {
  const world = makeWorld();
  const { project, task } = sampleTask(world);

  const { items, truncated } = copyOf(world, 'task', task);
  const copy = items[0];

  assert.equal(truncated, false);
  assert.equal(copy.kind, 'task');
  assert.equal(copy.note, task.note);
  assert.deepEqual(copy.tags, [{ id: task.tags[0].id.primaryKey, name: 'Errands' }]);
  assert.deepEqual(copy.repetitionRule, { ruleString: 'FREQ=MONTHLY;INTERVAL=3', method: 'DueDate' });
  assert.equal(copy.dueDate, '2026-12-07T13:00:00.000Z');
  assert.deepEqual(copy.place, { inbox: false, projectId: project.id.primaryKey, projectName: 'Home' });
  assert.deepEqual(copy.children.map((c: any) => [c.name, c.status]), [['Buy filter', 'Completed'], ['Write the date on it', 'Available']]);
  assert.equal(countNested(copy), 3);
});

test('a copy that throws is recorded as an error, never thrown', () => {
  const world = makeWorld();
  const broken = { id: { primaryKey: 'x1' }, get name(): string { throw new Error('boom'); } };
  const { items } = copyOf(world, 'task', broken);
  assert.equal(items[0].id, 'x1');
  assert.match(items[0].error, /copy failed: boom/);
});

test('remove_item returns the copy taken before the delete', () => {
  const world = makeWorld();
  const { task } = sampleTask(world);
  const out = run(world, REMOVE_ITEM_SCRIPT, { itemType: 'task', id: task.id.primaryKey });
  assert.equal(out.success, true, JSON.stringify(out));
  assert.equal(out.undo.items[0].name, 'Change furnace filter');
  assert.equal(out.undo.items[0].children.length, 2);
  assert.equal(world.tasks.length, 0);
});

// --- Log (undoLog) ----------------------------------------------------------

test('saveUndo moves copies into a private log and leaves a summary', () => withLog(path => {
  const raw: any = { success: true, undo: { items: [{ kind: 'task', id: 't1', name: 'A' }], truncated: false },
    results: [{ id: 't2', undo: { items: [{ kind: 'task', id: 't2', name: 'B', children: [{ kind: 'task', id: 't3' }] }] } }] };

  const summary = saveUndo('batch_remove_items', { items: [] }, raw);

  assert.equal(summary?.saved, true);
  assert.equal(summary?.items, 2);
  assert.match(summary!.id!, /^u\d{8}T\d{6}Z-[0-9a-f]{4}$/);
  assert.deepEqual(raw.undo, summary);
  assert.equal('undo' in raw.results[0], false, 'per-item copies must not stay in the tool result');
  assert.equal(statSync(path).mode & 0o777, 0o600);
  const [line] = readFileSync(path, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(line.tool, 'batch_remove_items');
  assert.deepEqual(line.items.map((i: any) => i.name), ['A', 'B']);
  assert.match(undoText(raw.undo)!, /^Undo copy saved as u\d+T\d+Z-[0-9a-f]{4}; restore_item can bring it back\.$/);
}));

test('saveUndo does nothing when no copy came back, and reports when copies are off', () => {
  withLog(path => {
    assert.equal(saveUndo('remove_item', {}, { success: false, error: 'not found' }), undefined);
    assert.throws(() => statSync(path));
  });
  const before = process.env.OMNIFOCUS_UNDO_LOG;
  process.env.OMNIFOCUS_UNDO_LOG = 'off';
  try {
    assert.equal(undoLogPath(), null);
    const summary = saveUndo('remove_item', {}, { undo: { items: [{ kind: 'task', id: 't1' }] } });
    assert.equal(summary?.saved, false);
    assert.equal(undoText(summary), null, 'switching copies off is not a warning');
  } finally {
    if (before === undefined) delete process.env.OMNIFOCUS_UNDO_LOG; else process.env.OMNIFOCUS_UNDO_LOG = before;
  }
  assert.match(undoText({ saved: false, reason: 'Could not write the undo log: EACCES' })!, /^Warning: no undo copy was saved/);
});

test('listUndo shows newest first, filters by name, skips damaged lines and counts restores', () => withLog(path => {
  const first = saveUndo('remove_item', {}, { undo: { items: [{ kind: 'task', id: 't1', name: 'Pay rent', children: [{ id: 'c' }] }] } })!;
  writeFileSync(path, readFileSync(path, 'utf8') + 'not json\n');
  saveUndo('delete_tag', {}, { undo: { items: [{ kind: 'tag', id: 'g1', name: 'Errands' }] } });
  recordRestore({ undoId: first.id!, created: [{ kind: 'task', oldId: 't1', newId: 't9', name: 'Pay rent' }], inPlace: [] });

  const all = listUndo();
  assert.equal(all.total, 2);
  assert.deepEqual(all.entries.map(e => e.tool), ['delete_tag', 'remove_item']);
  assert.equal(all.entries[1].items[0].nestedCount, 1);
  assert.equal(all.entries[1].restores.length, 1);
  assert.deepEqual(listUndo({ query: 'rent' }).entries.map(e => e.id), [first.id]);
  assert.equal(readUndoLog(path).restores.length, 1);
}));

// --- Restore ------------------------------------------------------------------

test('planRestore rebuilds deletes and puts back only the edited fields', () => {
  const entry = (tool: string, args: any, items: any[]) => ({ type: 'undo' as const, id: 'u1', savedAt: '', tool, arguments: args, items });
  const task = { kind: 'task', id: 't1', name: 'A' };

  assert.deepEqual(planRestore(entry('remove_item', {}, [task]), undefined).items, [{ copy: task, mode: 'recreate' }]);
  assert.deepEqual(planRestore(entry('edit_item', { newNote: 'x' }, [task])).items[0].fields, ['note']);
  assert.deepEqual(planRestore(entry('edit_item', { newStatus: 'dropped', dropAllOccurrences: true }, [task])).items[0].fields, ['status', 'repetitionRule']);
  assert.deepEqual(planRestore(entry('set_task_repetition', {}, [task])).items[0].fields, ['repetitionRule']);
  const folded = planRestore(entry('uncomplete_task', { task_id: 't1.0' }, [
    { ...task, id: 't1.0', undoAction: 'recreate' },
    { ...task, undoAction: 'fields', undoFields: ['dates', 'repetitionRule', 'reopenSubtasks'] }
  ]));
  assert.deepEqual(folded.items.map(i => [i.mode, i.fields ?? null]), [['recreate', null], ['fields', ['dates', 'repetitionRule', 'reopenSubtasks']]]);
  assert.deepEqual(planRestore(entry('batch_edit_items', { items: [{ id: 't0', newNote: '' }, { id: 't1', newNote: 'y' }] }, [task])).items[0].fields, ['note']);
  assert.match(planRestore(entry('remove_item', {}, [task]), ['nope']).error!, /no item with id nope/);
  const failed = planRestore(entry('remove_item', {}, [{ kind: 'task', id: 't2', error: 'copy failed: x' }, task]));
  assert.equal(failed.items.length, 1);
  assert.match(failed.warnings[0], /copy failed/);
});

test('a deleted repeating task comes back with its subtasks, tag, note, repeat and status', () => {
  const world = makeWorld();
  const { project, task } = sampleTask(world);
  const removed = run(world, REMOVE_ITEM_SCRIPT, { itemType: 'task', id: task.id.primaryKey });
  const copy = removed.undo.items[0];

  const out = run(world, RESTORE_ITEM_SCRIPT, { items: [{ copy, mode: 'recreate' }] });

  assert.equal(out.success, true, JSON.stringify(out));
  assert.deepEqual(out.warnings, []);
  assert.equal(out.idMap.length, 3);
  const back = world.tasks.find(t => t.name === 'Change furnace filter');
  assert.notEqual(back.id.primaryKey, copy.id, 'a rebuilt item gets a new id');
  assert.equal(back.containingProject, project);
  assert.equal(back.note, task.note);
  assert.equal(back.flagged, true);
  assert.equal(back.estimatedMinutes, 15);
  assert.equal(back.dueDate.toISOString(), '2026-12-07T13:00:00.000Z');
  assert.equal(back.tags[0].name, 'Errands');
  assert.equal(back.repetitionRule.ruleString, 'FREQ=MONTHLY;INTERVAL=3');
  assert.equal(String(back.repetitionRule.method), '[object Task.RepetitionMethod: DueDate]');
  assert.deepEqual(back.children.map((c: any) => [c.name, c.taskStatus.value]), [['Buy filter', 'Completed'], ['Write the date on it', 'Available']]);
  assert.equal(back.children[0].completionDate.toISOString(), '2026-12-01T15:00:00.000Z');
  assert.deepEqual(out.restored[0].into, { kind: 'project', id: project.id.primaryKey, name: 'Home' });
});

test('a task whose project is gone goes to the inbox with a warning; a missing tag is made again', () => {
  const world = makeWorld();
  const { project, task, errands } = sampleTask(world);
  const copy = run(world, REMOVE_ITEM_SCRIPT, { itemType: 'task', id: task.id.primaryKey }).undo.items[0];
  world.globals.deleteObject(project);
  world.globals.deleteObject(errands);

  const out = run(world, RESTORE_ITEM_SCRIPT, { items: [{ copy, mode: 'recreate' }] });

  assert.equal(out.success, true, JSON.stringify(out));
  assert.equal(out.restored[0].into.kind, 'inbox');
  assert.match(out.warnings.join(' '), /Project "Home" of "Change furnace filter" is gone/);
  assert.match(out.warnings.join(' '), /Tag "Errands" no longer existed/);
  assert.equal(world.tagList.filter(t => t.name === 'Errands').length, 1);
});

test('a deleted folder comes back with its projects and their tasks', () => {
  const world = makeWorld();
  const folder = world.folder('Work', world.library);
  const inner = world.folder('Admin', folder.ending);
  const project = world.project('Credentialing', inner.ending);
  project.status = world.globals.Project.Status.OnHold;
  world.task('Send CV', project.ending);
  const copy = copyOf(world, 'folder', folder).items[0];
  world.globals.deleteObject(folder);
  assert.equal(world.projects.length, 0);

  const out = run(world, RESTORE_ITEM_SCRIPT, { items: [{ copy, mode: 'recreate' }] });

  assert.equal(out.success, true, JSON.stringify(out));
  const back = world.projects[0];
  assert.equal(back.parentFolder.name, 'Admin');
  assert.equal(back.parentFolder.parent.name, 'Work');
  assert.equal(String(back.status), '[object Project.Status: OnHold]');
  assert.deepEqual(back.task.children.map((t: any) => t.name), ['Send CV']);
});

test('a deleted tag comes back on the tasks that still exist', () => {
  const world = makeWorld();
  const { task, errands } = sampleTask(world);
  const copy = copyOf(world, 'tag', errands).items[0];
  world.globals.deleteObject(errands);
  assert.equal(task.tags.length, 0);

  const out = run(world, RESTORE_ITEM_SCRIPT, { items: [{ copy, mode: 'recreate' }] });

  assert.equal(out.success, true, JSON.stringify(out));
  assert.deepEqual(task.tags.map((t: any) => t.name), ['Errands']);
});

test('edits are put back in place: old note, old repeat, reopened after drop-all', () => {
  const world = makeWorld();
  const { task } = sampleTask(world);
  const script = `${OMNIJS_LOOKUP_HELPERS}\n${OMNIJS_UNDO_SNAPSHOT}\nreturn JSON.stringify(__undoResult([__undoShallow('task', args.item)]));`;
  const copy = run(world, script, { item: task }).items[0];
  assert.equal(copy.shallow, true);
  assert.equal('children' in copy, false);
  task.note = 'replaced';
  task.repetitionRule = null;
  task.drop(true);

  const out = run(world, RESTORE_ITEM_SCRIPT, { items: [{ copy, mode: 'fields', fields: ['status', 'repetitionRule', 'note'] }] });

  assert.equal(out.success, true, JSON.stringify(out));
  assert.deepEqual(out.putBack[0].fields, ['status', 'repetitionRule', 'note']);
  assert.equal(task.note, copy.note);
  assert.equal(task.repetitionRule.ruleString, 'FREQ=MONTHLY;INTERVAL=3');
  assert.equal(task.taskStatus.value, 'Available');
  assert.equal(world.tasks.filter(t => t.name === 'Change furnace filter').length, 1, 'an edit restore creates nothing');
});

function shallowCopy(world: World, item: any): any {
  const script = `${OMNIJS_LOOKUP_HELPERS}\n${OMNIJS_UNDO_SNAPSHOT}\nreturn JSON.stringify(__undoResult([__undoShallow('task', args.item)]));`;
  return run(world, script, { item }).items[0];
}

test('restore leaves a task that was completed after the drop alone, with a warning', () => {
  const world = makeWorld();
  const { task } = sampleTask(world);
  const copy = shallowCopy(world, task);
  task.drop(true);
  const doneAt = new Date('2026-12-05T09:00:00Z');
  task.markComplete(doneAt);

  const out = run(world, RESTORE_ITEM_SCRIPT, { items: [{ copy, mode: 'fields', fields: ['status'] }] });

  assert.equal(out.success, true, JSON.stringify(out));
  assert.deepEqual(out.putBack[0].fields, []);
  assert.match(out.warnings.join(' '), /"Change furnace filter" was completed after the drop, so its status was left as is\./);
  assert.equal(task.taskStatus.value, 'Completed');
  assert.equal(task.completionDate, doneAt);
});

test('a failed restore drops the repeating task again with its old drop date and never completes it', () => {
  const world = makeWorld();
  const { task } = sampleTask(world);
  const copy = shallowCopy(world, task);
  const droppedAt = new Date('2026-12-04T12:00:00Z');
  task.drop(true, droppedAt);
  let completions = 0;
  task.markComplete = () => { completions++; };
  let incompletes = 0;
  task.markIncomplete = () => { incompletes++; };

  const out = run(world, RESTORE_ITEM_SCRIPT, { items: [
    { copy, mode: 'fields', fields: ['status'] },
    { copy: { kind: 'task', id: 'gone', name: 'Vanished', note: 'old' }, mode: 'fields', fields: ['note'] }
  ] });

  assert.equal(out.success, false);
  assert.match(out.error, /rolled back: "Vanished" \(gone\) no longer exists/);
  assert.equal(task.taskStatus.value, 'Dropped', 'the rollback drops it again');
  assert.equal(task.dropDate.getTime(), droppedAt.getTime(), 'with the drop date it had');
  assert.equal(completions, 0, 'markComplete() would spawn an occurrence of a repeating task');
  assert.equal(incompletes, 0);
});

test('restore names a dropped project as the blocker and puts nothing back', () => {
  const world = makeWorld();
  const { task, project } = sampleTask(world);
  const copy = shallowCopy(world, task);
  task.note = 'replaced';
  task.drop(true);
  project.status = world.globals.Project.Status.Dropped;

  const out = run(world, RESTORE_ITEM_SCRIPT, { items: [{ copy, mode: 'fields', fields: ['status', 'note'] }] });

  assert.equal(out.success, false);
  assert.match(out.error, /"Change furnace filter" is inside the dropped project "Home" \(id p\d+\)\. That project is the blocker.*Nothing was restored; run restore_item again after that\./);
  assert.equal(task.taskStatus.value, 'Dropped');
  assert.equal(task.note, 'replaced');
});

test('a failed restore deletes what it made and reverts what it changed', () => {
  const world = makeWorld();
  const { task } = sampleTask(world);
  const good = copyOf(world, 'task', task).items[0];
  world.globals.deleteObject(task);
  const editCopy = { kind: 'task', id: 'gone', name: 'Vanished', note: 'old' };
  const countBefore = world.tasks.length;

  const out = run(world, RESTORE_ITEM_SCRIPT, { items: [
    { copy: good, mode: 'recreate' },
    { copy: editCopy, mode: 'fields', fields: ['note'] }
  ] });

  assert.equal(out.success, false);
  assert.match(out.error, /rolled back: "Vanished" \(gone\) no longer exists/);
  assert.equal(world.tasks.length, countBefore, 'rebuilt tasks were deleted again');
});

test('a dry run reports where items would go and changes nothing', () => {
  const world = makeWorld();
  const { task } = sampleTask(world);
  const copy = copyOf(world, 'task', task).items[0];
  world.globals.deleteObject(task);
  const countBefore = world.tasks.length;

  const out = run(world, RESTORE_ITEM_SCRIPT, { dryRun: true, items: [{ copy, mode: 'recreate' }] });

  assert.equal(out.success, true);
  assert.deepEqual(out.wouldRestore.map((r: any) => [r.name, r.items, r.into.name]), [['Change furnace filter', 3, 'Home']]);
  assert.equal(world.tasks.length, countBefore);
});
