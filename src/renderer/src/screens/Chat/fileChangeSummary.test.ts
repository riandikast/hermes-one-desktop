import { expect, it } from "vitest";
import { fileSummaryFooters, mergePromptFileChanges, promptFileChangeOwner, updatePromptFileSummary } from "./fileChangeSummary";
import type { ChatMessage, FileChange } from "./types";
import { isIncidentalChange, primaryFileChanges } from "./fileChangeSummary";

const change = (path: string, before: string | null, after: string | null): FileChange => ({ path, before, after, beforeKnown: true });
const prompt: ChatMessage = { id: "u1", role: "user", content: "edit files" };
const first: ChatMessage = { id: "answer1", role: "agent", content: "interim" };
const last: ChatMessage = { id: "answer2", role: "agent", content: "finished" };

it("upserts one stable chip per manual prompt, preserving the earliest baseline and latest result", () => {
  const initial = updatePromptFileSummary([prompt, first], [change("C:/repo/a.ts", "before", "middle")]);
  const chipId = initial.at(-1)!.id;
  const resumed: ChatMessage[] = [...initial, { id: "notice", role: "user", content: "[System: continue]" }, last];
  const final = updatePromptFileSummary(resumed, [change("c:\\repo\\a.ts", "middle", "after"), change("C:/repo/b.ts", null, "created")]);
  const chips = final.filter((row) => row.kind === "file_changes");
  expect(chips).toHaveLength(1);
  expect(chips[0]).toMatchObject({ id: chipId, changes: [change("C:/repo/a.ts", "before", "after"), change("C:/repo/b.ts", null, "created")] });
  const next = updatePromptFileSummary([...final, { ...prompt, id: "u2" }], [change("C:/repo/a.ts", "after", "new turn")]);
  expect(next.filter((row) => row.kind === "file_changes")).toHaveLength(2);
});

it("requires the exact prompt's canonical owner, even for identical prompt text", () => {
  const messages: ChatMessage[] = [prompt, { ...prompt, id: "u2", canonicalDbId: 42 }];
  expect(promptFileChangeOwner(messages, "u1")).toBeNull();
  expect(promptFileChangeOwner(messages, "u2")).toBe(42);
  expect(promptFileChangeOwner([{ ...prompt, id: "db-30" }], "db-30")).toBe(30);
  expect(promptFileChangeOwner([{ ...prompt, id: "db--30" }], "db--30")).toBeNull();
});

it("adds a late child's summary to its spawning prompt, never the current one", () => {
  const next: ChatMessage[] = [prompt, first, { ...prompt, id: "u2", content: "no edits" }, last];
  const updated = updatePromptFileSummary(next, [change("child", "old", "new")], "u1");
  expect(updated.map((row) => row.id)).toEqual(["u1", "answer1", "fc-u1", "u2", "answer2"]);
  expect(fileSummaryFooters(updated, false).filter((row) => row.kind === "file_changes")).toHaveLength(1);
  expect(updatePromptFileSummary(next, [change("ignored", "old", "new")], "missing")).toBe(next);
});

it("keeps creation/deletion and empty-file baselines distinct from unknown snapshots", () => {
  expect(mergePromptFileChanges([change("a", null, "created")], [change("a", "created", null)])[0]).toMatchObject({ before: null, after: null, beforeKnown: true });
  expect(mergePromptFileChanges([change("a", "", "middle")], [change("a", "middle", "after")])[0].before).toBe("");
});

it("moves chips to the prompt footer, hides only the active footer, and leaves source history untouched", () => {
  const a = change("a", "before", "middle");
  const b = change("a", "middle", "after");
  const messages: ChatMessage[] = [prompt, first, { id: "fc1", kind: "file_changes", role: "agent", changes: [a] },
    { id: "notice", role: "user", content: "[System: continue]" }, last,
    { id: "fc2", kind: "file_changes", role: "agent", changes: [b] }];
  const settled = fileSummaryFooters(messages, false);
  expect(settled.map((row) => row.id)).toEqual(["u1", "answer1", "notice", "answer2", "fc1"]);
  expect(settled.at(-1)).toMatchObject({ changes: [change("a", "before", "after")] });
  expect(fileSummaryFooters(messages, true).some((row) => row.kind === "file_changes")).toBe(false);
  const next: ChatMessage[] = [...messages, { ...prompt, id: "u2" }, last];
  expect(fileSummaryFooters(next, true).filter((row) => row.kind === "file_changes")).toHaveLength(1);
  expect(messages.filter((row) => row.kind === "file_changes")).toHaveLength(2);
});

it("merges tool-result snapshots into the prompt footer but hides it mid-stream", () => {
  const messages: ChatMessage[] = [prompt, { ...first, fileChanges: [change("a", "before", "after")] },
    { id: "tool", role: "agent", kind: "tool_result", name: "patch", callId: "t", content: "ok", fileChanges: [change("b", null, "new")] }, last];
  expect(fileSummaryFooters(messages, false).at(-1)).toMatchObject({ kind: "file_changes", changes: [change("a", "before", "after"), change("b", null, "new")] });
  expect(fileSummaryFooters(messages, true).some((row) => row.kind === "file_changes")).toBe(false);
});

describe("incidental file changes", () => {
  const created = (path: string): FileChange => ({ path, before: null, beforeKnown: true, after: "x" });
  const edited = (path: string): FileChange => ({ path, before: "a", beforeKnown: true, after: "b" });

  it("hides agent-created helper scripts and scratch-directory files", () => {
    expect(isIncidentalChange(created("C:/repo/probe_fix.py"))).toBe(true);
    expect(isIncidentalChange(created("C:/repo/run.ps1"))).toBe(true);
    expect(isIncidentalChange(created("C:/repo/scratch/check.mjs"))).toBe(true);
    expect(isIncidentalChange(edited("C:/Users/me/AppData/Local/Temp/out.txt"))).toBe(true);
    expect(isIncidentalChange(edited("C:/Users/me/AppData/Local/hermes/cache/scratch/a.ts"))).toBe(true);
    expect(isIncidentalChange(edited("/tmp/probe.txt"))).toBe(true);
  });

  it("keeps edits to existing scripts, new source files and knowledge files", () => {
    expect(isIncidentalChange(edited("C:/repo/tools/build.py"))).toBe(false);
    expect(isIncidentalChange(created("C:/repo/src/feature.ts"))).toBe(false);
    expect(isIncidentalChange(edited("C:/Users/me/.hermes/knowledge/Rules.md"))).toBe(false);
    expect(isIncidentalChange(edited("C:/tmp/hd/src/a.ts"))).toBe(false);
    // Unknown baseline: cannot prove the agent created it.
    expect(isIncidentalChange({ path: "C:/repo/x.py", before: null, after: "x" })).toBe(false);
  });

  it("falls back to every change when all of them are incidental", () => {
    const only = [created("C:/repo/a.py")];
    expect(primaryFileChanges(only)).toBe(only);
    expect(primaryFileChanges([...only, edited("C:/repo/b.ts")]).map((c) => c.path)).toEqual(["C:/repo/b.ts"]);
  });
});
