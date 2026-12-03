import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const config: Record<string, string | null> = {};
let home = "";
vi.mock("./config", () => ({ getConfigValue: (key: string) => config[key] ?? null }));
vi.mock("./utils", () => ({ profileHome: () => home }));

const { getActivePet } = await import("./pets");

describe("getActivePet", () => {
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "pets-"));
    config["display.pet.enabled"] = "true";
    config["display.pet.slug"] = "cedar-bot";
    mkdirSync(join(home, "pets", "cedar-bot"), { recursive: true });
    writeFileSync(join(home, "pets", "cedar-bot", "pet.json"), JSON.stringify({ id: "cedar-bot", displayName: "Cedar Bot", spritesheetPath: "spritesheet.webp" }));
    writeFileSync(join(home, "pets", "cedar-bot", "spritesheet.webp"), Buffer.from("RIFFwebp"));
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  it("returns the selected pet's sheet as a data URL", async () => {
    await expect(getActivePet()).resolves.toEqual({
      slug: "cedar-bot",
      name: "Cedar Bot",
      spritesheet: `data:image/webp;base64,${Buffer.from("RIFFwebp").toString("base64")}`,
    });
  });

  it("is null when pets are off or the slug is unsafe", async () => {
    config["display.pet.enabled"] = "false";
    await expect(getActivePet()).resolves.toBeNull();
    config["display.pet.enabled"] = "true";
    config["display.pet.slug"] = "../cedar-bot";
    await expect(getActivePet()).resolves.toBeNull();
  });

  it("refuses a manifest that points outside the pet folder or at a non-image", async () => {
    writeFileSync(join(home, "secret.png"), "x");
    writeFileSync(join(home, "pets", "cedar-bot", "pet.json"), JSON.stringify({ spritesheetPath: "../../secret.png" }));
    await expect(getActivePet()).resolves.toBeNull();
    writeFileSync(join(home, "pets", "cedar-bot", "pet.json"), JSON.stringify({ spritesheetPath: "pet.json" }));
    await expect(getActivePet()).resolves.toBeNull();
  });
});
