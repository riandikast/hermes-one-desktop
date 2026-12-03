import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const config: Record<string, string | null> = {};
let home = "";
vi.mock("./config", () => ({ getConfigValue: (key: string) => config[key] ?? null }));
vi.mock("./utils", () => ({ profileHome: () => home }));
const rpc = vi.fn();
vi.mock("./dashboard-rpc", () => ({ dashboardRpc: (...args: unknown[]) => rpc(...args) }));

const { getActivePet, getPetGallery, getPetThumb, selectPet } = await import("./pets");

describe("pet gallery RPCs", () => {
  it("normalizes pet.gallery and drops unsafe slugs", async () => {
    rpc.mockResolvedValueOnce({ enabled: true, active: "cedar-bot", pets: [
      { slug: "cedar-bot", displayName: "Cedar Bot", installed: true },
      { slug: "../evil", displayName: "x" },
      { slug: "boxcat", curated: true, spritesheetUrl: "https://x/b.webp" },
    ] });
    await expect(getPetGallery("work")).resolves.toEqual({ enabled: true, active: "cedar-bot", pets: [
      { slug: "cedar-bot", displayName: "Cedar Bot", installed: true, curated: false, spritesheetUrl: "" },
      { slug: "boxcat", displayName: "boxcat", installed: false, curated: true, spritesheetUrl: "https://x/b.webp" },
    ] });
    expect(rpc).toHaveBeenLastCalledWith("pet.gallery", {}, "work", 60_000);
  });

  it("validates slugs before pet.select and only forwards https thumb sources", async () => {
    await expect(selectPet("../x")).rejects.toThrow("Invalid pet");
    rpc.mockResolvedValue({ ok: true, dataUri: "data:image/png;base64,AA" });
    await expect(getPetThumb("boxcat", "file:///etc/passwd")).resolves.toBe("data:image/png;base64,AA");
    expect(rpc).toHaveBeenLastCalledWith("pet.thumb", { slug: "boxcat", url: "" }, undefined, 60_000);
  });
});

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
