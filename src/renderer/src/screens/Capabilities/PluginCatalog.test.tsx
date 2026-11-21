// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../components/useI18n", () => ({
  useI18n: () => ({ t: (key: string) => key, locale: "en", setLocale: () => {} }),
}));
vi.mock("../../components/AgentMarkdown", () => ({
  AgentMarkdown: ({ content }: { content: string }) => <pre>{content}</pre>,
}));
vi.mock("../../components/OrbLoader", () => ({
  OrbLoader: () => <div data-testid="orb-loader" />,
}));

import Capabilities from "./Capabilities";

const CATALOG = {
  fetchedAt: new Date().toISOString(),
  stale: false,
  entries: [
    {
      name: "mem0",
      summary: "Mem0 memory provider.",
      description: "Mem0 memory provider — server-side fact extraction.",
      tier: "community",
      category: "memory",
      maintainer: "mem0ai",
      repo: "https://github.com/mem0ai/mem0",
      sha: "a".repeat(40),
      subdir: "",
      version: "1.3.0",
      image: "",
      docsUrl: "https://github.com/mem0ai/mem0",
      stars: 69283,
      updatedAt: "2026-10-06T04:17:19-07:00",
    },
    {
      name: "blender",
      summary: "Official Blender tools.",
      description: "Drive Blender from the agent.",
      tier: "official",
      category: "creative",
      maintainer: "NousResearch",
      repo: "https://github.com/NousResearch/blender-plugin",
      sha: "b".repeat(40),
      subdir: "",
      version: "0.9.0",
      image: "",
      docsUrl: "",
      stars: 1200,
      updatedAt: "2026-11-01T00:00:00Z",
    },
  ],
};

const INSTALLED = {
  plugins: [
    {
      name: "mem0",
      key: "user:mem0",
      version: "1.2.0",
      description: "Installed mem0.",
      source: "git",
      status: "enabled",
      portable: true,
      installDir: "C:/p",
      hasDesktopHalf: false,
      servers: [],
      catalogName: "mem0",
      updateAvailable: false,
      tools: [],
    },
  ],
  userCount: 1,
  bundledCount: 0,
};

const managePlugin = vi.fn();

beforeEach(() => {
  managePlugin.mockReset().mockResolvedValue({ ok: true });
  window.hermesAPI = {
    getDashboardSkills: vi.fn(async () => []),
    getDashboardToolsets: vi.fn(async () => []),
    listMcpServers: vi.fn(async () => []),
    getHubSources: vi.fn(async () => null),
    listInstalledSkills: vi.fn(async () => []),
    getSkillContent: vi.fn(async () => ""),
    installSkill: vi.fn(async () => ({ success: true })),
    uninstallSkill: vi.fn(async () => ({ success: true })),
    listPlugins: vi.fn(async () => INSTALLED),
    managePlugin,
    getPluginCatalog: vi.fn(async () => CATALOG),
  } as unknown as typeof window.hermesAPI;
});

async function mount(): Promise<ReturnType<typeof render>> {
  const view = render(<Capabilities profile="default" />);
  // The Plugins tab opens on Installed management (the official tab split);
  // switch to the catalog browser half.
  fireEvent.click(view.container.querySelectorAll(".cap-tab")[2] as HTMLButtonElement);
  await screen.findByRole("tab", { name: "Catalog" });
  fireEvent.click(screen.getByRole("tab", { name: "Catalog" }));
  return view;
}

describe("Capabilities plugin catalog browser", () => {
  it("renders catalog cards with tier badges and the result count", async () => {
    await mount();
    expect(await screen.findByText("mem0")).toBeTruthy();
    expect(screen.getByText("blender")).toBeTruthy();
    expect(screen.getByText("2 of 2 plugins")).toBeTruthy();
    expect(screen.getAllByText("Community").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Official").length).toBeGreaterThan(0);
  });

  it("searches and filters by tier", async () => {
    await mount();
    await screen.findByText("blender");
    fireEvent.change(screen.getByLabelText("Search the plugin catalog"), {
      target: { value: "mem0" },
    });
    expect(screen.getByText("mem0")).toBeTruthy();
    expect(screen.queryByText("blender")).toBeNull();
    fireEvent.change(screen.getByLabelText("Search the plugin catalog"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Official" }));
    expect(screen.getByText("blender")).toBeTruthy();
    expect(screen.queryByText("mem0")).toBeNull();
  });

  it("installs from the card through the backend", async () => {
    await mount();
    await screen.findByText("blender");
    const card = screen.getByText("blender").closest("article") as HTMLElement;
    fireEvent.click(card.querySelector("button.btn") as HTMLButtonElement);
    await waitFor(() =>
      expect(managePlugin).toHaveBeenCalledWith(
        "install",
        { catalog_name: "blender", enable: true, force: false },
        "default",
      ),
    );
  });

  it("reinstalls with force from the detail dialog when already installed", async () => {
    await mount();
    await screen.findByText("mem0");
    fireEvent.click(screen.getByRole("button", { name: "mem0" }));
    fireEvent.click(await screen.findByLabelText("Force reinstall"));
    fireEvent.click(screen.getByRole("button", { name: "Reinstall" }));
    await waitFor(() =>
      expect(managePlugin).toHaveBeenCalledWith(
        "install",
        { catalog_name: "mem0", enable: true, force: true },
        "default",
      ),
    );
  });
});
