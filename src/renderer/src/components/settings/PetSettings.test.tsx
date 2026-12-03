import { fireEvent, screen, waitFor } from "@testing-library/react";
import { renderWithI18n as render } from "../../test/renderWithI18n";
import { beforeEach, expect, it, vi } from "vitest";
import PetSettings from "./PetSettings";

const api = {
  getPetGallery: vi.fn(),
  selectPet: vi.fn(),
  disablePet: vi.fn(),
  getPetThumb: vi.fn(),
  getActivePet: vi.fn(),
};
const changed = vi.fn();

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  api.getPetGallery.mockResolvedValue({
    enabled: true,
    active: "cedar-bot",
    pets: [
      { slug: "boxcat", displayName: "Box Cat", installed: false, curated: true, spritesheetUrl: "https://x/boxcat.webp" },
      { slug: "cedar-bot", displayName: "Cedar Bot", installed: true, curated: false, spritesheetUrl: "" },
      { slug: "courier", displayName: "Courier", installed: true, curated: false, spritesheetUrl: "" },
    ],
  });
  api.getPetThumb.mockResolvedValue(null);
  api.selectPet.mockResolvedValue(undefined);
  api.disablePet.mockResolvedValue(undefined);
  Object.assign(window, { hermesAPI: { ...window.hermesAPI, ...api } });
  window.addEventListener("hermes-pet-changed", changed);
  changed.mockReset();
});

it("lists the active pet first, then installed, then the gallery", async () => {
  render(<PetSettings profile="work" />);
  const cards = await screen.findAllByRole("listitem");
  expect(cards.map((card) => card.textContent)).toEqual(["Cedar Bot", "CourierInstalled", "Box Cat"]);
  expect(cards[0]).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("checkbox", { name: "Pet" })).toBeChecked();
  expect(api.getPetGallery).toHaveBeenCalledWith("work");
});

it("adopts a gallery pet through pet.select and refreshes the mascot", async () => {
  render(<PetSettings profile="work" />);
  fireEvent.click(await screen.findByRole("listitem", { name: /Box Cat/ }));
  await waitFor(() => expect(api.selectPet).toHaveBeenCalledWith("boxcat", "work"));
  await waitFor(() => expect(screen.getByRole("listitem", { name: /Box Cat/ })).toHaveAttribute("aria-pressed", "true"));
  expect(changed).toHaveBeenCalledTimes(1);
});

it("turns pets off and back on with the previously active pet", async () => {
  render(<PetSettings />);
  const toggle = await screen.findByRole("checkbox", { name: "Pet" });
  await waitFor(() => expect(toggle).not.toBeDisabled());
  fireEvent.click(toggle);
  await waitFor(() => expect(api.disablePet).toHaveBeenCalledWith(undefined));
  await waitFor(() => expect(toggle).not.toBeChecked());
  fireEvent.click(toggle);
  await waitFor(() => expect(api.selectPet).toHaveBeenCalledWith("cedar-bot", undefined));
});

it("degrades to installed pets with the real reason when the gateway is down", async () => {
  api.getPetGallery.mockResolvedValueOnce({
    enabled: true,
    active: "cedar-bot",
    degraded: "Hermes dashboard could not be started.",
    pets: [{ slug: "cedar-bot", displayName: "Cedar Bot", installed: true, curated: false, spritesheetUrl: "" }],
  });
  render(<PetSettings />);
  await screen.findByText(/Showing installed pets/);
  expect(screen.getByText(/Hermes dashboard could not be started/)).toBeInTheDocument();
  expect(screen.getByRole("listitem", { name: /Cedar Bot/ })).toBeInTheDocument();
});

it("asks for a rebuild when the bridge predates pets", async () => {
  const { getPetGallery: _gone, ...rest } = api;
  Object.assign(window, { hermesAPI: rest });
  render(<PetSettings />);
  await screen.findByText("Pets need a Hermes rebuild and restart to appear here.");
});

it("surfaces the backend's own adoption error", async () => {
  api.selectPet.mockRejectedValueOnce(new Error("petdex is unreachable"));
  render(<PetSettings />);
  fireEvent.click(await screen.findByRole("listitem", { name: /Box Cat/ }));
  await screen.findByText("petdex is unreachable");
});

it("filters by name and reports an unreachable backend", async () => {
  const view = render(<PetSettings />);
  await screen.findAllByRole("listitem");
  fireEvent.change(screen.getByRole("searchbox", { name: "Search pets" }), { target: { value: "cour" } });
  expect(screen.getAllByRole("listitem").map((card) => card.querySelector(".pet-card-name")?.textContent)).toEqual(["Courier"]);
  view.unmount();
  api.getPetGallery.mockRejectedValue(new Error("down"));
  render(<PetSettings />);
  await screen.findByText("Pets are unavailable until Hermes is running.");
});
