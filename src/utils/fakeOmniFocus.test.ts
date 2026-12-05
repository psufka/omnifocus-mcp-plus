/**
 * In-memory OmniFocus object model for behavior tests. OmniJS tool scripts only
 * reference OmniJS globals, so `run()` executes the REAL script source against
 * this model with `new Function`: no OmniFocus, no osascript. It models what
 * the scripts rely on, including that a dropped task reopens only through
 * `active` (markIncomplete() reopens completed tasks only), as in OmniFocus 4.9.
 *
 * Named *.test.ts so the production build excludes it; it holds no tests.
 */
export const label = (cls: string, value: string) => ({ value, toString: () => `[object ${cls}: ${value}]` });
const statusEnum = (cls: string, names: string[]) => Object.fromEntries(names.map(n => [n, label(cls, n)]));

export function makeWorld() {
  let seq = 0;
  const tasks: any[] = [];
  const projects: any[] = [];
  const folders: any[] = [];
  const tagList: any[] = [];
  const inboxRoot: any[] = [];
  const libraryRoot: any[] = [];
  const tagRoot: any[] = [];

  const TaskStatus = statusEnum('Task.Status', ['Available', 'Completed', 'Dropped']);
  const ProjectStatus = statusEnum('Project.Status', ['Active', 'Done', 'Dropped', 'OnHold']);
  const FolderStatus = statusEnum('Folder.Status', ['Active', 'Dropped']);
  const TagStatus = statusEnum('Tag.Status', ['Active', 'OnHold', 'Dropped']);
  const RepetitionMethod = statusEnum('Task.RepetitionMethod', ['Fixed', 'DueDate', 'DeferUntilDate']);

  const id = (prefix: string) => ({ primaryKey: `${prefix}${++seq}` });
  const at = (into: any) => ({ into });

  function fields(obj: any) {
    return Object.assign(obj, {
      note: '', flagged: false, dueDate: null, deferDate: null, plannedDate: null,
      completionDate: null, dropDate: null, estimatedMinutes: null, sequential: false,
      tags: [] as any[], repetitionRule: null,
      addTag(tag: any) { if (!this.tags.includes(tag)) this.tags.push(tag); }
    });
  }

  function Task(this: any, name: string, location: any) {
    fields(this);
    this.id = id('t');
    this.name = name;
    this.children = [];
    this.taskStatus = TaskStatus.Available;
    this.completedByChildren = false;
    this.ending = at(this);
    attach(this, location);
    tasks.push(this);
  }
  function attach(task: any, location: any) {
    const into = location.into;
    if (into === 'inbox') { inboxRoot.push(task); task.inInbox = true; task.parent = null; task.containingProject = null; }
    else if (into.kind === 'project') { into.task.children.push(task); task.parent = into.task; task.containingProject = into; task.inInbox = false; }
    else { into.children.push(task); task.parent = into; task.containingProject = into.containingProject; task.inInbox = into.inInbox; }
  }
  function moveTasks(list: any[], location: any) {
    for (const task of list) {
      pull(inboxRoot, task);
      if (task.parent) pull(task.parent.children, task);
      attach(task, location);
    }
  }
  Object.assign(Task.prototype, {
    markComplete(this: any, d?: Date) { this.taskStatus = TaskStatus.Completed; this.completionDate = d ?? new Date(); },
    drop(this: any, _all: boolean, d?: Date) { this.taskStatus = TaskStatus.Dropped; this.dropDate = d ?? new Date(); },
    markIncomplete(this: any) { if (this.taskStatus === TaskStatus.Completed) { this.taskStatus = TaskStatus.Available; this.completionDate = null; } }
  });
  // Like OmniFocus: a dropped task reopens only through `active`, not markIncomplete().
  Object.defineProperty(Task.prototype, 'active', {
    get(this: any) { return this.taskStatus !== TaskStatus.Dropped; },
    set(this: any, on: boolean) {
      if (on) { if (this.taskStatus === TaskStatus.Dropped) { this.taskStatus = TaskStatus.Available; this.dropDate = null; } }
      else this.drop(false);
    }
  });
  (Task as any).byIdentifier = (key: string) => tasks.find(t => t.id.primaryKey === key) ?? null;
  (Task as any).Status = TaskStatus;
  (Task as any).RepetitionMethod = RepetitionMethod;
  (Task as any).RepetitionRule = function (this: any, ruleString: string, method: any) {
    if (!/FREQ=/.test(ruleString)) throw new Error('Unknown value for FREQ');
    this.ruleString = ruleString; this.method = method;
  };

  function Project(this: any, name: string, location: any) {
    fields(this);
    this.kind = 'project';
    this.id = id('p');
    this.name = name;
    this.status = ProjectStatus.Active;
    this.task = { id: this.id, name, children: [] as any[] };
    this.ending = at(this);
    const into = location.into;
    if (into === 'library') { libraryRoot.push(this); this.parentFolder = null; }
    else { into.projects.push(this); this.parentFolder = into; }
    projects.push(this);
  }
  Object.assign(Project.prototype, {
    markComplete(this: any, d?: Date) { this.status = ProjectStatus.Done; this.completionDate = d ?? new Date(); }
  });
  (Project as any).byIdentifier = (key: string) => projects.find(p => p.id.primaryKey === key) ?? null;
  (Project as any).Status = ProjectStatus;

  function Folder(this: any, name: string, location: any) {
    this.id = id('f');
    this.name = name;
    this.status = FolderStatus.Active;
    this.folders = [];
    this.projects = [];
    this.ending = at(this);
    const into = location.into;
    if (into === 'library') { libraryRoot.push(this); this.parent = null; }
    else { into.folders.push(this); this.parent = into; }
    folders.push(this);
  }
  (Folder as any).byIdentifier = (key: string) => folders.find(f => f.id.primaryKey === key) ?? null;
  (Folder as any).Status = FolderStatus;

  function Tag(this: any, name: string, location?: any) {
    this.id = id('g');
    this.name = name;
    this.status = TagStatus.Active;
    this.children = [];
    this.ending = at(this);
    const into = location?.into ?? 'tags';
    if (into === 'tags') { tagRoot.push(this); this.parent = null; }
    else { into.children.push(this); this.parent = into; }
    Object.defineProperty(this, 'tasks', { get: () => tasks.filter(t => t.tags.includes(this)) });
    tagList.push(this);
  }
  (Tag as any).byIdentifier = (key: string) => tagList.find(g => g.id.primaryKey === key) ?? null;
  (Tag as any).Status = TagStatus;

  const pull = (list: any[], obj: any) => { const i = list.indexOf(obj); if (i !== -1) list.splice(i, 1); };
  function deleteObject(obj: any) {
    if (tasks.includes(obj)) {
      [...obj.children].forEach(deleteObject);
      pull(tasks, obj); pull(inboxRoot, obj);
      if (obj.parent) pull(obj.parent.children, obj);
    } else if (projects.includes(obj)) {
      [...obj.task.children].forEach(deleteObject);
      pull(projects, obj); pull(libraryRoot, obj);
      if (obj.parentFolder) pull(obj.parentFolder.projects, obj);
    } else if (folders.includes(obj)) {
      [...obj.folders, ...obj.projects].forEach(deleteObject);
      pull(folders, obj); pull(libraryRoot, obj);
      if (obj.parent) pull(obj.parent.folders, obj);
    } else if (tagList.includes(obj)) {
      [...obj.children].forEach(deleteObject);
      tasks.forEach(t => pull(t.tags, obj));
      pull(tagList, obj); pull(tagRoot, obj);
      if (obj.parent) pull(obj.parent.children, obj);
    } else {
      throw new Error('object is not in the database');
    }
  }

  const globals: Record<string, any> = {
    flattenedTasks: tasks, flattenedProjects: projects, flattenedFolders: folders, flattenedTags: tagList,
    Task, Project, Folder, Tag, deleteObject, moveTasks,
    inbox: { ending: at('inbox') }, library: { ending: at('library') }, tags: { ending: at('tags') }
  };
  const make = (cls: any) => (name: string, into: any) => new cls(name, into);
  return {
    tasks, projects, folders, tagList, globals, RepetitionMethod,
    task: make(Task), project: make(Project), folder: make(Folder), tag: make(Tag),
    inbox: at('inbox'), library: at('library')
  };
}

export type World = ReturnType<typeof makeWorld>;

export function run(world: World, script: string, args: any): any {
  const names = Object.keys(world.globals);
  const fn = new Function('args', ...names, script);
  return JSON.parse(fn(args, ...names.map(n => world.globals[n])));
}
