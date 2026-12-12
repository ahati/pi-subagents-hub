/**
 * nested-saved-child.ts — find a nested child's saved conversation on disk.
 *
 * A nested child lives in memory: when its record is gone (a reload, a parent
 * reopened from its saved session), the id on its `Agent ID:` line names
 * nothing. Its conversation may still be on disk — a child whose agent sets
 * `persist_session` writes a session file whose header names the parent's
 * session file as `parentSession`, and whose name is `<type>#<first 8 id chars>`.
 * That is enough to reopen it for the same parent, and only for that parent.
 *
 * The reference must be the full 17-character id, like the in-memory resume it
 * backs: a truncated one would match a live child that `getRecord` cannot see,
 * and reopen a duplicate of it.
 */

import { closeSync, openSync, readdirSync, readSync } from "node:fs";
import { dirname, join } from "node:path";

/** A child's saved conversation, as found next to its parent's session file. */
export interface SavedChild {
  /** The child's session file. */
  sessionFile: string;
  /** The agent type its session name records. */
  type: string;
  /** The full agent id the reopen takes back. */
  id: string;
}

/** Agent ids are 17 characters (`randomUUID().slice(0, 17)`). */
const ID_LENGTH = 17;
/** The child's session name records the first 8 characters of its id. */
const NAME_ID_CHARS = 8;
/** The session header and name come before any message; this much of a file holds them. */
const HEAD_BYTES = 256 * 1024;

function head(file: string): string {
  const fd = openSync(file, "r");
  try {
    const buffer = Buffer.alloc(HEAD_BYTES);
    const read = readSync(fd, buffer, 0, HEAD_BYTES, 0);
    return buffer.subarray(0, read).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

function parseLine(line: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** The child session's header and its latest `<type>#<id8>` name, from the head of the file. */
function childOf(file: string, parentSessionFile: string): { type: string; idChars: string } | undefined {
  let text: string;
  try {
    text = head(file);
  } catch {
    return undefined;
  }
  const lines = text.split("\n");
  const header = parseLine(lines[0] ?? "");
  if (header?.type !== "session" || header.parentSession !== parentSessionFile) return undefined;
  let named: { type: string; idChars: string } | undefined;
  for (const line of lines.slice(1)) {
    if (!line.includes('"session_info"')) continue;
    const entry = parseLine(line);
    const match = typeof entry?.name === "string" ? /^(.+)#([0-9a-f]{8})$/.exec(entry.name) : null;
    if (entry?.type === "session_info" && match) named = { type: match[1], idChars: match[2] };
  }
  return named;
}

/**
 * The saved conversation of the child `ref` names — its full 17-character id,
 * matched against the 8 characters the session name records — among the sessions
 * next to `parentSessionFile` whose header names that file as their parent.
 * `"ambiguous"` when several fit.
 */
export function findSavedChild(parentSessionFile: string | undefined, ref: string): SavedChild | "ambiguous" | undefined {
  if (parentSessionFile === undefined || ref.length !== ID_LENGTH) return undefined;
  const dir = dirname(parentSessionFile);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return undefined;
  }
  const idChars = ref.slice(0, NAME_ID_CHARS);
  const found: SavedChild[] = [];
  for (const name of names) {
    if (!name.endsWith(".jsonl")) continue;
    const file = join(dir, name);
    if (file === parentSessionFile) continue;
    const child = childOf(file, parentSessionFile);
    if (child?.idChars === idChars) found.push({ sessionFile: file, type: child.type, id: ref });
  }
  if (found.length > 1) return "ambiguous";
  return found.length === 1 ? found[0] : undefined;
}
