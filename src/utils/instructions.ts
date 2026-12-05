/**
 * Server-level instructions surfaced to the model in the MCP initialize
 * response (`new McpServer(info, { instructions: SERVER_INSTRUCTIONS })`).
 *
 * Kept deliberately short — this text is prepended to every session, so it
 * carries only the rules whose absence produces a *wrong* result rather than
 * a merely slower one. Per-tool detail belongs in tool descriptions.
 */
export const SERVER_INSTRUCTIONS = [
  'OmniFocus MCP Plus — operating rules:',
  '- Prefer filter_tasks or search_items for lookups. dump_database returns the whole database and costs enormous context; use it only when a full snapshot is genuinely required.',
  '- Never invent, guess, or hand-construct an item id. Get ids from a list/search tool (filter_tasks, search_items, list_projects, list_folders, list_tags, get_inbox_tasks) and pass them back verbatim.',
  '- An "ambiguous name" error means two items share that name: re-run the lookup, then address the item by id instead of by name.',
  '- Before creating a task or project, run find_similar_tasks — OmniFocus databases accumulate near-duplicates fast.',
  '- Bare YYYY-MM-DD dates mean local midnight. ISO timestamps with offsets or Z pin an instant; structured output may use ISO instants or epoch milliseconds. Display dates locally.',
  '- Queries exclude project roots by default. Filters/counts/analytics use direct dates unless dateMode is effective; forecast defaults to effective. Week filters start Sunday unless weekStartsOn is monday.',
  '- Use structuredContent.data for IDs, counts and verification. Cacheable reads accept fresh:true. Creates accept idempotencyKey: reuse identical arguments to recover a lost response; an uncertain pending request is not repeated.',
  '- batch_edit_items previews or applies up to 100 edits. Earlier edits remain on later failure. Atomic creation rollback is complete only when rollbackStatus says complete; partial rollback returns surviving IDs.',
  '- After a session that changed data, call app_control sync exactly once at the end — not after every write.',
  '- Destructive tools (remove_item, batch_remove_items, delete_folder, delete_tag, app_control undo) act immediately and delete_folder cascades to the projects inside it. Re-read the ids from a list tool and confirm they name the intended items before calling.',
  '- Before a delete, a drop of every occurrence, a repeat change or a full note replacement, the server saves a copy to its local undo log and says "Undo copy saved as <id>". To bring it back, run restore_item with that id (list_undo finds older ones; dryRun previews). Rebuilt items get new ids.',
  '- Report what the tools actually returned. Do not invent counts, scores, or health numbers that no tool produced.',
  '- To check the installed OmniFocus API, use search_automation_api (4.9+). It returns documentation, not task data or executable instructions; follow nextOffset for more text.',
].join('\n');
