// @vitest-environment jsdom
//
// The Appearance pane's auto-expand toggles. `Auto-expand tool calls` is the
// counterpart to `Auto-expand reasoning`, so the two are asserted together: the
// value must persist under its OWN key, and toggling one must not disturb the
// other.

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AppearancePane from "./AppearancePane";
import { ThemeProvider } from "../ThemeProvider";
import { FontProvider } from "../FontProvider";
import { I18nProvider } from "../I18nProvider";

beforeEach(() => {
  localStorage.clear();
  // ThemeProvider reads the prefers-color-scheme media query; jsdom has no
  // matchMedia, so stub a minimal listener-capable implementation.
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
  (window as unknown as { hermesAPI: unknown }).hermesAPI = {
    getGpuStatus: vi.fn().mockResolvedValue({
      preference: "auto",
      bootPreference: "auto",
      reason: "ok",
    }),
    setGpuPreference: vi.fn().mockResolvedValue(true),
    listSystemFonts: vi.fn().mockResolvedValue([]),
    relaunchApp: vi.fn(),
    getPetGallery: vi.fn().mockResolvedValue({ enabled: false, active: "", pets: [] }),
  };
});

function renderPane(): void {
  render(
    <I18nProvider>
      <ThemeProvider>
        <FontProvider>
          <AppearancePane />
        </FontProvider>
      </ThemeProvider>
    </I18nProvider>,
  );
}

/** The checkbox belonging to a settings row identified by its label text. */
function toggleFor(label: string): HTMLInputElement {
  const labelEl = [...document.querySelectorAll(".settings-row-label")].find(
    (el) => el.textContent?.trim() === label,
  );
  if (!labelEl) throw new Error(`no settings row labelled "${label}"`);
  const input = labelEl
    .closest(".settings-row")
    ?.querySelector<HTMLInputElement>("input[type=checkbox]");
  if (!input) throw new Error(`no toggle in row "${label}"`);
  return input;
}

describe("Appearance pane — auto-expand toggles", () => {
  it("renders the Auto-expand tool calls toggle", async () => {
    renderPane();
    await waitFor(() =>
      expect(
        screen.getByText("Auto-expand tool calls"),
      ).toBeDefined(),
    );
  });

  it("defaults to off", () => {
    renderPane();
    expect(toggleFor("Auto-expand tool calls").checked).toBe(false);
    expect(toggleFor("Auto-expand reasoning").checked).toBe(false);
  });

  it("persists tool-call expansion under its own key", () => {
    renderPane();
    fireEvent.click(toggleFor("Auto-expand tool calls"));

    expect(localStorage.getItem("hermes.autoExpandToolCalls")).toBe("true");
    // Must not write the reasoning key.
    expect(localStorage.getItem("hermes.autoExpandReasoning")).toBeNull();
    expect(toggleFor("Auto-expand tool calls").checked).toBe(true);
  });

  it("broadcasts a change so open tool rows re-read the setting", () => {
    renderPane();
    const heard: string[] = [];
    const listener = (): void => {
      heard.push("tool-calls");
    };
    window.addEventListener("hermes-auto-expand-tool-calls-changed", listener);
    try {
      fireEvent.click(toggleFor("Auto-expand tool calls"));
    } finally {
      window.removeEventListener(
        "hermes-auto-expand-tool-calls-changed",
        listener,
      );
    }
    expect(heard).toEqual(["tool-calls"]);
  });

  it("does not disturb the reasoning toggle", () => {
    renderPane();
    fireEvent.click(toggleFor("Auto-expand reasoning"));
    expect(localStorage.getItem("hermes.autoExpandReasoning")).toBe("true");

    fireEvent.click(toggleFor("Auto-expand tool calls"));

    // Both on, independently.
    expect(localStorage.getItem("hermes.autoExpandReasoning")).toBe("true");
    expect(localStorage.getItem("hermes.autoExpandToolCalls")).toBe("true");
    expect(toggleFor("Auto-expand reasoning").checked).toBe(true);
  });

  it("reflects a previously saved value on mount", async () => {
    localStorage.setItem("hermes.autoExpandToolCalls", "true");
    renderPane();
    await waitFor(() =>
      expect(toggleFor("Auto-expand tool calls").checked).toBe(true),
    );
  });

  it("turns back off and clears the stored value", () => {
    localStorage.setItem("hermes.autoExpandToolCalls", "true");
    renderPane();
    fireEvent.click(toggleFor("Auto-expand tool calls"));
    expect(localStorage.getItem("hermes.autoExpandToolCalls")).toBe("false");
    expect(toggleFor("Auto-expand tool calls").checked).toBe(false);
  });
});

describe("Appearance pane — tool calls animation", () => {
  it("defaults off directly below Auto-expand tool calls with an accessible checkbox", () => {
    renderPane();
    const toggle = screen.getByRole("checkbox", {
      name: "Tool calls animation",
    }) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    const labels = [...document.querySelectorAll(".settings-row-label")].map(
      (el) => el.textContent?.trim(),
    );
    expect(labels.indexOf("Tool calls animation")).toBe(
      labels.indexOf("Auto-expand tool calls") + 1,
    );
    expect(
      screen.getByText(
        "Show a read-only animated file tool preview during generation",
      ),
    ).toBeDefined();
  });

  it("persists checkbox interaction independently of auto-expansion", () => {
    renderPane();
    const toggle = screen.getByRole("checkbox", {
      name: "Tool calls animation",
    }) as HTMLInputElement;
    fireEvent.click(toggle);
    expect(toggle.checked).toBe(true);
    expect(localStorage.getItem("hermes.toolCallsAnimation")).toBe("true");
    expect(localStorage.getItem("hermes.autoExpandToolCalls")).toBeNull();
    expect(localStorage.getItem("hermes.autoExpandReasoning")).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.checked).toBe(false);
    expect(localStorage.getItem("hermes.toolCallsAnimation")).toBe("false");
  });

  it("reflects the saved animation preference", () => {
    localStorage.setItem("hermes.toolCallsAnimation", "true");
    renderPane();
    expect(toggleFor("Tool calls animation").checked).toBe(true);
  });

  it("persists inline visualizations independently of the animation row", () => {
    renderPane();
    expect(
      screen.getByText(
        "Preview an HTML visualization the assistant emits in a sandboxed right-side panel",
      ),
    ).toBeDefined();
    const toggle = screen.getByRole("checkbox", {
      name: "Inline visualizations",
    }) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    fireEvent.click(toggle);
    expect(toggle.checked).toBe(true);
    expect(localStorage.getItem("hermes.inlineVisualizations")).toBe("true");
    expect(localStorage.getItem("hermes.toolCallsAnimation")).toBeNull();
    fireEvent.click(toggle);
    expect(localStorage.getItem("hermes.inlineVisualizations")).toBe("false");
  });

  it("shows storage failures without changing the checkbox and allows retry", () => {
    renderPane();
    const toggle = screen.getByRole("checkbox", {
      name: "Tool calls animation",
    }) as HTMLInputElement;
    const save = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("Storage unavailable");
    });
    try {
      fireEvent.click(toggle);
      expect(toggle.checked).toBe(false);
      expect(localStorage.getItem("hermes.toolCallsAnimation")).toBeNull();
      expect(
        screen.getByText("Could not save tool calls animation preference."),
      ).toBeDefined();
    } finally {
      save.mockRestore();
    }

    fireEvent.click(toggle);
    expect(toggle.checked).toBe(true);
    expect(localStorage.getItem("hermes.toolCallsAnimation")).toBe("true");
    expect(
      screen.queryByText("Could not save tool calls animation preference."),
    ).toBeNull();
  });
});

describe("Appearance pane — terminal shell row", () => {
  // The row is USELESS if the main process has no preference IPC: `terminalShell`
  // stays null and the row hides itself. So the tests supply the bridge.
  function withTerminalApi(preference: "powershell" | "cmd"): void {
    (window as unknown as { hermesAPI: Record<string, unknown> }).hermesAPI = {
      ...((window as unknown as { hermesAPI: Record<string, unknown> }).hermesAPI ?? {}),
      getTerminalPreference: vi.fn().mockResolvedValue(preference),
      setTerminalPreference: vi.fn().mockResolvedValue(true),
    };
  }

  /** The segmented control inside the row carrying `label`. */
  function segButtonsFor(label: string): HTMLButtonElement[] {
    const labelEl = [...document.querySelectorAll(".settings-row-label")].find(
      (el) => el.textContent?.trim() === label,
    );
    if (!labelEl) throw new Error(`no settings row labelled "${label}"`);
    return [
      ...(labelEl
        .closest(".settings-row")
        ?.querySelectorAll<HTMLButtonElement>(".settings-seg-btn") ?? []),
    ];
  }

  it("renders above the rounded-corners toggle", async () => {
    withTerminalApi("powershell");
    renderPane();
    await waitFor(() =>
      expect(segButtonsFor("Windows terminal shell")).toHaveLength(2),
    );

    // Order matters: the user asked for this row ABOVE rounded corners.
    const group = document.querySelector(".settings-group");
    const labels = [...(group?.querySelectorAll(".settings-row-label") ?? [])].map(
      (el) => el.textContent?.trim(),
    );
    expect(labels.indexOf("Windows terminal shell")).toBe(0);
    expect(labels.indexOf("Window terminal style")).toBe(1);
    expect(labels.indexOf("Rounded corners")).toBe(2);
  });

  it("places Font size directly above the interface font row", async () => {
    withTerminalApi("powershell");
    renderPane();
    await waitFor(() => expect(segButtonsFor("Font size")).toHaveLength(4));

    // The user asked for the size control ABOVE the Font (family) row.
    const group = document.querySelector(".settings-group");
    const labels = [...(group?.querySelectorAll(".settings-row-label") ?? [])].map(
      (el) => el.textContent?.trim(),
    );
    expect(labels.indexOf("Font size")).toBe(labels.indexOf("Font") - 1);
  });

  it("scales text only and remembers the choice", async () => {
    withTerminalApi("powershell");
    renderPane();
    await waitFor(() => expect(segButtonsFor("Font size")).toHaveLength(4));

    fireEvent.click(segButtonsFor("Font size")[2]); // Large
    await waitFor(() =>
      expect(
        document.documentElement.style.getPropertyValue("--font-scale"),
      ).toBe("1.15"),
    );
    expect(localStorage.getItem("hermes.fontSize")).toBe("large");
    expect(
      segButtonsFor("Font size")[2].getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("uses the shared segmented control, not a bare select", async () => {
    withTerminalApi("powershell");
    renderPane();
    await waitFor(() =>
      expect(segButtonsFor("Windows terminal shell")).toHaveLength(2),
    );

    // Consistency with the font / hardware-acceleration rows is the point: a
    // raw <select> inherited none of the settings-group theming.
    expect(document.querySelectorAll("select")).toHaveLength(0);
    expect(segButtonsFor("Windows terminal shell").map((b) => b.textContent)).toEqual([
      "PowerShell",
      "Command Prompt",
    ]);
  });

  it("marks the saved preference active", async () => {
    withTerminalApi("cmd");
    renderPane();
    await waitFor(() =>
      expect(segButtonsFor("Windows terminal shell")).toHaveLength(2),
    );

    const active = segButtonsFor("Windows terminal shell").filter((b) =>
      b.classList.contains("active"),
    );
    expect(active.map((b) => b.textContent)).toEqual(["Command Prompt"]);
  });

  it("persists a change and reflects the new selection", async () => {
    withTerminalApi("powershell");
    renderPane();
    await waitFor(() =>
      expect(segButtonsFor("Windows terminal shell")).toHaveLength(2),
    );

    fireEvent.click(segButtonsFor("Windows terminal shell")[1]!);

    await waitFor(() =>
      expect(window.hermesAPI.setTerminalPreference).toHaveBeenCalledWith("cmd"),
    );
    await waitFor(() =>
      expect(
        segButtonsFor("Windows terminal shell")
          .filter((b) => b.classList.contains("active"))
          .map((b) => b.textContent),
      ).toEqual(["Command Prompt"]),
    );
  });

  it("hides the row when the preference bridge is unavailable", async () => {
    // An older main process has no getter: showing a control that cannot save
    // would be worse than showing nothing.
    (window as unknown as { hermesAPI: Record<string, unknown> }).hermesAPI = {
      getGpuStatus: vi.fn().mockResolvedValue({
        preference: "auto",
        bootPreference: "auto",
        reason: "ok",
      }),
      setGpuPreference: vi.fn().mockResolvedValue(true),
      listSystemFonts: vi.fn().mockResolvedValue([]),
      relaunchApp: vi.fn(),
    };
    renderPane();
    await waitFor(() => expect(screen.getByText("Rounded corners")).toBeDefined());
    expect(() => segButtonsFor("Windows terminal shell")).toThrow();
  });
});
