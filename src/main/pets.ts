import { readFile, realpath, stat } from "fs/promises";
import { extname, join, relative, isAbsolute } from "path";
import { getConfigValue } from "./config";
import { profileHome } from "./utils";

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
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(slug)) return null;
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
