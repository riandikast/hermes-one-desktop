import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useSettingsData } from "./useSettingsData";

vi.mock("../useI18n", () => ({ useI18n: () => ({ t: (key: string) => key }) }));

type PublicConnectionConfig = Awaited<
  ReturnType<typeof window.hermesAPI.getConnectionConfig>
>;

function connectionConfig(): PublicConnectionConfig {
  return {
    mode: "remote" as const,
    remoteUrl: "https://hermes.example",
    remoteAuthMode: "auto" as const,
    remoteChatTransport: "dashboard" as const,
    sshChatTransport: "auto" as const,
    localChatTransport: "auto" as const,
    hasApiKey: false,
    apiKeyLength: 0,
    ssh: {
      host: "",
      port: 22,
      username: "",
      keyPath: "",
      remotePort: 8642,
      localPort: 18642,
    },
  };
}

describe("useSettingsData remote OAuth", () => {
  beforeEach(() => {
    const values = new Map<string, string>();
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
      },
    });
    localStorage.setItem("hermes-openclaw-dismissed", "true");
    Object.defineProperty(window, "hermesAPI", {
      configurable: true,
      value: {
        getAppVersion: vi.fn(async () => "1.0.0"),
        getConnectionConfig: vi.fn(async () => connectionConfig()),
        getApiServerKeyStatus: vi.fn(async () => ({ hasKey: true })),
        getAutoUpgradeEnabled: vi.fn(async () => true),
        getHermesHome: vi.fn(async () => "/tmp/hermes"),
        getHermesVersion: vi.fn(async () => "Hermes Agent v1.0.0"),
        getConfig: vi.fn(async () => ""),
        onConnectionConfigChanged: vi.fn(() => vi.fn()),
        onUpdateAvailable: vi.fn(() => vi.fn()),
        onUpdateDownloadProgress: vi.fn(() => vi.fn()),
        onUpdateDownloaded: vi.fn(() => vi.fn()),
        onUpdateError: vi.fn(() => vi.fn()),
        probeRemoteAuthMode: vi.fn(async () => ({
          authMode: "oauth" as const,
          version: "1.0.0",
        })),
        remoteOAuthSessionState: vi.fn(async () => ({ signedIn: false })),
        dashboardStatus: vi.fn(async () => ({
          supported: true,
          running: false,
          needsOAuthLogin: true,
          error: "Sign in required",
        })),
        setConnectionConfig: vi.fn(async () => true),
        setConnectionChatTransports: vi.fn(async () => true),
        remoteOAuthLogin: vi.fn(async () => ({ signedIn: true as const })),
        remoteOAuthLogout: vi.fn(async () => ({ signedIn: false as const })),
      },
    });
  });

  it("automatically detects OAuth and reads bounded session state", async () => {
    // @lat: [[remote-dashboard-oauth#Test specifications#Settings authentication state]]
    const { result } = renderHook(() => useSettingsData());

    await waitFor(() => expect(result.current.remoteAuthMode).toBe("oauth"));
    expect(window.hermesAPI.probeRemoteAuthMode).toHaveBeenCalledWith(
      "https://hermes.example",
    );
    expect(window.hermesAPI.remoteOAuthSessionState).toHaveBeenCalledTimes(1);
    expect(result.current.remoteOAuthSignedIn).toBe(false);
  });

  it("opens browser login and updates signed-in state", async () => {
    const { result } = renderHook(() => useSettingsData());
    await waitFor(() => expect(result.current.remoteAuthMode).toBe("oauth"));

    await act(async () => result.current.handleRemoteOAuthLogin());

    expect(window.hermesAPI.setConnectionConfig).toHaveBeenCalledWith(
      "remote",
      "https://hermes.example",
      "",
    );
    expect(window.hermesAPI.remoteOAuthLogin).toHaveBeenCalledTimes(1);
    expect(result.current.remoteOAuthSignedIn).toBe(true);
    expect(result.current.connStatus).toBe("settings.remoteOAuthLoginSuccess");
  });

  it("reports browser cancellation without marking session signed in", async () => {
    vi.mocked(window.hermesAPI.remoteOAuthLogin).mockRejectedValueOnce(
      new Error("Remote gateway sign-in was cancelled."),
    );
    const { result } = renderHook(() => useSettingsData());
    await waitFor(() => expect(result.current.remoteAuthMode).toBe("oauth"));

    await act(async () => result.current.handleRemoteOAuthLogin());

    expect(result.current.remoteOAuthSignedIn).toBe(false);
    expect(result.current.connStatus).toBe("settings.remoteOAuthCancelled");
  });

  it("streams engine update output into a bounded log and reports the exit code", async () => {
    // @lat: [[backend-update#Engine update progress#Engine update streams its output]]
    let push: (p: { log: string }) => void = () => {};
    const cleanup = vi.fn();
    let finish: (r: { success: boolean; error?: string }) => void = () => {};
    Object.assign(window.hermesAPI, {
      onInstallProgress: vi.fn((cb: typeof push) => { push = cb; return cleanup; }),
      runHermesUpdate: vi.fn(() => new Promise((resolve) => { finish = resolve; })),
    });
    const { result } = renderHook(() => useSettingsData());
    let done!: Promise<void>;
    act(() => { done = result.current.handleUpdateHermes(); });
    expect(result.current.updating).toBe(true);
    act(() => push({ log: "x".repeat(25_000) + "Pulling" }));
    expect(result.current.updateLog).toHaveLength(20_000);
    expect(result.current.updateLog.endsWith("Pulling")).toBe(true);
    await act(async () => { finish({ success: false, error: "Update failed (exit code 2)." }); await done; });
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(result.current.updating).toBe(false);
    expect(result.current.updateResult).toBe("Update failed (exit code 2).");
    expect(result.current.updateResultType).toBe("error");
  });
});
