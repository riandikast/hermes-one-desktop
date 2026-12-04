import { contextBridge, ipcRenderer, webFrame, webUtils } from "electron";
import type { AppLocale } from "../shared/i18n/types";
import type { AndroidDevice, LogcatSnapshot, LogcatStartResult } from "../shared/android-logcat";
import type { Attachment } from "../shared/attachments";
import type { WorkspaceSnapshot } from "../shared/workspace-snapshot";
import type { SessionTurnActivity, StopSessionTurnResult } from "../shared/turn-activity";
import type { SessionHistoryPage } from "../shared/session-history";
import type { SessionModelOverride } from "../shared/model-override";
import type { DesktopSessionContinuationItem } from "../shared/session-continuation";
import type { DesktopSessionLocalError } from "../shared/session-continuation";
import type {
  ImportWalletInput,
  ProfileWallet,
  ProvisionWalletResult,
  WalletMutationResult,
  WalletPortfolioResult,
  WalletSyncResult,
} from "../shared/wallets";
import type { TokenBalancesResponse } from "../shared/tokens";
import type { CustomProviderRecord } from "../shared/custom-providers";
import type {
  MessagingPlatformsResponse,
  MessagingPlatformTestResponse,
  MessagingPlatformUpdate,
} from "../shared/messaging-platforms";
import type { ChatToolEvent } from "../shared/chat-stream";
import type {
  DeviceCodeInfo,
  EnsureHermesOneKeyResult,
  HermesAccount,
  HermesAccountUser,
  HermesOneCreditsResult,
} from "../shared/account";
import type { AgentSyncResult, AgentSyncStatus } from "../shared/agent-sync";
import type { GpuPreferenceMode, GpuStatus } from "../shared/gpu";
import type {
  SshHermesTargetInspection,
  SshDockerProvisionResult,
} from "../shared/ssh-docker";

/**
 * Mirror of the renderer-side `CredentialPoolEntry` ambient type
 * (src/preload/index.d.ts) — preload is type-checked under
 * tsconfig.node.json which doesn't include the .d.ts. See #367.
 */
interface CredentialPoolEntry {
  id?: string;
  label?: string;
  auth_type?: "api_key" | "oauth_device_code" | string;
  priority?: number;
  source?: string;
  access_token?: string;
  refresh_token?: string;
  api_key?: string;
  base_url?: string;
  request_count?: number;
  key?: string;
}

interface GatewayStartResult {
  success: boolean;
  running: boolean;
  alreadyRunning?: boolean;
  error?: string;
  logPath?: string;
}

interface DashboardConnection {
  baseUrl: string;
  wsUrl: string;
  token: string;
  authMode?: "token" | "oauth";
  mode: "local" | "remote" | "ssh";
  profile?: string;
  pid?: number;
  port?: number;
  logPath?: string;
  alreadyRunning?: boolean;
}

interface DashboardStatus {
  supported: boolean;
  running: boolean;
  connection?: DashboardConnection;
  error?: string;
  logPath?: string;
  needsOAuthLogin?: boolean;
}

const electronAPI = {
  process: {
    platform: process.platform,
    versions: {
      chrome: process.versions.chrome,
      electron: process.versions.electron,
      node: process.versions.node,
    },
  },
  // Custom window controls (Windows hidden frame): the renderer draws its own
  // minimize/maximize/close buttons and drives the window over IPC.
  windowControls: {
    minimize: (): Promise<void> => ipcRenderer.invoke("window:minimize"),
    maximize: (): Promise<void> => ipcRenderer.invoke("window:maximize"),
    close: (): Promise<void> => ipcRenderer.invoke("window:close"),
    isMaximized: (): Promise<boolean> =>
      ipcRenderer.invoke("window:is-maximized"),
    onMaximizedChange: (
      callback: (maximized: boolean) => void,
    ): (() => void) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        value: boolean,
      ): void => {
        callback(value);
      };
      ipcRenderer.on("window:maximized-changed", listener);
      return () => {
        ipcRenderer.removeListener("window:maximized-changed", listener);
      };
    },
  },
};

const hermesAPI = {
  githubAuthStatus: (): Promise<import("../shared/github-auth").GitHubAuthStatus> => ipcRenderer.invoke("github-auth:status"),
  githubAuthSignIn: (): Promise<import("../shared/github-auth").GitHubAuthStatus> => ipcRenderer.invoke("github-auth:signin"),
  githubAuthSignInWithToken: (token: string): Promise<import("../shared/github-auth").GitHubAuthStatus> => ipcRenderer.invoke("github-auth:token", token),
  githubAuthSelectAccount: (username: string): Promise<import("../shared/github-auth").GitHubAuthStatus> => ipcRenderer.invoke("github-auth:select", username),
  githubAuthDisconnect: (username: string): Promise<import("../shared/github-auth").GitHubAuthStatus> => ipcRenderer.invoke("github-auth:disconnect", username),
  githubAuthCancel: (): Promise<void> => ipcRenderer.invoke("github-auth:cancel"),
  // Installation
  checkInstall: (): Promise<{
    installed: boolean;
    configured: boolean;
    hasApiKey: boolean;
  }> => ipcRenderer.invoke("check-install"),

  verifyInstall: (): Promise<boolean> => ipcRenderer.invoke("verify-install"),

  startInstall: (): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("start-install"),

  // Pre-install inspection + "use an existing installation" (issue #272)
  inspectInstallTarget: (): Promise<{
    hermesHome: string;
    repoPath: string;
    state: "fresh" | "update" | "replace";
  }> => ipcRenderer.invoke("inspect-install-target"),

  validateHermesHome: (dir: string): Promise<boolean> =>
    ipcRenderer.invoke("validate-hermes-home", dir),

  adoptHermesHome: (dir: string): Promise<boolean> =>
    ipcRenderer.invoke("adopt-hermes-home", dir),

  quitApp: (): Promise<void> => ipcRenderer.invoke("quit-app"),
  getKeyboardShortcuts: (): Promise<import("../shared/keyboard-shortcuts").ShortcutOverrides> => ipcRenderer.invoke("keyboard-shortcuts:get"),
  getKeepAwake: (): Promise<import("../shared/keep-awake").KeepAwakeState> => ipcRenderer.invoke("keep-awake:get"),
  getNotificationPrefs: (): Promise<import("../shared/notifications").NotificationPrefs> =>
    ipcRenderer.invoke("notifications:get"),
  setNotificationPrefs: (
    prefs: import("../shared/notifications").NotificationPrefs,
  ): Promise<import("../shared/notifications").NotificationPrefs> =>
    ipcRenderer.invoke("notifications:set", prefs),
  showTestNotification: (title?: string, body?: string): Promise<{ shown: boolean; reason?: string }> =>
    ipcRenderer.invoke("notifications:test", title, body),
  getMoaConfig: (profile?: string): Promise<import("../main/model-extras").MoaConfig> =>
    ipcRenderer.invoke("get-moa-config", profile),
  saveMoaConfig: (
    config: import("../main/model-extras").MoaConfig,
    profile?: string,
  ): Promise<import("../main/model-extras").MoaConfig> =>
    ipcRenderer.invoke("save-moa-config", config, profile),
  getFallbackProviders: (profile?: string): Promise<import("../main/model-extras").FallbackEntry[]> =>
    ipcRenderer.invoke("get-fallback-providers", profile),
  listPlugins: (profile?: string): Promise<import("../shared/plugins").DashboardPluginList> =>
    ipcRenderer.invoke("list-plugins", profile),
  getActivePet: (profile?: string): Promise<{ slug: string; name: string; spritesheet: string } | null> =>
    ipcRenderer.invoke("active-pet", profile),
  getPetGallery: (profile?: string): Promise<import("../main/pets").PetGallery> =>
    ipcRenderer.invoke("pet-gallery", profile),
  selectPet: (slug: string, profile?: string): Promise<void> =>
    ipcRenderer.invoke("pet-select", slug, profile),
  disablePet: (profile?: string): Promise<void> =>
    ipcRenderer.invoke("pet-disable", profile),
  getPetThumb: (slug: string, url: string, profile?: string): Promise<string | null> =>
    ipcRenderer.invoke("pet-thumb", slug, url, profile),
  getPluginCatalog: (
    profile?: string,
    force?: boolean,
  ): Promise<import("../shared/plugins").PluginCatalogList> =>
    ipcRenderer.invoke("plugin-catalog-list", profile, force === true),
  managePlugin: (
    action: import("../shared/plugins").PluginAction,
    fields?: Record<string, unknown>,
    profile?: string,
  ): Promise<import("../shared/plugins").PluginManageResult> =>
    ipcRenderer.invoke("manage-plugin", action, fields, profile),
  setKeepAwake: (mode: import("../shared/keep-awake").KeepAwakeMode): Promise<import("../shared/keep-awake").KeepAwakeState> => ipcRenderer.invoke("keep-awake:set", mode),
  setKeepAwakeWorking: (working: boolean): Promise<import("../shared/keep-awake").KeepAwakeState> => ipcRenderer.invoke("keep-awake:working", working),
  setKeyboardShortcuts: (value: import("../shared/keyboard-shortcuts").ShortcutOverrides): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke("keyboard-shortcuts:set", value),
  setShortcutRecording: (value: boolean): Promise<void> => ipcRenderer.invoke("keyboard-shortcuts:recording", value),

  getGpuStatus: (): Promise<GpuStatus> => ipcRenderer.invoke("get-gpu-status"),

  reenableGpu: (): Promise<boolean> => ipcRenderer.invoke("reenable-gpu"),

  setGpuPreference: (mode: GpuPreferenceMode): Promise<boolean> =>
    ipcRenderer.invoke("set-gpu-preference", mode),

  relaunchApp: (): Promise<void> => ipcRenderer.invoke("relaunch-app"),

  /** Installed, renderable font families for the appearance pane. */
  listSystemFonts: (): Promise<string[]> =>
    ipcRenderer.invoke("list-system-fonts"),

  onInstallProgress: (
    callback: (progress: {
      step: number;
      totalSteps: number;
      title: string;
      detail: string;
      log: string;
    }) => void,
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      progress: unknown,
    ): void =>
      callback(
        progress as {
          step: number;
          totalSteps: number;
          title: string;
          detail: string;
          log: string;
        },
      );
    ipcRenderer.on("install-progress", handler);
    return () => ipcRenderer.removeListener("install-progress", handler);
  },

  // Hermes engine info
  checkBackendUpdate: () => ipcRenderer.invoke("check-backend-update"),
  getBackendChangelog: (installed: string, latest: string): Promise<string> => ipcRenderer.invoke("backend-changelog", installed, latest),
  getDesktopReleaseNotes: (): Promise<string> => ipcRenderer.invoke("desktop-release-notes"),
  getHermesVersion: (): Promise<string | null> =>
    ipcRenderer.invoke("get-hermes-version"),
  refreshHermesVersion: (): Promise<string | null> =>
    ipcRenderer.invoke("refresh-hermes-version"),
  runHermesDoctor: (): Promise<string> =>
    ipcRenderer.invoke("run-hermes-doctor"),
  runHermesUpdate: (): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("run-hermes-update"),

  // OpenClaw migration
  checkOpenClaw: (): Promise<{ found: boolean; path: string | null }> =>
    ipcRenderer.invoke("check-openclaw"),
  runClawMigrate: (): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("run-claw-migrate"),

  // OAuth provider sign-in
  oauthLogin: (
    provider: string,
    profile?: string,
  ): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("oauth-login", provider, profile),
  cancelOAuthLogin: (): Promise<boolean> =>
    ipcRenderer.invoke("oauth-login-cancel"),
  onOAuthLoginProgress: (callback: (chunk: string) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, chunk: unknown): void =>
      callback(String(chunk));
    ipcRenderer.on("oauth-login-progress", handler);
    return () => ipcRenderer.removeListener("oauth-login-progress", handler);
  },

  // Hermes account sign-in (device authorization grant)
  accountLogin: (
    profile?: string,
  ): Promise<{ success: boolean; user?: HermesAccountUser; error?: string }> =>
    ipcRenderer.invoke("hermes-account-login", profile),
  cancelAccountLogin: (): Promise<boolean> =>
    ipcRenderer.invoke("hermes-account-login-cancel"),
  onAccountLoginCode: (
    callback: (info: DeviceCodeInfo) => void,
  ): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, info: unknown): void =>
      callback(info as DeviceCodeInfo);
    ipcRenderer.on("hermes-account-login-code", handler);
    return () =>
      ipcRenderer.removeListener("hermes-account-login-code", handler);
  },
  onAccountLoginProgress: (callback: (chunk: string) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, chunk: unknown): void =>
      callback(String(chunk));
    ipcRenderer.on("hermes-account-login-progress", handler);
    return () =>
      ipcRenderer.removeListener("hermes-account-login-progress", handler);
  },
  getAccount: (profile?: string): Promise<HermesAccount | null> =>
    ipcRenderer.invoke("hermes-account-get", profile),
  accountLogout: (profile?: string): Promise<{ success: boolean }> =>
    ipcRenderer.invoke("hermes-account-logout", profile),
  // Auto-provision a Hermes One Inference key from the signed-in account
  // (no-op when the profile already has one), and read the account's
  // AI-credit balance for the Providers account card.
  ensureHermesOneKey: (profile?: string): Promise<EnsureHermesOneKeyResult> =>
    ipcRenderer.invoke("hermesone-ensure-key", profile),
  getHermesOneCredits: (): Promise<HermesOneCreditsResult> =>
    ipcRenderer.invoke("hermesone-credits"),

  // Cloud agent sync (profiles ↔ signed-in Hermes One account)
  syncAgents: (): Promise<AgentSyncResult> =>
    ipcRenderer.invoke("agent-sync-run"),
  getAgentSyncStatus: (): Promise<AgentSyncStatus> =>
    ipcRenderer.invoke("agent-sync-status"),
  getLinkedAgentId: (profile: string): Promise<string | null> =>
    ipcRenderer.invoke("agent-sync-linked-id", profile),
  onAgentSyncUpdated: (
    callback: (result: AgentSyncResult) => void,
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      result: unknown,
    ): void => callback(result as AgentSyncResult);
    ipcRenderer.on("agent-sync-updated", handler);
    return () => ipcRenderer.removeListener("agent-sync-updated", handler);
  },

  getLocale: (): Promise<AppLocale> => ipcRenderer.invoke("get-locale"),
  setLocale: (locale: AppLocale): Promise<AppLocale> =>
    ipcRenderer.invoke("set-locale", locale),

  // UI zoom (Ctrl+± / Ctrl+0 / Shift+wheel)
  zoomBy: (delta: number): Promise<number | null> =>
    ipcRenderer.invoke("zoom-by", delta),
  zoomApply: (level: number): Promise<number | null> => {
    webFrame.setZoomLevel(level);
    return ipcRenderer.invoke("zoom-apply", level);
  },
  onUiZoomChanged: (callback: (level: number) => void): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      level: unknown,
    ): void => {
      const numLevel = Number(level);
      webFrame.setZoomLevel(numLevel);
      callback(numLevel);
    };
    ipcRenderer.on("ui-zoom-changed", handler);
    return () => ipcRenderer.removeListener("ui-zoom-changed", handler);
  },

  // Configuration (profile-aware)
  getEnv: (profile?: string): Promise<Record<string, string>> =>
    ipcRenderer.invoke("get-env", profile),

  setEnv: (key: string, value: string, profile?: string): Promise<boolean> =>
    ipcRenderer.invoke("set-env", key, value, profile),

  validateChatReadiness: (
    profile?: string,
  ): Promise<{
    ok: boolean;
    code?:
      | "NO_ACTIVE_MODEL"
      | "NO_PROVIDER"
      | "NO_BASE_URL"
      | "MISSING_API_KEY"
      | "GATEWAY_DOWN";
    message?: string;
    fixLocation?: "providers" | "models" | "gateway" | "setup";
    expectedEnvKey?: string;
  }> => ipcRenderer.invoke("validate-chat-readiness", profile),

  getConfigHealth: (profile?: string): Promise<unknown> =>
    ipcRenderer.invoke("get-config-health", profile),
  rerunConfigHealth: (profile?: string): Promise<unknown> =>
    ipcRenderer.invoke("rerun-config-health", profile),
  autofixConfigIssue: (
    code: string,
    profile?: string,
    context?: Record<string, string>,
  ): Promise<{ ok: boolean; message?: string }> =>
    ipcRenderer.invoke("autofix-config-issue", code, profile, context),
  getConfigFixLog: (maxEntries?: number): Promise<unknown[]> =>
    ipcRenderer.invoke("get-config-fix-log", maxEntries),

  getConfig: (key: string, profile?: string): Promise<string | null> =>
    ipcRenderer.invoke("get-config", key, profile),

  setConfig: (key: string, value: string, profile?: string): Promise<boolean> =>
    ipcRenderer.invoke("set-config", key, value, profile),

  getHermesHome: (profile?: string): Promise<string> =>
    ipcRenderer.invoke("get-hermes-home", profile),

  getModelConfig: (
    profile?: string,
  ): Promise<{ provider: string; model: string; baseUrl: string }> =>
    ipcRenderer.invoke("get-model-config", profile),

  setModelConfig: (
    provider: string,
    model: string,
    baseUrl: string,
    profile?: string,
  ): Promise<boolean> =>
    ipcRenderer.invoke("set-model-config", provider, model, baseUrl, profile),

  // Auxiliary (side-task) model routing
  getAuxiliaryConfig: (
    profile?: string,
  ): Promise<
    { task: string; provider: string; model: string; baseUrl: string }[]
  > => ipcRenderer.invoke("get-auxiliary-config", profile),

  setAuxiliaryTask: (
    task: string,
    cfg: { provider: string; model: string; baseUrl: string },
    profile?: string,
  ): Promise<boolean> =>
    ipcRenderer.invoke("set-auxiliary-task", task, cfg, profile),

  resetAuxiliaryConfig: (profile?: string): Promise<boolean> =>
    ipcRenderer.invoke("reset-auxiliary-config", profile),

  // Connection mode (local / remote / ssh)
  isRemoteMode: (): Promise<boolean> => ipcRenderer.invoke("is-remote-mode"),
  isRemoteOnlyMode: (): Promise<boolean> =>
    ipcRenderer.invoke("is-remote-only-mode"),
  getConnectionConfig: (): Promise<{
    mode: "local" | "remote" | "ssh";
    remoteUrl: string;
    remoteAuthMode: "auto" | "token" | "oauth";
    remoteChatTransport: "auto" | "dashboard" | "legacy";
    sshChatTransport: "auto" | "dashboard" | "legacy";
    hasApiKey: boolean;
    apiKeyLength: number;
    ssh: {
      host: string;
      port: number;
      username: string;
      keyPath: string;
      remotePort: number;
      localPort: number;
      dockerContainerName?: string;
    };
  }> => ipcRenderer.invoke("get-connection-config"),

  setConnectionConfig: (
    mode: "local" | "remote" | "ssh",
    remoteUrl: string,
    apiKey?: string,
  ): Promise<boolean> =>
    ipcRenderer.invoke("set-connection-config", mode, remoteUrl, apiKey),

  setConnectionChatTransports: (
    remoteChatTransport: "auto" | "dashboard" | "legacy",
    sshChatTransport: "auto" | "dashboard" | "legacy",
    localChatTransport?: "auto" | "dashboard" | "legacy",
  ): Promise<boolean> =>
    ipcRenderer.invoke(
      "set-connection-chat-transports",
      remoteChatTransport,
      sshChatTransport,
      localChatTransport,
    ),

  onConnectionConfigChanged: (
    callback: (config: {
      mode: "local" | "remote" | "ssh";
      remoteUrl: string;
      remoteAuthMode: "auto" | "token" | "oauth";
      remoteChatTransport: "auto" | "dashboard" | "legacy";
      sshChatTransport: "auto" | "dashboard" | "legacy";
      hasApiKey: boolean;
      apiKeyLength: number;
      ssh: {
        host: string;
        port: number;
        username: string;
        keyPath: string;
        remotePort: number;
        localPort: number;
        dockerContainerName?: string;
      };
    }) => void,
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      config: unknown,
    ): void =>
      callback(
        config as {
          mode: "local" | "remote" | "ssh";
          remoteUrl: string;
          remoteAuthMode: "auto" | "token" | "oauth";
          remoteChatTransport: "auto" | "dashboard" | "legacy";
          sshChatTransport: "auto" | "dashboard" | "legacy";
          hasApiKey: boolean;
          apiKeyLength: number;
          ssh: {
            host: string;
            port: number;
            username: string;
            keyPath: string;
            remotePort: number;
            localPort: number;
            dockerContainerName?: string;
          };
        },
      );
    ipcRenderer.on("connection-config-changed", handler);
    return () =>
      ipcRenderer.removeListener("connection-config-changed", handler);
  },

  setSshConfig: (
    host: string,
    port: number,
    username: string,
    keyPath: string,
    remotePort: number,
    localPort: number,
    dockerContainerName?: string,
  ): Promise<boolean> =>
    ipcRenderer.invoke(
      "set-ssh-config",
      host,
      port,
      username,
      keyPath,
      remotePort,
      localPort,
      dockerContainerName,
    ),

  inspectSshHermesTarget: (
    host: string,
    port: number,
    username: string,
    keyPath: string,
    remotePort: number,
    dockerContainerName?: string,
  ): Promise<SshHermesTargetInspection> =>
    ipcRenderer.invoke(
      "inspect-ssh-hermes-target",
      host,
      port,
      username,
      keyPath,
      remotePort,
      dockerContainerName,
    ),

  provisionSshDockerTarget: (
    host: string,
    port: number,
    username: string,
    keyPath: string,
    remotePort: number,
    dockerContainerName: string,
  ): Promise<SshDockerProvisionResult> =>
    ipcRenderer.invoke(
      "provision-ssh-docker-target",
      host,
      port,
      username,
      keyPath,
      remotePort,
      dockerContainerName,
    ),

  testRemoteConnection: (url: string, apiKey?: string): Promise<boolean> =>
    ipcRenderer.invoke("test-remote-connection", url, apiKey),

  probeRemoteAuthMode: (
    url: string,
  ): Promise<{ authMode: "token" | "oauth"; version: string | null }> =>
    ipcRenderer.invoke("probe-remote-auth-mode", url),

  remoteOAuthLogin: (): Promise<{ signedIn: true }> =>
    ipcRenderer.invoke("remote-oauth-login"),

  remoteOAuthLogout: (): Promise<{ signedIn: false }> =>
    ipcRenderer.invoke("remote-oauth-logout"),

  remoteOAuthSessionState: (): Promise<{ signedIn: boolean }> =>
    ipcRenderer.invoke("remote-oauth-session-state"),

  testSshConnection: (
    host: string,
    port: number,
    username: string,
    keyPath: string,
    remotePort: number,
  ): Promise<boolean> =>
    ipcRenderer.invoke(
      "test-ssh-connection",
      host,
      port,
      username,
      keyPath,
      remotePort,
    ),

  isSshTunnelActive: (): Promise<boolean> =>
    ipcRenderer.invoke("is-ssh-tunnel-active"),

  startSshTunnel: (): Promise<boolean> =>
    ipcRenderer.invoke("start-ssh-tunnel"),

  stopSshTunnel: (): Promise<boolean> => ipcRenderer.invoke("stop-ssh-tunnel"),

  // Chat
  sendMessage: (
    message: string,
    profile?: string,
    resumeSessionId?: string,
    history?: Array<{ role: string; content: string }>,
    attachments?: Attachment[],
    contextFolders?: string[],
    runId?: string,
    modelOverride?: SessionModelOverride,
    knowledgeBundles?: string[],
    planMode?: boolean,
  ): Promise<{ response: string; sessionId?: string }> =>
    ipcRenderer.invoke(
      "send-message",
      message,
      profile,
      resumeSessionId,
      history,
      attachments,
      contextFolders,
      runId,
      modelOverride,
      knowledgeBundles,
      planMode,
    ),

  getKnowledgeIndex: (bundleNames: string[]): Promise<string> =>
    ipcRenderer.invoke("get-knowledge-index", bundleNames),
  getFolderIndex: (folders: string[]): Promise<string> =>
    ipcRenderer.invoke("get-folder-index", folders),

  abortChat: (runId?: string): Promise<void> =>
    ipcRenderer.invoke("abort-chat", runId),

  transcribeAudio: (
    audio: Uint8Array,
    mimeType: string,
    profile?: string,
  ): Promise<string> =>
    ipcRenderer.invoke("transcribe-audio", audio, mimeType, profile),

  getApiServerKeyStatus: (
    profile?: string,
  ): Promise<{ hasKey: boolean; providerId?: string; checkedAt?: number }> =>
    ipcRenderer.invoke("get-api-server-key-status", profile),

  invalidateSecretsCache: (): Promise<void> =>
    ipcRenderer.invoke("invalidate-secrets-cache"),

  generateApiServerKey: (profile?: string): Promise<{ key: string }> =>
    ipcRenderer.invoke("generate-api-server-key", profile),

  copyToClipboard: (text: string): Promise<void> =>
    ipcRenderer.invoke("copy-to-clipboard", text),

  // Media (agent-generated images / files — issue #299)
  readMediaFile: (filePath: string): Promise<string | null> =>
    ipcRenderer.invoke("read-media-file", filePath),
  saveMediaFile: (src: string, name: string): Promise<boolean> =>
    ipcRenderer.invoke("save-media-file", src, name),
  mediaFileExists: (filePath: string): Promise<boolean> =>
    ipcRenderer.invoke("media-file-exists", filePath),
  showMediaMenu: (
    src: string,
    name: string,
    labels: { open: string; saveAs: string },
  ): void => {
    ipcRenderer.send("show-media-menu", src, name, labels);
  },

  // Resolve the absolute filesystem path for a File coming from drag-drop
  // or the file picker.  Returns "" for blobs that have no origin path
  // (e.g. clipboard paste) — caller should stageAttachment for those.
  getPathForFile: (file: File): string => {
    try {
      return webUtils.getPathForFile(file) || "";
    } catch {
      return "";
    }
  },

  stageAttachment: (
    sessionId: string,
    filename: string,
    base64Bytes: string,
  ): Promise<string> =>
    ipcRenderer.invoke("stage-attachment", sessionId, filename, base64Bytes),

  clearStagedAttachments: (sessionId: string): Promise<void> =>
    ipcRenderer.invoke("clear-staged-attachments", sessionId),

  discoverProviderModels: (
    provider: string,
    baseUrl?: string,
    apiKey?: string,
    profile?: string,
  ): Promise<{
    models: string[];
    status: "ok" | "no-key" | "error" | "unsupported" | "unknown-host";
    cached: boolean;
    /** Subset of `models` flagged as free per the provider catalog
     *  (Nous Portal today). Optional — providers without pricing
     *  metadata return undefined. Issue #367. */
    freeModels?: string[];
  }> =>
    ipcRenderer.invoke(
      "discover-provider-models",
      provider,
      baseUrl,
      apiKey,
      profile,
    ),

  getModelContextWindow: (
    provider: string,
    model: string,
    baseUrl?: string,
    profile?: string,
  ): Promise<number | null> =>
    ipcRenderer.invoke(
      "get-model-context-window",
      provider,
      model,
      baseUrl,
      profile,
    ),

  onChatChunk: (
    callback: (runId: string, chunk: string) => void,
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      runId: string,
      chunk: string,
    ): void => callback(runId, chunk);
    ipcRenderer.on("chat-chunk", handler);
    return () => ipcRenderer.removeListener("chat-chunk", handler);
  },

  /** Streaming reasoning / thinking tokens — separate from `onChatChunk`
   *  so the renderer can render a "thinking" bubble that grows
   *  independently of the assistant's content (#352). */
  onChatReasoningChunk: (
    callback: (runId: string, chunk: string) => void,
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      runId: string,
      chunk: string,
    ): void => callback(runId, chunk);
    ipcRenderer.on("chat-reasoning-chunk", handler);
    return () => ipcRenderer.removeListener("chat-reasoning-chunk", handler);
  },

  onChatDone: (
    callback: (runId: string, sessionId?: string) => void,
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      runId: string,
      sessionId?: string,
    ): void => callback(runId, sessionId);
    ipcRenderer.on("chat-done", handler);
    return () => ipcRenderer.removeListener("chat-done", handler);
  },

  onChatSessionStarted: (
    callback: (runId: string, sessionId: string) => void,
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      runId: string,
      sessionId: string,
    ): void => callback(runId, sessionId);
    ipcRenderer.on("chat-session-started", handler);
    return () => ipcRenderer.removeListener("chat-session-started", handler);
  },

  onContextMenuCopyChat: (
    callback: (format: "text" | "markdown") => void,
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      format: "text" | "markdown",
    ): void => callback(format);
    ipcRenderer.on("context-menu-copy-chat", handler);
    return () => ipcRenderer.removeListener("context-menu-copy-chat", handler);
  },

  onContextMenuSelectBubble: (
    callback: (point: { x: number; y: number }) => void,
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      point: { x: number; y: number },
    ): void => callback(point);
    ipcRenderer.on("context-menu-select-bubble", handler);
    return () =>
      ipcRenderer.removeListener("context-menu-select-bubble", handler);
  },

  onChatToolProgress: (
    callback: (runId: string, tool: string) => void,
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      runId: string,
      tool: string,
    ): void => callback(runId, tool);
    ipcRenderer.on("chat-tool-progress", handler);
    return () => ipcRenderer.removeListener("chat-tool-progress", handler);
  },

  onChatToolEvent: (
    callback: (runId: string, event: ChatToolEvent) => void,
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      runId: string,
      toolEvent: ChatToolEvent,
    ): void => callback(runId, toolEvent);
    ipcRenderer.on("chat-tool-event", handler);
    return () => ipcRenderer.removeListener("chat-tool-event", handler);
  },

  onChatUsage: (
    callback: (
      runId: string,
      usage: {
        promptTokens: number;
        completionTokens: number;
        totalTokens: number;
        cost?: number;
        rateLimitRemaining?: number;
        rateLimitReset?: number;
        cacheReadTokens?: number;
        cacheWriteTokens?: number;
      },
    ) => void,
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      runId: string,
      usage: unknown,
    ): void => callback(runId, usage as Parameters<typeof callback>[1]);
    ipcRenderer.on("chat-usage", handler);
    return () => ipcRenderer.removeListener("chat-usage", handler);
  },

  onChatError: (
    callback: (runId: string, error: string) => void,
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      runId: string,
      error: string,
    ): void => callback(runId, error);
    ipcRenderer.on("chat-error", handler);
    return () => ipcRenderer.removeListener("chat-error", handler);
  },

  /** The agent asked a clarifying question mid-turn. The renderer shows an
   *  inline card and answers via `respondClarify`. */
  onClarifyRequest: (
    callback: (
      runId: string,
      req: {
        requestId: string;
        question: string;
        choices: string[];
      },
    ) => void,
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      runId: string,
      req: { requestId: string; question: string; choices: string[] },
    ): void => callback(runId, req);
    ipcRenderer.on("chat-clarify-request", handler);
    return () => ipcRenderer.removeListener("chat-clarify-request", handler);
  },

  /** Answer an inline clarify card. An empty/skip answer lets the agent proceed
   *  autonomously (the gateway treats it as "you decide"). */
  respondClarify: (requestId: string, answer: string): Promise<boolean> =>
    ipcRenderer.invoke("clarify-respond", { requestId, answer }),

  // Gateway
  startGateway: (): Promise<GatewayStartResult> =>
    ipcRenderer.invoke("start-gateway"),
  stopGateway: (): Promise<boolean> => ipcRenderer.invoke("stop-gateway"),
  restartGateway: (profile?: string): Promise<boolean> =>
    ipcRenderer.invoke("restart-gateway", profile),
  gatewayStatus: (): Promise<boolean> => ipcRenderer.invoke("gateway-status"),
  setNativeAppearance: (source: "dark" | "light" | "system"): Promise<void> =>
    ipcRenderer.invoke("set-native-appearance", source),
  /** Flash/stop the taskbar icon when the agent is blocked on the user. */
  setWindowAttention: (on: boolean): Promise<void> =>
    ipcRenderer.invoke("window:attention", on),
  dashboardStatus: (profile?: string): Promise<DashboardStatus> =>
    ipcRenderer.invoke("dashboard-status", profile),
  freshDashboardWsUrl: (profile?: string): Promise<string> =>
    ipcRenderer.invoke("fresh-dashboard-ws-url", profile),
  startDashboard: (profile?: string): Promise<DashboardStatus> =>
    ipcRenderer.invoke("start-dashboard", profile),
  stopDashboard: (profile?: string): Promise<boolean> =>
    ipcRenderer.invoke("stop-dashboard", profile),

  // Platform toggles
  getPlatformEnabled: (profile?: string): Promise<Record<string, boolean>> =>
    ipcRenderer.invoke("get-platform-enabled", profile),
  setPlatformEnabled: (
    platform: string,
    enabled: boolean,
    profile?: string,
  ): Promise<boolean> =>
    ipcRenderer.invoke("set-platform-enabled", platform, enabled, profile),
  getMessagingPlatforms: (
    profile?: string,
  ): Promise<MessagingPlatformsResponse> =>
    ipcRenderer.invoke("get-messaging-platforms", profile),
  updateMessagingPlatform: (
    platform: string,
    update: MessagingPlatformUpdate,
    profile?: string,
  ): Promise<{ ok: boolean; platform: string }> =>
    ipcRenderer.invoke("update-messaging-platform", platform, update, profile),
  testMessagingPlatform: (
    platform: string,
    profile?: string,
  ): Promise<MessagingPlatformTestResponse> =>
    ipcRenderer.invoke("test-messaging-platform", platform, profile),

  // Sessions
  listSessions: (
    limit?: number,
    offset?: number,
  ): Promise<
    Array<{
      id: string;
      source: string;
      startedAt: number;
      endedAt: number | null;
      messageCount: number;
      model: string;
      title: string | null;
      preview: string;
    }>
  > => ipcRenderer.invoke("list-sessions", limit, offset),

  searchSessionHistory: (sessionId: string, query: string): Promise<SessionHistoryPage["items"]> =>
    ipcRenderer.invoke("search-session-history", sessionId, query),
  getSessionMessagesBefore: (
    sessionId: string,
    beforeId?: number,
    limit?: number,
  ): Promise<SessionHistoryPage> =>
    ipcRenderer.invoke(
      "get-session-messages-before",
      sessionId,
      beforeId,
      limit,
    ),

  getSessionMessages: (
    sessionId: string,
    afterId?: number,
  ): Promise<
    Array<{
      id: number;
      role: "user" | "assistant";
      content: string;
      timestamp: number;
      attachments?: Attachment[];
    }>
  > => ipcRenderer.invoke("get-session-messages", sessionId, afterId),

  recordSessionContinuation: (
    sessionId: string,
    items: DesktopSessionContinuationItem[],
  ): Promise<boolean> =>
    ipcRenderer.invoke("record-session-continuation", sessionId, items),

  recordSessionLocalError: (
    sessionId: string,
    error: DesktopSessionLocalError,
  ): Promise<boolean> =>
    ipcRenderer.invoke("record-session-local-error", sessionId, error),

  resolveSessionLocalError: (
    sessionId: string,
    userContent: string,
  ): Promise<boolean> =>
    ipcRenderer.invoke("resolve-session-local-error", sessionId, userContent),

  clearSessionLocalErrors: (sessionId: string): Promise<boolean> =>
    ipcRenderer.invoke("clear-session-local-errors", sessionId),

  recordSessionFileChanges: (
    sessionId: string,
    changes: unknown,
    userMessageId?: number,
  ): Promise<boolean> =>
    ipcRenderer.invoke("record-session-file-changes", sessionId, changes, userMessageId),

  getSessionContextFolder: (sessionId: string): Promise<string[]> =>
    ipcRenderer.invoke("get-session-context-folder", sessionId),

  setSessionContextFolder: (
    sessionId: string,
    folders: string[] | string | null,
  ): Promise<boolean> =>
    ipcRenderer.invoke("set-session-context-folder", sessionId, folders),

  listRecentSessionContextFolders: (limit?: number): Promise<string[]> =>
    ipcRenderer.invoke("list-recent-session-context-folders", limit),

  getSessionModelOverride: (
    sessionId: string,
  ): Promise<SessionModelOverride | null> =>
    ipcRenderer.invoke("get-session-model-override", sessionId),

  setSessionModelOverride: (
    sessionId: string,
    override: SessionModelOverride | null,
  ): Promise<boolean> =>
    ipcRenderer.invoke("set-session-model-override", sessionId, override),

  // Profiles
  listProfiles: (): Promise<
    Array<{
      id: string;
      name: string;
      path: string;
      isDefault: boolean;
      isActive: boolean;
      model: string;
      provider: string;
      hasEnv: boolean;
      hasSoul: boolean;
      skillCount: number;
      gatewayRunning: boolean;
      color?: string;
      avatar?: string | null;
    }>
  > => ipcRenderer.invoke("list-profiles"),

  createProfile: (
    name: string,
    cloneFrom: string | null,
  ): Promise<{ success: boolean; error?: string; id?: string }> =>
    ipcRenderer.invoke("create-profile", name, cloneFrom),

  deleteProfile: (
    name: string,
  ): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("delete-profile", name),

  setActiveProfile: (name: string): Promise<boolean> =>
    ipcRenderer.invoke("set-active-profile", name),

  setProfileColor: (
    name: string,
    color: string,
  ): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("set-profile-color", name, color),

  setProfileName: (
    id: string,
    name: string,
  ): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("set-profile-name", id, name),

  setProfileAvatar: (
    name: string,
    dataUrl: string,
  ): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("set-profile-avatar", name, dataUrl),

  removeProfileAvatar: (
    name: string,
  ): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("remove-profile-avatar", name),

  listWallets: (profile?: string): Promise<ProfileWallet[]> =>
    ipcRenderer.invoke("list-wallets", profile),

  // Custom (OpenAI-compatible) providers, profile-scoped identity records.
  listAgentProviderRoutes: (profile?: string): Promise<{ slug: string; baseUrl: string }[]> =>
    ipcRenderer.invoke("list-agent-provider-routes", profile),
  listCustomProviders: (profile?: string): Promise<CustomProviderRecord[]> =>
    ipcRenderer.invoke("list-custom-providers", profile),
  upsertCustomProvider: (
    profile: string | undefined,
    input: { name: string; baseUrl: string },
  ): Promise<CustomProviderRecord | null> =>
    ipcRenderer.invoke("upsert-custom-provider", profile, input),
  removeCustomProvider: (
    profile: string | undefined,
    name: string,
  ): Promise<void> =>
    ipcRenderer.invoke("remove-custom-provider", profile, name),

  // Cloud wallets from the backend for the profile's linked agent.
  syncWallets: (profile?: string): Promise<WalletSyncResult> =>
    ipcRenderer.invoke("wallet-sync", profile),

  // Backend-driven wallet ops (Office space representatives): token balances
  // for a cloud wallet, and provisioning a cloud wallet for the linked agent.
  getWalletPortfolio: (
    profile: string | undefined,
    walletId: string,
  ): Promise<WalletPortfolioResult> =>
    ipcRenderer.invoke("wallet-portfolio", profile, walletId),

  provisionCloudWallet: (profile?: string): Promise<ProvisionWalletResult> =>
    ipcRenderer.invoke("wallet-provision", profile),

  createWallet: (
    profile?: string,
    name?: string,
  ): Promise<WalletMutationResult> =>
    ipcRenderer.invoke("create-wallet", profile, name),

  importWallet: (input: ImportWalletInput): Promise<WalletMutationResult> =>
    ipcRenderer.invoke("import-wallet", input),

  renameWallet: (
    profile: string | undefined,
    id: string,
    name: string,
  ): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("rename-wallet", profile, id, name),

  deleteWallet: (
    profile: string | undefined,
    id: string,
  ): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("delete-wallet", profile, id),

  getTokenBalances: (address: string): Promise<TokenBalancesResponse> =>
    ipcRenderer.invoke("get-token-balances", address),

  // Memory
  readMemory: (
    profile?: string,
  ): Promise<{
    memory: { content: string; exists: boolean; lastModified: number | null };
    user: { content: string; exists: boolean; lastModified: number | null };
    stats: { totalSessions: number; totalMessages: number };
  }> => ipcRenderer.invoke("read-memory", profile),

  addMemoryEntry: (
    content: string,
    profile?: string,
  ): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("add-memory-entry", content, profile),
  updateMemoryEntry: (
    index: number,
    content: string,
    profile?: string,
  ): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("update-memory-entry", index, content, profile),
  removeMemoryEntry: (index: number, profile?: string): Promise<boolean> =>
    ipcRenderer.invoke("remove-memory-entry", index, profile),
  writeUserProfile: (
    content: string,
    profile?: string,
  ): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("write-user-profile", content, profile),

  // Soul
  readSoul: (profile?: string): Promise<string> =>
    ipcRenderer.invoke("read-soul", profile),
  writeSoul: (content: string, profile?: string): Promise<boolean> =>
    ipcRenderer.invoke("write-soul", content, profile),
  resetSoul: (profile?: string): Promise<string> =>
    ipcRenderer.invoke("reset-soul", profile),

  // Tools
  getToolsets: (
    profile?: string,
  ): Promise<
    Array<{ key: string; label: string; description: string; enabled: boolean }>
  > => ipcRenderer.invoke("get-toolsets", profile),
  setToolsetEnabled: (
    key: string,
    enabled: boolean,
    profile?: string,
  ): Promise<boolean> =>
    ipcRenderer.invoke("set-toolset-enabled", key, enabled, profile),

  // Skills
  listInstalledSkills: (
    profile?: string,
  ): Promise<
    Array<{ name: string; category: string; description: string; path: string }>
  > => ipcRenderer.invoke("list-installed-skills", profile),
  listBundledSkills: (): Promise<
    Array<{
      name: string;
      description: string;
      category: string;
      source: string;
      installed: boolean;
    }>
  > => ipcRenderer.invoke("list-bundled-skills"),
  getSkillContent: (skillPath: string): Promise<string> =>
    ipcRenderer.invoke("get-skill-content", skillPath),
  installSkill: (
    identifier: string,
    profile?: string,
  ): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("install-skill", identifier, profile),
  uninstallSkill: (
    name: string,
    profile?: string,
  ): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("uninstall-skill", name, profile),

  // Capabilities — dashboard skills/toolsets + skill hub
  getDashboardSkills: (
    profile?: string,
  ): Promise<
    Array<{
      name: string;
      enabled: boolean;
      usage: number;
      provenance: string;
      category: string;
      description: string;
    }>
  > => ipcRenderer.invoke("get-dashboard-skills", profile),
  setDashboardSkillEnabled: (
    name: string,
    enabled: boolean,
    profile?: string,
  ): Promise<boolean> =>
    ipcRenderer.invoke("set-dashboard-skill-enabled", name, enabled, profile),
  getDashboardToolsets: (
    profile?: string,
  ): Promise<
    Array<{
      name: string;
      label: string;
      description: string;
      platform: string;
      enabled: boolean;
      available: boolean;
      configured: boolean;
      tools: string[];
    }>
  > => ipcRenderer.invoke("get-dashboard-toolsets", profile),
  setDashboardToolsetEnabled: (
    name: string,
    enabled: boolean,
    profile?: string,
  ): Promise<boolean> =>
    ipcRenderer.invoke("set-dashboard-toolset-enabled", name, enabled, profile),
  getHubSources: (
    profile?: string,
  ): Promise<{
    sources: Array<{
      id: string;
      label: string;
      available?: boolean;
      rateLimited?: boolean;
      searchable?: boolean;
    }>;
    indexAvailable: boolean;
    featured: Array<{
      name: string;
      identifier: string;
      source: string;
      trustLevel: string;
      description: string;
    }>;
    installed: Record<string, { name: string }>;
  }> => ipcRenderer.invoke("get-hub-sources", profile),
  searchHubSkills: (
    query: string,
    source?: string,
    limit?: number,
    profile?: string,
  ): Promise<{
    results: Array<{
      name: string;
      identifier: string;
      source: string;
      trustLevel: string;
      description: string;
    }>;
    installed: Record<string, { name: string }>;
    timedOut: string[];
  }> => ipcRenderer.invoke("search-hub-skills", query, source, limit, profile),
  previewHubSkill: (
    identifier: string,
    profile?: string,
  ): Promise<{
    name: string;
    description: string;
    source: string;
    identifier: string;
    trustLevel: string;
    repo?: string;
    tags: string[];
    skillMd: string;
    files: string[];
  }> => ipcRenderer.invoke("preview-hub-skill", identifier, profile),
  scanHubSkill: (
    identifier: string,
    profile?: string,
  ): Promise<{
    name: string;
    identifier: string;
    source: string;
    trustLevel: string;
    verdict: string;
    summary: string;
    policy: "allow" | "ask" | "block";
    policyReason: string;
    findings: Array<{
      severity: string;
      category: string;
      file: string;
      line: number | null;
      description: string;
    }>;
    severityCounts: Record<string, number>;
  }> => ipcRenderer.invoke("scan-hub-skill", identifier, profile),
  installHubSkill: (
    identifier: string,
    profile?: string,
  ): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("install-hub-skill", identifier, profile),
  uninstallHubSkill: (
    name: string,
    profile?: string,
  ): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("uninstall-hub-skill", name, profile),
  updateHubSkills: (
    profile?: string,
  ): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("update-hub-skills", profile),

  // Session cache (fast local cache with generated titles)
  listCachedSessions: (
    limit?: number,
    offset?: number,
  ): Promise<
    Array<{
      id: string;
      title: string;
      startedAt: number;
      source: string;
      messageCount: number;
      model: string;
      contextFolders: string[];
      parentSessionId?: string | null;
      endedAt?: number | null;
    }>
  > => ipcRenderer.invoke("list-cached-sessions", limit, offset),

  syncSessionCache: (): Promise<
    Array<{
      id: string;
      title: string;
      startedAt: number;
      source: string;
      messageCount: number;
      model: string;
      contextFolders: string[];
      parentSessionId?: string | null;
      endedAt?: number | null;
    }>
  > => ipcRenderer.invoke("sync-session-cache"),

  getSubagentGcDays: (): Promise<number> =>
    ipcRenderer.invoke("get-subagent-gc-days"),
  setSubagentGcDays: (days: number): Promise<number> =>
    ipcRenderer.invoke("set-subagent-gc-days", days),

  updateSessionTitle: (sessionId: string, title: string): Promise<void> =>
    ipcRenderer.invoke("update-session-title", sessionId, title),
  deleteSession: (sessionId: string): Promise<void> =>
    ipcRenderer.invoke("delete-session", sessionId),
  deleteSessions: (
    sessionIds: string[],
  ): Promise<{ requested: number; deleted: number; failed?: string[] }> =>
    ipcRenderer.invoke("delete-sessions", sessionIds),

  // Session search
  searchSessions: (
    query: string,
    limit?: number,
  ): Promise<
    Array<{
      sessionId: string;
      title: string | null;
      startedAt: number;
      source: string;
      messageCount: number;
      model: string;
      snippet: string;
    }>
  > => ipcRenderer.invoke("search-sessions", query, limit),

  // Credential Pool (profile-aware: reads/writes the named profile's
  // auth.json; defaults to the currently active profile when omitted)
  //
  // Pool entries follow the upstream engine schema (issue #367) —
  // `access_token` for the secret, `auth_type` to distinguish OAuth
  // from API key, plus `id`/`priority`/`source` for rotation.
  getCredentialPool: (
    profile?: string,
  ): Promise<Record<string, Array<CredentialPoolEntry>>> =>
    ipcRenderer.invoke("get-credential-pool", profile),
  providerAuthStatuses: (
    profile?: string,
  ): Promise<Record<string, { configured: boolean; source: string }>> =>
    ipcRenderer.invoke("provider-auth-statuses", profile),
  setCredentialPool: (
    provider: string,
    entries: Array<CredentialPoolEntry>,
    profile?: string,
  ): Promise<boolean> =>
    ipcRenderer.invoke("set-credential-pool", provider, entries, profile),
  // Add a manually-typed key as a properly-shaped pool entry. Returns
  // the updated entries list for the provider.
  addCredentialPoolEntry: (
    provider: string,
    apiKey: string,
    label: string,
    profile?: string,
  ): Promise<Array<CredentialPoolEntry>> =>
    ipcRenderer.invoke(
      "add-credential-pool-entry",
      provider,
      apiKey,
      label,
      profile,
    ),

  // Models
  listModels: (): Promise<
    Array<{
      id: string;
      name: string;
      provider: string;
      model: string;
      baseUrl: string;
      providerLabel?: string;
      contextLength?: number;
      capabilities?: string[];
      modalities?: { input?: string[]; output?: string[] };
      createdAt: number;
    }>
  > => ipcRenderer.invoke("list-models"),

  addModel: (
    name: string,
    provider: string,
    model: string,
    baseUrl: string,
    contextLength?: number,
    providerLabel?: string,
  ): Promise<{
    id: string;
    name: string;
    provider: string;
    model: string;
    baseUrl: string;
    contextLength?: number;
    providerLabel?: string;
    createdAt: number;
  }> =>
    ipcRenderer.invoke(
      "add-model",
      name,
      provider,
      model,
      baseUrl,
      contextLength,
      providerLabel,
    ),

  removeModel: (id: string): Promise<boolean> =>
    ipcRenderer.invoke("remove-model", id),

  updateModel: (
    id: string,
    fields: Record<string, string>,
    contextLength?: number | null,
  ): Promise<boolean> =>
    ipcRenderer.invoke("update-model", id, fields, contextLength),

  // Shared model definitions (per-model-id metadata, local-only).
  listModelDefinitions: (): Promise<
    Array<{
      model: string;
      name?: string;
      contextLength?: number;
      capabilities?: string[];
      modalities?: { input?: string[]; output?: string[] };
      createdAt: number;
      updatedAt: number;
    }>
  > => ipcRenderer.invoke("list-model-definitions"),

  getModelDefinition: (
    model: string,
  ): Promise<{
    model: string;
    name?: string;
    contextLength?: number;
    capabilities?: string[];
    modalities?: { input?: string[]; output?: string[] };
    createdAt: number;
    updatedAt: number;
  } | null> => ipcRenderer.invoke("get-model-definition", model),

  setModelDefinition: (
    model: string,
    patch: {
      name?: string;
      contextLength?: number | null;
      capabilities?: string[];
      modalities?: { input?: string[]; output?: string[] };
    },
  ): Promise<{
    model: string;
    name?: string;
    contextLength?: number;
    capabilities?: string[];
    modalities?: { input?: string[]; output?: string[] };
    createdAt: number;
    updatedAt: number;
  } | null> => ipcRenderer.invoke("set-model-definition", model, patch),

  removeModelDefinition: (model: string): Promise<boolean> =>
    ipcRenderer.invoke("remove-model-definition", model),

  onModelLibraryChanged: (callback: () => void): (() => void) => {
    const handler = (): void => callback();
    ipcRenderer.on("model-library-changed", handler);
    return () => ipcRenderer.removeListener("model-library-changed", handler);
  },

  onCustomProvidersChanged: (callback: () => void): (() => void) => {
    const handler = (): void => callback();
    ipcRenderer.on("custom-providers-changed", handler);
    return () =>
      ipcRenderer.removeListener("custom-providers-changed", handler);
  },

  // Claw3D
  claw3dStatus: (): Promise<{
    cloned: boolean;
    installed: boolean;
    devServerRunning: boolean;
    adapterRunning: boolean;
    port: number;
    portInUse: boolean;
    wsUrl: string;
    running: boolean;
    error: string;
    remoteUrl?: string | null;
    remoteSource?: "ssh" | null;
  }> => ipcRenderer.invoke("claw3d-status"),

  claw3dSetup: (): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("claw3d-setup"),

  onClaw3dSetupProgress: (
    callback: (progress: {
      step: number;
      totalSteps: number;
      title: string;
      detail: string;
      log: string;
    }) => void,
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      progress: unknown,
    ): void =>
      callback(
        progress as {
          step: number;
          totalSteps: number;
          title: string;
          detail: string;
          log: string;
        },
      );
    ipcRenderer.on("claw3d-setup-progress", handler);
    return () => ipcRenderer.removeListener("claw3d-setup-progress", handler);
  },

  claw3dGetPort: (): Promise<number> => ipcRenderer.invoke("claw3d-get-port"),
  claw3dSetPort: (port: number): Promise<boolean> =>
    ipcRenderer.invoke("claw3d-set-port", port),
  claw3dGetWsUrl: (): Promise<string> =>
    ipcRenderer.invoke("claw3d-get-ws-url"),
  claw3dSetWsUrl: (url: string): Promise<boolean> =>
    ipcRenderer.invoke("claw3d-set-ws-url", url),

  claw3dStartAll: (
    profile?: string,
  ): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("claw3d-start-all", profile),
  claw3dStopAll: (): Promise<boolean> => ipcRenderer.invoke("claw3d-stop-all"),
  claw3dGetLogs: (): Promise<string> => ipcRenderer.invoke("claw3d-get-logs"),

  claw3dStartDev: (): Promise<boolean> =>
    ipcRenderer.invoke("claw3d-start-dev"),
  claw3dStopDev: (): Promise<boolean> => ipcRenderer.invoke("claw3d-stop-dev"),
  claw3dStartAdapter: (): Promise<boolean> =>
    ipcRenderer.invoke("claw3d-start-adapter"),
  claw3dStopAdapter: (): Promise<boolean> =>
    ipcRenderer.invoke("claw3d-stop-adapter"),

  // Updates
  listDesktopReleases: (page = 1): Promise<import("../shared/desktop-releases").DesktopReleasePage> => ipcRenderer.invoke("desktop-releases-list", page),
  getDesktopReleaseState: (): Promise<import("../shared/desktop-releases").DesktopReleaseState> => ipcRenderer.invoke("desktop-release-state"),
  downloadDesktopRelease: (tag: string, consent: boolean): Promise<import("../shared/desktop-releases").DesktopReleaseState> => ipcRenderer.invoke("desktop-release-download", tag, consent),
  cancelDesktopRelease: (): Promise<import("../shared/desktop-releases").DesktopReleaseState> => ipcRenderer.invoke("desktop-release-cancel"),
  installDesktopRelease: (version: string): Promise<void> => ipcRenderer.invoke("desktop-release-install", version),
  checkForUpdates: (): Promise<string | null> =>
    ipcRenderer.invoke("check-for-updates"),
  downloadUpdate: (): Promise<boolean> => ipcRenderer.invoke("download-update"),
  installUpdate: (): Promise<void> => ipcRenderer.invoke("install-update"),
  getAppVersion: (): Promise<string> => ipcRenderer.invoke("get-app-version"),
  getAutoUpgradeEnabled: (): Promise<boolean> =>
    ipcRenderer.invoke("get-auto-upgrade-enabled"),
  setAutoUpgradeEnabled: (enabled: boolean): Promise<boolean> =>
    ipcRenderer.invoke("set-auto-upgrade-enabled", enabled),

  onUpdateAvailable: (
    callback: (info: { version: string; releaseNotes: string }) => void,
  ): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, info: unknown): void =>
      callback(info as { version: string; releaseNotes: string });
    ipcRenderer.on("update-available", handler);
    return () => ipcRenderer.removeListener("update-available", handler);
  },

  onUpdateDownloadProgress: (
    callback: (info: { percent: number }) => void,
  ): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, info: unknown): void =>
      callback(info as { percent: number });
    ipcRenderer.on("update-download-progress", handler);
    return () =>
      ipcRenderer.removeListener("update-download-progress", handler);
  },

  onUpdateDownloaded: (callback: () => void): (() => void) => {
    const handler = (): void => callback();
    ipcRenderer.on("update-downloaded", handler);
    return () => ipcRenderer.removeListener("update-downloaded", handler);
  },

  onUpdateError: (callback: (message: string) => void): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      message: unknown,
    ): void => callback(String(message));
    ipcRenderer.on("update-error", handler);
    return () => ipcRenderer.removeListener("update-error", handler);
  },

  // Menu events (from native menu bar)
  onMenuNewChat: (callback: () => void): (() => void) => {
    const handler = (): void => callback();
    ipcRenderer.on("menu-new-chat", handler);
    return () => ipcRenderer.removeListener("menu-new-chat", handler);
  },

  onMenuSearchSessions: (callback: () => void): (() => void) => {
    const handler = (): void => callback();
    ipcRenderer.on("menu-search-sessions", handler);
    return () => ipcRenderer.removeListener("menu-search-sessions", handler);
  },

  // Cron Jobs
  listCronJobs: (
    includeDisabled?: boolean,
    profile?: string,
  ): Promise<
    Array<{
      id: string;
      name: string;
      schedule: string;
      prompt: string;
      state: "active" | "paused" | "completed";
      enabled: boolean;
      next_run_at: string | null;
      last_run_at: string | null;
      last_status: string | null;
      last_error: string | null;
      repeat: { times: number | null; completed: number } | null;
      deliver: string[];
      skills: string[];
      script: string | null;
    }>
  > => ipcRenderer.invoke("list-cron-jobs", includeDisabled, profile),

  createCronJob: (
    schedule: string,
    prompt?: string,
    name?: string,
    deliver?: string,
    profile?: string,
  ): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke(
      "create-cron-job",
      schedule,
      prompt,
      name,
      deliver,
      profile,
    ),

  removeCronJob: (
    jobId: string,
    profile?: string,
  ): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("remove-cron-job", jobId, profile),

  pauseCronJob: (
    jobId: string,
    profile?: string,
  ): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("pause-cron-job", jobId, profile),

  resumeCronJob: (
    jobId: string,
    profile?: string,
  ): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("resume-cron-job", jobId, profile),

  triggerCronJob: (
    jobId: string,
    profile?: string,
  ): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("trigger-cron-job", jobId, profile),

  // Kanban
  kanbanListBoards: (includeArchived?: boolean, profile?: string) =>
    ipcRenderer.invoke("kanban-list-boards", includeArchived, profile),
  kanbanCurrentBoard: (profile?: string) =>
    ipcRenderer.invoke("kanban-current-board", profile),
  kanbanSwitchBoard: (slug: string, profile?: string) =>
    ipcRenderer.invoke("kanban-switch-board", slug, profile),
  kanbanCreateBoard: (
    slug: string,
    name?: string,
    switchAfter?: boolean,
    profile?: string,
  ) =>
    ipcRenderer.invoke("kanban-create-board", slug, name, switchAfter, profile),
  kanbanRemoveBoard: (slug: string, hardDelete?: boolean, profile?: string) =>
    ipcRenderer.invoke("kanban-remove-board", slug, hardDelete, profile),
  kanbanListTasks: (filters?: {
    status?: string;
    assignee?: string;
    tenant?: string;
    includeArchived?: boolean;
    profile?: string;
  }) => ipcRenderer.invoke("kanban-list-tasks", filters),
  kanbanGetTask: (taskId: string, profile?: string) =>
    ipcRenderer.invoke("kanban-get-task", taskId, profile),
  kanbanCreateTask: (
    input: {
      title: string;
      body?: string;
      assignee?: string;
      priority?: number;
      tenant?: string;
      workspace?: string;
      triage?: boolean;
      skills?: string[];
      maxRetries?: number;
    },
    profile?: string,
  ) => ipcRenderer.invoke("kanban-create-task", input, profile),
  selectFolder: (options?: {
    multiple?: boolean;
    includeFiles?: boolean;
  }): Promise<string | string[] | null> =>
    ipcRenderer.invoke("select-folder", options),
  revealInExplorer: (folderPath: string): Promise<boolean> =>
    ipcRenderer.invoke("reveal-in-explorer", folderPath),
  readDirectory: (
    dirPath: string,
  ): Promise<{ name: string; isDirectory: boolean }[] | null> =>
    ipcRenderer.invoke("read-directory", dirPath),

  watchContextFolder: (folder: string): Promise<void> =>
    ipcRenderer.invoke("watch-context-folder", folder),

  onContextFolderChanged: (callback: () => void): (() => void) => {
    const listener = (): void => callback();
    ipcRenderer.on("context-folder-changed", listener);
    return () => {
      ipcRenderer.removeListener("context-folder-changed", listener);
    };
  },

  getPathModifiedTime: (path: string): Promise<number | null> =>
    ipcRenderer.invoke("get-path-modified-time", path),
  listFilesRecursive: (
    folder: string,
  ): Promise<{ name: string; isDirectory: boolean; path: string }[] | null> =>
    ipcRenderer.invoke("list-files-recursive", folder),
  readFile: (
    filePath: string,
    maxBytes?: number,
  ): Promise<{ content: string; truncated: boolean } | null> =>
    ipcRenderer.invoke("read-file", filePath, maxBytes),
  writeFile: (
    filePath: string,
    content: string,
  ): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke("write-file", filePath, content),
  renameExplorerEntry: (
    root: string,
    path: string,
    name: string,
  ): Promise<{ ok: boolean; path?: string; error?: string }> =>
    ipcRenderer.invoke("explorer-rename", root, path, name),
  createExplorerEntry: (
    root: string,
    parent: string,
    name: string,
    kind: "file" | "directory",
  ): Promise<{ ok: boolean; path?: string; error?: string }> =>
    ipcRenderer.invoke("explorer-create", root, parent, name, kind),
  deleteExplorerEntry: (
    root: string,
    path: string,
  ): Promise<{ ok: boolean; path?: string; error?: string }> =>
    ipcRenderer.invoke("explorer-delete", root, path),
  copyExplorerEntry: (
    root: string,
    source: string,
    destination: string,
  ): Promise<{ ok: boolean; path?: string; error?: string }> =>
    ipcRenderer.invoke("explorer-copy", root, source, destination),
  importExplorerEntry: (
    root: string,
    source: string,
    destination: string,
  ): Promise<{ ok: boolean; path?: string; error?: string }> =>
    ipcRenderer.invoke("explorer-import", root, source, destination),
  listAndroidDevices: (): Promise<{ devices: AndroidDevice[]; error?: string }> => ipcRenderer.invoke("android-logcat:devices"),
  startAndroidLogcat: (serial: string): Promise<LogcatStartResult> => ipcRenderer.invoke("android-logcat:start", serial),
  readAndroidLogcat: (id: string, after: number): Promise<LogcatSnapshot> => ipcRenderer.invoke("android-logcat:read", id, after),
  stopAndroidLogcat: (id: string): Promise<void> => ipcRenderer.invoke("android-logcat:stop", id),
  readClipboardFiles: (): Promise<string[]> =>
    ipcRenderer.invoke("explorer-read-clipboard"),
  listExplorerSshConnections: (): Promise<
    Array<{
      id: string;
      label: string;
      host: string;
      port: number;
      username: string;
      keyPath: string;
      rootPath: string;
    }>
  > => ipcRenderer.invoke("ssh-list-connections"),
  saveExplorerSshConnection: (input: {
    id?: string;
    label?: string;
    host: string;
    port: number;
    username: string;
    keyPath: string;
  }): Promise<{ ok: boolean; error?: string; connection?: { id: string; label: string } }> =>
    ipcRenderer.invoke("ssh-save-connection", input),
  deleteExplorerSshConnection: (id: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke("ssh-delete-connection", id),
  testExplorerSshConnection: (
    id: string,
    password?: string,
  ): Promise<{ ok: boolean; error?: string; home?: string; needsPassword?: boolean }> =>
    ipcRenderer.invoke("ssh-test-connection", id, password),
  writeClipboardFiles: (paths: string[]): Promise<void> =>
    ipcRenderer.invoke("explorer-write-clipboard", paths),
  openFileInEditor: (filePath: string): Promise<boolean> =>
    ipcRenderer.invoke("open-file-in-editor", filePath),
  openTerminal: (dirPath: string): Promise<boolean> =>
    ipcRenderer.invoke("open-terminal", dirPath),
  gitIgnoreList: (dir: string, offset = 0, query = "", sort: "name" | "date" = "name") => ipcRenderer.invoke("git-ignore-list", dir, offset, query, sort),
  gitIgnoreUnignore: (dir: string, path: string, version: string) => ipcRenderer.invoke("git-ignore-unignore", dir, path, version),
  gitIgnoreAdd: (dir: string, path: string) => ipcRenderer.invoke("git-ignore-add", dir, path),
  gitIgnoreAddMany: (dir: string, paths: string[]) => ipcRenderer.invoke("git-ignore-add-many", dir, paths),
  gitIgnoreRemove: (dir: string, line: number, pattern: string, version: string) => ipcRenderer.invoke("git-ignore-remove", dir, line, pattern, version),
  gitRenameCheck: (dir: string, hash: string) => ipcRenderer.invoke("git-rename-check", dir, hash),
  gitRenameCommit: (dir: string, hash: string, message: string) => ipcRenderer.invoke("git-rename-commit", dir, hash, message),
  gitBranches: (dir: string) => ipcRenderer.invoke("git-branches", dir),
  gitStashList: (dir: string) => ipcRenderer.invoke("git-stash-list", dir),
  gitStashCreate: (dir: string, paths: string[]) => ipcRenderer.invoke("git-stash-create", dir, paths),
  gitStashApply: (dir: string, hashes: string[]) => ipcRenderer.invoke("git-stash-apply", dir, hashes),
  gitStashDrop: (dir: string, hashes: string[]) => ipcRenderer.invoke("git-stash-drop", dir, hashes),
  gitStashDiff: (dir: string, hash: string) => ipcRenderer.invoke("git-stash-diff", dir, hash),
  gitStashFiles: (dir: string, hash: string) => ipcRenderer.invoke("git-stash-files", dir, hash),
  gitStashFileDiff: (dir: string, hash: string, path: string) => ipcRenderer.invoke("git-stash-file-diff", dir, hash, path),
  gitStashRestoreFiles: (dir: string, selections: import("../shared/git-stash").GitStashFileSelection[]) => ipcRenderer.invoke("git-stash-restore-files", dir, selections),
  gitStashDeleteFiles: (dir: string, selections: import("../shared/git-stash").GitStashFileSelection[]) => ipcRenderer.invoke("git-stash-delete-files", dir, selections),
  gitBranchChange: (dir: string, action: import("../shared/git-branches").GitBranchAction, name: string, current: string | null) => ipcRenderer.invoke("git-branch-change", dir, action, name, current),
  gitRemoteAdd: (dir: string, name: string, url: string) => ipcRenderer.invoke("git-remote-add", dir, name, url),
  gitRemoteSetUrl: (dir: string, name: string, url: string, pushUrl?: string) => ipcRenderer.invoke("git-remote-set-url", dir, name, url, pushUrl),
  gitRemoteRename: (dir: string, oldName: string, newName: string) => ipcRenderer.invoke("git-remote-rename", dir, oldName, newName),
  gitBranchUpstream: (dir: string, action: "set" | "unset" | "publish", branch: string, remote: string, target: string, fingerprint?: string) => ipcRenderer.invoke("git-branch-upstream", dir, action, branch, remote, target, fingerprint),
  gitInit: (dir: string) => ipcRenderer.invoke("git-init", dir),
  captureWorkspaceSnapshot: (folder: string): Promise<WorkspaceSnapshot> =>
    ipcRenderer.invoke("capture-workspace-snapshot", folder),
  getSessionTurnActivity: (sessionId: string): Promise<SessionTurnActivity> =>
    ipcRenderer.invoke("session-turn-activity", sessionId),
  stopSessionTurn: (sessionId: string): Promise<StopSessionTurnResult> =>
    ipcRenderer.invoke("stop-session-turn", sessionId),
  gitRepoStatus: (dir: string) => ipcRenderer.invoke("git-repo-status", dir),
  gitLog: (dir: string, opts?: { max?: number; from?: string; to?: string }) =>
    ipcRenderer.invoke("git-log", dir, opts),
  gitCommitDiff: (dir: string, hash: string) =>
    ipcRenderer.invoke("git-commit-diff", dir, hash),
  gitRemoteHost: (dir: string) => ipcRenderer.invoke("git-remote-host", dir),
  gitSetToken: (host: string, token: string) =>
    ipcRenderer.invoke("git-set-token", host, token),
  gitGetToken: (host: string) => ipcRenderer.invoke("git-get-token", host),
  gitDiff: (dir: string, path: string, staged: boolean) =>
    ipcRenderer.invoke("git-diff", dir, path, staged),
  gitDiscard: (dir: string, path: string) => ipcRenderer.invoke("git-discard", dir, path),
  gitStage: (dir: string, paths: string[]) =>
    ipcRenderer.invoke("git-stage", dir, paths),
  gitUnstage: (dir: string, paths: string[]) =>
    ipcRenderer.invoke("git-unstage", dir, paths),
  gitCommit: (dir: string, message: string) =>
    ipcRenderer.invoke("git-commit", dir, message),
  gitPull: (dir: string) => ipcRenderer.invoke("git-pull", dir),
  gitPush: (dir: string) => ipcRenderer.invoke("git-push", dir),
  gitFetch: (dir: string) => ipcRenderer.invoke("git-fetch", dir),
  gitResolveConflict: (dir: string, path: string, side: "ours" | "theirs") =>
    ipcRenderer.invoke("git-conflict-resolve", dir, path, side),
  gitRevert: (dir: string, hash: string) => ipcRenderer.invoke("git-revert", dir, hash),
  gitRevertAbort: (dir: string) => ipcRenderer.invoke("git-revert-abort", dir),
  getGitWorkingTreeChanges: (
    dir: string,
    opts?: { maxFiles?: number },
  ): Promise<
    {
      path: string;
      before: string | null;
      after: string | null;
      status: string;
    }[]
  > => ipcRenderer.invoke("git-working-tree-changes", dir, opts),
  everythingSearch: (
    query: string,
    rootPath?: string,
  ): Promise<{ name: string; isDirectory: boolean; path: string }[] | null> =>
    ipcRenderer.invoke("everything-search", query, rootPath),
  searchInFiles: (
    roots: string[],
    query: string,
    opts?: { maxFiles?: number; maxMatchesPerFile?: number },
  ): Promise<{ path: string; matches: { line: number; text: string }[] }[]> =>
    ipcRenderer.invoke("search-in-files", roots, query, opts),
  listKnowledgeBundles: () => ipcRenderer.invoke("list-knowledge-bundles"),
  exportKnowledgePackage: (settings: import("../shared/knowledge-package").KnowledgeSourceSettings) => ipcRenderer.invoke("knowledge:export-package", settings),
  previewKnowledgePackage: (): Promise<import("../shared/knowledge-package").KnowledgePackagePreview | null> => ipcRenderer.invoke("knowledge:preview-package"),
  importKnowledgePackage: (options: import("../shared/knowledge-package").KnowledgeImportOptions): Promise<import("../shared/knowledge-package").KnowledgeImportResult> => ipcRenderer.invoke("knowledge:import-package", options),
  getKnowledgeDocumentReferences: (key: string): Promise<{ start: number; end: number; text: string; path: string }[]> => ipcRenderer.invoke("knowledge:document-references", key),
  saveKnowledgeDocument: (key: string, content: string, refs: { start: number; end: number; text: string; path: string }[], roots: string[]): Promise<boolean> => ipcRenderer.invoke("knowledge:save-document", key, content, refs, roots),
  listKnowledgeSources: (): Promise<import("../shared/knowledge-package").KnowledgeSource[]> => ipcRenderer.invoke("knowledge:portable-sources"),
  locateKnowledgeSource: (id: string, root: string): Promise<import("../shared/knowledge-package").KnowledgeSourceSettings> => ipcRenderer.invoke("knowledge:locate-source", id, root),
  createKnowledgeBundle: (name: string) =>
    ipcRenderer.invoke("create-knowledge-bundle", name),
  deleteKnowledgeBundle: (name: string) =>
    ipcRenderer.invoke("delete-knowledge-bundle", name),
  renameKnowledgeBundle: (bundleName: string, newBundleName: string) =>
    ipcRenderer.invoke("rename-knowledge-bundle", bundleName, newBundleName),
  moveKnowledgeFile: (
    bundleName: string,
    fileName: string,
    targetBundleName: string,
  ) =>
    ipcRenderer.invoke(
      "move-knowledge-file",
      bundleName,
      fileName,
      targetBundleName,
    ),
  readKnowledgeFile: (bundleName: string, fileName: string) =>
    ipcRenderer.invoke("read-knowledge-file", bundleName, fileName),
  writeKnowledgeFile: (bundleName: string, fileName: string, content: string) =>
    ipcRenderer.invoke("write-knowledge-file", bundleName, fileName, content),
  renameKnowledgeFile: (
    bundleName: string,
    oldFileName: string,
    newFileName: string,
  ) =>
    ipcRenderer.invoke(
      "rename-knowledge-file",
      bundleName,
      oldFileName,
      newFileName,
    ),
  deleteKnowledgeFile: (bundleName: string, fileName: string) =>
    ipcRenderer.invoke("delete-knowledge-file", bundleName, fileName),
  importKnowledgeFolder: (sourceFolderPath: string, bundleName: string) =>
    ipcRenderer.invoke("import-knowledge-folder", sourceFolderPath, bundleName),
  exportCommand: (payload: { id: string; destination: string }) =>
    ipcRenderer.invoke("commands:export", payload),
  listCommands: () => ipcRenderer.invoke("commands:list"),
  saveCommand: (record: {
    id: string;
    name: string;
    command: string;
    description: string;
    cwd: string;
    folder: string;
    createdAt: number;
    updatedAt: number;
  }) => ipcRenderer.invoke("commands:save", record),
  deleteCommand: (id: string) => ipcRenderer.invoke("commands:delete", id),
  terminalCreate: (payload: { cwd: string; cols: number; rows: number }) =>
    ipcRenderer.invoke("terminal:create", payload),
  getTerminalPreference: (): Promise<"powershell" | "cmd"> => ipcRenderer.invoke("terminal:get-preference"),
  setTerminalPreference: (shell: "powershell" | "cmd"): Promise<boolean> => ipcRenderer.invoke("terminal:set-preference", shell),
  terminalWrite: (payload: { id: string; data: string; cwd?: string }) =>
    ipcRenderer.invoke("terminal:write", payload),
  terminalResize: (payload: { id: string; cols: number; rows: number }) =>
    ipcRenderer.invoke("terminal:resize", payload),
  terminalKill: (id: string) => ipcRenderer.invoke("terminal:kill", id),
  commandRun: (payload: { commandId: string; cwd: string; command: string }) =>
    ipcRenderer.invoke("command:run", payload),
  commandRunOs: (payload: {
    commandId: string;
    cwd: string;
    command: string;
  }) => ipcRenderer.invoke("command:run-os", payload),
  onTerminalData: (
    callback: (payload: { id: string; data: string }) => void,
  ) => {
    const listener = (
      _e: unknown,
      payload: { id: string; data: string },
    ): void => callback(payload);
    ipcRenderer.on("terminal:data", listener);
    return () => ipcRenderer.removeListener("terminal:data", listener);
  },
  onTerminalExit: (callback: (payload: { id: string }) => void) => {
    const listener = (_e: unknown, payload: { id: string }): void =>
      callback(payload);
    ipcRenderer.on("terminal:exit", listener);
    return () => ipcRenderer.removeListener("terminal:exit", listener);
  },
  readImageFile: (filePath: string): Promise<string | null> =>
    ipcRenderer.invoke("read-image-file", filePath),
  kanbanAssignTask: (
    taskId: string,
    assignee: string | null,
    profile?: string,
  ) => ipcRenderer.invoke("kanban-assign-task", taskId, assignee, profile),
  kanbanCompleteTask: (taskId: string, result?: string, profile?: string) =>
    ipcRenderer.invoke("kanban-complete-task", taskId, result, profile),
  kanbanBlockTask: (taskId: string, reason?: string, profile?: string) =>
    ipcRenderer.invoke("kanban-block-task", taskId, reason, profile),
  kanbanUnblockTask: (taskId: string, profile?: string) =>
    ipcRenderer.invoke("kanban-unblock-task", taskId, profile),
  kanbanArchiveTask: (taskId: string, profile?: string) =>
    ipcRenderer.invoke("kanban-archive-task", taskId, profile),
  kanbanPromoteTask: (taskId: string, profile?: string) =>
    ipcRenderer.invoke("kanban-promote-task", taskId, profile),
  kanbanScheduleTask: (taskId: string, reason?: string, profile?: string) =>
    ipcRenderer.invoke("kanban-schedule-task", taskId, reason, profile),
  kanbanSpecifyTask: (taskId: string, profile?: string) =>
    ipcRenderer.invoke("kanban-specify-task", taskId, profile),
  kanbanReclaimTask: (taskId: string, reason?: string, profile?: string) =>
    ipcRenderer.invoke("kanban-reclaim-task", taskId, reason, profile),
  kanbanCommentTask: (taskId: string, body: string, profile?: string) =>
    ipcRenderer.invoke("kanban-comment-task", taskId, body, profile),
  kanbanDispatchOnce: (dryRun?: boolean, profile?: string) =>
    ipcRenderer.invoke("kanban-dispatch-once", dryRun, profile),
  kanbanListClaw3dHqTasks: () =>
    ipcRenderer.invoke("kanban-list-claw3d-hq-tasks"),

  // Shell
  openExternal: (url: string): Promise<void> =>
    ipcRenderer.invoke("open-external", url),

  // Backup / Import
  runHermesBackup: (
    profile?: string,
  ): Promise<{ success: boolean; path?: string; error?: string }> =>
    ipcRenderer.invoke("run-hermes-backup", profile),

  runHermesImport: (
    archivePath: string,
    profile?: string,
  ): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("run-hermes-import", archivePath, profile),

  // Debug dump
  runHermesDump: (): Promise<string> => ipcRenderer.invoke("run-hermes-dump"),

  // Backend compatibility check & patch
  checkBackendCompat: (): Promise<{
    ok: boolean;
    compatible: boolean;
    applied: boolean;
    version: string;
    detail: string;
    error?: string;
  }> => ipcRenderer.invoke("check-backend-compat"),

  // Memory providers
  discoverMemoryProviders: (
    profile?: string,
  ): Promise<
    Array<{
      name: string;
      description: string;
      installed: boolean;
      active: boolean;
      envVars: string[];
    }>
  > => ipcRenderer.invoke("discover-memory-providers", profile),

  // MCP servers
  listMcpServers: (
    profile?: string,
  ): Promise<
    Array<{
      name: string;
      type: "http" | "stdio" | "unknown";
      transport: "http" | "stdio" | "unknown";
      enabled: boolean;
      detail: string;
      url?: string;
      command?: string;
      args: string[];
      env: Record<string, string>;
      auth?: string;
      tools?: unknown;
    }>
  > => ipcRenderer.invoke("list-mcp-servers", profile),
  addMcpServer: (
    input: {
      name: string;
      type: "http" | "stdio";
      url?: string;
      command?: string;
      args?: string[];
      env?: Record<string, string>;
      auth?: string;
    },
    profile?: string,
  ): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("add-mcp-server", input, profile),
  updateMcpServer: (
    originalName: string,
    input: {
      name: string;
      type: "http" | "stdio";
      url?: string;
      command?: string;
      args?: string[];
      env?: Record<string, string>;
      auth?: string;
    },
    profile?: string,
  ): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("update-mcp-server", originalName, input, profile),
  removeMcpServer: (
    name: string,
    profile?: string,
  ): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("remove-mcp-server", name, profile),
  setMcpServerEnabled: (
    name: string,
    enabled: boolean,
    profile?: string,
  ): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("set-mcp-server-enabled", name, enabled, profile),
  testMcpServer: (
    name: string,
    profile?: string,
  ): Promise<{
    success: boolean;
    error?: string;
    tools?: Array<{ name: string; description: string }>;
  }> => ipcRenderer.invoke("test-mcp-server", name, profile),
  listMcpCatalog: (
    profile?: string,
  ): Promise<{
    entries: Array<{
      name: string;
      description: string;
      source: string;
      transport: "http" | "stdio" | "unknown";
      authType: string;
      requiredEnv: Array<{ name: string; prompt: string; required: boolean }>;
      needsInstall: boolean;
      installed: boolean;
      enabled: boolean;
    }>;
    diagnostics: unknown[];
    error?: string;
  }> => ipcRenderer.invoke("list-mcp-catalog", profile),
  installMcpCatalogEntry: (
    name: string,
    env?: Record<string, string>,
    profile?: string,
  ): Promise<{
    success: boolean;
    error?: string;
    background?: boolean;
    action?: string;
  }> => ipcRenderer.invoke("install-mcp-catalog-entry", name, env, profile),

  // Discover marketplace (community registry)
  fetchRegistry: (force?: boolean) =>
    ipcRenderer.invoke("registry-fetch", force),
  fetchModelRegistry: (force?: boolean) =>
    ipcRenderer.invoke("registry-fetch-models", force),
  listInstalledRegistry: (profile?: string) =>
    ipcRenderer.invoke("registry-list-installed", profile),
  fetchRegistryDetail: (kind: string, item: unknown) =>
    ipcRenderer.invoke("registry-detail", kind, item),
  installRegistryItem: (
    kind: string,
    item: unknown,
    profile?: string,
  ): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("registry-install", kind, item, profile),

  // Log viewer
  readLogs: (
    logFile?: string,
    lines?: number,
  ): Promise<{ content: string; path: string }> =>
    ipcRenderer.invoke("read-logs", logFile, lines),

  // Mid-turn dangerous-command approval. Main owns the native dialog (and the
  // taskbar flash); this renderer only needs the user's choice, because the
  // dashboard chat transport answers `approval.respond` over its own socket.
  promptApproval: (opts: {
    choices?: string[];
    command?: string;
    description?: string;
  }): Promise<string> => ipcRenderer.invoke("approval-prompt", opts),
};

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld("electron", electronAPI);
    contextBridge.exposeInMainWorld("hermesAPI", hermesAPI);
  } catch (error) {
    console.error(error);
  }
} else {
  // @ts-ignore (define in dts)
  window.electron = electronAPI;
  // @ts-ignore (define in dts)
  window.hermesAPI = hermesAPI;
}
