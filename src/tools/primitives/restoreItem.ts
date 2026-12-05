import { runOmniJs } from '../../utils/scriptExecution.js';
import { OMNIJS_LOOKUP_HELPERS, OMNIJS_REOPEN_HELPER } from '../../utils/omniJsHelpers.js';
import { OMNIJS_TAG_HELPERS } from '../../utils/omniJsTags.js';
import { findUndoEntry, readUndoLog, recordRestore, undoLogPath, type UndoEntry } from '../../utils/undoLog.js';

export interface RestoreItemParams {
  /** Undo entry id, from list_undo or a tool's "Undo copy saved as ..." line. */
  undo_id: string;
  /** Restore only these items of the entry (their ids at the time of the change). */
  ids?: string[];
  /** Report what would be restored, and where, without changing anything. */
  dryRun?: boolean;
  /** Restore again even though this entry was already restored (makes another copy). */
  force?: boolean;
}

export interface RestorePlanItem {
  copy: any;
  /** recreate: build the item again (new id). fields: put old fields back on the existing item. */
  mode: 'recreate' | 'fields';
  fields?: string[];
}

const DELETE_TOOLS = new Set(['remove_item', 'batch_remove_items', 'delete_folder', 'delete_tag']);

/** Which fields an edit entry changed, so only those are put back. */
function editedFields(args: any): string[] {
  const fields: string[] = [];
  if (!args || typeof args !== 'object') return fields;
  if (args.newStatus === 'dropped' && args.dropAllOccurrences === true) fields.push('status', 'repetitionRule');
  if (args.newNote !== undefined) fields.push('note');
  return fields;
}

/**
 * Decide, for every item in an undo entry, whether it is rebuilt or has its old
 * fields put back. Pure, so it is unit-tested without OmniFocus.
 */
export function planRestore(entry: UndoEntry, ids?: string[]): { items: RestorePlanItem[]; warnings: string[]; error?: string } {
  const warnings: string[] = [];
  let copies = entry.items;
  if (ids && ids.length > 0) {
    const unknown = ids.filter(id => !copies.some(copy => copy?.id === id));
    if (unknown.length > 0) {
      return { items: [], warnings, error: `Entry ${entry.id} holds no item with id ${unknown.join(', ')}. Its items: ${copies.map(c => `${c?.name} (${c?.id})`).join(', ')}.` };
    }
    copies = copies.filter(copy => ids.includes(copy?.id));
  }
  const items: RestorePlanItem[] = [];
  for (const copy of copies) {
    if (!copy || copy.error) {
      warnings.push(`Skipped ${copy?.kind ?? 'item'} ${copy?.id ?? ''}: its copy failed when it was saved (${copy?.error ?? 'empty'}).`);
      continue;
    }
    // A copy can say how it is restored (the fold-back of a repeating task's
    // occurrence saves the deleted occurrence and the series' old fields).
    if (copy.undoAction === 'recreate') {
      items.push({ copy, mode: 'recreate' });
    } else if (copy.undoAction === 'fields') {
      items.push({ copy, mode: 'fields', fields: Array.isArray(copy.undoFields) ? copy.undoFields : [] });
    } else if (DELETE_TOOLS.has(entry.tool)) {
      items.push({ copy, mode: 'recreate' });
    } else if (entry.tool === 'set_task_repetition') {
      items.push({ copy, mode: 'fields', fields: ['repetitionRule'] });
    } else if (entry.tool === 'edit_item') {
      items.push({ copy, mode: 'fields', fields: editedFields(entry.arguments) });
    } else if (entry.tool === 'batch_edit_items') {
      const edits: any[] = Array.isArray(entry.arguments?.items) ? entry.arguments.items : [];
      const match = edits.find(e => e?.id === copy.id) ?? edits.find(e => !e?.id && e?.name === copy.name);
      items.push({ copy, mode: 'fields', fields: editedFields(match) });
    } else {
      return { items: [], warnings, error: `Entry ${entry.id} comes from ${entry.tool}, which restore_item does not know how to undo.` };
    }
  }
  const empty = items.filter(item => item.mode === 'fields' && (!item.fields || item.fields.length === 0));
  if (empty.length > 0) {
    warnings.push(`Nothing to put back on ${empty.map(i => i.copy.name).join(', ')}: the saved edit changed no note, repeat or drop-all.`);
  }
  if (entry.truncated) {
    warnings.push('This copy was cut off at 5,000 items when it was saved, so some nested items cannot be restored.');
  }
  return { items: items.filter(item => !(item.mode === 'fields' && (!item.fields || item.fields.length === 0))), warnings };
}

/**
 * Rebuild items from undo copies (see undoSnapshot.ts) inside one OmniJS
 * evaluation. Order: tags, folders, projects, tasks, so a task finds a tag or
 * project restored in the same run. Every object created is recorded; if
 * anything throws, they are deleted again in reverse and field changes are
 * reverted, so a failed restore leaves the database as it was.
 *
 * Written without template literals, backslashes or '$' so the runOmniJs
 * escaping layer leaves it alone.
 */
export const RESTORE_ITEM_SCRIPT = `
  ${OMNIJS_LOOKUP_HELPERS}
  ${OMNIJS_TAG_HELPERS}
  ${OMNIJS_REOPEN_HELPER}

  var dryRun = args.dryRun === true;
  var warnings = [];
  var created = [];
  var reverts = [];
  var idMap = {};
  var mapping = [];
  var restored = [];
  var inPlace = [];
  var plan = [];

  function __rFind(kind, id) {
    if (!id) { return null; }
    if (idMap[id]) { return idMap[id]; }
    if (kind === 'task') { return __findById(flattenedTasks, id, 'Task'); }
    if (kind === 'project') { return __findById(flattenedProjects, id, 'Project'); }
    if (kind === 'folder') { return __findById(flattenedFolders, id, 'Folder'); }
    if (kind === 'tag') { return __findById(flattenedTags, id, 'Tag'); }
    return null;
  }

  function __rCount(c) {
    var n = 1;
    (c.children || []).forEach(function (x) { n += __rCount(x); });
    (c.projects || []).forEach(function (x) { n += __rCount(x); });
    (c.folders || []).forEach(function (x) { n += __rCount(x); });
    return n;
  }

  function __rAt(obj, kind) {
    return { kind: kind, id: obj.id.primaryKey, name: obj.name };
  }

  // Where a top-level item goes: its old container if it still exists (or was
  // restored in this run), else the inbox, library or top of the tag list.
  function __rWhere(c) {
    if (c.kind === 'task') {
      var place = c.place || {};
      if (place.parentTaskId) {
        var parent = __rFind('task', place.parentTaskId);
        if (parent) { return { location: parent.ending, into: __rAt(parent, 'parentTask') }; }
        warnings.push('Parent task "' + place.parentTaskName + '" of "' + c.name + '" is gone.');
      }
      if (place.projectId) {
        var project = __rFind('project', place.projectId);
        if (project) { return { location: project.ending, into: __rAt(project, 'project') }; }
        warnings.push('Project "' + place.projectName + '" of "' + c.name + '" is gone, so it goes to the inbox.');
      }
      return { location: inbox.ending, into: { kind: 'inbox', id: null, name: null } };
    }
    if (c.kind === 'project') {
      if (c.folderId) {
        var folder = __rFind('folder', c.folderId);
        if (folder) { return { location: folder.ending, into: __rAt(folder, 'folder') }; }
        warnings.push('Folder "' + c.folderName + '" of "' + c.name + '" is gone, so it goes to the top of the library.');
      }
      return { location: library.ending, into: { kind: 'library', id: null, name: null } };
    }
    if (c.kind === 'folder') {
      if (c.parentFolderId) {
        var parentFolder = __rFind('folder', c.parentFolderId);
        if (parentFolder) { return { location: parentFolder.ending, into: __rAt(parentFolder, 'folder') }; }
        warnings.push('Folder "' + c.parentFolderName + '" that held "' + c.name + '" is gone, so it goes to the top of the library.');
      }
      return { location: library.ending, into: { kind: 'library', id: null, name: null } };
    }
    if (c.parentTagId) {
      var parentTag = __rFind('tag', c.parentTagId);
      if (parentTag) { return { location: parentTag.ending, into: __rAt(parentTag, 'tag') }; }
      warnings.push('Tag "' + c.parentTagName + '" that held "' + c.name + '" is gone, so it goes to the top of the tag list.');
    }
    return { location: tags.ending, into: { kind: 'tags', id: null, name: null } };
  }

  function __rMade(obj, kind, c) {
    created.push({ obj: obj, kind: kind, name: c.name });
    idMap[c.id] = obj;
    mapping.push({ kind: kind, oldId: c.id, newId: obj.id.primaryKey, name: c.name });
  }

  // A repeat that will not rebuild is reported, never allowed to sink the restore.
  function __rRule(obj, rule, name) {
    var method = Task.RepetitionMethod[rule.method] || null;
    if (!method) { warnings.push('Repeat of "' + name + '" not restored: unknown method ' + rule.method + '.'); return false; }
    try { obj.repetitionRule = new Task.RepetitionRule(rule.ruleString, method); }
    catch (e) { warnings.push('Repeat of "' + name + '" (' + rule.ruleString + ') not restored: ' + (e.message || e)); return false; }
    return true;
  }

  function __rTags(obj, refs) {
    refs.forEach(function (ref) {
      var tag = __rFind('tag', ref.id);
      if (!tag && ref.name) {
        var matches = __tagPathMatches(ref.name);
        if (matches.length > 0) { tag = matches[0]; }
      }
      if (!tag && ref.name) {
        tag = new Tag(ref.name, tags.ending);
        created.push({ obj: tag, kind: 'tag', name: ref.name });
        idMap[ref.id] = tag;
        warnings.push('Tag "' + ref.name + '" no longer existed and was created again.');
      }
      if (tag) { obj.addTag(tag); }
    });
  }

  function __rFields(obj, c) {
    if (c.note) { obj.note = c.note; }
    if (c.dueDate) { obj.dueDate = new Date(c.dueDate); }
    if (c.deferDate) { obj.deferDate = new Date(c.deferDate); }
    if (c.plannedDate) {
      try { obj.plannedDate = new Date(c.plannedDate); }
      catch (e) { warnings.push('Planned date of "' + c.name + '" not restored: ' + (e.message || e)); }
    }
    if (c.flagged === true) { obj.flagged = true; }
    if (c.estimatedMinutes !== null && c.estimatedMinutes !== undefined) { obj.estimatedMinutes = c.estimatedMinutes; }
    if (c.sequential === true) { obj.sequential = true; }
    __rTags(obj, c.tags || []);
  }

  // The repeat goes on after the status: completing an item that already
  // repeats would spawn a new occurrence, while a closed item can still carry it.
  function __rRepeat(obj, c) {
    if (c.repetitionRule && c.repetitionRule.ruleString) { __rRule(obj, c.repetitionRule, c.name); }
  }

  function __rTask(c, location) {
    var task = new Task(c.name, location);
    __rMade(task, 'task', c);
    __rFields(task, c);
    (c.children || []).forEach(function (child) { __rTask(child, task.ending); });
    // Only an item closed in its own right carries a date; one that only read
    // as closed because its container was closed is left open.
    if (c.completionDate) { task.markComplete(new Date(c.completionDate)); }
    else if (c.dropDate) {
      try { task.drop(false, new Date(c.dropDate)); } catch (e) { task.drop(false); }
    }
    __rRepeat(task, c);
    if (c.completedByChildren === true) { task.completedByChildren = true; }
    return task;
  }

  function __rProject(c, location) {
    var project = new Project(c.name, location);
    __rMade(project, 'project', c);
    __rFields(project, c);
    (c.children || []).forEach(function (child) { __rTask(child, project.ending); });
    if (c.status === 'Done') {
      if (c.completionDate && typeof project.markComplete === 'function') { project.markComplete(new Date(c.completionDate)); }
      else { project.status = Project.Status.Done; }
    } else if (c.status === 'Dropped') { project.status = Project.Status.Dropped; }
    else if (c.status === 'OnHold') { project.status = Project.Status.OnHold; }
    __rRepeat(project, c);
    return project;
  }

  function __rFolder(c, location) {
    var folder = new Folder(c.name, location);
    __rMade(folder, 'folder', c);
    (c.folders || []).forEach(function (sub) { __rFolder(sub, folder.ending); });
    (c.projects || []).forEach(function (p) { __rProject(p, folder.ending); });
    if (c.status === 'Dropped') { folder.status = Folder.Status.Dropped; }
    return folder;
  }

  function __rTag(c, location) {
    var tag = new Tag(c.name, location);
    __rMade(tag, 'tag', c);
    (c.children || []).forEach(function (child) { __rTag(child, tag.ending); });
    var missing = 0;
    (c.taskIds || []).forEach(function (id) {
      var task = __rFind('task', id);
      if (task) { task.addTag(tag); } else { missing++; }
    });
    if (missing > 0) { warnings.push(missing + ' task(s) that carried tag "' + c.name + '" no longer exist.'); }
    if (c.status === 'OnHold') { tag.status = Tag.Status.OnHold; }
    else if (c.status === 'Dropped') { tag.status = Tag.Status.Dropped; }
    return tag;
  }

  // Edits: put the saved fields back on the item that is still there.
  function __rPutBack(entry) {
    var c = entry.copy;
    var item = __rFind(c.kind, c.id);
    if (!item) {
      throw new Error('"' + c.name + '" (' + c.id + ') no longer exists. If it was deleted later, restore that delete instead (list_undo).');
    }
    if (dryRun) { return { kind: c.kind, id: c.id, name: item.name, fields: entry.fields }; }
    var done = [];
    entry.fields.forEach(function (field) {
      if (field === 'note') {
        var oldNote = item.note;
        reverts.push(function () { item.note = oldNote; });
        item.note = c.note || '';
        done.push('note');
      } else if (field === 'status') {
        // The saved edit dropped the item, so only a drop is undone: through
        // active, reverted with drop(true, old drop date). markIncomplete() and
        // markComplete() are never used here: on a repeating task they spawn an
        // occurrence and move the series on, which a rollback cannot undo.
        var closed = c.status === 'Completed' || c.status === 'Dropped' || c.status === 'Done';
        if (!closed && c.kind === 'task') {
          var own = __ownState(item);
          if (own.completion !== null) {
            warnings.push('"' + item.name + '" was completed after the drop, so its status was left as is.');
          } else if (!own.active) {
            var blocker = __closedContainer(item);
            if (blocker) { throw new Error(__blockedReopen(item, blocker, false, 'Nothing was restored; run restore_item again after that.').error); }
            var droppedAt = own.drop;
            item.active = true;
            reverts.push(function () {
              if (droppedAt !== null) { item.drop(true, new Date(droppedAt)); } else { item.drop(true); }
            });
            var nowStatus = __statusLabel(item);
            if (nowStatus === 'Dropped' || nowStatus === 'Completed') {
              throw new Error('"' + item.name + '" still reads as ' + nowStatus + ' after reopening it. Nothing was restored.');
            }
            done.push('status');
          }
        }
      } else if (field === 'dates') {
        var oldDue = item.dueDate, oldDefer = item.deferDate, oldPlanned = null;
        try { oldPlanned = item.plannedDate; } catch (e) { oldPlanned = null; }
        reverts.push(function () {
          item.dueDate = oldDue;
          item.deferDate = oldDefer;
          try { item.plannedDate = oldPlanned; } catch (e) {}
        });
        item.dueDate = c.dueDate ? new Date(c.dueDate) : null;
        item.deferDate = c.deferDate ? new Date(c.deferDate) : null;
        try { item.plannedDate = c.plannedDate ? new Date(c.plannedDate) : null; }
        catch (e) { warnings.push('Planned date not put back on "' + item.name + '": ' + (e.message || e)); }
        done.push('dates');
      } else if (field === 'reopenSubtasks') {
        // Subtasks the fold-back completed again: open them once more.
        var subIds = Array.isArray(c.recompletedSubtaskIds) ? c.recompletedSubtaskIds : [];
        subIds.forEach(function (subId) {
          var sub = null;
          try { sub = Task.byIdentifier(subId); } catch (e) { sub = null; }
          if (!sub) { warnings.push('Subtask ' + subId + ' no longer exists, so it was not reopened.'); return; }
          var subOwn = __ownState(sub);
          if (subOwn.completion === null) { return; }
          sub.markIncomplete();
          if (!__rdRepeats(sub)) { reverts.push(function () { sub.markComplete(new Date(subOwn.completion)); }); }
        });
        if (subIds.length > 0) { done.push('subtasks'); }
      } else if (field === 'repetitionRule') {
        var oldRule = item.repetitionRule;
        reverts.push(function () { item.repetitionRule = oldRule; });
        if (c.repetitionRule && c.repetitionRule.ruleString) { __rRule(item, c.repetitionRule, c.name); }
        else { item.repetitionRule = null; }
        done.push('repetitionRule');
      }
    });
    return { kind: c.kind, id: c.id, name: item.name, fields: done };
  }

  var order = { tag: 0, folder: 1, project: 2, task: 3 };
  var items = args.items.slice().sort(function (a, b) { return order[a.copy.kind] - order[b.copy.kind]; });

  try {
    items.forEach(function (entry) {
      var c = entry.copy;
      if (entry.mode === 'fields') { inPlace.push(__rPutBack(entry)); return; }
      var where = __rWhere(c);
      if (dryRun) {
        plan.push({ kind: c.kind, oldId: c.id, name: c.name, into: where.into, items: __rCount(c) });
        return;
      }
      var obj;
      if (c.kind === 'task') { obj = __rTask(c, where.location); }
      else if (c.kind === 'project') { obj = __rProject(c, where.location); }
      else if (c.kind === 'folder') { obj = __rFolder(c, where.location); }
      else if (c.kind === 'tag') { obj = __rTag(c, where.location); }
      else { throw new Error('Unknown item kind ' + c.kind); }
      restored.push({ kind: c.kind, oldId: c.id, newId: obj.id.primaryKey, name: c.name, into: where.into, items: __rCount(c) });
    });
  } catch (e) {
    var cleanup = [];
    reverts.slice().reverse().forEach(function (undo) {
      try { undo(); } catch (e2) { cleanup.push(String(e2.message || e2)); }
    });
    created.slice().reverse().forEach(function (entry) {
      try { deleteObject(entry.obj); } catch (e3) { /* already gone with its parent */ }
    });
    return JSON.stringify({
      success: false,
      error: (dryRun ? 'Restore would fail: ' : 'Restore failed and was rolled back: ') + (e.message || String(e)),
      rollbackProblems: cleanup.length > 0 ? cleanup : undefined
    });
  }

  if (dryRun) {
    return JSON.stringify({ success: true, dryRun: true, wouldRestore: plan, wouldPutBack: inPlace, warnings: warnings });
  }

  // Read back: every rebuilt top-level item must resolve by its new id.
  var missingAfter = restored.filter(function (r) {
    var kind = r.kind;
    var back = kind === 'task' ? __findById(flattenedTasks, r.newId, 'Task')
      : kind === 'project' ? __findById(flattenedProjects, r.newId, 'Project')
      : kind === 'folder' ? __findById(flattenedFolders, r.newId, 'Folder')
      : __findById(flattenedTags, r.newId, 'Tag');
    return !back;
  });

  return JSON.stringify({
    success: missingAfter.length === 0,
    verified: missingAfter.length === 0,
    error: missingAfter.length > 0 ? 'Restored items did not read back: ' + missingAfter.map(function (r) { return r.name; }).join(', ') : undefined,
    restored: restored,
    putBack: inPlace,
    idMap: mapping,
    warnings: warnings
  });
`;

export async function restoreItem(params: RestoreItemParams): Promise<any> {
  const path = undoLogPath();
  if (!path) return { success: false, error: 'Undo copies are off (OMNIFOCUS_UNDO_LOG=off), so there is nothing to restore.' };
  const entry = findUndoEntry(params.undo_id);
  if (!entry) return { success: false, error: `No undo entry ${params.undo_id} in ${path}. Run list_undo to find one.` };

  const plan = planRestore(entry, params.ids);
  if (plan.error) return { success: false, error: plan.error, warnings: plan.warnings };
  if (plan.items.length === 0) return { success: false, error: 'Nothing in this entry can be restored.', warnings: plan.warnings };

  // Rebuilding the same deleted item twice makes duplicates: refuse unless asked.
  if (!params.dryRun && !params.force) {
    const earlier = readUndoLog(path).restores.filter(r => r.undoId === entry.id);
    const again = plan.items.filter(item => item.mode === 'recreate')
      .map(item => ({ item, prior: earlier.find(r => r.created?.some(c => c.oldId === item.copy.id)) }))
      .filter(x => x.prior);
    if (again.length > 0) {
      const names = again.map(({ item, prior }) => {
        const made = prior!.created.find(c => c.oldId === item.copy.id);
        return `"${item.copy.name}" (restored ${prior!.restoredAt} as ${made?.newId})`;
      });
      return { success: false, error: `Already restored: ${names.join(', ')}. Pass force: true to make another copy.` };
    }
  }

  const result = await runOmniJs(
    RESTORE_ITEM_SCRIPT,
    { items: plan.items, dryRun: params.dryRun === true },
    { readOnly: params.dryRun === true }
  );
  if (result && typeof result === 'object') {
    result.undoId = entry.id;
    result.savedAt = entry.savedAt;
    result.fromTool = entry.tool;
    if (plan.warnings.length > 0) result.warnings = [...plan.warnings, ...(result.warnings || [])];
    if (result.success && !params.dryRun) {
      recordRestore({
        undoId: entry.id,
        ...(params.ids ? { ids: params.ids } : {}),
        created: (result.idMap || []).map((m: any) => ({ kind: m.kind, oldId: m.oldId, newId: m.newId, name: m.name })),
        inPlace: result.putBack || []
      });
    }
  }
  return result;
}
