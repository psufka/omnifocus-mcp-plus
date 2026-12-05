/**
 * OmniJS source that copies an item, with everything inside it, into plain
 * JSON before a change that is hard to undo (delete, drop of every occurrence,
 * repeat change, full note replacement). The calling script returns the copy
 * as `undo: { items: [...] }`; saveUndo() in undoLog.ts writes it to the undo
 * log and strips it from the result. restore_item rebuilds items from it.
 *
 * The copy is taken inside the same script as the change, so it is exactly
 * what was there a moment before. Every property read is guarded: a missing
 * property on an older OmniFocus build loses that field, never the change.
 *
 * Written without template literals, backslashes or '$' so the runOmniJs
 * escaping layer leaves it alone.
 */
export const OMNIJS_UNDO_SNAPSHOT = `
  var __undoBudget = { nodes: 0, limit: 5000, truncated: false };

  function __undoEnum(v) {
    if (v === undefined || v === null) { return null; }
    var s = String(v);
    var i = s.indexOf(': ');
    if (i >= 0 && s.charAt(s.length - 1) === ']') { return s.slice(i + 2, -1); }
    return s;
  }

  function __undoRead(read) {
    try { var v = read(); return v === undefined ? null : v; } catch (e) { return null; }
  }

  function __undoDate(read) {
    var d = __undoRead(read);
    try { return d ? d.toISOString() : null; } catch (e) { return null; }
  }

  function __undoRule(o) {
    try {
      var r = o.repetitionRule;
      return r ? { ruleString: r.ruleString, method: __undoEnum(r.method) } : null;
    } catch (e) { return { error: String(e) }; }
  }

  function __undoTags(o) {
    return __undoRead(function () {
      return o.tags.map(function (t) { return { id: t.id.primaryKey, name: t.name }; });
    }) || [];
  }

  function __undoList(read) {
    return __undoRead(function () { return read().filter(function () { return true; }); }) || [];
  }

  function __undoCommon(o) {
    return {
      id: o.id.primaryKey,
      name: o.name,
      note: __undoRead(function () { return o.note; }) || '',
      flagged: __undoRead(function () { return o.flagged; }) === true,
      dueDate: __undoDate(function () { return o.dueDate; }),
      deferDate: __undoDate(function () { return o.deferDate; }),
      plannedDate: __undoDate(function () { return o.plannedDate; }),
      completionDate: __undoDate(function () { return o.completionDate; }),
      dropDate: __undoDate(function () { return o.dropDate; }),
      estimatedMinutes: __undoRead(function () { return o.estimatedMinutes; }),
      sequential: __undoRead(function () { return o.sequential; }) === true,
      tags: __undoTags(o),
      repetitionRule: __undoRule(o)
    };
  }

  function __undoChildren(out, kids) {
    for (var i = 0; i < kids.length; i++) {
      if (__undoBudget.nodes >= __undoBudget.limit) { __undoBudget.truncated = true; return; }
      out.children.push(__undoTask(kids[i]));
    }
  }

  // A task and its subtasks. Location is recorded for the top-level item only.
  function __undoTask(t, withPlace) {
    __undoBudget.nodes++;
    var out = __undoCommon(t);
    out.kind = 'task';
    out.status = __undoEnum(__undoRead(function () { return t.taskStatus; }));
    out.completedByChildren = __undoRead(function () { return t.completedByChildren; }) === true;
    out.children = [];
    if (withPlace) {
      var place = { inbox: __undoRead(function () { return t.inInbox; }) === true };
      var project = __undoRead(function () { return t.containingProject; });
      if (project) { place.projectId = project.id.primaryKey; place.projectName = project.name; }
      var parent = __undoRead(function () { return t.parent; });
      var parentId = parent ? __undoRead(function () { return parent.id.primaryKey; }) : null;
      if (parentId && (!project || parentId !== project.id.primaryKey)) {
        place.parentTaskId = parentId;
        place.parentTaskName = parent.name;
      }
      out.place = place;
    }
    __undoChildren(out, __undoList(function () { return t.children; }));
    return out;
  }

  function __undoProject(p) {
    __undoBudget.nodes++;
    var out = __undoCommon(p);
    out.kind = 'project';
    out.status = __undoEnum(__undoRead(function () { return p.status; }));
    var folder = __undoRead(function () { return p.parentFolder; });
    out.folderId = folder ? folder.id.primaryKey : null;
    out.folderName = folder ? folder.name : null;
    out.children = [];
    __undoChildren(out, __undoList(function () { return p.task.children; }));
    return out;
  }

  function __undoFolder(f) {
    __undoBudget.nodes++;
    var parent = __undoRead(function () { return f.parent; });
    var out = {
      kind: 'folder',
      id: f.id.primaryKey,
      name: f.name,
      status: __undoEnum(__undoRead(function () { return f.status; })),
      parentFolderId: parent ? parent.id.primaryKey : null,
      parentFolderName: parent ? parent.name : null,
      folders: [],
      projects: []
    };
    __undoList(function () { return f.folders; }).forEach(function (sub) { out.folders.push(__undoFolder(sub)); });
    __undoList(function () { return f.projects; }).forEach(function (p) { out.projects.push(__undoProject(p)); });
    return out;
  }

  // A tag, its child tags, and the ids of every task that carried it.
  function __undoTag(tag) {
    __undoBudget.nodes++;
    var parent = __undoRead(function () { return tag.parent; });
    var out = {
      kind: 'tag',
      id: tag.id.primaryKey,
      name: tag.name,
      status: __undoEnum(__undoRead(function () { return tag.status; })),
      parentTagId: parent ? parent.id.primaryKey : null,
      parentTagName: parent ? parent.name : null,
      taskIds: __undoList(function () { return tag.tasks; }).map(function (t) { return t.id.primaryKey; }),
      children: []
    };
    __undoList(function () { return tag.children; }).forEach(function (c) { out.children.push(__undoTag(c)); });
    return out;
  }

  // Entry point: copy one item of the given kind, or record why it failed.
  function __undoCopy(kind, item) {
    try {
      if (kind === 'task') { return __undoTask(item, true); }
      if (kind === 'project') { return __undoProject(item); }
      if (kind === 'folder') { return __undoFolder(item); }
      if (kind === 'tag') { return __undoTag(item); }
      return { kind: kind, error: 'unknown kind' };
    } catch (e) {
      var id = null;
      try { id = item.id.primaryKey; } catch (e2) { id = null; }
      return { kind: kind, id: id, error: 'copy failed: ' + ((e && e.message) ? e.message : String(e)) };
    }
  }

  // Edits are restored in place, so they need the item's own fields only.
  function __undoShallow(kind, item) {
    try {
      var out = __undoCommon(item);
      out.kind = kind;
      out.shallow = true;
      out.status = __undoEnum(__undoRead(function () { return kind === 'task' ? item.taskStatus : item.status; }));
      return out;
    } catch (e) {
      var id = null;
      try { id = item.id.primaryKey; } catch (e2) { id = null; }
      return { kind: kind, id: id, error: 'copy failed: ' + ((e && e.message) ? e.message : String(e)) };
    }
  }

  function __undoResult(items) {
    return { items: items, truncated: __undoBudget.truncated };
  }
`;
