import { render } from "@testing-library/react";
import { expect, it } from "vitest";
import { ToolMascot, type PetSheet } from "./ToolMascot";

const codexPet: PetSheet = {
  slug: "cedar-bot",
  name: "Cedar Bot",
  spritesheet: "data:image/webp;base64,AA==",
  cols: 8,
  rows: 9,
  // idle, running-right, running-left, waving, jumping, failed, waiting, running, review
  frames: [6, 6, 6, 4, 5, 6, 6, 6, 6],
};

it.each([
  ["read", 8, 6],
  ["write", 7, 6],
  ["done", 3, 4],
  ["failed", 5, 6],
] as const)("plays the selected pet's %s row with its drawn frame count", (mood, row, frames) => {
  const { container } = render(<ToolMascot mood={mood} pet={codexPet} />);
  const sprite = container.querySelector<HTMLElement>(".tool-mascot-pet")!;
  expect(sprite.getAttribute("aria-hidden")).toBe("true");
  expect(sprite.dataset.pet).toBe("cedar-bot");
  const height = 56;
  const width = 192 * (height / 208);
  expect(sprite.style.backgroundPositionY).toBe(`${-row * height}px`);
  expect(sprite.style.getPropertyValue("--pet-strip")).toBe(`${-frames * width}px`);
  expect(sprite.style.animation).toContain(`steps(${frames})`);
  expect(container.querySelector("svg")).toBeNull();
});

it("maps moods onto legacy 8-row sheets", () => {
  const legacy: PetSheet = { ...codexPet, rows: 8, frames: [6, 6, 6, 6, 6, 6, 6, 6] };
  const { container } = render(<ToolMascot mood="read" pet={legacy} />);
  // legacy order: idle, wave, run, failed, review, jump, extra1, extra2
  expect(container.querySelector<HTMLElement>(".tool-mascot-pet")!.style.backgroundPositionY).toBe(`${-4 * 56}px`);
});

it("falls back to the built-in courier without a selected pet", () => {
  const { container } = render(<ToolMascot mood="write" pet={null} />);
  expect(container.querySelector("svg.tool-mascot")?.getAttribute("data-mood")).toBe("write");
});
