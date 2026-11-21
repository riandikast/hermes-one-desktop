import { mkdir, readFile, writeFile } from "fs/promises";
import http from "http";
import https from "https";
import { join } from "path";
import {
  parsePluginCatalog,
  type PluginCatalogEntry,
  type PluginCatalogList,
} from "../shared/plugins";
import { profileHome } from "./utils";

/**
 * The curated plugin catalog feed for the Capabilities → Plugins browser.
 *
 * This is the SAME document the official desktop's catalog browser renders
 * (`nousresearch.github.io/.../plugins.json`; the public domain 301s without
 * CORS headers, which is why the fetch lives in the main process). A disk
 * cache lets the page open instantly and survive the docs host being down —
 * a stale feed is served with `stale: true` instead of an empty catalog.
 */

export const PLUGIN_CATALOG_URL =
  "https://nousresearch.github.io/hermes-agent/docs/api/plugins.json";
const FETCH_TIMEOUT_MS = 15_000;
/** A cached feed younger than this is served without a network round-trip. */
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;

type FetchLike = (
  url: string,
  timeoutMs: number,
) => Promise<{ status: number; body: string }>;

function defaultFetch(url: string, timeoutMs: number): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const mod = parsed.protocol === "https:" ? https : http;
    const req = mod.request(parsed, { method: "GET", timeout: timeoutMs }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        if ((res.statusCode ?? 500) >= 400) {
          reject(new Error(`Plugin catalog request failed (${res.statusCode})`));
          return;
        }
        resolve({ status: res.statusCode ?? 0, body });
      });
    });
    req.on("error", reject);
    req.on("timeout", () => {
      req.destroy(new Error("Plugin catalog request timed out"));
    });
    req.end();
  });
}

interface CatalogCache {
  fetchedAt: string;
  entries: PluginCatalogEntry[];
}

function cachePath(home: string): string {
  return join(home, "cache", "plugin-catalog.json");
}

async function readCache(home: string): Promise<CatalogCache | null> {
  try {
    const raw = await readFile(cachePath(home), "utf8");
    const parsed = JSON.parse(raw) as Partial<CatalogCache>;
    if (!Array.isArray(parsed.entries) || typeof parsed.fetchedAt !== "string") return null;
    return { fetchedAt: parsed.fetchedAt, entries: parsed.entries };
  } catch {
    return null;
  }
}

async function writeCache(home: string, entries: PluginCatalogEntry[]): Promise<void> {
  try {
    await mkdir(join(home, "cache"), { recursive: true });
    await writeFile(
      cachePath(home),
      JSON.stringify({ fetchedAt: new Date().toISOString(), entries }),
      "utf8",
    );
  } catch {
    /* cache is best-effort */
  }
}

export async function fetchPluginCatalog(options: {
  force?: boolean;
  home?: string;
  now?: () => number;
  fetchImpl?: FetchLike;
} = {}): Promise<PluginCatalogList> {
  const home = options.home ?? profileHome();
  const now = options.now ?? Date.now;
  const doFetch = options.fetchImpl ?? defaultFetch;
  const cached = await readCache(home);
  const fresh =
    cached !== null &&
    Number.isFinite(Date.parse(cached.fetchedAt)) &&
    now() - Date.parse(cached.fetchedAt) < CACHE_TTL_MS;
  if (cached && fresh && !options.force) {
    return { entries: cached.entries, fetchedAt: cached.fetchedAt, stale: false };
  }
  try {
    const res = await doFetch(PLUGIN_CATALOG_URL, FETCH_TIMEOUT_MS);
    const entries = parsePluginCatalog(JSON.parse(res.body));
    if (entries.length === 0) throw new Error("The plugin catalog feed was empty.");
    await writeCache(home, entries);
    return { entries, fetchedAt: new Date().toISOString(), stale: false };
  } catch (err) {
    if (cached) {
      return { entries: cached.entries, fetchedAt: cached.fetchedAt, stale: true };
    }
    throw new Error(
      `Could not load the plugin catalog: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}
