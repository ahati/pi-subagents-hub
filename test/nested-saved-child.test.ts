import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findSavedChild } from "../src/nested-saved-child.js";

let dir: string;
let parent: string;

/** A pi session file: header, then the entries given. */
function session(name: string, header: Record<string, unknown>, ...entries: Record<string, unknown>[]): string {
  const file = join(dir, name);
  writeFileSync(file, [{ type: "session", version: 3, id: name, cwd: "/workspace", ...header }, ...entries].map((e) => JSON.stringify(e)).join("\n") + "\n");
  return file;
}
const named = (name: string) => ({ type: "session_info", name });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nested-saved-child-"));
  parent = session(
    "orchestrator.jsonl",
    { parentSession: "/sessions/main.jsonl" },
    named("kei-orchestrator#c3e58183"),
  );
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("findSavedChild", () => {
  it("finds this parent's child by its full 17-character id", () => {
    const file = session("child.jsonl", { parentSession: parent }, named("kei-implementer#2e152674"));

    expect(findSavedChild(parent, "2e152674-61da-4c4")).toEqual({ sessionFile: file, type: "kei-implementer", id: "2e152674-61da-4c4" });
  });

  it("refuses a truncated id, so a prefix of a live child cannot reopen a duplicate", () => {
    session("child.jsonl", { parentSession: parent }, named("kei-implementer#2e152674"));

    expect(findSavedChild(parent, "2e152674-61da-4c")).toBeUndefined();
    expect(findSavedChild(parent, "2e152674")).toBeUndefined();
    expect(findSavedChild(parent, "2e152674-61da-4c4x")).toBeUndefined();
  });

  it("takes the latest name, and ignores another parent's child and the parent itself", () => {
    session("other.jsonl", { parentSession: "/sessions/elsewhere.jsonl" }, named("kei-implementer#2e152674"));
    expect(findSavedChild(parent, "2e152674-61da-4c4")).toBeUndefined();
    expect(findSavedChild(parent, "c3e58183-0000-000")).toBeUndefined();

    const file = session("renamed.jsonl", { parentSession: parent }, named("scout#11111111"), named("kei-implementer#2e152674"));
    expect(findSavedChild(parent, "2e152674-61da-4c4")).toMatchObject({ sessionFile: file, type: "kei-implementer" });
  });

  it("refuses no parent file and two children with the same name", () => {
    session("a.jsonl", { parentSession: parent }, named("kei-implementer#2e152674"));
    expect(findSavedChild(undefined, "2e152674-61da-4c4")).toBeUndefined();

    session("b.jsonl", { parentSession: parent }, named("kei-implementer#2e152674"));
    expect(findSavedChild(parent, "2e152674-61da-4c4")).toBe("ambiguous");
  });
});
