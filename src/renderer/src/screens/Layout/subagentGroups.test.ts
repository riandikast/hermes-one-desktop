import { describe, expect, it } from "vitest";
import { isRunningSubagent, nestSubagents, pageTopLevel, subagentLabel } from "./subagentGroups";

const row = (id: string, parentSessionId: string | null = null, endedAt?: number | null) => ({
  id,
  parentSessionId,
  endedAt,
});

// @lat: [[sidebar-navigation#Sidebar recent sessions#Subagent groups]]
describe("nestSubagents", () => {
  it("nests loaded children under their parent and keeps order", () => {
    const { topLevel, childrenByParent } = nestSubagents([
      row("c2", "p"),
      row("c1", "p"),
      row("p"),
      row("other"),
    ]);
    expect(topLevel.map((s) => s.id)).toEqual(["p", "other"]);
    expect(childrenByParent.get("p")?.map((s) => s.id)).toEqual(["c2", "c1"]);
  });

  it("keeps orphans (parent not loaded) top-level", () => {
    const { topLevel, childrenByParent } = nestSubagents([row("c", "missing")]);
    expect(topLevel.map((s) => s.id)).toEqual(["c"]);
    expect(childrenByParent.size).toBe(0);
  });

  it("nests under a known parent that renders elsewhere (pinned)", () => {
    const { topLevel, childrenByParent } = nestSubagents([row("c", "pinned")], ["pinned"]);
    expect(topLevel).toEqual([]);
    expect(childrenByParent.get("pinned")?.map((s) => s.id)).toEqual(["c"]);
  });

  it("flattens grandchildren onto the top-most loaded ancestor", () => {
    const { childrenByParent } = nestSubagents([row("g", "c"), row("c", "p"), row("p")]);
    expect(childrenByParent.get("p")?.map((s) => s.id)).toEqual(["g", "c"]);
    expect(childrenByParent.has("c")).toBe(false);
  });

  it("survives a parent cycle", () => {
    const { topLevel } = nestSubagents([row("a", "b"), row("b", "a")]);
    // No real root: both stay visible top-level instead of hiding each other.
    expect(topLevel.map((s) => s.id)).toEqual(["a", "b"]);
  });
});

describe("subagent row helpers", () => {
  it("treats only an explicit null ended_at as running", () => {
    expect(isRunningSubagent(row("c", "p", null))).toBe(true);
    expect(isRunningSubagent(row("c", "p", 123))).toBe(false);
    expect(isRunningSubagent(row("c", "p"))).toBe(false);
    expect(isRunningSubagent(row("p", null, null))).toBe(false);
  });

  it("strips the agent's 'Subagent:' title prefix", () => {
    expect(subagentLabel("Subagent: Fix the installer")).toBe("Fix the installer");
    expect(subagentLabel("Push committed changes")).toBe("Push committed changes");
  });
});

describe("pageTopLevel", () => {
  it("pulls a parent's older agents into the page and reports the raw offset", () => {
    const list = [row("p"), row("a"), row("b"), row("c1", "p"), row("c"), row("c2", "p")];
    const { rows, consumed } = pageTopLevel(list, 2);
    expect(rows.map((s) => s.id)).toEqual(["p", "c1", "c2", "a"]);
    // Next page starts right after "a", so "b" is not skipped.
    expect(consumed).toBe(2);
  });

  it("consumes the whole list when it fits", () => {
    const list = [row("p"), row("c", "p")];
    expect(pageTopLevel(list, 30)).toEqual({ rows: list, consumed: 2 });
  });
});
