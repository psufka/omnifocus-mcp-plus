import assert from 'node:assert/strict';
import test from 'node:test';

import { makeWorld, run, type World } from '../../utils/fakeOmniFocus.test.js';
import { UNCOMPLETE_TASK_SCRIPT } from './uncompleteTask.js';
import { EDIT_ITEM_SCRIPT } from './editItem.js';
import { planRestore, RESTORE_ITEM_SCRIPT } from './restoreItem.js';

// ---------------------------------------------------------------------------
// Reopening tasks: uncomplete_task and edit_item (newStatus "incomplete") share
// OMNIJS_REOPEN_HELPER. These run the REAL scripts against the in-memory model,
// which, like OmniFocus 4.9, reopens a dropped task only through `active`.
// ---------------------------------------------------------------------------

const status = (task: any) => task.taskStatus.value;

function setup() {
  const world = makeWorld();
  const folder = world.folder('Work', world.library);
  const project = world.project('Credentialing', folder.ending);
  const task = world.task('Send CV', project.ending);
  return { world, folder, project, task };
}

const uncomplete = (world: World, task: any) => run(world, UNCOMPLETE_TASK_SCRIPT, { task_id: task.id.primaryKey });
const editStatus = (world: World, task: any, extra: Record<string, unknown> = {}) =>
  run(world, EDIT_ITEM_SCRIPT, { id: task.id.primaryKey, itemType: 'task', newStatus: 'incomplete', ...extra });

// --- uncomplete_task ----------------------------------------------------------

test('uncomplete_task reopens a completed task', () => {
  const { world, task } = setup();
  task.markComplete();

  const out = uncomplete(world, task);

  assert.equal(out.success, true, JSON.stringify(out));
  assert.equal(out.alreadyIncomplete, false);
  assert.equal(out.previousStatus, 'Completed');
  assert.equal(out.verified, true);
  assert.equal(status(task), 'Available');
});

test('uncomplete_task reopens a task dropped with all its occurrences', () => {
  const { world, task } = setup();
  task.repetitionRule = new world.globals.Task.RepetitionRule('FREQ=WEEKLY', world.RepetitionMethod.Fixed);
  task.drop(true);

  const out = uncomplete(world, task);

  assert.equal(out.success, true, JSON.stringify(out));
  assert.equal(out.alreadyIncomplete, false, 'a dropped task must not read as "already incomplete"');
  assert.equal(out.previousStatus, 'Dropped');
  assert.equal(out.status, 'Available');
  assert.equal(status(task), 'Available');
  assert.equal(task.repetitionRule.ruleString, 'FREQ=WEEKLY', 'reopening keeps the repeat');
});

test('uncomplete_task on an open task is a no-change success', () => {
  const { world, task } = setup();
  const out = uncomplete(world, task);
  assert.equal(out.success, true);
  assert.equal(out.alreadyIncomplete, true);
  assert.equal(out.status, 'Available');
});

test('a task in a dropped project is refused, nothing changes, and the project is named as the blocker', () => {
  const { world, project, task } = setup();
  project.status = world.globals.Project.Status.Dropped;
  task.drop(false);

  const out = uncomplete(world, task);

  assert.equal(out.success, false);
  assert.deepEqual(out.blockedBy, { kind: 'project', id: project.id.primaryKey, name: 'Credentialing', state: 'dropped' });
  assert.equal(out.error,
    `Not reopened: "Send CV" is inside the dropped project "Credentialing" (id ${project.id.primaryKey}). ` +
    'That project is the blocker, not this task: set that project active first ' +
    '(edit_item with itemType "project" and newProjectStatus "active"), then reopen the task. Nothing was changed.');
  assert.equal(status(task), 'Dropped', 'the task must be left exactly as it was');
});

test('a dropped folder above an active project is named, with the folder fix', () => {
  const world = makeWorld();
  const outer = world.folder('Archive', world.library);
  const inner = world.folder('Work', outer.ending);
  const project = world.project('Credentialing', inner.ending);
  const task = world.task('Send CV', project.ending);
  task.markComplete();
  outer.status = world.globals.Folder.Status.Dropped;

  const out = uncomplete(world, task);

  assert.equal(out.success, false);
  assert.deepEqual(out.blockedBy, { kind: 'folder', id: outer.id.primaryKey, name: 'Archive', state: 'dropped' });
  assert.match(out.error, /inside the dropped folder "Archive" \(id f\d+\)\. That folder is the blocker, not this task: set that folder active first \(update_folder with status "active"\)/);
});

test('the nearest dropped container is named: a dropped parent task before a dropped project', () => {
  const { world, project } = setup();
  const parent = world.task('Gather documents', project.ending);
  const child = world.task('Find diploma', parent.ending);
  parent.drop(false);
  project.status = world.globals.Project.Status.Dropped;

  const out = uncomplete(world, child);

  assert.equal(out.success, false);
  assert.deepEqual(out.blockedBy, { kind: 'parent task', id: parent.id.primaryKey, name: 'Gather documents', state: 'dropped' });
  assert.match(out.error, /reopen that parent task first \(uncomplete_task\)/);
});

test('a task completed itself inside a completed project is refused before its completion is cleared', () => {
  const { world, project, task } = setup();
  const doneAt = new Date('2026-12-01T15:00:00Z');
  task.markComplete(doneAt);
  project.markComplete();

  const out = uncomplete(world, task);

  assert.equal(out.success, false);
  assert.deepEqual(out.blockedBy, { kind: 'project', id: project.id.primaryKey, name: 'Credentialing', state: 'completed' });
  assert.match(out.error, /^Not reopened: "Send CV" is inside the completed project "Credentialing" \(id p\d+\)\. That project is the blocker.*Nothing was changed\.$/);
  assert.equal(task.completionDate, doneAt, 'its own completion must not be touched');
  assert.equal(status(task), 'Completed');
});

test('a task closed only by its completed parent task names that parent', () => {
  const { world, project } = setup();
  const parent = world.task('Gather documents', project.ending);
  const child = world.task('Find diploma', parent.ending);
  parent.markComplete();
  child.taskStatus = world.globals.Task.Status.Completed; // reads Completed through the parent; no completion of its own

  const out = uncomplete(world, child);

  assert.equal(out.success, false);
  assert.deepEqual(out.blockedBy, { kind: 'parent task', id: parent.id.primaryKey, name: 'Gather documents', state: 'completed' });
  assert.match(out.error, /inside the completed parent task "Gather documents".*reopen that parent task first \(uncomplete_task\).*Nothing was changed\./);
  assert.equal(status(parent), 'Completed');
});

test('a reopen that silently does not take is a failure, and the drop is put back with its date', () => {
  const { world, task } = setup();
  const droppedAt = new Date('2026-12-02T09:00:00Z');
  task.drop(true, droppedAt);
  Object.defineProperty(task, 'active', { get: () => false, set: () => { /* no-op */ } });
  let dropArgs: unknown[] = [];
  const realDrop = task.drop.bind(task);
  task.drop = (all: boolean, d?: Date) => { dropArgs = [all, d]; realDrop(all, d); };

  const out = uncomplete(world, task);

  assert.equal(out.success, false);
  assert.equal(out.verified, false);
  assert.equal(out.error, 'Reopen did not take: "Send CV" still reads as Dropped after active. Nothing was changed.');
  assert.equal(dropArgs[0], true, 'dropped again without spawning an occurrence');
  assert.equal((dropArgs[1] as Date).getTime(), droppedAt.getTime());
});

test('a reopen that clears the completion but does not take puts the completion back', () => {
  const { world, task } = setup();
  const doneAt = new Date('2026-12-01T15:00:00Z');
  task.markComplete(doneAt);
  task.markIncomplete = function (this: any) { this.completionDate = null; }; // status stays Completed

  const out = uncomplete(world, task);

  assert.equal(out.success, false);
  assert.equal(out.error, 'Reopen did not take: "Send CV" still reads as Completed after markIncomplete. Nothing was changed.');
  assert.equal(task.completionDate.getTime(), doneAt.getTime());
});

test('a repeating task is never completed again to undo a reopen that did not take, and the message says what changed', () => {
  const { world, task } = setup();
  task.repetitionRule = new world.globals.Task.RepetitionRule('FREQ=WEEKLY', world.RepetitionMethod.Fixed);
  task.markComplete();
  task.markIncomplete = function (this: any) { this.completionDate = null; };
  let completions = 0;
  task.markComplete = () => { completions++; };

  const out = uncomplete(world, task);

  assert.equal(out.success, false);
  assert.equal(completions, 0, 'markComplete() on a repeating task would spawn an occurrence');
  assert.match(out.error, /Its own completion was cleared and could not be put back safely, so it still reads as Completed\.$/);
  assert.doesNotMatch(out.error, /Nothing was changed/);
});

// --- closed occurrences of a repeating task: fold back into the series ---------

const SERIES_DUE = '2026-12-13T13:00:00.000Z';
const OCCURRENCE_DUE = '2026-12-06T13:00:00.000Z';
const EARLY_DONE = new Date('2026-12-05T10:00:00Z');
const CLOSED_AT = new Date('2026-12-05T16:20:37Z');

/**
 * What OmniFocus leaves after closing an occurrence (probed live on 4.9): the
 * closed copy "<series>.0" keeps the old dates and the old COUNT; the series
 * moved on a week, counted COUNT down and reopened its subtasks.
 */
function occurrence(close: 'complete' | 'drop') {
  const { world, project } = setup();
  const rule = (s: string) => new world.globals.Task.RepetitionRule(s, world.RepetitionMethod.Fixed);
  const series = world.task('Review backlog', project.ending);
  series.repetitionRule = rule('FREQ=WEEKLY;COUNT=4;BYDAY=SU');
  series.dueDate = new Date(SERIES_DUE);
  series.plannedDate = new Date('2026-12-13T12:00:00Z');
  const seriesPull = world.task('Pull list', series.ending);
  const seriesSort = world.task('Sort list', series.ending);

  const copy = world.task('Review backlog', project.ending);
  copy.id = { primaryKey: series.id.primaryKey + '.0' };
  copy.repetitionRule = rule('FREQ=WEEKLY;BYDAY=SU;COUNT=5');
  copy.dueDate = new Date(OCCURRENCE_DUE);
  copy.plannedDate = new Date('2026-12-06T12:00:00Z');
  const copyPull = world.task('Pull list', copy.ending);
  copyPull.markComplete(EARLY_DONE);
  const copySort = world.task('Sort list', copy.ending);
  if (close === 'complete') {
    copy.markComplete(CLOSED_AT);
    copySort.taskStatus = world.globals.Task.Status.Completed; // through the parent
  } else {
    copy.drop(false, CLOSED_AT);
  }
  copy.added = new Date(CLOSED_AT.getTime() + 700);
  series.modified = new Date(CLOSED_AT.getTime() + 700);
  return { world, project, series, copy, seriesPull, seriesSort };
}

const byId = (world: World, id: string) => world.globals.Task.byIdentifier(id);

for (const close of ['complete', 'drop'] as const) {
  test(`undoing the ${close === 'complete' ? 'completion' : 'drop'} of an occurrence moves the series back and deletes the occurrence`, () => {
    const { world, series, copy, seriesPull, seriesSort } = occurrence(close);
    const copyId = copy.id.primaryKey;

    const out = uncomplete(world, copy);

    assert.equal(out.success, true, JSON.stringify(out));
    assert.equal(out.verified, true);
    assert.deepEqual(out.foldedBack, {
      undid: close === 'complete' ? 'completion' : 'drop',
      deletedOccurrenceId: copyId,
      seriesId: series.id.primaryKey,
      seriesName: 'Review backlog',
      dueDate: OCCURRENCE_DUE,
      recompletedSubtasks: 1
    });
    assert.equal(series.dueDate.toISOString(), OCCURRENCE_DUE);
    assert.equal(series.plannedDate.toISOString(), '2026-12-06T12:00:00.000Z');
    assert.equal(series.repetitionRule.ruleString, 'FREQ=WEEKLY;BYDAY=SU;COUNT=5', 'the COUNT that was used up comes back');
    assert.equal(status(series), 'Available');
    assert.equal(seriesPull.completionDate.getTime(), EARLY_DONE.getTime(), 'a subtask done before is done again');
    assert.equal(status(seriesSort), 'Available');
    assert.equal(byId(world, copyId), null, 'the occurrence is deleted');
    assert.equal(world.tasks.filter((t: any) => t.name === 'Review backlog').length, 1, 'one copy left, the open one');

    const [occurrenceCopy, seriesCopy] = out.undo.items;
    assert.equal(occurrenceCopy.undoAction, 'recreate');
    assert.equal(occurrenceCopy.id, copyId);
    assert.equal(occurrenceCopy.children.length, 2);
    assert.equal(seriesCopy.undoAction, 'fields');
    assert.deepEqual(seriesCopy.undoFields, ['dates', 'repetitionRule', 'reopenSubtasks']);
    assert.equal(seriesCopy.dueDate, SERIES_DUE);
    assert.equal(seriesCopy.repetitionRule.ruleString, 'FREQ=WEEKLY;COUNT=4;BYDAY=SU');
    assert.deepEqual(seriesCopy.recompletedSubtaskIds, [seriesPull.id.primaryKey]);
  });
}

test('an occurrence with a later closed occurrence is not folded back, and nothing changes', () => {
  const { world, project, series, copy } = occurrence('complete');
  const later = world.task('Review backlog', project.ending);
  later.id = { primaryKey: series.id.primaryKey + '.1' };
  later.repetitionRule = new world.globals.Task.RepetitionRule('FREQ=WEEKLY;BYDAY=SU;COUNT=4', world.RepetitionMethod.Fixed);
  later.markComplete();
  later.added = new Date(CLOSED_AT.getTime() + 86_400_000);

  const out = uncomplete(world, copy);

  assert.equal(out.success, false);
  assert.deepEqual(out.series, { id: series.id.primaryKey, name: 'Review backlog', dueDate: SERIES_DUE });
  assert.match(out.error, new RegExp(`a later occurrence \\(id ${series.id.primaryKey}\\.1\\) was closed after it.*Nothing was changed\\.$`));
  assert.equal(series.dueDate.toISOString(), SERIES_DUE);
  assert.equal(status(copy), 'Completed');
  assert.ok(byId(world, copy.id.primaryKey));
});

test('an occurrence whose series was changed afterwards is not folded back, and nothing changes', () => {
  const { world, series, copy } = occurrence('drop');
  series.modified = new Date(CLOSED_AT.getTime() + 60_000);

  const out = uncomplete(world, copy);

  assert.equal(out.success, false);
  assert.match(out.error, /the open task was changed after this occurrence was closed \(at 2026-12-05T16:21:37\.000Z\).*Move the due date of the open task by hand.*Nothing was changed\.$/);
  assert.equal(series.dueDate.toISOString(), SERIES_DUE);
  assert.equal(status(copy), 'Dropped');
});

test('subtasks stay open when completing them all would complete the repeating task again', () => {
  const { world, series, copy, seriesPull, seriesSort } = occurrence('complete');
  series.completedByChildren = true;
  copy.children[1].markComplete(EARLY_DONE); // both subtasks were done early

  const out = uncomplete(world, copy);

  assert.equal(out.success, true, JSON.stringify(out));
  assert.equal(out.foldedBack.recompletedSubtasks, 0);
  assert.match(out.warnings.join(' '), /Its subtasks were left open: completing them would complete "Review backlog" again/);
  assert.equal(status(seriesPull), 'Available');
  assert.equal(status(seriesSort), 'Available');
  assert.equal(status(series), 'Available');
});

test('a fold-back that fails partway puts the series back as it was', () => {
  const { world, series, copy, seriesPull } = occurrence('complete');
  seriesPull.markComplete = () => { throw new Error('locked'); };

  const out = uncomplete(world, copy);

  assert.equal(out.success, false);
  assert.match(out.error, /folding "Review backlog" back into its series failed \(locked\)\. Nothing was changed\./);
  assert.equal(series.dueDate.toISOString(), SERIES_DUE);
  assert.equal(series.plannedDate.toISOString(), '2026-12-13T12:00:00.000Z');
  assert.equal(series.repetitionRule.ruleString, 'FREQ=WEEKLY;COUNT=4;BYDAY=SU');
  assert.ok(byId(world, copy.id.primaryKey), 'the occurrence is still there');
});

test('uncomplete_task on an open repeating task points to its latest closed occurrence', () => {
  const { world, series, copy } = occurrence('complete');
  const out = uncomplete(world, series);
  assert.equal(out.success, true);
  assert.equal(out.alreadyIncomplete, true);
  assert.deepEqual(out.latestClosedOccurrence, { id: copy.id.primaryKey, closedAt: CLOSED_AT.toISOString() });
});

test('edit_item folds an occurrence back the same way, previews it, and refuses to mix it with other edits', () => {
  const preview = occurrence('complete');
  const dry = editStatus(preview.world, preview.copy, { dryRun: true });
  assert.equal(dry.success, true);
  assert.equal(dry.status, 'wouldFoldBack');
  assert.equal(preview.series.dueDate.toISOString(), SERIES_DUE, 'a dry run changes nothing');

  const mixed = occurrence('complete');
  const refused = editStatus(mixed.world, mixed.copy, { newFlagged: true });
  assert.equal(refused.success, false);
  assert.match(refused.error, /cannot be combined with other edits \(newFlagged\)\. Send newStatus "incomplete" on its own.*Nothing was changed\.$/);
  assert.equal(mixed.copy.flagged, false);
  assert.equal(mixed.series.dueDate.toISOString(), SERIES_DUE);

  const real = occurrence('drop');
  const out = editStatus(real.world, real.copy);
  assert.equal(out.success, true, JSON.stringify(out));
  assert.equal(out.foldedBack.deletedOccurrenceId, real.copy.id.primaryKey);
  assert.equal(real.series.dueDate.toISOString(), OCCURRENCE_DUE);
  assert.equal(out.undo.items.length, 2);
});

test('restoring a fold-back brings the occurrence back and moves the series on again', () => {
  const { world, series, seriesPull, copy } = occurrence('complete');
  const out = uncomplete(world, copy);
  const entry = { type: 'undo' as const, id: 'u1', savedAt: '', tool: 'uncomplete_task', arguments: { task_id: copy.id.primaryKey }, items: out.undo.items };

  const plan = planRestore(entry);
  assert.deepEqual(plan.items.map(i => [i.mode, i.fields ?? null]), [['recreate', null], ['fields', ['dates', 'repetitionRule', 'reopenSubtasks']]]);
  const restored = run(world, RESTORE_ITEM_SCRIPT, { items: plan.items });

  assert.equal(restored.success, true, JSON.stringify(restored));
  assert.equal(series.dueDate.toISOString(), SERIES_DUE);
  assert.equal(series.repetitionRule.ruleString, 'FREQ=WEEKLY;COUNT=4;BYDAY=SU');
  assert.equal(seriesPull.completionDate, null, 'the re-completed subtask is open again');
  const rebuilt = world.tasks.filter((t: any) => t.name === 'Review backlog' && t !== series);
  assert.equal(rebuilt.length, 1);
  assert.equal(status(rebuilt[0]), 'Completed');
  assert.equal(rebuilt[0].dueDate.toISOString(), OCCURRENCE_DUE);
});

test('an occurrence reopens normally once its series is closed or no longer repeats', () => {
  const closedSeries = occurrence('drop');
  closedSeries.series.drop(true);
  assert.equal(uncomplete(closedSeries.world, closedSeries.copy).success, true);
  assert.equal(status(closedSeries.copy), 'Available');

  const oneOff = occurrence('complete');
  oneOff.series.repetitionRule = null;
  assert.equal(uncomplete(oneOff.world, oneOff.copy).success, true);
  assert.equal(status(oneOff.copy), 'Available');
});

test('reopening the series itself after a drop of all occurrences is not blocked by the series check', () => {
  const { world, series } = occurrence('drop');
  series.drop(true);
  const out = uncomplete(world, series);
  assert.equal(out.success, true, JSON.stringify(out));
  assert.equal(status(series), 'Available');
});

// --- edit_item newStatus "incomplete" ------------------------------------------

test('edit_item reopens a task dropped with all its occurrences, verified by read-back', () => {
  const { world, task } = setup();
  task.drop(true);

  const out = editStatus(world, task);

  assert.equal(out.success, true, JSON.stringify(out));
  assert.equal(out.verified, true);
  assert.equal(status(task), 'Available');
});

test('edit_item in a dropped project refuses before changing any field', () => {
  const { world, project, task } = setup();
  project.status = world.globals.Project.Status.Dropped;
  task.drop(false);

  const out = editStatus(world, task, { newName: 'Renamed', newFlagged: true });

  assert.equal(out.success, false);
  assert.equal(out.blockedBy.kind, 'project');
  assert.match(out.error, /^Not reopened: "Send CV" is inside the dropped project "Credentialing"/);
  assert.equal(task.name, 'Send CV', 'no other field may change when the reopen is refused');
  assert.equal(task.flagged, false);
  assert.equal(status(task), 'Dropped');
});

test('edit_item can move a task out of a dropped project and reopen it in one call', () => {
  const { world, project, task } = setup();
  const live = world.project('Active work', world.library);
  project.status = world.globals.Project.Status.Dropped;
  task.drop(false);

  const out = editStatus(world, task, { newProjectId: live.id.primaryKey });

  assert.equal(out.success, true, JSON.stringify(out));
  assert.equal(task.containingProject, live);
  assert.equal(status(task), 'Available');
});

test('edit_item checks the move destination before moving: a dropped project is named and nothing changes', () => {
  const { world, project, task } = setup();
  const old = world.project('Old work', world.library);
  old.status = world.globals.Project.Status.Dropped;
  task.markComplete();

  const out = editStatus(world, task, { newProjectId: old.id.primaryKey, newName: 'Renamed' });

  assert.equal(out.success, false);
  assert.deepEqual(out.blockedBy, { kind: 'project', id: old.id.primaryKey, name: 'Old work', state: 'dropped' });
  assert.match(out.error, /^Not reopened: "Send CV" would move into the dropped project "Old work" \(id p\d+\)\..*Nothing was changed\.$/);
  assert.equal(task.containingProject, project, 'the move must not happen');
  assert.equal(task.name, 'Send CV');
  assert.equal(status(task), 'Completed');
});

test('edit_item names a completed destination parent task before moving', () => {
  const { world, project, task } = setup();
  const parent = world.task('Filed paperwork', project.ending);
  parent.markComplete();
  task.drop(false);

  const out = editStatus(world, task, { newParentTaskId: parent.id.primaryKey });

  assert.equal(out.success, false);
  assert.deepEqual(out.blockedBy, { kind: 'parent task', id: parent.id.primaryKey, name: 'Filed paperwork', state: 'completed' });
  assert.equal(task.parent, project.task, 'the move must not happen');
  assert.equal(status(task), 'Dropped');
});

test('edit_item can move a task from a dropped project to the inbox and reopen it', () => {
  const { world, project, task } = setup();
  project.status = world.globals.Project.Status.Dropped;
  task.drop(false);

  const out = editStatus(world, task, { moveToInbox: true });

  assert.equal(out.success, true, JSON.stringify(out));
  assert.equal(task.inInbox, true);
  assert.equal(status(task), 'Available');
});
