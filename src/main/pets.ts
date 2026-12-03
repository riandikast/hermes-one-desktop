import { readFile, readdir, realpath, stat } from "fs/promises";
import { extname, join, relative, isAbsolute } from "path";
import { getConfigValue } from "./config";
import { dashboardRpc } from "./dashboard-rpc";
import { profileHome } from "./utils";

const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export interface ActivePet {
  slug: string;
  name: string;
  /** The petdex spritesheet as a data URL (192x208 frames; rows = states). */
  spritesheet: string;
}

const MIME: Record<string, string> = { ".webp": "image/webp", ".png": "image/png", ".gif": "image/gif" };
const MAX_SHEET_BYTES = 8 * 1024 * 1024;

/**
 * The pet selected through the official `display.pet` config (`hermes pets
 * select`, desktop pet gallery), or null when pets are off/not installed.
 * Read-only: never installs, selects or rewrites anything.
 */
export async function getActivePet(profile?: string): Promise<ActivePet | null> {
  if (getConfigValue("display.pet.enabled", profile) !== "true") return null;
  const slug = getConfigValue("display.pet.slug", profile)?.trim() ?? "";
  if (!SLUG.test(slug)) return null;
  const dir = join(profileHome(profile), "pets", slug);
  try {
    const manifest = JSON.parse(await readFile(join(dir, "pet.json"), "utf-8")) as Record<string, unknown>;
    const sheetName = typeof manifest.spritesheetPath === "string" ? manifest.spritesheetPath : "spritesheet.webp";
    const mime = MIME[extname(sheetName).toLowerCase()];
    if (!mime) return null;
    // The manifest is user-installed data: keep the sheet inside the pet folder.
    const root = await realpath(dir);
    const sheet = await realpath(join(dir, sheetName));
    const rel = relative(root, sheet);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) return null;
    if ((await stat(sheet)).size > MAX_SHEET_BYTES) return null;
    const name = typeof manifest.displayName === "string" && manifest.displayName.trim() ? manifest.displayName.trim() : slug;
    return { slug, name, spritesheet: `data:${mime};base64,${(await readFile(sheet)).toString("base64")}` };
  } catch {
    return null;
  }
}

export interface PetGalleryEntry {
  slug: string;
  displayName: string;
  installed: boolean;
  curated: boolean;
  spritesheetUrl: string;
}

export interface PetGallery {
  enabled: boolean;
  active: string;
  pets: PetGalleryEntry[];
  /** Set when the gateway could not be reached and only installed pets are listed. */
  degraded?: string;
}

/*
 * Gallery management goes through the gateway's own `pet.*` RPCs — the same
 * calls the official desktop's Appearance → Pet settings make — so installs,
 * config writes (`display.pet.enabled/slug`) and the petdex manifest stay owned
 * by the agent rather than reimplemented here.
 */
function assertSlug(slug: unknown): string {
  if (typeof slug !== "string" || !SLUG.test(slug)) throw new Error("Invalid pet");
  return slug;
}

/**
 * Installed pets straight from disk — the offline shape of `pet.gallery`.
 * Used when the gateway is unreachable so the picker still shows what exists.
 */
async function localPetGallery(profile?: string): Promise<PetGallery> {
  const slug = getConfigValue("display.pet.slug", profile)?.trim() ?? "";
  const pets: PetGalleryEntry[] = [];
  const dir = join(profileHome(profile), "pets");
  let names: string[] = [];
  try {
    names = (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    /* no pets dir */
  }
  for (const name of names) {
    if (!SLUG.test(name)) continue;
    try {
      const manifest = JSON.parse(await readFile(join(dir, name, "pet.json"), "utf-8")) as Record<string, unknown>;
      const sheet = typeof manifest.spritesheetPath === "string" ? manifest.spritesheetPath : "";
      if (!MIME[extname(sheet).toLowerCase()]) continue;
      pets.push({
        slug: name,
        displayName: typeof manifest.displayName === "string" && manifest.displayName.trim() ? manifest.displayName.trim() : name,
        installed: true,
        curated: false,
        spritesheetUrl: "",
      });
    } catch {
      /* unreadable pet folder */
    }
  }
  return { enabled: getConfigValue("display.pet.enabled", profile) === "true", active: slug, pets };
}

export async function getPetGallery(profile?: string): Promise<PetGallery> {
  let remote: PetGallery;
  try {
    remote = await remoteGallery(profile);
  } catch (error) {
    // Never dead: installed pets come from disk even with the gateway down.
    const local = await localPetGallery(profile);
    return { ...local, degraded: error instanceof Error && error.message ? error.message : "pet gallery unreachable" };
  }
  // The manifest fetch can fail server-side; installed pets still belong in the list.
  if (!remote.pets.some((pet) => pet.installed)) {
    const local = await localPetGallery(profile);
    const seen = new Set(remote.pets.map((pet) => pet.slug));
    return { ...remote, pets: [...remote.pets, ...local.pets.filter((pet) => !seen.has(pet.slug))] };
  }
  return remote;
}

async function remoteGallery(profile?: string): Promise<PetGallery> {
  const raw = await dashboardRpc<Record<string, unknown>>("pet.gallery", {}, profile, 60_000);
  const pets = (Array.isArray(raw?.pets) ? raw.pets : []).flatMap((item): PetGalleryEntry[] => {
    if (!item || typeof item !== "object") return [];
    const row = item as Record<string, unknown>;
    if (typeof row.slug !== "string" || !SLUG.test(row.slug)) return [];
    return [{
      slug: row.slug,
      displayName: typeof row.displayName === "string" && row.displayName.trim() ? row.displayName.trim() : row.slug,
      installed: row.installed === true,
      curated: row.curated === true,
      spritesheetUrl: typeof row.spritesheetUrl === "string" ? row.spritesheetUrl : "",
    }];
  });
  return { enabled: raw?.enabled === true, active: typeof raw?.active === "string" ? raw.active : "", pets };
}

/** Adopt a pet: the agent installs it when needed and turns pets on. */
export async function selectPet(slug: unknown, profile?: string): Promise<void> {
  await dashboardRpc("pet.select", { slug: assertSlug(slug) }, profile, 120_000);
}

export async function disablePet(profile?: string): Promise<void> {
  await dashboardRpc("pet.disable", {}, profile);
}

/** Cached first-frame thumbnail (installed sheet, else the gallery URL) as a data URI. */
export async function getPetThumb(slug: unknown, url: unknown, profile?: string): Promise<string | null> {
  const source = typeof url === "string" && /^https:\/\//.test(url) ? url : "";
  const raw = await dashboardRpc<Record<string, unknown>>("pet.thumb", { slug: assertSlug(slug), url: source }, profile, 60_000);
  return raw?.ok === true && typeof raw.dataUri === "string" && raw.dataUri.startsWith("data:image/png;base64,") ? raw.dataUri : null;
}
