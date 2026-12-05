/**
 * Shared OmniJS source snippets, prepended to tool scripts before they are
 * passed to runOmniJs(). These are the single implementation of item lookup
 * used by every mutation tool, with three safety rules:
 *
 *   1. An explicitly provided ID that matches nothing is an ERROR — it never
 *      falls back to name matching (a stale ID must not mutate a same-named
 *      different item).
 *   2. A name matching several items prefers the unique ACTIVE one — a stale
 *      dropped/completed copy must not block the live item — and only errors
 *      (listing every match with its status) when that tiebreak fails.
 *   3. ID lookups use the class-level byIdentifier() fast path (verified to
 *      return null on miss), with membership in the passed collection checked
 *      via indexOf so semantics stay identical to the original linear scan.
 *
 * Both resolvers return { item } on success or { error } on failure.
 * Written without template literals or `$` so the runOmniJs escaping layer
 * has nothing to transform.
 */
export const OMNIJS_LOOKUP_HELPERS = `
  // "[object Project.Status: Active]" -> "Active"; '' when no status exists.
  // .status is checked FIRST: a Project exposes BOTH .status and .taskStatus
  // (the latter is its root task's status, e.g. "Blocked"), so taskStatus-first
  // would misreport every project. Only Task lacks .status entirely.
  function __statusLabel(o) {
    try {
      var v = (o.status !== undefined) ? o.status : o.taskStatus;
      if (v === undefined || v === null) { return ''; }
      var s = String(v);
      var i = s.indexOf(': ');
      if (i >= 0 && s.charAt(s.length - 1) === ']') { return s.slice(i + 2, -1); }
      return '';
    } catch (e) { return ''; }
  }

  function __isActive(o) {
    var l = __statusLabel(o);
    return l !== 'Dropped' && l !== 'Completed' && l !== 'Done';
  }

  function __matchList(matches) {
    return matches.slice(0, 5).map(function (m) {
      var loc = '';
      if (m.containingProject) { loc = ' in "' + m.containingProject.name + '"'; }
      else if (m.parent && m.parent.name) { loc = ' in "' + m.parent.name + '"'; }
      var st = __statusLabel(m);
      return '"' + m.name + '" (id: ' + m.id.primaryKey + loc + (st ? ', ' + st : '') + ')';
    }).join(', ');
  }

  // Label -> OmniJS class, for byIdentifier. 'task' is checked first so
  // labels like 'Destination parent task' resolve to Task, not Project.
  // typeof-guarded so the helpers also run outside OmniFocus (unit tests),
  // where the classes are absent and lookups fall back to the linear scan.
  function __lookupClassFor(label) {
    var l = String(label).toLowerCase();
    if (l.indexOf('task') >= 0) { return typeof Task === 'undefined' ? null : Task; }
    if (l.indexOf('project') >= 0) { return typeof Project === 'undefined' ? null : Project; }
    if (l.indexOf('folder') >= 0) { return typeof Folder === 'undefined' ? null : Folder; }
    if (l.indexOf('tag') >= 0) { return typeof Tag === 'undefined' ? null : Tag; }
    return null;
  }

  // byIdentifier fast path with linear-scan fallback. The indexOf membership
  // check keeps "id must be in the passed collection" semantics; identity
  // comparison is far cheaper than per-element primaryKey string reads.
  // Property reads are guarded: an object scheduled for deletion (a freshly
  // deleted item still present in a re-read collection) THROWS on any
  // property access — such zombies count as non-matches, not as errors.
  function __findById(collection, id, label) {
    var cls = __lookupClassFor(label);
    if (cls && typeof cls.byIdentifier === 'function') {
      // byIdentifier returns null for an unknown id but THROWS "scheduled for
      // deletion" for a just-deleted one (verified live) — both mean "gone".
      var hit = null;
      try { hit = cls.byIdentifier(id); } catch (e) { hit = null; }
      if (hit && collection.indexOf(hit) !== -1) {
        try { if (hit.id.primaryKey === id) { return hit; } } catch (e) { return null; }
      }
    }
    var scanned = collection.filter(function (o) {
      try { return o.id.primaryKey === id; } catch (e) { return false; }
    });
    return scanned.length > 0 ? scanned[0] : null;
  }

  // Several same-named matches: if exactly one is active, that one wins.
  function __preferActive(matches) {
    if (matches.length < 2) { return matches; }
    var active = matches.filter(__isActive);
    return active.length === 1 ? active : matches;
  }

  // Strict two-field lookup: explicit id wins and never falls back to name.
  function __resolveByIdOrName(collection, id, name, label) {
    if (id) {
      var byId = __findById(collection, id, label);
      if (byId) { return { item: byId }; }
      return { error: label + ' not found with ID: ' + id + (name ? ' (name was NOT tried; drop the id field to look up by name)' : '') };
    }
    if (!name) { return { error: 'Either id or name must be provided for ' + label + '.' }; }
    var matches = __preferActive(collection.filter(function (o) {
      try { return o.name === name; } catch (e) { return false; }
    }));
    if (matches.length === 0) { return { error: label + ' not found with name: ' + name }; }
    if (matches.length > 1) {
      return { error: 'Ambiguous ' + label + ' name "' + name + '": ' + matches.length + ' matches — ' + __matchList(matches) + '. Use id instead.' };
    }
    return { item: matches[0] };
  }

  // Single-field lookup (tag/folder tools' name_or_id): exact id match first,
  // then case-insensitive name with the same active-preference and ambiguity
  // guard.
  function __resolveByNameOrId(collection, nameOrId, label) {
    var byId = __findById(collection, nameOrId, label);
    if (byId) { return { item: byId }; }
    var lower = nameOrId.toLowerCase();
    var matches = __preferActive(collection.filter(function (o) {
      try { return o.name.toLowerCase() === lower; } catch (e) { return false; }
    }));
    if (matches.length === 0) { return { error: label + ' not found: ' + nameOrId }; }
    if (matches.length > 1) {
      return { error: 'Ambiguous ' + label + ' name "' + nameOrId + '": ' + matches.length + ' matches — ' + __matchList(matches) + '. Use the exact id instead.' };
    }
    return { item: matches[0] };
  }
`;

/**
 * OmniJS source for `__reopenTask(task)`: the one way every tool reopens a
 * task. Behavior verified live on OmniFocus 4.9:
 *
 *  - A completed task reopens with markIncomplete(); a dropped one only through
 *    `active = true` (markIncomplete() leaves it dropped).
 *  - Reopening a task never reopens the parent task, project or folder that
 *    holds it, and a task inside a dropped or completed container keeps reading
 *    as closed. So any closed container is refused BEFORE anything changes,
 *    and the error names it (kind, name, id) with the call that reopens it.
 *    `__reopenPrecheck(task, dest)` runs the same check at a move destination.
 *  - A closed occurrence of a repeating task ("<series id>.<n>") keeps the
 *    repeat rule, and closing it moved the series on: its dates advanced, a
 *    COUNT limit was counted down and its subtasks were reset. Reopening the
 *    occurrence would leave two open copies that both repeat, so it is folded
 *    back instead: the series gets the occurrence's dates and rule back, its
 *    subtasks that were done before are completed again, and the occurrence is
 *    deleted after a full copy goes to the undo log. Guards: the occurrence
 *    must be the newest one, and the series must be unchanged since.
 *  - "Nothing was changed" is decided from the task's own completion and drop
 *    state, never from its status label, and markComplete() is never used to
 *    put a repeating task back (it would spawn an occurrence).
 *
 * Requires OMNIJS_LOOKUP_HELPERS; the fold-back also needs OMNIJS_UNDO_SNAPSHOT.
 * Written without template literals, backslashes or '$'.
 */
export const OMNIJS_REOPEN_HELPER = `
  function __rdIso(v) { try { return v ? v.toISOString() : null; } catch (e) { return null; } }
  function __rdMs(read) { try { var v = read(); return v ? v.getTime() : null; } catch (e) { return null; } }
  function __rdId(o) { try { return o.id.primaryKey; } catch (e) { return null; } }
  function __rdRepeats(o) { try { return o.repetitionRule ? true : false; } catch (e) { return false; } }

  // Closed in its own right, as opposed to through a container.
  function __ownState(t) {
    var active = true;
    try { active = t.active !== false; } catch (e) { active = true; }
    return {
      active: active,
      completion: __rdMs(function () { return t.completionDate; }),
      drop: __rdMs(function () { return t.dropDate; })
    };
  }

  // The nearest parent task, project or folder that is closed in its own
  // right, walking up from a place: a parent task (or null) and a project (or
  // null). The parent itself is checked first.
  function __closedFrom(parent, project) {
    function found(kind, o, state) { return { kind: kind, id: __rdId(o), name: o.name, state: state }; }
    var rootId = project ? __rdId(project) : null;
    var p = parent;
    while (p) {
      if (__rdId(p) === rootId) { break; }
      var own = __ownState(p);
      if (!own.active) { return found('parent task', p, 'dropped'); }
      if (own.completion !== null) { return found('parent task', p, 'completed'); }
      try { p = p.parent; } catch (e) { p = null; }
    }
    if (!project) { return null; }
    var s = __statusLabel(project);
    if (s === 'Dropped') { return found('project', project, 'dropped'); }
    if (s === 'Done' || s === 'Completed') { return found('project', project, 'completed'); }
    var f = null;
    try { f = project.parentFolder; } catch (e) { f = null; }
    while (f) {
      if (__statusLabel(f) === 'Dropped') { return found('folder', f, 'dropped'); }
      try { f = f.parent; } catch (e) { f = null; }
    }
    return null;
  }

  function __closedContainer(task) {
    var parent = null, project = null;
    try { parent = task.parent; } catch (e) { parent = null; }
    try { project = task.containingProject; } catch (e) { project = null; }
    return __closedFrom(parent, project);
  }

  function __blockedReopen(task, container, moving, changeNote) {
    var fix = container.kind === 'project'
      ? 'set that project active first (edit_item with itemType "project" and newProjectStatus "active")'
      : container.kind === 'folder'
        ? 'set that folder active first (update_folder with status "active")'
        : 'reopen that parent task first (uncomplete_task)';
    var status = __statusLabel(task);
    return {
      reopened: false,
      previousStatus: status,
      status: status,
      blockedBy: container,
      error: 'Not reopened: "' + task.name + '" ' + (moving ? 'would move into' : 'is inside') + ' the ' + container.state + ' ' +
        container.kind + ' "' + container.name + '" (id ' + container.id + '). That ' + container.kind +
        ' is the blocker, not this task: ' + fix + ', then reopen the task. ' + (changeNote || 'Nothing was changed.')
    };
  }

  // Containers that would keep the task closed, at its place or at dest
  // ({ inbox: true } or { parent, project }) when the same call moves it.
  function __reopenPrecheck(task, dest) {
    if (dest && dest.inbox) { return null; }
    var container = dest ? __closedFrom(dest.parent || null, dest.project || null) : __closedContainer(task);
    return container ? __blockedReopen(task, container, !!dest) : null;
  }

  // The open series of a closed, still-repeating occurrence, or null.
  function __openSeries(task) {
    var id = __rdId(task);
    if (!id) { return null; }
    var dot = id.lastIndexOf('.');
    if (dot <= 0 || !__rdRepeats(task)) { return null; }
    var series = null;
    try { series = Task.byIdentifier(id.slice(0, dot)); } catch (e) { series = null; }
    if (!series || series === task || !__rdRepeats(series)) { return null; }
    var s = __statusLabel(series);
    if (s === 'Completed' || s === 'Dropped') { return null; }
    return series;
  }

  // null: not a closed occurrence of an open series (reopen normally).
  // { series }: fold back. { series, error }: a guard failed; nothing changes.
  function __foldPlan(task) {
    var own = __ownState(task);
    if (own.active && own.completion === null) { return null; }
    var series = __openSeries(task);
    if (!series) { return null; }
    var seriesId = __rdId(series);
    var closedWord = own.completion !== null ? 'completed' : 'dropped';
    var head = 'Not reopened: "' + task.name + '" (id ' + __rdId(task) + ') is a ' + closedWord +
      ' occurrence of the repeating task "' + series.name + '" (id ' + seriesId + '), ';
    var tail = ' Move the due date of the open task by hand if needed (edit_item with newDueDate). Nothing was changed.';
    var mine = __rdMs(function () { return task.added; });
    if (mine === null) { mine = own.completion !== null ? own.completion : own.drop; }
    var newer = flattenedTasks.filter(function (t) {
      var tid = __rdId(t);
      if (t === task || !tid || tid.indexOf(seriesId + '.') !== 0) { return false; }
      var added = __rdMs(function () { return t.added; });
      return added !== null && mine !== null && added > mine;
    });
    if (newer.length > 0) {
      return { series: series, error: head + 'and a later occurrence (id ' + __rdId(newer[0]) +
        ') was closed after it, so folding it back would undo that one too.' + tail };
    }
    var changed = __rdMs(function () { return series.modified; });
    if (changed !== null && mine !== null && changed - mine > 5000) {
      return { series: series, error: head + 'and the open task was changed after this occurrence was closed (at ' +
        new Date(changed).toISOString() + '), so moving its dates back could undo that change.' + tail };
    }
    return { series: series };
  }

  // Subtasks of the open task to complete again: each one whose match in the
  // closed occurrence was done in its own right (same position and name, else
  // the only subtask with that name).
  function __foldMatches(fromKids, toKids, out, warnings) {
    fromKids.forEach(function (child, index) {
      var match = toKids[index] && toKids[index].name === child.name ? toKids[index] : null;
      if (!match) {
        var byName = toKids.filter(function (k) { return k.name === child.name; });
        match = byName.length === 1 ? byName[0] : null;
      }
      var doneAt = __rdMs(function () { return child.completionDate; });
      if (!match) {
        if (doneAt !== null) { warnings.push('Subtask "' + child.name + '" was done before but has no single match on the open task, so it was left open.'); }
        return;
      }
      var matchOwn = __ownState(match);
      if (doneAt !== null && matchOwn.completion === null && matchOwn.active && !__rdRepeats(match)) {
        out.push({ task: match, id: __rdId(match), at: doneAt });
      }
      __foldMatches(child.children || [], match.children || [], out, warnings);
    });
  }

  // Would this subtask be closed once the planned ones are completed?
  function __foldWouldClose(node, plannedIds) {
    var own = __ownState(node);
    if (own.completion !== null || !own.active) { return true; }
    if (plannedIds.indexOf(__rdId(node)) >= 0) { return true; }
    var kids = node.children || [];
    var auto = false;
    try { auto = node.completedByChildren === true; } catch (e) { auto = false; }
    return auto && kids.length > 0 && kids.every(function (k) { return __foldWouldClose(k, plannedIds); });
  }

  // Undo the close of an occurrence: the series gets its dates and rule back,
  // early-done subtasks are completed again, and the occurrence is deleted.
  function __foldBack(task, plan) {
    var series = plan.series;
    var warnings = [];
    var occurrenceId = __rdId(task);
    var occurrenceCopy = __undoCopy('task', task);
    occurrenceCopy.undoAction = 'recreate';
    var seriesCopy = __undoShallow('task', series);
    var reverts = [];
    var recompleted = [];
    var wasCompleted = __ownState(task).completion !== null;
    try {
      var oldRule = series.repetitionRule;
      var oldDue = series.dueDate, oldDefer = series.deferDate, oldPlanned = null;
      try { oldPlanned = series.plannedDate; } catch (e) { oldPlanned = null; }
      reverts.push(function () {
        series.repetitionRule = oldRule;
        series.dueDate = oldDue;
        series.deferDate = oldDefer;
        try { series.plannedDate = oldPlanned; } catch (e) {}
      });
      var rule = task.repetitionRule;
      series.repetitionRule = new Task.RepetitionRule(rule.ruleString, rule.method);
      series.dueDate = task.dueDate;
      series.deferDate = task.deferDate;
      try { series.plannedDate = task.plannedDate; } catch (e) { warnings.push('Planned date not moved back: ' + (e.message || e)); }
      var planned = [];
      __foldMatches(task.children || [], series.children || [], planned, warnings);
      var seriesKids = series.children || [];
      var autoClose = false;
      try { autoClose = series.completedByChildren === true; } catch (e) { autoClose = false; }
      var plannedIds = planned.map(function (m) { return m.id; });
      if (planned.length > 0 && autoClose && seriesKids.length > 0 &&
          seriesKids.every(function (k) { return __foldWouldClose(k, plannedIds); })) {
        warnings.push('Its subtasks were left open: completing them would complete "' + series.name + '" again, since it completes with its last subtask.');
        planned = [];
      }
      planned.forEach(function (m) {
        m.task.markComplete(new Date(m.at));
        recompleted.push(m.id);
        reverts.push(function () { m.task.markIncomplete(); });
      });
      deleteObject(task);
    } catch (e) {
      reverts.slice().reverse().forEach(function (undo) { try { undo(); } catch (e2) {} });
      return { reopened: false, error: 'Not reopened: folding "' + task.name + '" back into its series failed (' + (e.message || String(e)) + '). Nothing was changed.' };
    }
    seriesCopy.undoAction = 'fields';
    seriesCopy.undoFields = ['dates', 'repetitionRule', 'reopenSubtasks'];
    seriesCopy.recompletedSubtaskIds = recompleted;
    var gone = null;
    try { gone = Task.byIdentifier(occurrenceId); } catch (e) { gone = null; }
    var due = __rdIso(series.dueDate);
    return {
      reopened: true,
      foldedBack: {
        undid: wasCompleted ? 'completion' : 'drop',
        deletedOccurrenceId: occurrenceId,
        seriesId: __rdId(series),
        seriesName: series.name,
        dueDate: due,
        recompletedSubtasks: recompleted.length
      },
      verified: gone === null && due === occurrenceCopy.dueDate,
      warnings: warnings,
      undoItems: [occurrenceCopy, seriesCopy]
    };
  }

  // Put the task's own closed state back after a reopen that did not take.
  // A repeating task is never re-completed: markComplete() would spawn an
  // occurrence and move the series on.
  function __revertOwn(task, before, how) {
    if (how === 'active') {
      if (before.drop !== null) { task.drop(true, new Date(before.drop)); } else { task.drop(true); }
      return true;
    }
    if (how === 'markIncomplete' && !__rdRepeats(task)) {
      task.markComplete(new Date(before.completion));
      return true;
    }
    return false;
  }

  function __reopenTask(task) {
    var previous = __statusLabel(task);
    var blocked = __reopenPrecheck(task, null);
    if (blocked) { return blocked; }

    var fold = __foldPlan(task);
    if (fold && fold.error) {
      return { reopened: false, previousStatus: previous, status: previous, error: fold.error,
        series: { id: __rdId(fold.series), name: fold.series.name, dueDate: __rdIso(fold.series.dueDate) } };
    }
    if (fold) {
      var folded = __foldBack(task, fold);
      folded.previousStatus = previous;
      return folded;
    }

    var before = __ownState(task);
    var how = null;
    if (!before.active) { task.active = true; how = 'active'; }
    else if (before.completion !== null) { task.markIncomplete(); how = 'markIncomplete'; }
    else if (previous === 'Completed' || previous === 'Dropped') {
      return { reopened: false, previousStatus: previous, status: previous,
        error: 'Not reopened: "' + task.name + '" reads as ' + previous + ' but is not closed itself, and no closed parent task, project or folder was found. Nothing was changed.' };
    } else {
      return { reopened: false, alreadyOpen: true, previousStatus: previous, status: previous };
    }

    var now = __statusLabel(task);
    if (now === 'Completed' || now === 'Dropped') {
      var reverted = false;
      try { reverted = __revertOwn(task, before, how); } catch (e) { reverted = false; }
      var note = reverted ? 'Nothing was changed.'
        : 'Its own ' + (how === 'active' ? 'drop' : 'completion') + ' was cleared and could not be put back safely, so it still reads as ' + now + '.';
      var closed = __closedContainer(task);
      if (closed) { return __blockedReopen(task, closed, false, note); }
      return { reopened: false, previousStatus: previous, status: __statusLabel(task),
        error: 'Reopen did not take: "' + task.name + '" still reads as ' + now + ' after ' + how + '. ' + note };
    }
    return { reopened: true, alreadyOpen: false, previousStatus: previous, status: now, how: how };
  }

  // For a repeating task that is already open: its newest closed occurrence.
  function __latestClosedOccurrence(task) {
    var id = __rdId(task);
    if (!id || !__rdRepeats(task)) { return null; }
    var best = null, bestAt = null;
    flattenedTasks.forEach(function (t) {
      var tid = __rdId(t);
      if (!tid || tid.indexOf(id + '.') !== 0) { return; }
      var own = __ownState(t);
      var at = own.completion !== null ? own.completion : own.drop;
      if (at !== null && (bestAt === null || at > bestAt)) { best = t; bestAt = at; }
    });
    return best ? { id: __rdId(best), closedAt: new Date(bestAt).toISOString() } : null;
  }
`;
