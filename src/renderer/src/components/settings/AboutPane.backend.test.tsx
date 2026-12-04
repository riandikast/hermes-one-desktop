// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import AboutPane from "./AboutPane";
const settings: Record<string, unknown> = { hermesVersion: "v1", hermesHome: "install", parsedVersion: { version: "1", updateInfo: null }, appVersion: "1" };
vi.mock("./SettingsDataContext", () => ({ useSettings: () => settings }));
vi.mock("../useI18n", () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock("../../screens/Settings/ConfigHealth", () => ({ ConfigHealth: () => null }));
vi.mock("./DesktopReleasePicker", () => ({ default: () => null }));
vi.mock("../common/BrandLogo", () => ({ default: () => null }));
beforeEach(() => {
  delete settings.updateLog; delete settings.updating;
  Object.assign(window, { hermesAPI: { checkBackendUpdate: vi.fn(), openExternal: vi.fn(), getBackendChangelog: vi.fn(), getDesktopReleaseNotes: vi.fn() } });
});
it.each(["available", "ahead", "diverged", "unknown", "current"] as const)("uses authoritative %s status instead of missing CLI update text", async (status) => {
  vi.mocked(window.hermesAPI.checkBackendUpdate).mockResolvedValue({ status, detail: `proof: ${status}` });
  render(<AboutPane />);
  await screen.findByText(`proof: ${status}`);
  expect(screen.queryByText("settings.statusUpToDate") !== null).toBe(status === "current");
  expect(screen.queryByRole("button", { name: "settings.updateEngine" }) !== null).toBe(status === "available");
  const source = screen.getByRole("link", { name: "https://github.com/NousResearch/hermes-agent" });
  fireEvent.click(source);
  expect(window.hermesAPI.openExternal).toHaveBeenCalledWith("https://github.com/NousResearch/hermes-agent");
  expect(screen.getByText("riandikast/hermes-one-desktop")).toBeTruthy();
});
it("exposes a failed check and retry instead of declaring latest", async () => {
  vi.mocked(window.hermesAPI.checkBackendUpdate).mockRejectedValue(new Error("offline"));
  render(<AboutPane />);
  await screen.findByText("Unknown");
  expect(screen.queryByText("settings.statusUpToDate")).toBeNull();
  fireEvent.click(screen.getAllByRole("button", { name: "settings.checkForUpdates" })[0]);
  expect(window.hermesAPI.checkBackendUpdate).toHaveBeenCalledTimes(2);
});

it("shows streamed engine update output in a terminal log", async () => {
  // @lat: [[backend-update#Engine update progress#Engine update log is visible]]
  vi.mocked(window.hermesAPI.checkBackendUpdate).mockResolvedValue({ status: "current", detail: "ok" });
  Object.assign(settings, { updating: true, updateLog: "Fetching updates... Pulling" });
  render(<AboutPane />);
  expect(screen.getByRole("log", { name: "Engine update output" }).textContent).toContain("Pulling");
});
it("loads changelogs on open and falls back when offline", async () => {
  // @lat: [[backend-update#Update changelogs#Changelogs load on demand]]
  const installed = "a".repeat(40), latest = "b".repeat(40);
  vi.mocked(window.hermesAPI.checkBackendUpdate).mockResolvedValue({ status: "available", detail: "upd", installed, latest });
  vi.mocked(window.hermesAPI.getBackendChangelog).mockResolvedValue("- **engine fix**");
  vi.mocked(window.hermesAPI.getDesktopReleaseNotes).mockRejectedValue(new Error("offline"));
  const { container } = render(<AboutPane />);
  await screen.findByText("upd");
  const [engine, desktop] = container.querySelectorAll("details");
  expect(window.hermesAPI.getBackendChangelog).not.toHaveBeenCalled();
  engine.open = true; fireEvent(engine, new Event("toggle"));
  await screen.findByText("engine fix");
  expect(window.hermesAPI.getBackendChangelog).toHaveBeenCalledWith(installed, latest);
  desktop.open = true; fireEvent(desktop, new Event("toggle"));
  await screen.findByText(/Changelog unavailable/);
});
