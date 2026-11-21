import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fetchPluginCatalog, PLUGIN_CATALOG_URL } from "./plugin-catalog";

const FEED = [
  {
    name: "mem0",
    description: "Mem0 memory provider — server-side fact extraction. More text.",
    repo: "https://github.com/mem0ai/mem0",
    sha: "43849c6e9d4d773b83a8144b6373aedc67241a5d",
    tier: "community",
    category: "memory",
    maintainer: "mem0ai",
    version: "1.3.0",
    stars: 69283,
  },
  { name: "mem0", description: "duplicate row is dropped" },
  { description: "no name, dropped" },
];

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "plugin-catalog-"));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

function okFeed(): { status: number; body: string } {
  return { status: 200, body: JSON.stringify(FEED) };
}

describe("fetchPluginCatalog", () => {
  it("parses the feed, dedupes by name, and writes the disk cache", async () => {
    const list = await fetchPluginCatalog({ home, fetchImpl: async () => okFeed() });
    expect(list.entries).toHaveLength(1);
    expect(list.entries[0].name).toBe("mem0");
    expect(list.entries[0].summary).toContain("Mem0 memory provider");
    expect(list.stale).toBe(false);
    const cached = JSON.parse(readFileSync(join(home, "cache", "plugin-catalog.json"), "utf8"));
    expect(cached.entries).toHaveLength(1);
  });

  it("serves a fresh cache without hitting the network", async () => {
    let calls = 0;
    await fetchPluginCatalog({ home, fetchImpl: async () => { calls += 1; return okFeed(); } });
    const second = await fetchPluginCatalog({ home, fetchImpl: async () => { calls += 1; return okFeed(); } });
    expect(calls).toBe(1);
    expect(second.entries[0].name).toBe("mem0");
    expect(second.stale).toBe(false);
  });

  it("revalidates a stale cache when force is set", async () => {
    await fetchPluginCatalog({ home, fetchImpl: async () => okFeed() });
    const updated = await fetchPluginCatalog({
      home,
      force: true,
      fetchImpl: async () => ({
        status: 200,
        body: JSON.stringify([{ name: "fresh", description: "Fresh row." }]),
      }),
    });
    expect(updated.entries[0].name).toBe("fresh");
  });

  it("falls back to a stale cache when the feed is unreachable", async () => {
    await fetchPluginCatalog({ home, fetchImpl: async () => okFeed() });
    const stale = await fetchPluginCatalog({
      home,
      force: true,
      fetchImpl: async () => { throw new Error("offline"); },
    });
    expect(stale.stale).toBe(true);
    expect(stale.entries[0].name).toBe("mem0");
  });

  it("reports the feed failure when there is no cache at all", async () => {
    await expect(
      fetchPluginCatalog({ home, fetchImpl: async () => { throw new Error("offline"); } }),
    ).rejects.toThrow("Could not load the plugin catalog");
  });

  it("targets the same feed document as the official desktop", () => {
    expect(PLUGIN_CATALOG_URL).toBe(
      "https://nousresearch.github.io/hermes-agent/docs/api/plugins.json",
    );
  });

  it("writes malformed cache entries off", async () => {
    mkdirSync(join(home, "cache"), { recursive: true });
    writeFileSync(join(home, "cache", "plugin-catalog.json"), "{broken", "utf8");
    const list = await fetchPluginCatalog({ home, fetchImpl: async () => okFeed() });
    expect(list.entries).toHaveLength(1);
  });
});
