# Changelog

All notable changes to omnifocus-mcp-plus are documented here.

## [Unreleased]

### Added
- Undo log. Before `remove_item`, `batch_remove_items`, `delete_folder`, `delete_tag`, `set_task_repetition`, a drop of every occurrence or a full note replacement, the same script that makes the change copies the item first, including subtasks, a folder's projects, tags, repeat rules and completed/dropped state. The copy goes to a private (0600) JSONL log under the state directory (`OMNIFOCUS_UNDO_LOG`; `off` disables it). The reply names the entry id; a failed save is a warning and never blocks the change.
- `list_undo` (read-only) lists saved copies, newest first, filterable by item name or id.
- `restore_item` rebuilds deleted tasks, projects, folders and tags in their old place, with fallback and warnings when that place is gone too. For edits it puts back the old note or repeat and reopens a task dropped with all occurrences. Atomic with rollback; `dryRun` previews; a second restore of the same delete needs `force`.

### Changed
- The tools/list size budget rises from 96 KB to 98 KB for the two new tools.

### Fixed
- `uncomplete_task` and `edit_item` (`newStatus: "incomplete"`) now reopen dropped tasks, including tasks dropped with every occurrence. OmniFocus reopens a dropped task only through `active`; `markIncomplete()` reopens completed tasks only, so `edit_item` failed its read-back and `uncomplete_task` falsely reported a dropped task as "already incomplete". Both tools, and `restore_item`, now share one reopen routine and read the status back. `uncomplete_task` reports `previousStatus`.
- A reopen that cannot work is refused before anything changes. If the task sits inside a dropped or completed parent task, project or folder, the error and `blockedBy` name that container (kind, name, id) and how to reopen it. Completed containers are caught too: OmniFocus clears the task's own completion there but leaves it reading Completed, which the old code then reported as "Nothing was changed". "Nothing was changed" now comes from the task's own completion and drop state, and a reopen that does not take is put back (`drop(true, date)`, or `markComplete(date)` on non-repeating tasks only) or reported as a partial change.
- `edit_item` checks the move destination before moving: a reopen into a dropped or completed project or parent task is refused before the move or any other edit, naming the destination.
- Undoing a repeat's completion or drop works again. `uncomplete_task` or `edit_item` on a closed occurrence (`<series id>.<n>`) whose series is still open folds it back: the series gets the occurrence's due, defer and planned dates and repeat rule back (restoring a COUNT that was used up), subtasks done before are completed again (unless that would complete a task that completes with its last subtask), and the occurrence is deleted after a full copy goes to the undo log. Refused, changing nothing, if a later occurrence was closed or the series changed since. In `edit_item` it must be the only edit; `dryRun` reports `wouldFoldBack`. `uncomplete_task` on the open series names its latest closed occurrence. `restore_item` redoes a fold-back.
- `restore_item` undoes only drops: a task completed after the drop keeps its status (warning), and the rollback of a failed restore drops the task again with its old drop date. It never calls `markComplete()`, which on a repeating task spawns an occurrence and moves the series on.
- `get_task_by_id` now returns recurrence details in its structured response: rule string, repetition method, schedule type, anchor date key, and automatic catch-up setting. Repeat details also appear in readable output, allowing clients to inspect schedules without opening the OmniFocus inspector.
- Task reads distinguish a verified non-repeating task (`repetitionRule: null`) from an unavailable recurrence read (`repetitionRuleError`). Reading recurrence never changes the task or its schedule.

### Verification
- Review fixes (Sat 12/05): 28 reopen tests and 17 undo tests; 911 tests, `tsc` and the build pass; tool list 97,974 bytes. Live on OmniFocus 4.9: a completed repeating task with an early-done subtask was folded back to its exact earlier state (dates, COUNT, subtask), and `restore_item` redid it without spawning an occurrence. A task completed inside a completed project and a move into a dropped project were refused with nothing changed; a drop-all was restored, and a forced failed restore dropped the task again with its old drop date. No test objects remained.
- Reopen: 15 behavioral tests run the real `uncomplete_task` and `edit_item` scripts against the in-memory model (now shared in `fakeOmniFocus.test.ts`); 895 tests and the build pass. Live on OmniFocus 4.9, both tools reopened a task dropped with all occurrences and kept its repeat. They refused, naming the blocker, for a dropped parent task, project and folder, and for a completed occurrence whose series was open; the edit refusal left the task's other fields unchanged. Setting the folder active and retrying then reopened the task. No test objects remained.
- Undo log: 14 behavioral tests run the real copy and restore scripts against an in-memory OmniFocus model; 879 tests and the production build pass. A live round trip on OmniFocus 4.9 restored a deleted repeating task with subtasks, tag and odd characters in its note; a note replacement, a cleared repeat, a drop of all occurrences and a deleted tag; and a deleted folder with an on-hold project. No test objects remained.
- Added behavioral regression tests for fixed schedules, completion-based schedules, non-repeating tasks, and unavailable recurrence metadata. All 865 tests and the production build passed; a live read confirmed the existing every-other-day rule and due-date anchor.

## [0.7.0] - 2026-09-14

### Added
- `search_automation_api`: read-only search of the running OmniFocus 4.9+ API documentation using `app.getTypeScriptDeclarations`. Returns TypeScript declarations and comments in bounded pages, with version/build metadata, explicit truncation and continuation offsets. Search text and returned documentation are never executed as code.
- Omits OmniFocus's generated timestamp/setup preamble from API results so pagination is stable and searches without matching declarations return empty text.
- API documentation cache with five-minute expiry, up to 16 queries and 1,000,000 UTF-16 characters. Every lookup checks the running app version/build, including cache hits; `refresh` forces regeneration. This cache is independent of task-data caches.
- `server_info` now reports `omnifocus.capabilities.automationApiLookup` by checking for the actual method. Older OmniFocus versions return an explicit lookup-unavailable error and retain their existing tools.
- Structured repetition accepts `position: -2` for next-to-last weekdays and `daysOfMonth: [-2]` for the next-to-last calendar day, matching the expanded OmniFocus 4.9 repeat options. Existing recurrence validation and read-back/restore behavior remain in place.

### Fixed
- Repeating task completion now distinguishes `completedOccurrenceId` (the completed clone returned by OmniFocus) from `nextOccurrenceId` (the original task, still active). A returned ID alone no longer counts as proof of completion. The tool now correctly advertises `idempotentHint: false`, since retrying an active repeating task completes another occurrence.
- Updated the SDK's transitive Hono dependency from 4.13.1 to 4.13.7 through Socket Firewall, addressing the newly reported dependency advisories.
- Isolated fake-process concurrency tests from the user's live OmniFocus execution slots. The projection smoke assertion now accepts valid untitled tasks.

### Verification
- Release validation on OmniFocus 4.9 (build 187.2.1): 862 tests passed, TypeScript checks and production build passed, dependency audit reported zero vulnerabilities, and live smoke checks passed (50 read checks, 70 mutation/cleanup checks). Both new repeat patterns produced the expected next date and completion IDs; no disposable objects remained.
- Behavioral tests cover older apps, API lookup, query/code separation, empty matches, unexpected results, pagination, cache expiry/refresh/version/build changes, and cache bounds; recurrence tests cover new patterns and invalid combinations.
- Smoke coverage now includes API capability detection, native-documentation comparison, pagination, caching/refresh and invalid-input rejection. Disposable recurrence checks verify both stored rules and the next occurrence's actual calendar date.
- The 53-tool surface remains within the existing 96 KB total schema budget and 12 KB per-tool cap.

## [0.6.1] - 2026-09-05

### Fixed
- Health completion counts and velocity completion/creation records now stop at the analysis observation time, inclusive. Future-dated records no longer inflate totals, daily averages, backlog growth or completion-time statistics.
- Every analysis calendar boundary derives from the same observation time, including when evaluation crosses midnight. Windows still use local calendar days across DST, leap days and year boundaries.
- Health and velocity results disclose their exact window end; readable definitions describe the upper bound.

### Verification
- Seven new behavioral regressions execute the actual analysis script with fixed clocks and boundary/future records. Each failed before the fix.
- The read smoke runner now compares health and velocity with explicit, equivalent completion/creation bounds and rejects out-of-window records. This avoids assuming a calendar week equals the trailing seven days.

## [0.6.0] - 2026-09-05

### Fixed
- Atomic creation rollback verifies absence by ID and distinguishes complete and partial cleanup. Surviving IDs remain available for recovery, including when deletion silently does nothing.
- Task/project creation and edits resolve the entire tag plan before writes. Duplicate eligible names fail; explicit IDs and unique parent/child paths are supported. Read-back verifies tag identity, including mutually exclusive group effects.
- JXA wrappers preserve typed Apple Event failures, so pure reads retry once on -1712 and -1743 explains Automation permissions. Writes are never retried. Older pure read primitives now carry the read-only classification.
- Cache generations prevent reads begun before a mutation from refilling a cleared cache. Writes invalidate both before and after execution.
- Tag counts and count sorting use the documented `availableTasks.length` collection.
- Shared task-query helpers exclude project root tasks from filters, counts, search, analytics and perspective readers. Main query tools support explicit inclusion.
- Strict ISO syntax and calendar validation reject overflow dates, invalid leap days and non-ISO strings. Project completion bounds now normalize bare dates to local midnight. Clear-date empty strings remain limited to edit fields.
- Updated locked transitive packages to fast-uri 3.1.7 and qs 6.16.0 through Socket Firewall; dependency audit reports zero vulnerabilities.
- Package metadata supplies the server version and smoke-test expectation. Build metadata records commit, content hash and dirty status. Node 22+ is the documented development/runtime minimum.

### Added
- Validated JSON CLI (`omnifocus-mcp` / `node dist/cli.js`) with `list`, `call` and `doctor` commands, using the same official MCP dispatcher as client calls.
- Structured results and output schemas alongside readable text. IDs, verification, per-item failures and pagination are available without parsing Markdown; projections, similarity ranking and attachment save behavior apply to the machine payload too.
- `batch_edit_items` for up to 100 edits, with preview, per-item results/read-back and optional stop on error. Earlier successful edits remain if a later edit fails.
- Durable, cross-process `idempotencyKey` handling on creation tools. Identical requests replay; conflicting arguments fail; an interrupted pending attempt is never blindly repeated.
- Two shared execution slots per macOS user, with dead-owner recovery and bounded queue waits. Live owners are not evicted by age.
- `fresh` on cacheable reads, visible process-local cache metadata, LRU bounds of 128 entries/8 MB, and short TTLs.
- `server_info` reports build/executable paths, OmniFocus user/build versions, capabilities and automation connectivity.

### Compatibility
- Main task queries now exclude project roots by default. Use `includeProjectRoots: true` when roots are intentional.
- `dateMode` selects direct or effective due/defer/planned dates. Filters, counts and analytics default to direct; forecast defaults to the actual effective property, including parent restrictions when a task also has its own date.
- All week predicates default to Sunday. Set `weekStartsOn: "monday"` for Monday-based weeks; completion filters used Monday before this release.
- Ambiguous tag names are errors; use IDs/paths. Replacing tags cannot be combined with add/remove operations.
- Tool schema budget deliberately increased from 71 KB to 96 KB for 52 tools, output schemas, batch edits, diagnostics and request metadata. The per-tool cap remains 12 KB.
- Reconnect all clients after installation; an already running old server keeps its old code and does not participate in the new coordinator.

### Verification
- Regressions exercise real generated wrappers, concurrent cache fills, separate client processes, durable request keys, failed/no-op rollback, duplicate tags, project roots, date inheritance, calendar validity and DST week boundaries.
- Live smoke checks compare returned counts/fields and use disposable mutations with cleanup in `finally`. They do not use global undo or modify existing perspective rules.

## [0.5.1] - 2026-08-14

### Fixed
- **Codex compatibility for `filter_tasks`**: `estimatedMinutes.between` now advertises an exactly-two-number array instead of Draft-07 tuple-style `items`. Runtime input remains `[minimum, maximum]`, while clients that require `items` to be a single schema object can now load the tool.
- **Schema compatibility regression guard**: the registered tool surface now fails tests if any input schema emits array-valued `items`.

## [0.5.0] - 2026-08-10

Competitive feature release: a survey of all 47 OmniFocus MCP servers on GitHub identified capabilities others had that this server lacked; 35 approved items were implemented. 50 tools (8 new), plus MCP prompts, resources, tool annotations, and handshake instructions. Every OmniJS API this release depends on was verified against a live OmniFocus 4.8.13 before implementation.

### Added — new tools
- **`manage_reviews`** — GTD review workflow: `list_due` (projects whose review date has arrived), `mark_reviewed` (single or up to 100 projects; implemented by assigning `lastReviewDate`/`nextReviewDate` with calendar-correct interval math, since no `markReviewed` API exists in OmniJS), `set_schedule` (review interval unit + steps, read-back verified).
- **`analyze`** — evidence-only analytics, one script pass per call: `health_snapshot` (one-call counts), `velocity` (completed vs created per local day, backlog growth/day, median completion hours with repeating-instance exclusion disclosed), `overdue_clusters` (by project and tag), `stalled_projects` (two independent signals: no available next action, root-task inactivity). No invented scores or "insights" — counts, rates, lists, dates only. Live probing corrected three silent traps: global `flattenedTasks` contains project root tasks (now filtered), `project.nextTask` returns the root task (not null) for finished projects, and repeating-task instances are created at completion time.
- **`update_perspective_rules`** — writes custom perspective filter rules. Keys validated against a vocabulary extracted from OmniFocus's own framework binary (37 rule keys; `actionHasPlannedDate` is real but undocumented; the documented `changed` field is dead) because OmniFocus silently accepts invalid rules. Snapshot → assign → read-back → restore-on-mismatch, all inside one script evaluation; previous rules always returned for undo.
- **`manage_attachments`** — list/read/add/remove attachments on tasks and projects. 10MB cap enforced script-side before transfer; payloads ≥256KB require a `savePath` instead of inline base64.
- **`convert_task_to_project`** — promotes a task (with subtasks, tags, note) to a project, optionally into a folder; read-back verified via the shared-primaryKey root-task identity.
- **`app_control`** — `sync` (document.sync), `undo`/`redo` (require `confirm: true`; without it they only report canUndo/canRedo — the top of the undo stack is often the user's own edit), `get_focus`/`set_focus`/`clear_focus` (front-window sidebar focus), `reveal`. Windowless OmniFocus guarded with an actionable error.
- **`find_similar_tasks`** — duplicate detection before create: bigram Dice + token Jaccard + containment scoring in Node (the search string never enters OmniJS), ranked matches with ids. `add_omnifocus_task`/`batch_add_items` descriptions steer models to call it first.
- **`search_items`** — one case-insensitive search across tasks, projects, folders, and tags (names and optionally notes), grouped results with per-type totals.

### Added — existing tools
- **`filter_tasks`**: logical `and`/`or`/`not` clauses (flat strict condition objects, evaluated in-script, unsupported keys reject loudly); new filters `addedBefore/After`, `modifiedBefore/After`, `droppedBefore/After`, `isRepeating`, `hasNote`, `estimatedMinutes` operators, `nameContains`, `nameMatches` (regex via `new RegExp`, never interpolated); recursive folder scoping (`folderName`/`folderId`); `fields[]` projection; `countOnly` fast path; `offset` pagination with script-authoritative sort/slice and "showing X–Y of Z" output; `completedYesterday` exposed (was implemented but unreachable). Golden test pins the default output byte-identical to 0.4.0.
- **`set_task_repetition`**: structured rule building — `frequency`/`interval`/`daysOfWeek` (with ordinal positions, "2nd Tuesday" → `BYDAY=2TU`)/`daysOfMonth`/`count`/`endDate` — composed and validated in TypeScript (`src/utils/rrule.ts`), read-back verified with order-independent RRULE comparison and in-script rollback. `anchor`/`catchUpAutomatically` are deliberately NOT accepted: live probing proved every rule property is read-only and the constructor takes exactly `(ruleString, method)` — schedule type and anchor are derived from the method (`Fixed`→Regularly/DueDate, `DueDate`→FromCompletion/DueDate, `DeferUntilDate`→FromCompletion/DeferDate).
- **`list_custom_perspectives`**: `includeRules` returns each perspective's `archivedFilterRules` + aggregation.
- **Batch tools**: `dryRun` on batch_add/remove/move (full resolution, zero writes); `batch_add_items` gains `tempId`/`parentTempId` hierarchy wiring (parent + children in one call, tempId→realId mapping returned), `stopOnError`, and `atomic` (in-script reverse-order rollback of everything created; `atomic` requires stop-on-error).
- **Write verification**: add (single + batch), edit, complete, remove, and move paths read the object back in the same script and report `verified` — a placement mismatch (the upstream silent-inbox bug class) is now a loud warning naming requested vs actual placement.

### Added — MCP protocol surface
- **Tool annotations** on all 50 tools (`readOnlyHint`/`destructiveHint`/`idempotentHint` + title), driving central cache invalidation.
- **4 prompts** (`weekly_review`, `inbox_processing`, `daily_planning`, `task_health_scan`) and **4 resources** (`omnifocus://inbox`, `today`, `flagged`, `stats`).
- **Handshake instructions** steering clients: prefer filter_tasks/search_items over dump_database, never invent ids, find-similar-before-create, sync once at session end.
- **Schema-size regression guard**: tools/list payload measured and capped (67.4KB/50 tools ≤ 71KB; per-tool 12KB). filter_tasks trimmed 11.2KB → 8.6KB.
- **Claude Code skill** at `docs/skills/omnifocus/` (tool-selection map, gotchas, workflows).

### Changed — architecture
- **Concurrency control**: FIFO semaphore around osascript (default 2 concurrent, `OMNIFOCUS_MCP_MAX_CONCURRENT` 1–8) — OmniFocus serializes Apple Events on one thread, and three MCP clients previously spawned unbounded parallel processes. Read-only scripts retry once on `-1712` Apple Event timeouts; writes never retry.
- **stdin piping**: scripts reach osascript via stdin — no temp files, no cleanup, nothing user-controlled on disk or a command line.
- **TTL result cache** (30s; 60s for analyze) on list-shaped read tools, cleared by any non-read-only tool call. Cross-process staleness bounded by TTL only (documented limitation).
- **`byIdentifier` fast lookups** in the shared resolver and `get_task_by_id` (upstream benchmarked ~10x vs scanning), with collection-membership identity checks preserving exact scan semantics.
- **Status-aware name resolution**: when a name matches several items, a unique active match wins (a stale dropped copy no longer blocks the live item); ambiguity errors list each candidate's status. Fixed `__statusLabel` checking `taskStatus` before `status` — projects expose both, and the former is the root task's status.
- **Tolerant input (normalize-then-strict)**: stringified booleans/numbers/JSON arrays from weaker clients are coerced then validated against the same strict schema; garbage still fails with the original error; advertised JSON schema unchanged.
- **Friendly permission errors**: `-1743` → macOS Automation permission steps; `-600` → "OmniFocus is not running."
- **Date read-back leaks fixed**: dump_database header now local calendar day; list_projects dates localized. (These were the only two UTC leaks — every other path already re-rendered local.)
- `server.ts` refactored to exported `buildServer()` (testable tool surface) + main guard.

### Notes
- Env vars: `OMNIFOCUS_MCP_MAX_CONCURRENT`, `OMNIFOCUS_SCRIPT_TIMEOUT_MS`, `OMNIFOCUS_SCRIPT_MAX_OUTPUT_BYTES`, `OMNIFOCUS_OSASCRIPT_BIN` (test seam).
- Excluded by design: project templates, meeting-notes capture, HTTP transport (not approved); repetition anchor/catch-up (API read-only).
- 774 tests (was 266), tsc strict, live smoke-tested (read + mutate) before release.

## [0.4.0] - 2026-08-09

Full-codebase audit release: three independent reviews (query tools, mutation tools, infrastructure) surfaced 40 issues; all were fixed. 42 tools, no tool names changed.

### Fixed — silent wrong behavior
- **`set_task_repetition` "from_completion" silently created a FIXED repetition.** `Task.RepetitionMethod.DueAfterCompletion` does not exist in OmniJS (verified live: members are None/Fixed/DeferUntilDate/DueDate), and `new Task.RepetitionRule(rule, undefined)` silently falls back to Fixed — so "repeat 3 days after completion" chores repeated on a fixed calendar schedule. Now maps to `DueDate` ("Due Again"), with new `defer_from_completion` → `DeferUntilDate` ("Defer Another"). Regression test pins the mapping.
- **Deleting a tag/folder by name destroyed an arbitrary match.** All `name_or_id` lookups in tag/folder tools took `filter(...)[0]` with no ambiguity check — two folders named "Archive" meant `delete_folder` cascade-deleted whichever came first. All lookups now go through a shared resolver that errors on ambiguity, listing the matches with IDs.
- **A stale ID silently fell back to name lookup in `remove_item`/`edit_item`.** A provided ID that matched nothing degraded to name matching, so a stale ID + a name matching a different task deleted/edited the wrong item with a ✅ message. An explicit ID that misses is now an error and the name is never tried.
- **`filter_tasks` `completedThisWeek`/`completedThisMonth` returned all-time completions.** The flags selected completed tasks but never applied a date range (first N of all time, alphabetical), while the summary printed "Completed: This Week". Both ranges now implemented (Monday-anchored week; 1st-of-month).
- **`dump_database` `hideCompleted:false` and `hideRecurringDuplicates` were no-ops.** The script hard-filtered to active tasks before the options could apply. `hideCompleted:false` now really includes completed/dropped tasks (capped at the 50 most recent per project, cap noted in output); `hideRecurringDuplicates` now collapses completed instances of repeating tasks with an `(×N completed instances)` marker.
- **Bare `YYYY-MM-DD` dates landed on the wrong day.** `new Date("2026-08-12")` is UTC midnight — Aug 11, 7:00 PM in US Central — in both Node and OmniJS. Every tool now normalizes bare dates to local midnight via a shared helper (`src/utils/localDate.ts`), and all schema descriptions agree the bare form is safe (previously `batch_add_items` recommended the format `add_omnifocus_task` warned against).
- **`edit_item` half-applied project edits.** Property writes ran before folder resolution, so a bad `newFolderName` renamed the project and then errored. All destination lookups (project, parent task, folder) now resolve and validate before any write.
- **Batch tools reported `Failed to process batch operation: undefined`.** When every item failed, per-item errors were discarded. Handlers now render per-item ✅/❌ lines in partial and all-failed cases.
- **`get_custom_perspective_tasks` hijacked the OmniFocus window.** A read tool switched the front window to the queried perspective and never restored it (and threw opaquely with no window open). The previous perspective is saved and restored in a finally block; the no-window case errors clearly. `limit` also now applies in the tree display modes (previously flat-only), with a "(showing N of M)" note.
- **`get_forecast_tasks` `includeDeferredOnly` was a no-op** — the due-date branch ran unconditionally. Also fixed the days+1 off-by-one (days=7 now means today through today+6, documented), and TOMORROW headers on daylight-saving transition days.
- **`get_task_counts` disagreed with OmniFocus.** `available` excluded Next/DueSoon/Overdue (all actionable); `dueSoon` used a hardcoded 3-day window instead of `Task.Status.DueSoon` (which respects the user's Due Soon setting). Both now match app semantics.
- **`reorder_task` could silently move a task to another project** when the before/after reference wasn't actually a sibling — siblingship is now verified.
- **`duplicate_task` was a shallow copy** dropping repetition rules, subtasks, and notifications. Now uses the native `duplicateTasks()` API (verified signature live) — full deep copy; the result reports subtask/repetition/notification carryover.
- **`edit_item` silently ignored schema-legal fields that didn't match the itemType** (e.g. `addTags` on a project → "✅ updated" with nothing changed). Wrong-type fields are now rejected with pointers to the right field — and tags on projects are actually supported now (the OmniJS Project API takes the same tag calls as tasks).
- **`replaceTags: []` was a silent no-op** — an empty array now clears all tags via `clearTags()`; omitting the field still means "no change".
- **Dropping a repeating task killed all occurrences.** `item.drop(true)` was hardcoded; new `dropAllOccurrences` flag defaults to false (current occurrence only). Also fixed: `Project` has no `drop()` method at all — the old project-dropped branch would have thrown; it now sets `Project.Status.Dropped`.
- **`planned date` failures were swallowed** by empty catch blocks in four tools while reporting success — now surfaced as ⚠️ warnings.
- **`complete_task`/`uncomplete_task` were non-idempotent** — completing an already-completed task errored (bad for retries); both now return success with an "already" note. Also fixed a latent `task.taskStatus.name` (undefined in OmniJS) in uncomplete's status message.
- **Notification tool gaps**: absolute `date` accepted any string ("tomorrow" → Invalid Date deep in OmniJS; now schema-validated), negative `minutesBefore` allowed (now min 0), relative notifications on tasks with no due date now error clearly, and `remove_notification` returns the remaining list so stale indices are visible.
- **`get_task_by_id` couldn't show Dropped** — dropped tasks looked Available. Now returns `taskStatus` + `dropped`.
- **`filter_tasks` truncated before filtering on large databases** — the script sorted by name and capped at max(limit×20, 1000) before date/tag filters ran, silently dropping late-alphabet matches. All filters (and the sort) now run in-script before truncation; output warns when results are capped. Name sort now uses localeCompare (was case-sensitive raw comparison).

### Fixed — infrastructure
- **MCP stdio protocol pollution**: `list_custom_perspectives` wrote six console.log lines to stdout — the JSON-RPC channel — on every call. All server-side diagnostics now go to stderr (console.log inside the OmniJS scripts runs in OmniFocus's runtime and never touched stdio).
- **osascript calls could hang forever** (OmniFocus modal/permission dialog) and died at 1MB of output (`exec` default maxBuffer, fatal for `dump_database` on large databases). All calls now run with a 120s timeout and 50MB buffer, with actionable error messages for both failure modes.
- **Temp-file race**: script temp files used millisecond timestamps — two concurrent tool calls in the same millisecond could swap results. Names now use randomUUID.
- **`String.replace` injection**: user args reached the replacement-string position of `String.replace`, where `$'`-style sequences splice file content — a search text containing `$'` corrupted the generated script (proven with a live repro). Replacement is now a function.
- **Unparseable script output produced `Error: undefined`** — `runOmniJs` returned a raw string on JSON parse failure that callers read `.success` off. Now returns a structured error including the raw output excerpt, which tool errors surface.
- **Temp-file leak** on the error path of `executeOmniFocusScript` (cleanup now in finally, matching the v0.2.2 fix that missed this function).
- **Batch performance**: batch tools ran one osascript round-trip per item (50 items = 50 sequential OmniFocus launches). Each batch is now a single generated script with per-item try/catch — same per-item error reporting, one round-trip. `dump_database`'s compact report also dropped its O(n²) per-project/per-parent scans (precomputed maps; tag-prefix computation now O(n log n), verified byte-identical over 20k randomized inputs).

### Changed
- **MCP SDK 1.8.0 → 1.30.0** (clears the DNS-rebinding/ReDoS advisories in ≤1.25.1; `npm audit` now clean). `registerStrictTool` no longer reaches into SDK private internals — the strict schemas go through the official `registerTool()` API, with refine/transform schemas re-validated in a handler wrapper so tools/list still advertises full JSON Schemas. Verified end-to-end with in-memory client/server round-trip tests.
- **Forecast now honors inherited (effective) dates** — tasks inheriting a due date from their project/parent appear in `get_forecast_tasks`, matching OmniFocus's own Forecast perspective, and all read tools (`flagged`/`inbox`/`by_tag`/`forecast`) render effective dates with the same `(eff)` marker `filter_tasks` already used.
- **Packaging**: version 0.4.0; author/description/keywords updated (fork residue removed); broken `bin` entry removed; `files` allowlist added; MIT LICENSE file added; tsx pinned in devDependencies (was fetched unpinned at test time); `tsconfig` moved to nodenext resolution; test files no longer compile into dist (tsconfig.build.json); logo compressed 1.97MB → 447KB; README's stale embedded changelog now points here.

### Removed
- **Dead code**: `perspectiveEngine.ts` (682 lines — unregistered, and the only injection-unsafe string interpolation in the repo), the unreachable `get_perspective_tasks_v2` tool, `dateFormatter.ts`, `executeAppleScript`/`executeJXA`, the legacy regex-patch block in `scriptExecution.ts`, 7 unreferenced debug scripts in `omnifocusScripts/`, and `filter_tasks`' dead `perspective:'custom'` options.

### Internal
- Shared OmniJS lookup helpers (`src/utils/omniJsHelpers.ts`) — single implementation of strict ID/name resolution used by every mutation tool. Shared local-date helpers (`src/utils/localDate.ts`). Test suite: 106 → 266 tests, including scriptExecution coverage (escaping round-trips, injection regression, temp-name uniqueness) and generated-script syntax checks.

## [0.3.3] - 2026-05-23

### Fixed
- **`get_task_by_id` silently returned the wrong task on ambiguous names.** Every other name-fallback tool (`edit_item`, `remove_item`, `list_subtasks`, `duplicate_task`, `reorder_task`) errors when multiple items share a name; `get_task_by_id` did not — it returned the first match. Now errors with a clear "Ambiguous task name" message pointing to `taskId`.
- **Invalid date strings were silently dropped.** `edit_item`, `add_omnifocus_task`, `add_project`, and `batch_add_items` all did `new Date(args.dueDate)` against user input with no validation. `new Date("tomorrow")` returns an `Invalid Date` object (NaN timestamp) and OmniFocus silently no-ops the assignment, so the caller got "✅ updated successfully" while nothing changed. New `optionalIsoDate` schema helper rejects unparseable strings at the schema boundary; empty strings still accepted as the "clear date" sentinel in edit contexts.
- **`edit_item` with a typo'd `newFolderName` silently created a new folder.** The script previously did `destFolder = new Folder(args.newFolderName)` when lookup failed. `edit_item({newFolderName:"Wokr"})` would create a "Wokr" folder instead of erroring. Now errors with "Folder not found: ... Create it first with create_folder." Also handles ambiguous folder names with a clear error.

### Added
- **`edit_item.newFolderId` and slash-paths in `newFolderName`.** Two folders can legitimately share a name at different paths (e.g. `🦆Loon` top-level vs nested under `Personal Areas`; `Travel` top-level vs under `Someday/Maybe`). The ambiguity error above correctly refuses to guess but didn't give a good way to disambiguate. Now: pass `newFolderId` for an exact reference (use `list_folders` to find IDs), or use a slash-separated path in `newFolderName` like `Someday/Maybe/Travel`. Literal-name lookup still wins first, so folder names containing a literal `/` (like `📀Resources/Archives `) continue to work. `validateEditItemParams` rejects passing both `newFolderId` and `newFolderName` together.

## [0.3.2] - 2026-05-23

### Fixed
- **Silent strip of unknown fields across every tool** — Zod's default "strip" mode was discarding unknown keys before MCP handlers saw them. Concrete consequence: `edit_item({id:"X", itemType:"task", completed:true})` returned `✅ Task updated successfully` while the task stayed open (caller meant `newStatus:"completed"`). Root cause was shared across every tool: schemas were vanilla `z.object({...})`, and the MCP SDK reconstructs schemas via `z.object(shape)` at registration so chaining `.strict()` on the exported schema alone would not propagate. Fix: every schema (including nested item shapes in batch tools) now chains `.strict()`, and a new `registerStrictTool()` helper overwrites the SDK's internal `inputSchema` with the strict version after registration. Unknown fields now return `Invalid arguments for tool X: Unrecognized key(s) ...`. Advertised JSON Schemas also tighten with `additionalProperties: false` so MCP clients know the contract.
- **`npm test` only ran first-level globs** — `src/**/*.test.ts` was unquoted, so the shell expanded `**` to `*` (zsh default; sh/bash without globstar). All tests under `src/tools/**` were silently skipped. Quoted the glob; test count went from 10 to 84.

### Added
- **`complete_task`** (42 total) — convenience tool mirroring `uncomplete_task`. Marks a task complete by ID; errors if already completed. Existing `edit_item({newStatus:"completed"})` pathway is unchanged.

### Changed
- **Field-name unification with backward-compat aliasing** — `batch_add_items` now prefers `items[].itemType` (matches `edit_item` / `remove_item` / `batch_remove_items`); the legacy `items[].type` still works. `append_to_note` now prefers `itemType` and `id`; legacy `object_type` and `object_id` still work. Either spelling is accepted on input; deprecated forms will be removed in a future major release.

### Notes for callers
- `filter_tasks` substring search of names+notes has always lived on `searchText`. Callers passing `taskName` or `search` previously silently fell back to the default sorted list; with strict validation, those calls now error clearly.
- Other field-name patterns are intentionally untouched: `add_notification`'s `type` is the notification kind (absolute/relative), and `set_task_repetition`'s `schedule_type` is the repetition mode — neither is an item-type field.

## [0.3.1] - 2026-03-11

### Added
- **`reorder_task`** (41 total) — reorder a task within its container: move before/after a sibling, or to beginning/ending. Controls next action in sequential projects.

## [0.3.0] - 2026-03-11

### Added
- **6 new tools** (40 total):
  - `list_subtasks` — list children (subtasks) of a task, optionally recursive for full hierarchy
  - `duplicate_task` — duplicate a task with name, note, dates, flags, tags; optionally into a different project
  - `batch_move_tasks` — move multiple tasks to a project, parent task, or inbox in one call
  - `list_notifications` — list all notifications (reminders) on a task
  - `add_notification` — add absolute or relative (before due date) notifications
  - `remove_notification` — remove a notification by index
- **`tagMatchMode` parameter** on `filter_tasks` — `"all"` requires ALL specified tags (AND mode), `"any"` (default) matches any tag (OR mode)
- **Effective due/defer dates** in all query tools — `effectiveDueDate` and `effectiveDeferDate` show dates inherited from parent tasks/projects. Displayed as "(eff)" when they differ from direct dates.

### Changed
- **AppleScript → OmniJS migration** — `addOmniFocusTask`, `addProject`, `editItem`, and `removeItem` rewritten from AppleScript to OmniJS via `runOmniJs()`. Eliminates:
  - JSON injection bugs from special characters in task/project names
  - AppleScript parse errors from `()` and `/` in names
  - Timezone offset issues with `appleScriptDateCode`
  - ~500 lines of fragile AppleScript generation code
- **Task move via OmniJS** — `moveTasks()` API used instead of AppleScript `move` command. Now actually works for task-to-project and task-to-parent moves.
- **Tag operations via OmniJS** — `item.clearTags()`, `item.addTag()`, `item.removeTag()` replace AppleScript reverse-iteration workaround
- **`editItem` task status** — uses `item.markComplete()`, `item.markIncomplete()`, `item.drop()` instead of AppleScript `mark complete`/`set dropped`

## [0.2.2] - 2026-03-11

### Fixed
- **OmniJS scripts now read injectedArgs** — `forecastTasks.js`, `flaggedTasks.js`, `inboxTasks.js` hardcoded params with `const` instead of reading `injectedArgs`. The `days`, `hideCompleted`, `projectFilter`, and `includeDeferredOnly` params passed by callers were silently ignored.
- **`get_task_counts` deferred count** — was counting `Task.Status.Blocked` (sequential dependency) as "deferred". Now correctly counts tasks with a future defer date.
- **`edit_item` tag replacement iteration bug** — forward iteration through `existingTags` while removing caused AppleScript to skip elements. Now iterates in reverse.
- **JSON escaping in `editItem` and `removeItem`** — task names containing `"` or `\` produced malformed JSON. Now escaped via AppleScript text item delimiters before embedding in return strings.
- **`executeJXA` temp file leak** — `unlinkSync` was not in a `finally` block, so temp files leaked when `JSON.parse` threw. Now matches `executeAppleScript`'s pattern.

### Changed
- **Removed unimplemented `filter_tasks` params** — `hasEstimate`, `estimateMin`, `estimateMax`, `hasNote`, `inInbox` were in the schema but never implemented. Removed for honest API surface.
- **Perspective engine task limits raised** — `perspectiveEngine.ts` limits increased from 50/15 to 500/200 to avoid truncating perspectives with many tasks.

## [0.2.1] - 2026-03-11

### Fixed
- **get_task_by_id rewritten as OmniJS** — was 219 lines of AppleScript with pipe-delimited parsing, now 65 lines of OmniJS. Dates use native `toISOString()` instead of locale-formatted AppleScript strings that produced "Invalid Date" in JS.

## [0.2.0] - 2026-03-10

### Added
- **17 new OmniJS-based tools** (34 total):
  - `append_to_note` — append text to task/project notes without overwriting
  - `uncomplete_task` — mark a completed task as incomplete
  - `set_task_repetition` — set/clear repeating schedules (iCal RRULE syntax)
  - `list_projects` — list/filter projects by folder, status, stalled state, with sorting
  - `search_projects` — search projects by name
  - `get_project_counts` — aggregate counts by status (active, on hold, completed, dropped, stalled)
  - `get_task_counts` — aggregate task counts with filters (project, tag, flagged, date range)
  - `list_folders` — list all folders with project counts
  - `get_folder` — get folder details including projects and subfolders
  - `create_folder` — create a folder, optionally nested
  - `update_folder` — update folder name or status
  - `delete_folder` — delete a folder (and all projects inside it)
  - `list_tags` — list tags with task counts, filter by status
  - `search_tags` — search tags by name
  - `create_tag` — create a tag, optionally nested
  - `update_tag` — update tag name or status
  - `delete_tag` — delete a tag
- **`runOmniJs()` helper** in `scriptExecution.ts` — inline OmniJS execution with JSON arg injection, no external script files needed

### Changed
- Renamed from `omnifocus-mcp-enhanced-fork` to `omnifocus-mcp-plus`
- Server name updated to "OmniFocus MCP Plus"
- Repository URLs updated throughout

## [0.1.0] - 2026-03-09

Initial fork of [jqlts1/omnifocus-mcp-enhanced](https://github.com/jqlts1/omnifocus-mcp-enhanced) with 17 tools.

### Fixed
- Task completion for inbox and repeating tasks (`mark complete` instead of `set completed to true`)
- All due-date filters (`dueToday`, `dueThisWeek`, `dueThisMonth`, `overdue`, `dueBefore`, `dueAfter`) were silently ignored — wired up via client-side filtering
- `dateFormatter` discarding time components — `appleScriptDateCode()` was hardcoding h/m/s to 0
- Multiline notes breaking AppleScript — newlines converted to `" & return & "` concatenation
- JSON escaping in AppleScript return strings — user input now double-escaped
- Single-quote escaping inserting unwanted backslashes
- `isDateInCurrentWeek` using Monday-start weeks — changed to Sunday-start (US convention)

### Added
- Task IDs displayed in all output tools (e.g. `Task Name [abc123]`)
- Duplicate-name protection on `removeItem` — ambiguous matches return error
- Full ISO 8601 date requirement with timezone offset
- `edit_item` tool description expanded to list all capabilities
- Move task to project/parent/inbox via `edit_item` and standalone `move_task`
- Test suite (8 unit tests via tsx)

### Changed
- All Chinese comments/messages translated to English (22+ files)
- Temp file paths quoted in `osascript` calls
