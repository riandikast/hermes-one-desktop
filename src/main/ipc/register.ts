import { listAndroidDevices, startAndroidLogcat, readAndroidLogcat, stopAndroidLogcat, stopOwnedAndroidLogcats } from "../android-logcat";
import {
  app,
  shell,
  BrowserWindow,
  ipcMain,
  Menu,
  nativeTheme,
  dialog,
  clipboard,
  safeStorage,
} from "electron";
import { extname, isAbsolute, join } from "path";
import { GitHubAuth } from "../github-auth";
import { getKeyboardShortcuts, setKeyboardShortcuts, setShortcutRecording } from "../keyboard-shortcut-settings";
import { getKeepAwakeState, setKeepAwakeMode, setKeepAwakeWorking } from "../keep-awake";
import { listDashboardPlugins, manageDashboardPlugin } from "../dashboard-plugins";
import {
  getNotificationPrefs,
  setNotificationPrefs,
  showDesktopNotification,
} from "../desktop-notifications";
import {
  getFallbackProviders,
  getMoaConfig,
  saveMoaConfig,
  type MoaConfig,
} from "../model-extras";
import { buildMenu } from "../app/menu";
import { registerKnowledgePackageHandlers } from "./knowledge-packages";
import { listAgentUserProviders } from "../agent-config-providers";
import { randomUUID } from "crypto";
import { readdir, readFile, stat, writeFile } from "fs/promises";
import { watch } from "fs";
import type { FSWatcher } from "fs";
import { getActiveProfileNameSync } from "../utils";
import type { Attachment } from "../../shared/attachments";
import type { SessionModelOverride } from "../../shared/model-override";
import type { AppLocale } from "../../shared/i18n/types";
import type {
  DesktopSessionContinuationItem,
  DesktopSessionLocalError,
} from "../../shared/session-continuation";
import { stageAttachment, clearStagedAttachments } from "../attachment-staging";
import { searchFileContents } from "../file-content-search";
import { captureWorkspaceSnapshot } from "../workspace-snapshot";
import { getSessionTurnActivity, stopSessionTurn } from "../turn-activity";
import {
  copyExplorerEntry,
  createExplorerEntry,
  deleteExplorerEntry,
  importExplorerEntry,
  renameExplorerEntry,
} from "../file-explorer-ops";
import { readClipboardFilePaths, writeClipboardFilePaths } from "../clipboard-files";
import { parseRemotePath, type ExplorerSshConnection } from "../../shared/remote-path";
import {
  deleteExplorerSshConnection,
  findExplorerSshConnection,
  listExplorerSshConnections,
  saveExplorerSshConnection,
  sshExplorerCopy,
  sshExplorerCreate,
  sshExplorerDelete,
  sshExplorerList,
  sshExplorerRead,
  sshExplorerRename,
  sshExplorerTest,
  sshExplorerWrite,
  updateExplorerSshRoot,
} from "../ssh-explorer";
import { zoomBy, zoomApply } from "../zoom";
import { listInstalledFonts } from "../system-fonts";
import { promptApproval, type ApprovalPromptOptions } from "../gatewayPrompt";
import { persistPromptImageAttachments } from "../session-attachment-store";
import {
  discoverProviderModels,
  getModelContextWindow,
} from "../model-discovery";
import {
  persistSessionContinuation,
  persistSessionLocalError,
  persistSessionFileChanges,
  resolveSessionLocalErrorsForPrompt,
  clearSessionLocalErrors,
} from "../session-continuation-store";
import {
  getSessionContextFoldersForSession,
  setSessionContextFolders,
  getRecentSessionContextFolders,
} from "../session-context-folder-store";
import {
  getSessionModelOverride,
  setSessionModelOverride,
} from "../session-model-override-store";
import {
  materializeDataUrlToTemp,
  readMediaAsDataUrl,
  saveMedia,
  mediaFileExists,
} from "../media";
import { gitIgnoreEdit, gitIgnoreList, gitIgnoreAddMany } from "../git-ignore";
import { fetchPluginCatalog } from "../plugin-catalog";
import { disablePet, getActivePet, getPetGallery, getPetThumb, selectPet } from "../pets";
import { profileHome as pluginCatalogHome } from "../utils";
import { gitBranches, gitBranchChange, gitRemoteAdd, gitRemoteRename, gitRemoteSetUrl, gitBranchUpstream } from "../git-branches";
import { gitStashList, gitStashCreate, gitStashApply, gitStashDrop, gitStashDiff } from "../git-stash";
import { gitStashFiles, gitStashFileDiff, gitStashRestoreFiles, gitStashDeleteFiles } from "../git-stash-files";
import type { GitStashFileSelection } from "../../shared/git-stash";
import { gitRenameCheck, gitRenameCommit } from "../git-rename";
import type { GitBranchAction } from "../../shared/git-branches";
import { openTerminalInDirectory } from "../terminal-launcher";
import { getTerminalPreference, setTerminalPreference } from "../terminal-preference";
import { exportCommand } from "../command-export";
import {
  gitRepoStatus,
  gitInit,
  gitDiff,
  gitDiscard,
  gitStage,
  gitUnstage,
  gitCommit,
  gitPull,
  gitPush,
  gitFetch,
  gitResolveConflict,
  gitRevert,
  gitRevertAbort,
  gitRemoteHost,
  gitLog,
  gitCommitDiff,
  getGitWorkingTreeChanges,
  setGitTokenProvider,
} from "../git";
import {
  loadGitTokens,
  saveGitTokens,
  type TokenCipher,
} from "../git-credentials";
import { queryEverything } from "../everything-search";
import {
  listKnowledgeBundles,
  createKnowledgeBundle,
  deleteKnowledgeBundle,
  renameKnowledgeBundle,
  moveKnowledgeFile,
  readKnowledgeFile,
  writeKnowledgeFile,
  renameKnowledgeFile,
  deleteKnowledgeFile,
  importKnowledgeFolder,
  buildKnowledgeIndex,
  buildFolderIndex,
} from "../knowledge";
import {
  deleteCommand,
  listCommands,
  saveCommand,
  type CommandRecord,
} from "../command-store";
import {
  buildFeedLine,
  createTerminalSession,
  killSession,
  resolveShellExecutable,
  resizeSession,
  shellKindFor,
  writeToSession,
} from "../terminal-session";
import {
  runCommandInOsTerminal,
  scheduleScriptCleanup,
  writeTempScript,
} from "../run-command";
import {
  getGpuStatus,
  reenableGpuAndRelaunch,
  setGpuPreference,
  relaunchApp,
} from "../gpu-fallback";
import type { GpuPreferenceMode } from "../../shared/gpu";
import { checkBackendUpdate } from "../backend-update";
import { compareChangelog, desktopReleaseNotes } from "../changelog";
import {
  checkInstallStatus,
  HERMES_REPO,
  verifyInstall,
  runInstall,
  inspectInstallTarget,
  validateHermesHome,
  setHermesHomeOverride,
  getHermesVersion,
  clearVersionCache,
  runHermesDoctor,
  runHermesUpdate,
  checkOpenClawExists,
  runClawMigrate,
  runHermesBackup,
  runHermesImport,
  runHermesDump,
  discoverMemoryProviders,
  readLogs,
  type InstallProgress,
} from "../installer";
import { providerSetupError } from "../provider-support";
import { OFFICIAL_DEFAULT_PROVIDERS } from "../../shared/official-providers";
import {
  ensureLocalDashboardCompatibility,
  inspectLocalDashboardCompatibility,
  remoteHttpCompatibilityResult,
  ensureSshDashboardCompatibility,
} from "../hermes-agent-compat";
import {
  addMcpServer,
  updateMcpServer,
  installMcpCatalogEntry,
  listMcpCatalog,
  listMcpServers,
  removeMcpServer,
  setMcpServerEnabled,
  testMcpServer,
  type McpServerInput,
} from "../mcp-servers";
import {
  runHermesAuthLogin,
  cancelHermesAuthLogin,
  detectDeviceCode,
} from "../hermes-auth";
import { startDeviceLogin, cancelDeviceLogin } from "../hermes-account";
import {
  ensureHermesOneApiKey,
  fetchHermesOneCredits,
} from "../hermesone-provision";
import {
  syncAgents,
  getAgentSyncStatus,
  getLinkedAgentId,
} from "../agent-sync";
import {
  getAccount,
  clearAllAccounts,
  findAccountProfile,
} from "../account-store";
import {
  isRemoteMode,
  isRemoteOnlyMode,
  sendMessage,
  transcribeAudio,
  startGateway,
  startGatewayDetailed,
  stopGateway,
  isGatewayRunning,
  testRemoteConnection,
  restartGateway,
  notifyProfileSwitched,
  setSshRemoteApiKey,
  resolvePendingClarify,
} from "../hermes";
import {
  freshDashboardWebSocketUrl,
  getDashboardStatus,
  startDashboard,
  stopDashboard,
} from "../dashboard";
import {
  clearRemoteOAuthSession,
  connectionConfigAfterRemoteOAuthLogin,
  openRemoteOAuthLogin,
  probeRemoteAuthMode,
  remoteOAuthSessionState,
} from "../remote-oauth";
import {
  startSshTunnel,
  ensureSshTunnel,
  getSshTunnelUrl,
  stopSshTunnel,
  testSshConnection,
  isSshTunnelActive,
} from "../ssh-tunnel";
import {
  getClaw3dStatus,
  setupClaw3d,
  startDevServer,
  stopDevServer,
  startAdapter,
  stopAdapter,
  startAll as startClaw3dAll,
  stopAll as stopClaw3d,
  getClaw3dLogs,
  setClaw3dPort,
  getClaw3dPort,
  setClaw3dWsUrl,
  getClaw3dWsUrl,
  waitForClaw3dReady,
  type Claw3dSetupProgress,
} from "../claw3d";
import { startOfficeStack } from "../office-start";
import {
  readEnv,
  setEnvValue,
  getConfigValue,
  setConfigValue,
  getHermesHome,
  getModelConfig,
  setModelConfig,
  getCredentialPool,
  setCredentialPool,
  addCredentialPoolEntry,
  getConnectionConfig,
  getPublicConnectionConfig,
  normalizeRemoteChatTransport,
  resolveConnectionApiKeyUpdate,
  setConnectionConfig,
  getPlatformEnabled,
  setPlatformEnabled,
  getApiServerKeyStatus,
  invalidateSecretsCache,
  type ConnectionConfig,
} from "../config";
import { providerAuthStatuses } from "../provider-auth";
import { deleteLocalSessions } from "../session-delete";
import {
  getAuxiliaryConfig,
  setAuxiliaryTask,
  resetAuxiliaryToAuto,
} from "../auxiliary-config";
import {
  applySessionLocalOverlays,
  listSessions,
  getSessionMessages,
  getSessionMessagesBefore,
  searchSessionHistory,
  searchSessions,
  getSubagentGcDays,
  setSubagentGcDays,
  reapSubagentSessions,
} from "../sessions";
import {
  syncSessionCache,
  listCachedSessions,
  updateSessionTitle,
  updateSessionContextFoldersInCache,
} from "../session-cache";
import {
  remoteDeleteSession,
  remoteDeleteSessions,
  remoteGetSessionMessages,
  remoteListCachedSessions,
  remoteListSessions,
  remoteReadMediaAsDataUrl,
  remoteSearchSessions,
  remoteUpdateSessionTitle,
  type RemoteSessionConfig,
} from "../remote-sessions";
import {
  remoteGetHermesHome,
  remoteGetHermesVersion,
} from "../remote-metadata";
import {
  remoteGetSkillContent,
  remoteInstallSkill,
  remoteListInstalledSkills,
  remoteUninstallSkill,
} from "../remote-skills";
import {
  remoteAddModel,
  remoteGetModelConfig,
  remoteListModels,
  remoteRemoveModel,
  remoteSetModelConfig,
  remoteUpdateModel,
} from "../remote-models";
import {
  listModels,
  addModel,
  removeModel,
  updateModel,
  listModelDefinitions,
  getModelDefinition,
  setModelDefinition,
  removeModelDefinition,
  type SavedModel,
} from "../models";
import { validateChatReadiness } from "../validation";
import {
  runConfigHealthCheck,
  autoFixIssue,
  readConfigFixLog,
  type IssueCode,
} from "../config-health";
import {
  listProfiles,
  createProfile,
  deleteProfile,
  setActiveProfile,
} from "../profiles";
import {
  setProfileColor,
  setProfileAvatar,
  removeProfileAvatar,
  setProfileName,
} from "../profile-meta";
import {
  createWallet,
  deleteWallet,
  importWallet,
  listWallets,
  renameWallet,
} from "../wallet-store";
import {
  listCustomProviders,
  removeCustomProvider,
  upsertCustomProvider,
} from "../providers-store";
import { syncWalletsForProfile } from "../wallet-sync";
import { getWalletPortfolio, provisionAgentWallet } from "../wallet-actions";
import { getTokenBalances } from "../wallet-balances";
import type { ImportWalletInput } from "../../shared/wallets";
import {
  readMemory,
  addMemoryEntry,
  updateMemoryEntry,
  removeMemoryEntry,
  writeUserProfile,
} from "../memory";
import { readSoul, writeSoul, resetSoul } from "../soul";
import {
  getPlatformToolsets,
  getToolsets,
  setMessagingPlatformToolsetEnabled,
  setToolsetEnabled,
} from "../tools";
import {
  fetchRegistry,
  fetchModelRegistry,
  fetchRegistryDetail,
  listInstalledRegistry,
  installRegistryItem,
  type RegistryKind,
  type RegistryItem,
} from "../registry";
import {
  listInstalledSkills,
  listBundledSkills,
  getSkillContent,
  installSkill,
  uninstallSkill,
  installHubSkill,
  uninstallHubSkill,
  updateHubSkills,
} from "../skills";
import {
  getDashboardSkills,
  getDashboardToolsets,
  getHubSources,
  previewHubSkill,
  scanHubSkill,
  searchHubSkills,
  setDashboardSkillEnabled,
  setDashboardToolsetEnabled,
} from "../dashboard-capabilities";
import {
  listCronJobs,
  createCronJob,
  removeCronJob,
  pauseCronJob,
  resumeCronJob,
  triggerCronJob,
} from "../cronjobs";
import {
  applyMessagingPlatformUpdate,
  buildDesktopMessagingPlatforms,
  fetchRemoteMessagingPlatforms,
  readLocalGatewayPlatformStates,
  testDesktopMessagingPlatform,
  testRemoteMessagingPlatform,
  updateRemoteMessagingPlatform,
} from "../messaging-platforms";
import {
  listBoards as kanbanListBoards,
  currentBoard as kanbanCurrentBoard,
  switchBoard as kanbanSwitchBoard,
  createBoard as kanbanCreateBoard,
  removeBoard as kanbanRemoveBoard,
  listTasks as kanbanListTasks,
  getTask as kanbanGetTask,
  createTask as kanbanCreateTask,
  assignTask as kanbanAssignTask,
  completeTask as kanbanCompleteTask,
  blockTask as kanbanBlockTask,
  unblockTask as kanbanUnblockTask,
  archiveTask as kanbanArchiveTask,
  promoteTask as kanbanPromoteTask,
  scheduleTask as kanbanScheduleTask,
  specifyTask as kanbanSpecifyTask,
  reclaimTask as kanbanReclaimTask,
  commentTask as kanbanCommentTask,
  dispatchOnce as kanbanDispatchOnce,
  listClaw3dHqTasks as kanbanListClaw3dHqTasks,
  type CreateTaskInput,
} from "../kanban";
import { getAppLocale, setAppLocale } from "../locale";
import {
  sshListInstalledSkills,
  sshGetSkillContent,
  sshInstallSkill,
  sshUninstallSkill,
  sshListBundledSkills,
  sshReadMemory,
  sshAddMemoryEntry,
  sshUpdateMemoryEntry,
  sshRemoveMemoryEntry,
  sshWriteUserProfile,
  sshReadSoul,
  sshWriteSoul,
  sshResetSoul,
  sshGetToolsets,
  sshGetPlatformToolsets,
  sshSetToolsetEnabled,
  sshSetMessagingPlatformToolsetEnabled,
  sshReadEnv,
  sshSetEnvValue,
  sshGetConfigValue,
  sshSetConfigValue,
  sshGetHermesHome,
  sshGetModelConfig,
  sshSetModelConfig,
  sshListSessions,
  sshGetSessionMessages,
  sshSearchSessions,
  sshListProfiles,
  sshCreateProfile,
  sshDeleteProfile,
  sshGatewayStatus,
  sshStartGateway,
  sshStopGateway,
  sshEnsureDashboard,
  sshEnsureApiServerKey,
  sshWaitGatewayApiReady,
  resetSshDashboardAvailability,
  sshReadRemoteApiKey,
  sshResolveApiServerPort,
  sshReadDirectory,
  sshGetHermesVersion,
  sshReadLogs,
  sshGetPlatformEnabled,
  sshSetPlatformEnabled,
  sshListCachedSessions,
  sshRunDoctor,
  sshListModels,
  sshAddModel,
  sshRemoveModel,
  sshUpdateModel,
  sshRunUpdate,
  sshRunDump,
  sshDiscoverMemoryProviders,
} from "../ssh-remote";
import {
  sshInspectHermesTarget,
  sshProvisionDockerTarget,
} from "../ssh-docker";

export interface IpcContext {
  activeRuns: Map<string, () => void>;
  getMainWindow: () => BrowserWindow | null;
  notifyConnectionConfigChanged: () => void;
  notifyModelLibraryChanged: () => void;
  notifyCustomProvidersChanged: () => void;
  openExternalUrl: (rawUrl: unknown) => void;
}

const APP_NAME = process.env.HERMES_DESKTOP_APP_NAME?.trim() || "Hermes One";

type RemoteSessionBridgeConfig = RemoteSessionConfig;

async function getSshDashboardSessionConfig(
  conn: ConnectionConfig,
  profile?: string,
): Promise<RemoteSessionBridgeConfig> {
  if (conn.mode !== "ssh" || !conn.ssh)
    throw new Error("SSH connection is not configured.");
  // Start the UNIFIED machine `hermes dashboard` on the remote and tunnel to it.
  // It serves /api/* + the /api/ws chat WS for EVERY profile (scoped via
  // ?profile=, see RemoteSessionConfig.profile), NOT /v1 — chat over /v1 is the
  // gateway api_server (prepareSshTunnel gateway branch). All profiles share one
  // dashboard port + token so the single global SSH tunnel never thrashes. The
  // /api/* routes are gated by the dashboard session token (the api_server key is
  // rejected there). Returns null when the remote can't run the dashboard (no
  // web dist); we throw so callers fall back to legacy.
  const dash = await sshEnsureDashboard(conn.ssh, profile);
  if (!dash)
    throw new Error(
      "Hermes dashboard is unavailable on this SSH remote (needs Node + the dashboard web dist).",
    );
  await ensureSshTunnel({ ...conn.ssh, remotePort: dash.port });
  const remoteUrl = getSshTunnelUrl();
  if (!remoteUrl) throw new Error("SSH tunnel is not active.");
  setSshRemoteApiKey(dash.token);
  // The tunnel + token are the shared machine dashboard's; scope data to the
  // requested profile via `?profile=` (handled in dashboardApiUrl).
  return { remoteUrl, apiKey: dash.token, profile };
}

// Most session/metadata IPC calls don't carry a profile, but the unified SSH
// machine dashboard serves EVERY profile — an unscoped request silently
// returns the DEFAULT profile's data (wrong session list / transcript for a
// named-profile user). Fall back to the locally persisted active profile so
// `dashboardApiUrl` appends `?profile=` ("default" needs no param and is
// skipped there; explicit params like `profile=all` are never overridden).
function activeSshProfile(profile?: string): string {
  return profile?.trim() || getActiveProfileNameSync();
}

/**
 * Establish the SSH tunnel to the correct endpoint and cache the matching
 * credential — the remote dashboard (/api/* + chat WS; dashboard-token auth)
 * when available, else the gateway api_server (/v1; api_server-key auth) —
 * the dashboard is NOT a /v1 superset, the two are disjoint. EVERY SSH
 * tunnel entry point routes through this so they never target different ports
 * on the single global tunnel and thrash it (each `startSshTunnel` first calls
 * `stopSshTunnel`, so a 9119↔8642 flip-flop yields "SSH tunnel is not active").
 */
async function prepareSshTunnel(
  conn: ConnectionConfig,
  profile?: string,
): Promise<void> {
  if (conn.mode !== "ssh" || !conn.ssh) return;
  const dash =
    conn.sshChatTransport === "legacy"
      ? null
      : await sshEnsureDashboard(conn.ssh, profile);
  if (dash) {
    await ensureSshTunnel({ ...conn.ssh, remotePort: dash.port });
    setSshRemoteApiKey(dash.token);
    return;
  }
  // Gateway /v1 path — the no-build chat transport used when the remote has no
  // dashboard web dist (gateway-only installs) or when transport is "legacy".
  // SSH mode, unlike local mode, never provisioned the remote api_server, so a
  // fresh server had no /v1 endpoint at all (no API_SERVER_KEY → api_server
  // refuses to bind; API_SERVER_ENABLED unset → gateway never loads it). Ensure
  // both, then tunnel to the api_server and use that key.
  const { key, created } = await sshEnsureApiServerKey(conn.ssh, profile);
  const remotePort = await sshResolveApiServerPort(conn.ssh, profile);
  const running = await sshGatewayStatus(conn.ssh, profile);
  let apiReady = true;
  if (!running) {
    // Down → start it. (A cold tunnel must not take over a healthy gateway,
    // hence the status check; but a stopped gateway must be started.)
    await sshStartGateway(conn.ssh, profile);
    apiReady = await sshWaitGatewayApiReady(conn.ssh, remotePort);
  } else if (created) {
    // Up, but predates the key/enable we just wrote, so its api_server isn't
    // bound. Restart so it picks up the new env, then wait for /health.
    await sshStopGateway(conn.ssh, profile);
    await sshStartGateway(conn.ssh, profile);
    apiReady = await sshWaitGatewayApiReady(conn.ssh, remotePort);
  }
  // A false readiness result must FAIL setup — opening the tunnel and caching
  // the key anyway reports success while /v1 isn't bound, so the first chat
  // hits a confusing connection error later instead of a clear one here.
  if (!apiReady)
    throw new Error(
      `Remote gateway api_server did not become ready on port ${remotePort} ` +
        "(/health never answered). Check the gateway logs on the remote and retry.",
    );
  await ensureSshTunnel({ ...conn.ssh, remotePort });
  setSshRemoteApiKey(key);
}

async function withSshDashboardSessions<T>(
  conn: ConnectionConfig,
  dashboardOperation: (config: RemoteSessionBridgeConfig) => Promise<T>,
  legacyOperation?: () => Promise<T> | T,
  profile?: string,
): Promise<T> {
  if (conn.sshChatTransport === "legacy") {
    if (legacyOperation) return legacyOperation();
    throw new Error("This SSH session operation requires dashboard transport.");
  }
  try {
    return await dashboardOperation(
      await getSshDashboardSessionConfig(conn, profile),
    );
  } catch (err) {
    if (conn.sshChatTransport === "auto" && legacyOperation)
      return legacyOperation();
    throw err;
  }
}

async function withSshDashboardModelLibrary<T>(
  conn: ConnectionConfig,
  dashboardOperation: (config: RemoteSessionBridgeConfig) => Promise<T>,
  legacyOperation: () => Promise<T> | T,
  profile?: string,
): Promise<T> {
  if (conn.mode !== "ssh" || !conn.ssh)
    throw new Error("SSH connection is not configured.");
  if (conn.sshChatTransport === "legacy") return legacyOperation();
  try {
    // getSshDashboardSessionConfig starts the remote dashboard (which natively
    // serves /api/model/*) and tunnels to it — no gateway web_server patch /
    // restart dance needed.
    return await dashboardOperation(
      await getSshDashboardSessionConfig(conn, profile),
    );
  } catch (err) {
    // Auto transport degrades to the legacy CLI/file path when the dashboard
    // can't be reached — e.g. a gateway-only remote that can't run the
    // dashboard (no Node / no web dist). A forced "dashboard" transport
    // rethrows so the failure is visible.
    if (conn.sshChatTransport === "auto") {
      console.warn(
        "[ssh-model-library] Dashboard unavailable; " +
          "falling back to legacy SSH transport",
        err,
      );
      return legacyOperation();
    }
    throw err;
  }
}

async function withRemoteDashboard<T>(
  conn: ConnectionConfig,
  dashboardOperation: () => Promise<T>,
  legacyOperation: () => Promise<T> | T,
): Promise<T> {
  if (conn.remoteAuthMode === "oauth") {
    if (conn.remoteChatTransport === "legacy") {
      throw new Error(
        "Legacy remote transport cannot authenticate to an OAuth gateway.",
      );
    }
    return dashboardOperation();
  }
  if (conn.remoteChatTransport === "legacy") return legacyOperation();
  try {
    return await dashboardOperation();
  } catch (err) {
    if (conn.remoteChatTransport === "auto") return legacyOperation();
    throw err;
  }
}

async function getActiveDashboardMediaConfig(): Promise<RemoteSessionBridgeConfig | null> {
  const conn = getConnectionConfig();
  if (conn.mode === "remote") {
    if (conn.remoteChatTransport === "legacy") return null;
    if (!conn.remoteUrl.trim() || !conn.apiKey.trim()) return null;
    return { remoteUrl: conn.remoteUrl, apiKey: conn.apiKey };
  }
  if (conn.mode === "ssh") {
    if (conn.sshChatTransport === "legacy") return null;
    try {
      return await getSshDashboardSessionConfig(conn);
    } catch {
      return null;
    }
  }
  return null;
}

async function readMediaForCurrentConnection(
  filePath: string,
): Promise<string | null> {
  const local = readMediaAsDataUrl(filePath);
  if (local) return local;
  const remote = await getActiveDashboardMediaConfig();
  return remote ? remoteReadMediaAsDataUrl(remote, filePath) : null;
}

async function mediaFileExistsForCurrentConnection(
  filePath: string,
): Promise<boolean> {
  if (mediaFileExists(filePath)) return true;
  const remote = await getActiveDashboardMediaConfig();
  if (!remote) return false;
  return (await remoteReadMediaAsDataUrl(remote, filePath)) !== null;
}

async function resolveMediaForSave(src: string): Promise<string> {
  if (src.startsWith("data:") || /^https?:\/\//i.test(src)) return src;
  return (await readMediaForCurrentConnection(src)) ?? src;
}

/**
 * Resolve the saved-model library entry for an activated (provider, model) so
 * its `apiMode`/`contextLength` can be mirrored into config.yaml. When several
 * entries share the same provider+model — e.g. two `custom` endpoints exposing
 * the same model id over different transports/base URLs — a bare provider+model
 * `find` would return the wrong one and persist its transport, routing requests
 * over the wrong protocol. Disambiguate by base URL in that case; fall back to
 * the first match when none align (single-entry activations are unaffected).
 */
function resolveLibraryModelEntry(
  provider: string,
  model: string,
  baseUrl: string,
): SavedModel | undefined {
  const matches = listModels().filter(
    (m) => m.provider === provider && m.model === model,
  );
  if (matches.length <= 1) return matches[0];
  const norm = (u: string | undefined): string =>
    (u || "").trim().replace(/\/+$/, "");
  const target = norm(baseUrl);
  return matches.find((m) => norm(m.baseUrl) === target) ?? matches[0];
}

export function registerIpcHandlers(context: IpcContext): void {
  const logcatOwners = new Set<number>();
  const logcatOwner = (event: Electron.IpcMainInvokeEvent): number => {
    if (event.sender !== context.getMainWindow()?.webContents || event.senderFrame !== event.sender.mainFrame)
      throw new Error("Unauthorized Logcat request");
    if (!logcatOwners.has(event.sender.id)) {
      const owner = event.sender.id;
      logcatOwners.add(owner);
      event.sender.once("destroyed", () => {
        stopOwnedAndroidLogcats(owner);
        logcatOwners.delete(owner);
      });
      event.sender.on("render-process-gone", () => stopOwnedAndroidLogcats(owner));
      event.sender.on("did-navigate", () => stopOwnedAndroidLogcats(owner));
    }
    return event.sender.id;
  };
  ipcMain.handle("android-logcat:devices", (event) => {
    logcatOwner(event);
    return listAndroidDevices();
  });
  ipcMain.handle("android-logcat:start", (event, serial: unknown) => {
    try { return { ok: true, id: startAndroidLogcat(logcatOwner(event), serial) }; }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) }; }
  });
  ipcMain.handle("android-logcat:read", (event, id: unknown, after: unknown) =>
    readAndroidLogcat(logcatOwner(event), id, after));
  ipcMain.handle("android-logcat:stop", (event, id: unknown) =>
    stopAndroidLogcat(logcatOwner(event), id));
  const trustedShortcuts = (event: Electron.IpcMainInvokeEvent): boolean =>
    event.sender === context.getMainWindow()?.webContents && event.senderFrame === event.sender.mainFrame;
  ipcMain.handle("keyboard-shortcuts:get", (event) => {
    if (!trustedShortcuts(event)) throw new Error("Unauthorized shortcut request");
    return getKeyboardShortcuts();
  });
  ipcMain.handle("keyboard-shortcuts:set", (event, value: unknown) => {
    if (!trustedShortcuts(event)) return { ok: false, error: "Unauthorized shortcut request" };
    const result = setKeyboardShortcuts(value);
    if (result.ok) buildMenu({ getMainWindow: context.getMainWindow, openExternalUrl: context.openExternalUrl });
    return result;
  });
  ipcMain.handle("notifications:get", (event) => {
    if (!trustedShortcuts(event)) throw new Error("Unauthorized notification request");
    return getNotificationPrefs();
  });
  ipcMain.handle("notifications:set", (event, value: unknown) => {
    if (!trustedShortcuts(event)) throw new Error("Unauthorized notification request");
    return setNotificationPrefs(value);
  });
  ipcMain.handle("notifications:test", (event, title: unknown, body: unknown) => {
    if (!trustedShortcuts(event)) {
      return { shown: false, reason: "Unauthorized notification request" };
    }
    const shown = showDesktopNotification({
      kind: "test",
      title: typeof title === "string" && title.trim() ? title : "Hermes One",
      body: typeof body === "string" && body.trim() ? body : "Notifications are working.",
    });
    return { shown, reason: shown ? undefined : "Off in Notification settings" };
  });
  ipcMain.handle("keep-awake:get", (event) => {
    if (!trustedShortcuts(event)) throw new Error("Unauthorized keep-awake request");
    return getKeepAwakeState();
  });
  ipcMain.handle("keep-awake:set", (event, value: unknown) => {
    if (!trustedShortcuts(event)) throw new Error("Unauthorized keep-awake request");
    return setKeepAwakeMode(value);
  });
  // Turn activity comes from the renderer that owns the session, so the count
  // reflects real work instead of a timer guess.
  ipcMain.handle("keep-awake:working", (event, value: unknown) => {
    if (!trustedShortcuts(event)) return getKeepAwakeState();
    return setKeepAwakeWorking(value);
  });
  ipcMain.handle("keyboard-shortcuts:recording", (event, value: unknown) => {
    if (!trustedShortcuts(event) || typeof value !== "boolean") return;
    setShortcutRecording(value);
    // Rebuild without accelerators so a recorded chord cannot also fire its command.
    buildMenu({ getMainWindow: context.getMainWindow, openExternalUrl: context.openExternalUrl });
  });
  const githubAuth = new GitHubAuth();
  const trustedGitHubSender = (event: Electron.IpcMainInvokeEvent): boolean =>
    event.sender === context.getMainWindow()?.webContents &&
    event.senderFrame === event.sender.mainFrame;
  ipcMain.handle("github-auth:status", (event) => {
    if (!trustedGitHubSender(event)) throw new Error("Unauthorized GitHub settings request");
    return githubAuth.status();
  });
  ipcMain.handle("github-auth:signin", (event) => {
    if (!trustedGitHubSender(event)) throw new Error("Unauthorized GitHub settings request");
    return githubAuth.signIn();
  });
  ipcMain.handle("github-auth:token", (event, token: unknown) => {
    if (!trustedGitHubSender(event)) throw new Error("Unauthorized GitHub settings request");
    return githubAuth.signInWithToken(token);
  });
  ipcMain.handle("github-auth:select", (event, username: unknown) => {
    if (!trustedGitHubSender(event)) throw new Error("Unauthorized GitHub settings request");
    return githubAuth.selectAccount(username);
  });
  ipcMain.handle("github-auth:disconnect", (event, username: unknown) => {
    if (!trustedGitHubSender(event)) throw new Error("Unauthorized GitHub settings request");
    return githubAuth.disconnect(username);
  });
  ipcMain.handle("github-auth:cancel", (event) => {
    if (!trustedGitHubSender(event)) throw new Error("Unauthorized GitHub settings request");
    return githubAuth.cancel();
  });
  const {
    activeRuns,
    getMainWindow,
    notifyConnectionConfigChanged,
    notifyModelLibraryChanged,
    notifyCustomProvidersChanged,
    openExternalUrl,
  } = context;
  const mainWindow = getMainWindow();
  // UI zoom (Ctrl+± / Ctrl+0 / Shift+wheel)
  ipcMain.handle("zoom-by", (_event, delta: number) => {
    const win = getMainWindow();
    return win ? zoomBy(win, delta) : null;
  });
  ipcMain.handle("zoom-apply", (_event, level: number) => {
    const win = getMainWindow();
    return win ? zoomApply(win, level) : null;
  });
  // Installation
  ipcMain.handle("check-install", () => {
    return checkInstallStatus();
  });

  ipcMain.handle("verify-install", () => verifyInstall());

  ipcMain.handle("start-install", async (event) => {
    try {
      await runInstall((progress: InstallProgress) => {
        event.sender.send("install-progress", progress);
      }, mainWindow);
      return { success: true };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  });

  // Pre-install inspection + "use an existing installation" (issue #272).
  ipcMain.handle("inspect-install-target", () => inspectInstallTarget());
  ipcMain.handle("validate-hermes-home", (_event, dir: string) =>
    validateHermesHome(dir),
  );
  ipcMain.handle("adopt-hermes-home", (_event, dir: string) => {
    if (!validateHermesHome(dir)) return false;
    // Persist the choice only. HERMES_HOME is resolved once at module
    // load, so the override takes effect on the next launch — the renderer
    // asks the user to restart. (An app-driven relaunch is unreliable
    // under the dev server, which is torn down with the process.)
    setHermesHomeOverride(dir);
    return true;
  });
  // Mid-turn dangerous-command / execute_code approval. The dashboard chat
  // transport owns its own gateway WebSocket in the renderer, so the renderer
  // asks main for the native confirm dialog (which also flags the taskbar
  // while it waits) and sends `approval.respond` itself.
  ipcMain.handle("approval-prompt", (_event, opts: unknown) =>
    promptApproval((opts ?? {}) as ApprovalPromptOptions),
  );
  ipcMain.handle("quit-app", () => app.quit());

  // GPU fallback visibility: lets the Office tab explain SwiftShader slowness
  // and offer a one-click recovery instead of silently rendering 3D on the CPU.
  ipcMain.handle("get-gpu-status", () => getGpuStatus());
  ipcMain.handle("reenable-gpu", () => reenableGpuAndRelaunch());
  // Settings → Appearance hardware-acceleration preference. Validated here
  // because the renderer is untrusted for main-process file writes.
  ipcMain.handle("set-gpu-preference", (_event, mode: GpuPreferenceMode) => {
    if (mode !== "auto" && mode !== "on" && mode !== "off") return false;
    return setGpuPreference(mode);
  });
  ipcMain.handle("relaunch-app", () => relaunchApp());

  // Installed font families for the appearance pane. Enumerated in the main
  // process (the renderer cannot list system fonts in this Electron build) and
  // verified renderable before being offered to the user.
  ipcMain.handle("list-system-fonts", () => listInstalledFonts());

  // Hermes engine info
  ipcMain.handle("check-backend-update", async () => {
    if (getConnectionConfig().mode !== "local") {
      return { status: "unknown", detail: "Remote backend update checks are unavailable. Check the official repository on the backend host." };
    }
    return checkBackendUpdate(HERMES_REPO);
  });
  // SHAs are validated in compareChangelog before they reach the URL.
  ipcMain.handle("backend-changelog", (_event, installed: unknown, latest: unknown) =>
    compareChangelog("NousResearch/hermes-agent", String(installed), String(latest)));
  ipcMain.handle("desktop-release-notes", () => desktopReleaseNotes("riandikast/hermes-one-desktop", app.getVersion()));
  ipcMain.handle("get-hermes-version", async () => {
    const conn = getConnectionConfig();
    if (conn.mode === "remote") return remoteGetHermesVersion(conn);
    if (conn.mode === "ssh" && conn.ssh)
      return withSshDashboardSessions(
        conn,
        (config) => remoteGetHermesVersion(config),
        () => sshGetHermesVersion(conn.ssh),
        activeSshProfile(),
      );
    return getHermesVersion();
  });
  ipcMain.handle("refresh-hermes-version", async () => {
    const conn = getConnectionConfig();
    if (conn.mode === "remote") return remoteGetHermesVersion(conn);
    if (conn.mode === "ssh" && conn.ssh)
      return withSshDashboardSessions(
        conn,
        (config) => remoteGetHermesVersion(config),
        () => sshGetHermesVersion(conn.ssh),
        activeSshProfile(),
      );
    clearVersionCache();
    return getHermesVersion();
  });
  ipcMain.handle("run-hermes-doctor", () => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh) return sshRunDoctor(conn.ssh);
    return runHermesDoctor();
  });
  ipcMain.handle("run-hermes-update", async (event) => {
    try {
      const conn = getConnectionConfig();
      if (conn.mode === "remote") throw new Error("Update remote backends on their host using the official repository.");
      if (conn.mode === "ssh" && conn.ssh) {
        event.sender.send("install-progress", {
          step: 1,
          totalSteps: 1,
          title: "Updating remote Hermes Agent",
          detail: "Running hermes update over SSH...",
          log: "Running hermes update over SSH...\n",
        });
        await sshRunUpdate(conn.ssh);
        const compat = await ensureSshDashboardCompatibility(conn.ssh);
        if (!compat.ok) {
          event.sender.send("install-progress", {
            step: 1,
            totalSteps: 1,
            title: "Updating remote Hermes Agent",
            detail: "Dashboard compatibility check needs attention.",
            log: `Dashboard compatibility warning: ${
              compat.error ? `${compat.detail}: ${compat.error}` : compat.detail
            }\n`,
          });
        }
        await sshStartGateway(conn.ssh);
        await startSshTunnel(conn.ssh);
        // Authoritative SSH credential is the remote API_SERVER_KEY (see
        // getSshDashboardSessionConfig); conn.apiKey is remote-mode-only.
        const key = (await sshReadRemoteApiKey(conn.ssh)).trim();
        setSshRemoteApiKey(key);
        return { success: true };
      }
      await runHermesUpdate((progress: InstallProgress) => {
        event.sender.send("install-progress", progress);
      });
      const compat = ensureLocalDashboardCompatibility();
      if (!compat.ok) {
        event.sender.send("install-progress", {
          step: 1,
          totalSteps: 1,
          title: "Updating Hermes Agent",
          detail: "Dashboard compatibility check needs attention.",
          log: `Dashboard compatibility warning: ${
            compat.error ? `${compat.detail}: ${compat.error}` : compat.detail
          }\n`,
        });
      }
      return { success: true };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  });

  // OpenClaw migration
  ipcMain.handle("check-openclaw", () => checkOpenClawExists());
  ipcMain.handle("run-claw-migrate", async (event) => {
    try {
      await runClawMigrate((progress: InstallProgress) => {
        event.sender.send("install-progress", progress);
      });
      return { success: true };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  });

  // OAuth provider sign-in — spawns `hermes auth add <provider> --type
  // oauth`, streaming the CLI's output to the renderer's sign-in modal.
  ipcMain.handle("oauth-login", (event, provider: string, profile?: string) => {
    if (isRemoteMode()) {
      return { success: false, error: "Provider OAuth is unavailable for remote/SSH connections. Sign in on the backend host instead." };
    }
    // Codex uses a device-code flow: it prints a URL + code instead
    // of opening a browser. Watch the stream for that prompt, then
    // open the page and pre-copy the code so the user just pastes.
    let buffer = "";
    let deviceHandled = false;
    return runHermesAuthLogin(
      provider,
      (chunk) => {
        // The user can close the modal mid-flow before cancelHermesAuthLogin
        // tears down the subprocess; any send on a destroyed sender throws.
        if (event.sender.isDestroyed()) return;
        event.sender.send("oauth-login-progress", chunk);
        if (deviceHandled) return;
        buffer += chunk;
        const device = detectDeviceCode(buffer);
        if (device) {
          deviceHandled = true;
          openExternalUrl(device.url);
          clipboard.writeText(device.code);
          event.sender.send(
            "oauth-login-progress",
            `\n→ Code ${device.code} copied to clipboard — opening browser...\n`,
          );
        }
      },
      profile,
    );
  });
  ipcMain.handle("oauth-login-cancel", () => cancelHermesAuthLogin());

  // Hermes account sign-in — OAuth 2.0 Device Authorization Grant against the
  // Hermes backend. Streams progress to the renderer's modal, opens the browser
  // approval page once the code is issued, and stores the encrypted session.
  ipcMain.handle("hermes-account-login", async (event, profile?: string) => {
    const result = await startDeviceLogin(profile, {
      onCode: (info) => {
        if (event.sender.isDestroyed()) return;
        // Show the code in the modal, then open the browser to approve it.
        event.sender.send("hermes-account-login-code", info);
        openExternalUrl(info.verificationUriComplete);
      },
      emit: (chunk) => {
        if (event.sender.isDestroyed()) return;
        event.sender.send("hermes-account-login-progress", chunk);
      },
    });
    // Convenience auto-provision: a fresh sign-in should yield model access
    // without hand-adding keys. Best-effort and local-only — the key lands in
    // the local profile `.env`, which remote/SSH chat doesn't read.
    if (result.success && getConnectionConfig().mode === "local") {
      void ensureHermesOneApiKey(profile).catch(() => {});
    }
    return result;
  });
  ipcMain.handle("hermes-account-login-cancel", () => cancelDeviceLogin());
  // The account is device-wide (one Hermes One login for the whole app), but
  // account.json lives under whichever profile was active at sign-in. Resolve
  // it app-wide so switching the active agent doesn't read as signed out, and
  // sign out wherever the file lives.
  ipcMain.handle("hermes-account-get", (_event, profile?: string) =>
    getAccount(findAccountProfile() ?? profile),
  );
  ipcMain.handle("hermes-account-logout", () => {
    clearAllAccounts();
    return { success: true };
  });
  // Auto-provision a Hermes One Inference key from the signed-in account when
  // the profile has none (idempotent — an existing key is never replaced, the
  // backend shows the raw key only once). Local mode only: the key is written
  // to the local profile `.env`, which remote/SSH chat doesn't read — issuing
  // one there would strand an orphan key on the backend every screen visit.
  ipcMain.handle("hermesone-ensure-key", (_event, profile?: string) => {
    if (getConnectionConfig().mode !== "local") {
      return { status: "error", error: "Local connections only." };
    }
    return ensureHermesOneApiKey(profile?.trim() || getActiveProfileNameSync());
  });
  // The signed-in account's AI-credit balance, shown on the account card.
  ipcMain.handle("hermesone-credits", () => fetchHermesOneCredits());

  // Cloud agent sync — reconciles local profiles with the signed-in Hermes One
  // account's cloud agents. `agent-sync-updated` tells the renderer to reload
  // its profile list (pull-created profiles appear without a manual refresh).
  ipcMain.handle("agent-sync-run", async (event) => {
    const result = await syncAgents();
    if (!event.sender.isDestroyed()) {
      event.sender.send("agent-sync-updated", result);
    }
    return result;
  });
  ipcMain.handle("agent-sync-status", () => getAgentSyncStatus());
  // The cloud agent id a profile is currently linked to (null when unlinked),
  // for the per-profile Sync tab.
  ipcMain.handle("agent-sync-linked-id", (_event, profile: string) =>
    getLinkedAgentId(profile),
  );

  // Configuration (profile-aware)
  ipcMain.handle("get-locale", () => getAppLocale());
  ipcMain.handle("set-locale", (_event, locale: AppLocale) =>
    setAppLocale(locale),
  );

  ipcMain.handle("get-env", (_event, profile?: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh) return sshReadEnv(conn.ssh, profile);
    return readEnv(profile);
  });

  // Pre-send chat readiness — answers "if Send is clicked right now,
  // will it work?". Fail-open semantics: any uncertain state returns
  // `ok: true`, so the renderer never false-blocks a Send.
  ipcMain.handle("validate-chat-readiness", (_event, profile?: string) => {
    return validateChatReadiness(profile);
  });

  // Config-health audit + per-issue auto-fix. The renderer renders a
  // dismissible banner above the chat input and a full report in the
  // Settings → Diagnose section. Auto-fixes are additive only — never
  // delete; always log to ~/.hermes/logs/config-fixes.log.
  ipcMain.handle("get-config-health", (_event, profile?: string) => {
    return runConfigHealthCheck(profile);
  });

  ipcMain.handle("rerun-config-health", (_event, profile?: string) => {
    return runConfigHealthCheck(profile);
  });

  ipcMain.handle(
    "autofix-config-issue",
    (
      _event,
      code: IssueCode,
      profile?: string,
      context?: Record<string, string>,
    ) => {
      return autoFixIssue(code, profile, context);
    },
  );

  ipcMain.handle("get-config-fix-log", (_event, maxEntries?: number) => {
    return readConfigFixLog(maxEntries);
  });

  ipcMain.handle(
    "set-env",
    async (_event, key: string, value: string, profile?: string) => {
      const conn = getConnectionConfig();
      if (conn.mode === "ssh" && conn.ssh) {
        await sshSetEnvValue(conn.ssh, key, value, profile);
        return true;
      }
      if (conn.mode === "remote") throw new Error("Remote provider credentials must be configured on the backend host.");
      if (value && OFFICIAL_DEFAULT_PROVIDERS.some(p => p.envKeys.includes(key))) {
        const p = OFFICIAL_DEFAULT_PROVIDERS.find(p => p.envKeys.includes(key))!;
        const error = providerSetupError(HERMES_REPO, p.id);
        if (error) throw new Error(error);
      }
      setEnvValue(key, value, profile);
      // Restart gateway so it picks up the new API key.
      // The earlier condition had a precedence bug —
      //   `(isGatewayRunning() && _API_KEY) || _TOKEN || HF_TOKEN`
      // — that triggered a restart for `_TOKEN`/`HF_TOKEN` writes even
      // when no local gateway was running, which in remote mode hit the
      // `startGateway` path with no local install (issue #266).
      // restartGateway() now also self-gates on isRemoteMode(), so this
      // is belt-and-braces, but the condition is fixed too for clarity.
      const looksLikeCredential =
        key.endsWith("_API_KEY") ||
        key.endsWith("_TOKEN") ||
        key === "HF_TOKEN";
      if (isGatewayRunning(profile) && looksLikeCredential) {
        restartGateway(profile);
      }
      return true;
    },
  );

  ipcMain.handle("get-config", (_event, key: string, profile?: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh)
      return sshGetConfigValue(conn.ssh, key, profile);
    return getConfigValue(key, profile);
  });

  ipcMain.handle(
    "set-config",
    async (_event, key: string, value: string, profile?: string) => {
      const conn = getConnectionConfig();
      if (conn.mode === "ssh" && conn.ssh) {
        await sshSetConfigValue(conn.ssh, key, value, profile);
        return true;
      }
      setConfigValue(key, value, profile);
      return true;
    },
  );

  ipcMain.handle("get-hermes-home", (_event, profile?: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "remote") return remoteGetHermesHome(conn);
    if (conn.mode === "ssh" && conn.ssh)
      return withSshDashboardSessions(
        conn,
        (config) => remoteGetHermesHome(config),
        () => sshGetHermesHome(conn.ssh, profile),
        activeSshProfile(profile),
      );
    return getHermesHome(profile);
  });

  ipcMain.handle("get-model-config", (_event, profile?: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "remote")
      return withRemoteDashboard(
        conn,
        () => remoteGetModelConfig(conn),
        () => getModelConfig(profile),
      );
    if (conn.mode === "ssh" && conn.ssh)
      return withSshDashboardSessions(
        conn,
        (config) => remoteGetModelConfig(config),
        () => sshGetModelConfig(conn.ssh!, profile),
        activeSshProfile(profile),
      );
    return getModelConfig(profile);
  });

  ipcMain.handle(
    "set-model-config",
    async (
      _event,
      provider: string,
      model: string,
      baseUrl: string,
      profile?: string,
    ) => {
      const conn = getConnectionConfig();
      if (conn.mode === "remote") {
        return withRemoteDashboard(
          conn,
          () => remoteSetModelConfig(conn, provider, model, baseUrl),
          () => {
            const prev = getModelConfig(profile);
            // Same library-mirroring as the pure-local path below: carry the
            // activated model's context-window and api_mode into config.yaml
            // so this local fallback write doesn't leave a stale transport.
            const libEntry = resolveLibraryModelEntry(provider, model, baseUrl);
            setModelConfig(
              provider,
              model,
              baseUrl,
              profile,
              libEntry?.contextLength ?? null,
              libEntry?.apiMode ?? null,
            );
            if (
              isGatewayRunning(profile) &&
              (prev.provider !== provider ||
                prev.model !== model ||
                prev.baseUrl !== baseUrl)
            ) {
              restartGateway(profile);
            }
            return true;
          },
        );
      }
      if (conn.mode === "ssh" && conn.ssh) {
        return withSshDashboardSessions(
          conn,
          (config) => remoteSetModelConfig(config, provider, model, baseUrl),
          async () => {
            const prev = await sshGetModelConfig(conn.ssh!, profile);
            await sshSetModelConfig(
              conn.ssh!,
              provider,
              model,
              baseUrl,
              profile,
            );
            if (
              (await sshGatewayStatus(conn.ssh!)) &&
              (prev.provider !== provider ||
                prev.model !== model ||
                prev.baseUrl !== baseUrl)
            ) {
              await sshStopGateway(conn.ssh!);
              await sshStartGateway(conn.ssh!);
            }
            return true;
          },
          activeSshProfile(profile),
        );
      }
      const compatibilityError = providerSetupError(HERMES_REPO, provider);
      if (compatibilityError) throw new Error(compatibilityError);
      // Mirror the activated model's context-window override and API-protocol
      // mode (if any) into config.yaml so the gauge, the agent's
      // auto-compaction threshold, and the runtime transport all match the
      // model being activated. Passing `null` when the library entry has none
      // clears any stale value left by a previously-active model — critical for
      // `api_mode`, since a leftover `anthropic_messages`/`chat_completions`
      // would otherwise route the new endpoint over the wrong protocol.
      const libEntry = resolveLibraryModelEntry(provider, model, baseUrl);
      setModelConfig(
        provider,
        model,
        baseUrl,
        profile,
        libEntry?.contextLength ?? null,
        libEntry?.apiMode ?? null,
      );

      // The local gateway reloads config.yaml per turn and invalidates cached
      // agents when model/runtime changes. Restarting here interrupts bots and
      // launches a detached Windows console tree on every default-model save.
      // Credential, SSH and explicit gateway restart paths remain unchanged.

      return true;
    },
  );

  // Auxiliary (side-task) model routing
  ipcMain.handle("get-auxiliary-config", (_event, profile?: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh) {
      // TODO: SSH path for auxiliary config (requires sshGetAuxiliaryConfig)
      return [];
    }
    return getAuxiliaryConfig(profile);
  });

  ipcMain.handle(
    "set-auxiliary-task",
    async (
      _event,
      task: string,
      cfg: { provider: string; model: string; baseUrl: string },
      profile?: string,
    ) => {
      const conn = getConnectionConfig();
      if (conn.mode === "ssh" && conn.ssh) {
        // TODO: SSH path for auxiliary config (requires sshSetAuxiliaryTask)
        return false;
      }
      setAuxiliaryTask(task, cfg, profile);

      // Restart gateway so it picks up the new auxiliary config
      if (isGatewayRunning(profile)) {
        restartGateway(profile);
      }

      return true;
    },
  );

  ipcMain.handle("reset-auxiliary-config", async (_event, profile?: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh) {
      // TODO: SSH path for auxiliary config (requires sshResetAuxiliaryConfig)
      return false;
    }
    resetAuxiliaryToAuto(profile);

    // Restart gateway so it picks up the reset
    if (isGatewayRunning(profile)) {
      restartGateway(profile);
    }

    return true;
  });

  // API_SERVER_KEY management — lets the renderer detect a missing key and
  // generate one with a button click (local mode) or show instructions (remote/SSH).
  // Additive shape: `hasKey` stays the required primary field; `providerId` /
  // `checkedAt` are optional extras for a follow-up Settings/Gateway UI.
  ipcMain.handle("get-api-server-key-status", (_event, profile?: string) =>
    getApiServerKeyStatus(profile),
  );

  // Drops the cached secrets-provider values so the next status check re-reads
  // the vault — lets the renderer's "Refresh from vault" button take effect
  // immediately instead of waiting out the cache TTL.
  ipcMain.handle("invalidate-secrets-cache", () => {
    invalidateSecretsCache();
  });

  ipcMain.handle(
    "generate-api-server-key",
    async (_event, profile?: string) => {
      const { randomUUID } = await import("crypto");
      const key = `desk-${randomUUID()}`;
      // Write to both the active profile .env and the default .env so the
      // gateway (which reads the profile .env) and the desktop (which reads
      // the default .env as fallback) both see the same key.
      setEnvValue("API_SERVER_KEY", key, profile);
      if (profile && profile !== "default") {
        setEnvValue("API_SERVER_KEY", key);
      }
      // Restart gateway so it picks up the new key immediately.
      if (isGatewayRunning(profile)) {
        stopGateway(profile, true);
        await new Promise<void>((r) => setTimeout(r, 800));
        startGateway(profile);
      }
      return { key };
    },
  );

  // Connection mode (local / remote / ssh)
  ipcMain.handle("is-remote-mode", () => isRemoteMode());
  ipcMain.handle("is-remote-only-mode", () => isRemoteOnlyMode());
  ipcMain.handle("get-connection-config", () => getPublicConnectionConfig());
  ipcMain.handle("is-ssh-tunnel-active", () => isSshTunnelActive());

  ipcMain.handle(
    "set-connection-config",
    (
      _event,
      mode: "local" | "remote" | "ssh",
      remoteUrl: string,
      apiKey?: string,
    ) => {
      const existing = getConnectionConfig();
      setConnectionConfig({
        ...existing,
        mode,
        remoteUrl,
        remoteAuthMode:
          existing.remoteUrl === remoteUrl ? existing.remoteAuthMode : "auto",
        apiKey: resolveConnectionApiKeyUpdate(
          existing,
          mode,
          remoteUrl,
          apiKey,
        ),
      });
      resetSshDashboardAvailability();
      notifyConnectionConfigChanged();
      return true;
    },
  );

  ipcMain.handle(
    "set-connection-chat-transports",
    (
      _event,
      remoteChatTransport: unknown,
      sshChatTransport: unknown,
      localChatTransport?: unknown,
    ) => {
      const current = getConnectionConfig();
      setConnectionConfig({
        ...current,
        remoteChatTransport: normalizeRemoteChatTransport(remoteChatTransport),
        sshChatTransport: normalizeRemoteChatTransport(sshChatTransport),
        localChatTransport: normalizeRemoteChatTransport(localChatTransport),
      });
      resetSshDashboardAvailability();
      notifyConnectionConfigChanged();
      return true;
    },
  );

  ipcMain.handle(
    "set-ssh-config",
    (
      _event,
      host: string,
      port: number,
      username: string,
      keyPath: string,
      remotePort: number,
      localPort: number,
      dockerContainerName?: string,
    ) => {
      const current = getConnectionConfig();
      setConnectionConfig({
        ...current,
        mode: "ssh",
        ssh: {
          host,
          port,
          username,
          keyPath,
          remotePort,
          localPort,
          dockerContainerName: dockerContainerName?.trim() || "",
        },
      });
      resetSshDashboardAvailability();
      notifyConnectionConfigChanged();
      return true;
    },
  );

  ipcMain.handle(
    "test-remote-connection",
    (_event, url: string, apiKey?: string) => testRemoteConnection(url, apiKey),
  );

  ipcMain.handle("probe-remote-auth-mode", async (_event, url: string) => {
    const result = await probeRemoteAuthMode(url);
    const conn = getConnectionConfig();
    if (
      conn.mode === "remote" &&
      conn.remoteUrl.trim() === url.trim() &&
      conn.remoteAuthMode !== result.authMode
    ) {
      setConnectionConfig({ ...conn, remoteAuthMode: result.authMode });
      notifyConnectionConfigChanged();
    }
    return result;
  });

  ipcMain.handle("remote-oauth-login", async () => {
    const loginConfig = getConnectionConfig();
    if (loginConfig.mode !== "remote" || !loginConfig.remoteUrl.trim()) {
      throw new Error("Configure a Remote gateway URL before signing in.");
    }
    const result = await openRemoteOAuthLogin(
      loginConfig.remoteUrl,
      context.getMainWindow(),
    );
    setConnectionConfig(
      connectionConfigAfterRemoteOAuthLogin(
        loginConfig.remoteUrl,
        getConnectionConfig(),
      ),
    );
    notifyConnectionConfigChanged();
    return result;
  });

  ipcMain.handle("remote-oauth-logout", async () => {
    const conn = getConnectionConfig();
    if (conn.mode !== "remote" || !conn.remoteUrl.trim()) {
      throw new Error("Remote gateway is not configured.");
    }
    await clearRemoteOAuthSession(conn.remoteUrl);
    return { signedIn: false };
  });

  ipcMain.handle("remote-oauth-session-state", () => {
    const conn = getConnectionConfig();
    if (conn.mode !== "remote" || !conn.remoteUrl.trim()) {
      return { signedIn: false };
    }
    return remoteOAuthSessionState(conn.remoteUrl);
  });

  ipcMain.handle(
    "test-ssh-connection",
    (
      _event,
      host: string,
      port: number,
      username: string,
      keyPath: string,
      remotePort: number,
    ) =>
      testSshConnection({
        host,
        port,
        username,
        keyPath,
        remotePort,
        localPort: 19642,
      }),
  );

  // Docker-backed SSH targets (issue #432): survey the remote (host install,
  // ~/.hermes state, launcher hook, running Hermes containers) and provision
  // the launcher hook + ~/.hermes symlink for a selected container. Both take
  // explicit connection params so Settings/Welcome can inspect a draft config
  // before saving it.
  ipcMain.handle(
    "inspect-ssh-hermes-target",
    (
      _event,
      host: string,
      port: number,
      username: string,
      keyPath: string,
      remotePort: number,
      dockerContainerName?: string,
    ) =>
      sshInspectHermesTarget(
        { host, port, username, keyPath, remotePort, localPort: 19642 },
        dockerContainerName?.trim() || "",
      ),
  );

  ipcMain.handle(
    "provision-ssh-docker-target",
    async (
      _event,
      host: string,
      port: number,
      username: string,
      keyPath: string,
      remotePort: number,
      dockerContainerName: string,
    ) => {
      const result = await sshProvisionDockerTarget(
        { host, port, username, keyPath, remotePort, localPort: 19642 },
        dockerContainerName,
      );
      if (result.ok) {
        // The remote just gained a launcher/home it did not have — retry the
        // dashboard probe immediately instead of waiting out the negative TTL.
        resetSshDashboardAvailability();
      }
      return result;
    },
  );

  ipcMain.handle("start-ssh-tunnel", async () => {
    const conn = getConnectionConfig();
    if (conn.mode !== "ssh") return false;
    // Route through the shared preparer so this targets the SAME endpoint
    // (dashboard 9119, else gateway api_server) as every other SSH path — a
    // bare ensureSshTunnel(conn.ssh) here would tunnel to the gateway port and
    // fight the dashboard tunnel.
    await prepareSshTunnel(conn);
    return true;
  });

  ipcMain.handle("stop-ssh-tunnel", () => {
    stopSshTunnel();
    return true;
  });

  // Chat — lazy-start gateway on first message
  ipcMain.handle(
    "transcribe-audio",
    async (
      _event,
      audio: Uint8Array,
      mimeType: string,
      profile?: string,
    ): Promise<string> => transcribeAudio(audio, mimeType, profile),
  );

  ipcMain.handle(
    "send-message",
    async (
      event,
      message: string,
      profile?: string,
      resumeSessionId?: string,
      history?: Array<{ role: string; content: string }>,
      attachments?: Attachment[],
      contextFolder?: string | string[],
      runId?: string,
      modelOverride?: SessionModelOverride,
      knowledgeBundles?: string[],
      planMode?: boolean,
    ) => {
      const primaryContextFolder = Array.isArray(contextFolder)
        ? contextFolder[0]
        : typeof contextFolder === "string"
          ? contextFolder
          : undefined;
      // Each conversation has a stable runId minted by the renderer. Fall back
      // to a generated id for legacy callers so the run is still tracked.
      const chatRunId = runId || `run-${randomUUID()}`;
      if (!isRemoteMode() && !isGatewayRunning(profile)) {
        startGateway(profile);
      }

      const conn = getConnectionConfig();
      if (conn.mode === "ssh" && conn.ssh) {
        // Tunnel to the dashboard (/api/* + chat WS; NOT /v1) and cache its
        // token, else the gateway api_server (/v1) — via the shared preparer
        // so all SSH paths agree on one tunnel target.
        await prepareSshTunnel(conn, profile);
      }

      // Abort only a prior run under the SAME runId (a re-send in the same
      // conversation). Sibling runs — other background sessions / agents —
      // keep streaming untouched.
      const existing = activeRuns.get(chatRunId);
      if (existing) existing();

      let fullResponse = "";
      const chatStartTime = Date.now();
      let resolveChat: (v: { response: string; sessionId?: string }) => void;
      let rejectChat: (reason?: unknown) => void;
      const promise = new Promise<{ response: string; sessionId?: string }>(
        (res, rej) => {
          resolveChat = res;
          rejectChat = rej;
        },
      );

      // Streaming sends to `event.sender` will throw "Object has been
      // destroyed" if the renderer WebContents goes away mid-response
      // (window closed, reloaded, navigated away). Guard every send so a
      // dead sender doesn't crash the IPC handler, and abort the in-flight
      // chat the first time we see one — there's nobody listening anymore.
      // Every event carries the runId as its first arg so the renderer can
      // route it to the right conversation among several running at once.
      const safeSend = (channel: string, payload: unknown): boolean => {
        if (event.sender.isDestroyed()) return false;
        try {
          event.sender.send(channel, chatRunId, payload);
          return true;
        } catch {
          return false;
        }
      };
      const abortThisRun = (): void => {
        activeRuns.get(chatRunId)?.();
      };

      const handle = await sendMessage(
        message,
        {
          onChunk: (chunk) => {
            fullResponse += chunk;
            if (!safeSend("chat-chunk", chunk)) {
              // Renderer is gone — stop generating and resolve with what we
              // have so the awaiting promise doesn't leak.
              abortThisRun();
            }
          },
          onReasoningChunk: (chunk) => {
            // Forward reasoning/thinking tokens on a dedicated channel so
            // the renderer can render the thinking bubble live during the
            // stream rather than waiting for a focus-change refresh (#352).
            // Same renderer-gone abort guard as the content channel.
            if (!safeSend("chat-reasoning-chunk", chunk)) {
              abortThisRun();
            }
          },
          onDone: (sessionId) => {
            activeRuns.delete(chatRunId);
            try {
              persistPromptImageAttachments(sessionId, message, attachments);
            } catch (err) {
              console.warn(
                "[sessions] Failed to persist prompt image attachments:",
                err,
              );
            }
            safeSend("chat-done", sessionId || "");
            resolveChat({ response: fullResponse, sessionId });
            // Pull the freshly-saved session into the sidebar cache so a just-
            // completed conversation shows up in the recent-sessions list without
            // waiting for the next sidebar open/focus/interval refresh. The agent
            // CLI has already committed the row to state.db by the time onDone
            // fires; syncSessionCache reads that DB and writes desktop/sessions.json.
            try {
              syncSessionCache();
            } catch (err) {
              console.warn("[sessions] sync after completion failed:", err);
            }
            // Desktop notification when window is not focused and response took >10s
            if (
              mainWindow &&
              !mainWindow.isFocused() &&
              Date.now() - chatStartTime > 10000
            ) {
              const preview = fullResponse
                .replace(/[#*_`~\n]+/g, " ")
                .trim()
                .slice(0, 80);
              showDesktopNotification({
                kind: "turn-complete",
                title: APP_NAME,
                body: preview || "Response ready",
              });
            }
          },
          onSessionStarted: (sessionId) => {
            safeSend("chat-session-started", sessionId);
          },
          onError: (error) => {
            activeRuns.delete(chatRunId);
            safeSend("chat-error", error);
            rejectChat(new Error(error));
            // Notify on error too if window not focused
            if (mainWindow && !mainWindow.isFocused()) {
              showDesktopNotification({
                kind: "turn-error",
                title: `${APP_NAME} — Error`,
                body: error.slice(0, 100),
              });
            }
          },
          onToolProgress: (tool) => {
            safeSend("chat-tool-progress", tool);
          },
          onToolEvent: (toolEvent) => {
            safeSend("chat-tool-event", toolEvent);
          },
          onUsage: (usage) => {
            safeSend("chat-usage", usage);
          },
          onClarify: (req) => {
            safeSend("chat-clarify-request", req);
          },
        },
        profile,
        resumeSessionId,
        history,
        attachments,
        primaryContextFolder,
        modelOverride,
        knowledgeBundles && knowledgeBundles.length > 0
          ? await buildKnowledgeIndex(knowledgeBundles).catch(() => "")
          : "",
        planMode ?? false,
      );

      activeRuns.set(chatRunId, handle.abort);
      return promise;
    },
  );

  ipcMain.handle("abort-chat", (_event, runId?: string) => {
    // Abort one run when given its id; with no id (legacy callers) abort all.
    if (runId) {
      activeRuns.get(runId)?.();
      activeRuns.delete(runId);
      return;
    }
    for (const abort of activeRuns.values()) abort();
    activeRuns.clear();
  });

  // Renderer's answer to an inline clarify card. Resolves the pending gateway
  // request for this request_id, which forwards the answer to `clarify.respond`.
  ipcMain.handle(
    "clarify-respond",
    (_event, payload: { requestId: string; answer: string }) => {
      return resolvePendingClarify(
        payload?.requestId ?? "",
        payload?.answer ?? "",
      );
    },
  );

  // Renderer-driven clipboard write (issue #298 — "Copy entire chat").
  // Routed through the main process so it doesn't depend on the renderer's
  // document being focused, which the navigator.clipboard API requires.
  ipcMain.handle("copy-to-clipboard", (_event, text: string) => {
    clipboard.writeText(typeof text === "string" ? text : "");
  });

  // Media — render agent-generated images and save them to disk (#299).
  ipcMain.handle("read-media-file", (_event, filePath: string) =>
    readMediaForCurrentConnection(filePath),
  );
  ipcMain.handle("save-media-file", async (event, src: string, name: string) =>
    saveMedia(
      await resolveMediaForSave(src),
      name,
      BrowserWindow.fromWebContents(event.sender),
    ),
  );
  ipcMain.handle("media-file-exists", (_event, filePath: string) =>
    mediaFileExistsForCurrentConnection(filePath),
  );

  // Native right-click menu for a rendered media element (#299): "Open"
  // hands the file to the OS default handler (or a web URL to the browser),
  // "Save as…" writes a copy elsewhere. Labels are passed in from the
  // renderer so the menu honours the active UI locale.
  ipcMain.on(
    "show-media-menu",
    (
      event,
      src: string,
      name: string,
      labels: { open: string; saveAs: string },
    ) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      if (!win || !src) return;
      const isUrl = /^https?:\/\//i.test(src);
      const isData = src.startsWith("data:");
      const template: Electron.MenuItemConstructorOptions[] = [];
      template.push({
        label: labels.open,
        click: () => {
          if (isUrl) {
            openExternalUrl(src);
            return;
          }

          const target = isData ? materializeDataUrlToTemp(src, name) : src;
          if (!target) return;
          shell.openPath(target).then((err) => {
            if (err) console.error("[media] open failed:", err);
          });
        },
      });
      template.push({
        label: labels.saveAs,
        click: () => {
          void saveMedia(src, name, win);
        },
      });
      Menu.buildFromTemplate(template).popup({ window: win });
    },
  );

  // Attachment staging — for pasted blobs that have no filesystem origin.
  ipcMain.handle(
    "stage-attachment",
    (_event, sessionId: string, filename: string, base64Bytes: string) => {
      return stageAttachment(sessionId, filename, base64Bytes);
    },
  );
  ipcMain.handle("clear-staged-attachments", (_event, sessionId: string) => {
    clearStagedAttachments(sessionId);
  });

  // Model discovery — fetch the provider's /v1/models for autocomplete.
  ipcMain.handle(
    "discover-provider-models",
    (
      _event,
      provider: string,
      baseUrl: string | undefined,
      apiKey: string | undefined,
      profile?: string,
    ) => {
      return discoverProviderModels(provider, baseUrl, apiKey, profile);
    },
  );

  // Authoritative context-window size for the active model (issue #597).
  // Resolves the real `context_length` from the provider's /models catalogue;
  // returns null when unavailable so the renderer falls back to its heuristic.
  ipcMain.handle(
    "get-model-context-window",
    (
      _event,
      provider: string,
      model: string,
      baseUrl: string | undefined,
      profile?: string,
    ) => {
      return getModelContextWindow(
        provider,
        model,
        baseUrl,
        undefined,
        profile,
      );
    },
  );

  // Gateway
  ipcMain.handle("start-gateway", async () => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh) {
      await sshStartGateway(conn.ssh);
      return { success: true, running: true };
    }
    if (conn.mode === "remote") {
      // The remote server runs its own gateway; nothing to start locally.
      // Without this guard we'd fall through to `startGateway()` and
      // spawn a non-existent local hermes-agent (issue #266).
      return {
        success: false,
        running: false,
        error:
          "Remote mode points at an already-running Hermes server. Start or restart the gateway on that remote host.",
      };
    }
    return startGatewayDetailed();
  });
  ipcMain.handle("stop-gateway", async () => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh) {
      await sshStopGateway(conn.ssh);
      return true;
    }
    if (conn.mode === "remote") {
      // No local gateway to stop in pure remote mode.
      return true;
    }
    // No profile argument → stops the active profile's gateway, leaving any
    // other profiles' gateways running.
    stopGateway(undefined, true);
    return true;
  });
  ipcMain.handle("restart-gateway", async (_event, profile?: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh) {
      await sshStopGateway(conn.ssh);
      await sshStartGateway(conn.ssh);
      return sshGatewayStatus(conn.ssh);
    }
    if (conn.mode === "remote") {
      return false;
    }
    return restartGateway(profile);
  });
  ipcMain.handle("gateway-status", () => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh) return sshGatewayStatus(conn.ssh);
    return isGatewayRunning();
  });

  // Keep the native window appearance in step with the app's theme so the
  // macOS sidebar vibrancy material is dark under a dark theme (and light under
  // a light one) instead of following the system appearance — which is what
  // made a dark theme on a light-mode Mac render a milky sidebar. "system" is
  // passed through for the "System" theme so its `prefers-color-scheme` still
  // tracks the OS. See the renderer's ThemeProvider.
  ipcMain.handle("set-native-appearance", (_event, source: unknown) => {
    if (source === "dark" || source === "light" || source === "system") {
      nativeTheme.themeSource = source;
    }
  });

  // Custom window controls (Windows hidden frame). The renderer draws
  // minimize/maximize/close and drives the window here.
  ipcMain.handle("window:minimize", () => {
    getMainWindow()?.minimize();
  });
  ipcMain.handle("window:maximize", () => {
    const win = getMainWindow();
    if (!win) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  ipcMain.handle("window:close", () => {
    getMainWindow()?.close();
  });
  ipcMain.handle(
    "window:is-maximized",
    () => getMainWindow()?.isMaximized() ?? false,
  );

  // Taskbar attention flash: the agent is BLOCKED on the user (a clarify card is
  // waiting). Only fires when the window is not focused — flashing a window the
  // user is already looking at is noise. `flashFrame(false)` stops it on answer;
  // Electron also stops it automatically when the window gains focus.
  ipcMain.handle("window:attention", (_event, on: unknown) => {
    const win = getMainWindow();
    if (!win) return;
    if (on === true) {
      if (!win.isFocused()) win.flashFrame(true);
    } else {
      win.flashFrame(false);
    }
  });

  // Dashboard/WebSocket transport probe. This is intentionally separate from
  // the current chat path while we validate the ordered event stream.
  ipcMain.handle("dashboard-status", (_event, profile?: string) =>
    getDashboardStatus(profile),
  );
  ipcMain.handle("fresh-dashboard-ws-url", (_event, profile?: string) =>
    freshDashboardWebSocketUrl(profile),
  );
  ipcMain.handle("start-dashboard", (_event, profile?: string) =>
    startDashboard(profile),
  );
  ipcMain.handle("stop-dashboard", (_event, profile?: string) =>
    stopDashboard(profile),
  );

  // Platform toggles (config.yaml platforms section)
  ipcMain.handle("get-platform-enabled", (_event, profile?: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh)
      return sshGetPlatformEnabled(conn.ssh, profile);
    return getPlatformEnabled(profile);
  });
  ipcMain.handle(
    "set-platform-enabled",
    async (_event, platform: string, enabled: boolean, profile?: string) => {
      const conn = getConnectionConfig();
      if (conn.mode === "ssh" && conn.ssh) {
        await sshSetPlatformEnabled(conn.ssh, platform, enabled, profile);
        return true;
      }
      setPlatformEnabled(platform, enabled, profile);
      // Restart gateway so it picks up the new platform config
      if (isGatewayRunning(profile)) {
        restartGateway(profile);
      }
      return true;
    },
  );

  ipcMain.handle(
    "get-messaging-platforms",
    async (_event, profile?: string) => {
      const conn = getConnectionConfig();
      if (conn.mode === "remote") {
        return fetchRemoteMessagingPlatforms();
      }
      if (conn.mode === "ssh" && conn.ssh) {
        const [envData, enabled, running, platformToolsets] = await Promise.all(
          [
            sshReadEnv(conn.ssh, profile),
            sshGetPlatformEnabled(conn.ssh, profile),
            sshGatewayStatus(conn.ssh),
            sshGetPlatformToolsets(conn.ssh, profile),
          ],
        );
        return buildDesktopMessagingPlatforms(
          envData,
          enabled,
          running,
          platformToolsets,
        );
      }
      const running = isGatewayRunning(profile);
      return buildDesktopMessagingPlatforms(
        readEnv(profile),
        getPlatformEnabled(profile),
        running,
        getPlatformToolsets(profile),
        readLocalGatewayPlatformStates(profile, running),
      );
    },
  );

  ipcMain.handle(
    "update-messaging-platform",
    async (_event, platform: string, update, profile?: string) => {
      const conn = getConnectionConfig();
      if (conn.mode === "remote") {
        return updateRemoteMessagingPlatform(platform, update);
      }
      if (conn.mode === "ssh" && conn.ssh) {
        await applyMessagingPlatformUpdate(
          platform,
          update,
          (key, value) => sshSetEnvValue(conn.ssh!, key, value, profile),
          (key, enabled) =>
            sshSetPlatformEnabled(conn.ssh!, key, enabled, profile),
          (platformKey, toolsetKey, enabled) =>
            sshSetMessagingPlatformToolsetEnabled(
              conn.ssh!,
              platformKey,
              toolsetKey,
              enabled,
              profile,
            ),
        );
        return { ok: true, platform };
      }
      await applyMessagingPlatformUpdate(
        platform,
        update,
        (key, value) => setEnvValue(key, value, profile),
        (key, enabled) => setPlatformEnabled(key, enabled, profile),
        (platformKey, toolsetKey, enabled) =>
          setMessagingPlatformToolsetEnabled(
            platformKey,
            toolsetKey,
            enabled,
            profile,
          ),
      );
      if (isGatewayRunning(profile)) {
        restartGateway(profile);
      }
      return { ok: true, platform };
    },
  );

  ipcMain.handle(
    "test-messaging-platform",
    async (_event, platform: string, profile?: string) => {
      const conn = getConnectionConfig();
      if (conn.mode === "remote") {
        return testRemoteMessagingPlatform(platform);
      }
      if (conn.mode === "ssh" && conn.ssh) {
        const [envData, enabled, running, platformToolsets] = await Promise.all(
          [
            sshReadEnv(conn.ssh, profile),
            sshGetPlatformEnabled(conn.ssh, profile),
            sshGatewayStatus(conn.ssh),
            sshGetPlatformToolsets(conn.ssh, profile),
          ],
        );
        return testDesktopMessagingPlatform(
          platform,
          buildDesktopMessagingPlatforms(
            envData,
            enabled,
            running,
            platformToolsets,
          ),
        );
      }
      const running = isGatewayRunning(profile);
      return testDesktopMessagingPlatform(
        platform,
        buildDesktopMessagingPlatforms(
          readEnv(profile),
          getPlatformEnabled(profile),
          running,
          getPlatformToolsets(profile),
          readLocalGatewayPlatformStates(profile, running),
        ),
      );
    },
  );

  // Sessions
  ipcMain.handle("list-sessions", (_event, limit?: number, offset?: number) => {
    const conn = getConnectionConfig();
    if (conn.mode === "remote") return remoteListSessions(conn, limit, offset);
    if (conn.mode === "ssh" && conn.ssh)
      return withSshDashboardSessions(
        conn,
        (config) => remoteListSessions(config, limit, offset),
        () => sshListSessions(conn.ssh, limit, offset),
        activeSshProfile(),
      );
    return listSessions(limit, offset);
  });

  ipcMain.handle(
    "get-session-messages-before",
    (_event, sessionId: string, beforeId?: number, limit?: number) =>
      getSessionMessagesBefore(sessionId, beforeId ?? 0, limit),
  );

  ipcMain.handle(
    "get-session-messages",
    (_event, sessionId: string, afterId?: number) => {
      // `afterId` scopes a LOCAL read to rows newer than that state.db id so an
      // end-of-turn refresh doesn't re-scan (and re-serialize) the whole
      // session on the main process — 235 ms / 35 MB on a 21k-row session. The
      // remote/ssh helpers don't take a cursor, so they keep the full read.
      const conn = getConnectionConfig();
      if (conn.mode === "remote")
        return remoteGetSessionMessages(conn, sessionId).then((items) =>
          applySessionLocalOverlays(sessionId, items),
        );
      if (conn.mode === "ssh" && conn.ssh)
        return withSshDashboardSessions(
          conn,
          (config) =>
            remoteGetSessionMessages(config, sessionId).then((items) =>
              applySessionLocalOverlays(sessionId, items),
            ),
          () =>
            sshGetSessionMessages(conn.ssh, sessionId).then((items) =>
              applySessionLocalOverlays(sessionId, items),
            ),
          activeSshProfile(),
        );
      return getSessionMessages(sessionId, afterId);
    },
  );

  ipcMain.handle(
    "record-session-continuation",
    (_event, sessionId: string, items: DesktopSessionContinuationItem[]) => {
      persistSessionContinuation(sessionId, items);
      return true;
    },
  );

  ipcMain.handle(
    "record-session-local-error",
    (_event, sessionId: string, error: DesktopSessionLocalError) => {
      persistSessionLocalError(sessionId, error?.error, error?.userContent);
      return true;
    },
  );

  // Counterpart to the record above. Without it a failure row outlived the turn
  // that failed: `mergeSessionLocalErrors` replayed it on every load, so an
  // error the user had already worked past came back on the next refresh.
  ipcMain.handle(
    "resolve-session-local-error",
    (_event, sessionId: string, userContent: string) => {
      resolveSessionLocalErrorsForPrompt(sessionId, userContent);
      return true;
    },
  );

  ipcMain.handle("clear-session-local-errors", (_event, sessionId: string) => {
    clearSessionLocalErrors(sessionId);
    return true;
  });

  ipcMain.handle(
    "record-session-file-changes",
    (_event, sessionId: string, changes: unknown, userMessageId?: number) =>
      persistSessionFileChanges(sessionId, changes, userMessageId),
  );

  // Per-session linked working folders (issue #27): a desktop-only binding
  // persisted in the local state.db so a re-opened session restores its
  // folders. A session can link multiple roots; entries are deduped and
  // trimmed here so the store only ever sees clean data.
  ipcMain.handle("get-session-context-folder", (_event, sessionId: string) => {
    return getSessionContextFoldersForSession(sessionId);
  });

  ipcMain.handle(
    "set-session-context-folder",
    (_event, sessionId: string, folders: string[] | string | null) => {
      let clean: string[] = [];
      if (Array.isArray(folders)) {
        clean = folders.map((f) => f.trim()).filter(Boolean);
      } else if (typeof folders === "string" && folders.trim()) {
        clean = [folders.trim()];
      }
      setSessionContextFolders(sessionId, clean);
      updateSessionContextFoldersInCache(sessionId, clean);
      try {
        syncSessionCache();
      } catch {
        /* best-effort */
      }
      return true;
    },
  );

  ipcMain.handle(
    "list-recent-session-context-folders",
    (_event, limit?: number) => {
      const lim = typeof limit === "number" && limit > 0 ? limit : 20;
      const folders = getRecentSessionContextFolders(lim);
      if (folders.length < lim) {
        const cached = listCachedSessions(100);
        const seen = new Set(folders);
        for (const s of cached) {
          for (const folder of s.contextFolders) {
            if (!seen.has(folder)) {
              seen.add(folder);
              folders.push(folder);
              if (folders.length >= lim) break;
            }
          }
          if (folders.length >= lim) break;
        }
      }
      return folders;
    },
  );

  // Per-session model/provider selected from the in-chat picker. This is a
  // desktop-only routing binding and intentionally stores no API keys.
  ipcMain.handle("get-session-model-override", (_event, sessionId: string) => {
    return getSessionModelOverride(sessionId);
  });

  ipcMain.handle(
    "set-session-model-override",
    (_event, sessionId: string, override: SessionModelOverride | null) => {
      setSessionModelOverride(sessionId, override);
      return true;
    },
  );

  ipcMain.handle("delete-session", (_event, sessionId: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "remote") return remoteDeleteSession(conn, sessionId);
    if (conn.mode === "ssh" && conn.ssh)
      return withSshDashboardSessions(
        conn,
        (config) => remoteDeleteSession(config, sessionId),
        undefined,
        activeSshProfile(),
      );
    return deleteLocalSessions([sessionId]).then((result) => {
      if (result.failed?.length) throw new Error("The agent kept this session (a turn may still be running).");
    });
  });

  ipcMain.handle("delete-sessions", (_event, sessionIds: string[]) => {
    const ids = Array.isArray(sessionIds) ? sessionIds : [];
    const conn = getConnectionConfig();
    if (conn.mode === "remote") return remoteDeleteSessions(conn, ids);
    if (conn.mode === "ssh" && conn.ssh)
      return withSshDashboardSessions(
        conn,
        (config) => remoteDeleteSessions(config, ids),
        undefined,
        activeSshProfile(),
      );
    return deleteLocalSessions(ids);
  });

  // Profiles
  ipcMain.handle("list-profiles", async () => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh) {
      // The desktop's active profile is the LOCAL selection (persisted in
      // ~/.hermes/active_profile by set-active-profile), not whatever the remote
      // CLI last marked active. Override isActive so the UI highlights the
      // profile the user actually selected — and it survives relaunches.
      const active = getActiveProfileNameSync();
      const list = await sshListProfiles(conn.ssh);
      return list.map((p) => ({
        ...p,
        id: p.name,
        isActive: p.name === active,
      }));
    }
    return listProfiles();
  });
  ipcMain.handle(
    "create-profile",
    (_event, name: string, cloneFrom: string | null) => {
      const conn = getConnectionConfig();
      if (conn.mode === "ssh" && conn.ssh)
        return sshCreateProfile(conn.ssh, name, cloneFrom);
      return createProfile(name, cloneFrom);
    },
  );
  ipcMain.handle("delete-profile", (_event, name: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh)
      return sshDeleteProfile(conn.ssh, name);
    return deleteProfile(name);
  });
  ipcMain.handle("set-active-profile", async (_event, name: string) => {
    // Persist the selection LOCALLY in every mode (incl. SSH) — the desktop
    // tracks "which profile is active" via the local ~/.hermes/active_profile,
    // so without this an SSH session forgot the choice and reset to `default`
    // on every relaunch. Then drop the cached health flag so the next check
    // probes the newly-active profile's gateway, not the previous one's.
    setActiveProfile(name);
    notifyProfileSwitched();
    // Bring the activated profile's own gateway up if it isn't already —
    // without stopping any other profile's gateway (their bots stay online).
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh) {
      // Per-profile gateway lives on the remote; start it over SSH. (Previously
      // SSH was skipped entirely, so selecting/Chatting a profile in the Agents
      // page never started its gateway and the status spun on "Starting…".)
      if (!(await sshGatewayStatus(conn.ssh, name))) {
        await sshStartGateway(conn.ssh, name);
      }
    } else if (!isRemoteMode() && !isGatewayRunning(name)) {
      startGateway(name);
    }
    return true;
  });

  // Profile appearance (desktop-only avatar + accent colour). Local-only —
  // these write to the local ~/.hermes profile dirs, not the SSH remote.
  ipcMain.handle("set-profile-color", (_event, name: string, color: string) =>
    setProfileColor(name, color),
  );
  ipcMain.handle("set-profile-name", (_event, id: string, name: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" || conn.mode === "remote") {
      return {
        success: false,
        error: "Agent renaming is only supported for local profiles",
      };
    }
    return setProfileName(id, name);
  });
  ipcMain.handle(
    "set-profile-avatar",
    (_event, name: string, dataUrl: string) => setProfileAvatar(name, dataUrl),
  );
  ipcMain.handle("remove-profile-avatar", (_event, name: string) =>
    removeProfileAvatar(name),
  );

  // Profile wallets are desktop-local and profile-scoped. The renderer only
  // receives public wallet metadata, plus a one-time recovery phrase immediately
  // after create/import.
  ipcMain.handle("list-wallets", (_event, profile?: string) =>
    listWallets(profile),
  );
  ipcMain.handle("create-wallet", (_event, profile?: string, name?: string) =>
    createWallet(profile, name),
  );
  ipcMain.handle("import-wallet", (_event, input: ImportWalletInput) =>
    importWallet(input),
  );
  ipcMain.handle(
    "rename-wallet",
    (_event, profile: string | undefined, id: string, name: string) =>
      renameWallet(profile, id, name),
  );
  ipcMain.handle(
    "delete-wallet",
    (_event, profile: string | undefined, id: string) =>
      deleteWallet(profile, id),
  );

  // Custom (OpenAI-compatible) providers are desktop-local and profile-scoped.
  // This store owns provider identity (name + base URL) so a configured
  // provider renders as a card independent of whether a model is added yet; the
  // key still lives in the profile `.env` and models in `models.json`.
  ipcMain.handle("list-agent-provider-routes", (_event, profile?: string) =>
    listAgentUserProviders(profile).map(({ slug, baseUrl }) => ({ slug, baseUrl })),
  );
  ipcMain.handle("list-custom-providers", (_event, profile?: string) =>
    listCustomProviders(profile),
  );
  ipcMain.handle(
    "upsert-custom-provider",
    (
      _event,
      profile: string | undefined,
      input: { name: string; baseUrl: string },
    ) => {
      const record = upsertCustomProvider(profile, input);
      notifyCustomProvidersChanged();
      return record;
    },
  );
  ipcMain.handle(
    "remove-custom-provider",
    (_event, profile: string | undefined, name: string) => {
      removeCustomProvider(profile, name);
      notifyCustomProvidersChanged();
    },
  );
  // Cloud wallets provisioned by the backend for the profile's linked agent.
  // Read-only here; the desktop no longer mints wallets locally.
  ipcMain.handle("wallet-sync", (_event, profile?: string) =>
    syncWalletsForProfile(profile),
  );
  // Backend-driven wallet ops used by the Office's space representatives
  // (bank tellers): balances and provisioning both live server-side.
  ipcMain.handle(
    "wallet-portfolio",
    (_event, profile: string | undefined, walletId: string) =>
      getWalletPortfolio(profile, walletId),
  );
  ipcMain.handle("wallet-provision", (_event, profile?: string) =>
    provisionAgentWallet(profile),
  );
  ipcMain.handle("get-token-balances", (_event, address: string) =>
    getTokenBalances(address),
  );

  // Memory
  ipcMain.handle("read-memory", (_event, profile?: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh)
      return sshReadMemory(conn.ssh, profile);
    return readMemory(profile);
  });
  ipcMain.handle(
    "add-memory-entry",
    (_event, content: string, profile?: string) => {
      const conn = getConnectionConfig();
      if (conn.mode === "ssh" && conn.ssh)
        return sshAddMemoryEntry(conn.ssh, content, profile);
      return addMemoryEntry(content, profile);
    },
  );
  ipcMain.handle(
    "update-memory-entry",
    (_event, index: number, content: string, profile?: string) => {
      const conn = getConnectionConfig();
      if (conn.mode === "ssh" && conn.ssh)
        return sshUpdateMemoryEntry(conn.ssh, index, content, profile);
      return updateMemoryEntry(index, content, profile);
    },
  );
  ipcMain.handle(
    "remove-memory-entry",
    (_event, index: number, profile?: string) => {
      const conn = getConnectionConfig();
      if (conn.mode === "ssh" && conn.ssh)
        return sshRemoveMemoryEntry(conn.ssh, index, profile);
      return removeMemoryEntry(index, profile);
    },
  );
  ipcMain.handle(
    "write-user-profile",
    (_event, content: string, profile?: string) => {
      const conn = getConnectionConfig();
      if (conn.mode === "ssh" && conn.ssh)
        return sshWriteUserProfile(conn.ssh, content, profile);
      return writeUserProfile(content, profile);
    },
  );

  // Soul
  ipcMain.handle("read-soul", (_event, profile?: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh) return sshReadSoul(conn.ssh, profile);
    return readSoul(profile);
  });
  ipcMain.handle("write-soul", (_event, content: string, profile?: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh)
      return sshWriteSoul(conn.ssh, content, profile);
    return writeSoul(content, profile);
  });
  ipcMain.handle("reset-soul", (_event, profile?: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh) return sshResetSoul(conn.ssh, profile);
    return resetSoul(profile);
  });

  // Tools
  ipcMain.handle("get-toolsets", (_event, profile?: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh)
      return sshGetToolsets(conn.ssh, profile);
    return getToolsets(profile);
  });
  ipcMain.handle(
    "set-toolset-enabled",
    (_event, key: string, enabled: boolean, profile?: string) => {
      const conn = getConnectionConfig();
      if (conn.mode === "ssh" && conn.ssh)
        return sshSetToolsetEnabled(conn.ssh, key, enabled, profile);
      return setToolsetEnabled(key, enabled, profile);
    },
  );

  // Skills. Remote (HTTP) mode routes to the dashboard's /api/skills* —
  // falling through to the local CLI there showed (and mutated) the LOCAL
  // machine's skills while connected to a remote (#578's report). Bundled
  // skills stay local in remote mode: that list is the shipped catalog, not
  // per-machine state.
  ipcMain.handle("list-installed-skills", (_event, profile?: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh)
      return sshListInstalledSkills(conn.ssh, profile);
    if (conn.mode === "remote")
      return remoteListInstalledSkills(activeSshProfile(profile));
    return listInstalledSkills(profile);
  });
  ipcMain.handle("list-bundled-skills", () => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh) return sshListBundledSkills(conn.ssh);
    return listBundledSkills();
  });
  ipcMain.handle("get-skill-content", (_event, skillPath: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh)
      return sshGetSkillContent(conn.ssh, skillPath);
    if (conn.mode === "remote")
      return remoteGetSkillContent(skillPath, activeSshProfile());
    return getSkillContent(skillPath);
  });
  ipcMain.handle(
    "install-skill",
    (_event, identifier: string, _profile?: string) => {
      const conn = getConnectionConfig();
      if (conn.mode === "ssh" && conn.ssh)
        return sshInstallSkill(conn.ssh, identifier);
      if (conn.mode === "remote")
        return remoteInstallSkill(identifier, activeSshProfile(_profile));
      return installSkill(identifier, _profile);
    },
  );
  ipcMain.handle(
    "uninstall-skill",
    (_event, name: string, _profile?: string) => {
      const conn = getConnectionConfig();
      if (conn.mode === "ssh" && conn.ssh)
        return sshUninstallSkill(conn.ssh, name);
      if (conn.mode === "remote")
        return remoteUninstallSkill(name, activeSshProfile(_profile));
      return uninstallSkill(name, _profile);
    },
  );

  // Capabilities — dashboard REST + hub CLI
  ipcMain.handle("get-dashboard-skills", (_event, profile?: string) =>
    getDashboardSkills(profile),
  );
  ipcMain.handle(
    "set-dashboard-skill-enabled",
    (_event, name: string, enabled: boolean, profile?: string) =>
      setDashboardSkillEnabled(name, enabled, profile),
  );
  ipcMain.handle("get-dashboard-toolsets", (_event, profile?: string) =>
    getDashboardToolsets(profile),
  );
  ipcMain.handle(
    "set-dashboard-toolset-enabled",
    (_event, name: string, enabled: boolean, profile?: string) =>
      setDashboardToolsetEnabled(name, enabled, profile),
  );
  ipcMain.handle("get-hub-sources", (_event, profile?: string) =>
    getHubSources(profile),
  );
  ipcMain.handle(
    "search-hub-skills",
    (
      _event,
      query: string,
      source?: string,
      limit?: number,
      profile?: string,
    ) => searchHubSkills(query, source, limit, profile),
  );
  ipcMain.handle(
    "preview-hub-skill",
    (_event, identifier: string, profile?: string) =>
      previewHubSkill(identifier, profile),
  );
  ipcMain.handle(
    "scan-hub-skill",
    (_event, identifier: string, profile?: string) =>
      scanHubSkill(identifier, profile),
  );
  ipcMain.handle(
    "install-hub-skill",
    (_event, identifier: string, _profile?: string) => {
      const conn = getConnectionConfig();
      if (conn.mode === "ssh" && conn.ssh)
        return sshInstallSkill(conn.ssh, identifier);
      if (conn.mode === "remote")
        return remoteInstallSkill(identifier, activeSshProfile(_profile));
      return installHubSkill(identifier, _profile);
    },
  );
  ipcMain.handle(
    "uninstall-hub-skill",
    (_event, name: string, _profile?: string) => {
      const conn = getConnectionConfig();
      if (conn.mode === "ssh" && conn.ssh)
        return sshUninstallSkill(conn.ssh, name);
      if (conn.mode === "remote")
        return remoteUninstallSkill(name, activeSshProfile(_profile));
      return uninstallHubSkill(name, _profile);
    },
  );
  ipcMain.handle("update-hub-skills", (_event, profile?: string) =>
    updateHubSkills(profile),
  );

  // Session cache (fast local cache with generated titles)
  ipcMain.handle(
    "list-cached-sessions",
    (_event, limit?: number, offset?: number) => {
      const conn = getConnectionConfig();
      if (conn.mode === "remote")
        return remoteListCachedSessions(conn, limit, offset);
      if (conn.mode === "ssh" && conn.ssh)
        return withSshDashboardSessions(
          conn,
          (config) => remoteListCachedSessions(config, limit, offset),
          () => sshListCachedSessions(conn.ssh, limit, offset),
          activeSshProfile(),
        );
      return listCachedSessions(limit, offset);
    },
  );
  ipcMain.handle("sync-session-cache", () => {
    const conn = getConnectionConfig();
    if (conn.mode === "remote") return remoteListCachedSessions(conn, 50);
    if (conn.mode === "ssh" && conn.ssh)
      return withSshDashboardSessions(
        conn,
        (config) => remoteListCachedSessions(config, 50),
        () => sshListCachedSessions(conn.ssh, 50),
        activeSshProfile(),
      );
    try {
      const synced = syncSessionCache();
      // Auto-GC of old subagent runs (local only — remote/SSH sessions are
      // owned by the remote side). Cheap filter query; deletes only when
      // child rows older than the configured max age exist.
      if (conn.mode === "local") {
        try {
          reapSubagentSessions(getSubagentGcDays());
        } catch {
          // GC must never break the sidebar sync
        }
      }
      return synced;
    } catch (error) {
      console.error("sync-session-cache failed; using local cache", error);
      return listCachedSessions(50);
    }
  });
  ipcMain.handle("get-subagent-gc-days", () => getSubagentGcDays());
  ipcMain.handle("set-subagent-gc-days", (_event, days: number) => {
    setSubagentGcDays(days);
    const conn = getConnectionConfig();
    if (conn.mode === "local") {
      try {
        reapSubagentSessions(days);
      } catch {
        // non-fatal
      }
    }
    return getSubagentGcDays();
  });
  ipcMain.handle(
    "update-session-title",
    (_event, sessionId: string, title: string) => {
      const conn = getConnectionConfig();
      if (conn.mode === "remote")
        return remoteUpdateSessionTitle(conn, sessionId, title);
      if (conn.mode === "ssh" && conn.ssh)
        return withSshDashboardSessions(
          conn,
          (config) => remoteUpdateSessionTitle(config, sessionId, title),
          undefined,
          activeSshProfile(),
        );
      return updateSessionTitle(sessionId, title);
    },
  );

  ipcMain.handle("search-session-history", (_event, sessionId: string, query: string) => {
    if (getConnectionConfig().mode !== "local") throw new Error("Full history search is available for local sessions only");
    if (typeof sessionId !== "string" || !sessionId || typeof query !== "string" || query.length > 10000) throw new Error("Invalid history search");
    return searchSessionHistory(sessionId, query);
  });

  // Session search
  ipcMain.handle("search-sessions", (_event, query: string, limit?: number) => {
    const conn = getConnectionConfig();
    if (conn.mode === "remote") return remoteSearchSessions(conn, query, limit);
    if (conn.mode === "ssh" && conn.ssh)
      return withSshDashboardSessions(
        conn,
        (config) => remoteSearchSessions(config, query, limit),
        () => sshSearchSessions(conn.ssh, query, limit),
        activeSshProfile(),
      );
    return searchSessions(query, limit);
  });

  // Credential Pool — profile-aware. When `profile` is omitted, the
  // credential pool helpers default to the currently active profile's
  // auth.json (see config.ts:authFilePath), so the renderer can pass an
  // explicit profile or rely on the active-profile fallback.
  ipcMain.handle("get-credential-pool", (_event, profile?: string) =>
    getCredentialPool(profile),
  );
  ipcMain.handle("provider-auth-statuses", (_event, profile?: string) =>
    providerAuthStatuses(profile),
  );
  ipcMain.handle(
    "set-credential-pool",
    (
      _event,
      provider: string,
      entries: Array<Record<string, unknown>>,
      profile?: string,
    ) => {
      setCredentialPool(provider, entries, profile);
      return true;
    },
  );

  // Append a user-typed key as a properly-shaped credential pool
  // entry. Constructs the full upstream schema (id, label, auth_type,
  // priority, source, access_token, base_url, request_count) so the
  // engine's resolver can read it — issue #367 Bug 3.
  ipcMain.handle(
    "add-credential-pool-entry",
    (
      _event,
      provider: string,
      apiKey: string,
      label: string,
      profile?: string,
    ) => {
      return addCredentialPoolEntry(provider, apiKey, label, profile);
    },
  );

  // Models
  ipcMain.handle("list-models", () => {
    const conn = getConnectionConfig();
    if (conn.mode === "remote") {
      if (conn.remoteChatTransport === "legacy") {
        throw new Error(
          "Remote model library reads require dashboard transport.",
        );
      }
      return remoteListModels(conn);
    }
    if (conn.mode === "ssh" && conn.ssh) {
      if (conn.sshChatTransport === "legacy") {
        return sshListModels(conn.ssh);
      }
      return withSshDashboardModelLibrary(
        conn,
        (config) => remoteListModels(config),
        () => sshListModels(conn.ssh!),
        getActiveProfileNameSync(),
      );
    }
    // Pass the active profile so terminal-added `custom_providers:` entries in
    // that profile's config.yaml are merged into the library on read.
    return listModels(getActiveProfileNameSync());
  });
  ipcMain.handle(
    "add-model",
    async (
      _event,
      name: string,
      provider: string,
      model: string,
      baseUrl: string,
      contextLength?: number,
      providerLabel?: string,
    ) => {
      const conn = getConnectionConfig();
      let addedModel: Awaited<ReturnType<typeof addModel>>;
      if (conn.mode === "remote") {
        if (conn.remoteChatTransport === "legacy") {
          throw new Error(
            "Remote model library writes require dashboard transport.",
          );
        }
        // Remote/SSH library writes don't carry the context-length override
        // yet (local-mode feature for now); the local branch persists it.
        addedModel = await remoteAddModel(conn, name, provider, model, baseUrl);
      } else if (conn.mode === "ssh" && conn.ssh) {
        addedModel = await withSshDashboardModelLibrary(
          conn,
          (config) => remoteAddModel(config, name, provider, model, baseUrl),
          () => sshAddModel(conn.ssh!, name, provider, model, baseUrl),
          getActiveProfileNameSync(),
        );
      } else {
        addedModel = addModel(
          name,
          provider,
          model,
          baseUrl,
          contextLength,
          providerLabel,
        );
      }
      notifyModelLibraryChanged();
      return addedModel;
    },
  );
  ipcMain.handle("remove-model", async (_event, id: string) => {
    const conn = getConnectionConfig();
    let removed: boolean;
    if (conn.mode === "remote") {
      if (conn.remoteChatTransport === "legacy") {
        throw new Error(
          "Remote model library writes require dashboard transport.",
        );
      }
      removed = await remoteRemoveModel(conn, id);
    } else if (conn.mode === "ssh" && conn.ssh) {
      removed = await withSshDashboardModelLibrary(
        conn,
        (config) => remoteRemoveModel(config, id),
        () => sshRemoveModel(conn.ssh!, id),
        getActiveProfileNameSync(),
      );
    } else {
      removed = removeModel(id);
    }
    if (removed) notifyModelLibraryChanged();
    return removed;
  });
  ipcMain.handle(
    "update-model",
    async (
      _event,
      id: string,
      fields: Record<string, string>,
      // Context-length override travels as a separate arg (it's numeric, so it
      // can't ride inside the string-only `fields`). Local-mode only for now.
      contextLength?: number | null,
    ) => {
      const conn = getConnectionConfig();
      let updated: boolean;
      if (conn.mode === "remote") {
        if (conn.remoteChatTransport === "legacy") {
          throw new Error(
            "Remote model library writes require dashboard transport.",
          );
        }
        updated = await remoteUpdateModel(conn, id, fields);
      } else if (conn.mode === "ssh" && conn.ssh) {
        updated = await withSshDashboardModelLibrary(
          conn,
          (config) => remoteUpdateModel(config, id, fields),
          () => sshUpdateModel(conn.ssh!, id, fields),
          getActiveProfileNameSync(),
        );
      } else {
        updated = updateModel(
          id,
          contextLength === undefined ? fields : { ...fields, contextLength },
        );
      }
      if (updated) notifyModelLibraryChanged();
      return updated;
    },
  );

  // Shared model definitions — per-model-id metadata (display name, context
  // window, capabilities) reused across every provider that serves the model.
  // Local-only, mirroring the existing scoping of the context-length override
  // (the remote/SSH library paths never carried it); remote/ssh sessions get
  // inert no-op results rather than an error.
  ipcMain.handle("list-model-definitions", () => {
    const conn = getConnectionConfig();
    if (conn.mode === "remote" || conn.mode === "ssh") return [];
    return listModelDefinitions();
  });
  ipcMain.handle("get-model-definition", (_event, model: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "remote" || conn.mode === "ssh") return null;
    return getModelDefinition(model);
  });
  ipcMain.handle(
    "set-model-definition",
    (
      _event,
      model: string,
      patch: {
        name?: string;
        contextLength?: number | null;
        capabilities?: string[];
        modalities?: { input?: string[]; output?: string[] };
      },
    ) => {
      const conn = getConnectionConfig();
      if (conn.mode === "remote" || conn.mode === "ssh") return null;
      const def = setModelDefinition(model, patch);
      // The gauge/picker read the merged model shape, so a definition change is
      // a library change from the renderer's perspective.
      notifyModelLibraryChanged();
      return def;
    },
  );
  ipcMain.handle("remove-model-definition", (_event, model: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "remote" || conn.mode === "ssh") return false;
    const removed = removeModelDefinition(model);
    if (removed) notifyModelLibraryChanged();
    return removed;
  });

  // Claw3D
  ipcMain.handle("claw3d-status", () => getClaw3dStatus());

  ipcMain.handle("claw3d-setup", async (event) => {
    try {
      await setupClaw3d((progress: Claw3dSetupProgress) => {
        event.sender.send("claw3d-setup-progress", progress);
      });
      return { success: true };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  });

  ipcMain.handle("claw3d-get-port", () => getClaw3dPort());
  ipcMain.handle("claw3d-set-port", (_event, port: number) => {
    setClaw3dPort(port);
    return true;
  });
  ipcMain.handle("claw3d-get-ws-url", () => getClaw3dWsUrl());
  ipcMain.handle("claw3d-set-ws-url", (_event, url: string) => {
    setClaw3dWsUrl(url);
    return true;
  });

  ipcMain.handle("claw3d-start-all", (_event, profile?: string) =>
    startOfficeStack(profile, {
      getConnectionConfig,
      isGatewayRunning,
      startGateway,
      sshGatewayStatus,
      sshStartGateway,
      startSshTunnel,
      stopSshTunnel,
      sshReadRemoteApiKey,
      setSshRemoteApiKey,
      startClaw3dAll,
      stopClaw3dAll: stopClaw3d,
      waitForClaw3dReady,
    }),
  );
  ipcMain.handle("claw3d-stop-all", () => {
    stopClaw3d();
    return true;
  });
  ipcMain.handle("claw3d-get-logs", () => getClaw3dLogs());

  ipcMain.handle("claw3d-start-dev", () => startDevServer());
  ipcMain.handle("claw3d-stop-dev", () => {
    stopDevServer();
    return true;
  });
  ipcMain.handle("claw3d-start-adapter", () => startAdapter());
  ipcMain.handle("claw3d-stop-adapter", () => {
    stopAdapter();
    return true;
  });

  // Cron Jobs
  ipcMain.handle(
    "list-cron-jobs",
    (_event, includeDisabled?: boolean, profile?: string) =>
      listCronJobs(includeDisabled, profile),
  );
  ipcMain.handle(
    "create-cron-job",
    (
      _event,
      schedule: string,
      prompt?: string,
      name?: string,
      deliver?: string,
      profile?: string,
    ) => createCronJob(schedule, prompt, name, deliver, profile),
  );
  ipcMain.handle("remove-cron-job", (_event, jobId: string, profile?: string) =>
    removeCronJob(jobId, profile),
  );
  ipcMain.handle("pause-cron-job", (_event, jobId: string, profile?: string) =>
    pauseCronJob(jobId, profile),
  );
  ipcMain.handle("resume-cron-job", (_event, jobId: string, profile?: string) =>
    resumeCronJob(jobId, profile),
  );
  ipcMain.handle(
    "trigger-cron-job",
    (_event, jobId: string, profile?: string) => triggerCronJob(jobId, profile),
  );

  // Kanban
  ipcMain.handle(
    "kanban-list-boards",
    (_event, includeArchived?: boolean, profile?: string) =>
      kanbanListBoards(includeArchived, profile),
  );
  ipcMain.handle("kanban-current-board", (_event, profile?: string) =>
    kanbanCurrentBoard(profile),
  );
  ipcMain.handle(
    "kanban-switch-board",
    (_event, slug: string, profile?: string) =>
      kanbanSwitchBoard(slug, profile),
  );
  ipcMain.handle(
    "kanban-create-board",
    (
      _event,
      slug: string,
      name?: string,
      switchAfter?: boolean,
      profile?: string,
    ) => kanbanCreateBoard(slug, name, switchAfter, profile),
  );
  ipcMain.handle(
    "kanban-remove-board",
    (_event, slug: string, hardDelete?: boolean, profile?: string) =>
      kanbanRemoveBoard(slug, hardDelete, profile),
  );
  ipcMain.handle(
    "kanban-list-tasks",
    (
      _event,
      filters?: {
        status?: string;
        assignee?: string;
        tenant?: string;
        includeArchived?: boolean;
        profile?: string;
      },
    ) => kanbanListTasks(filters || {}),
  );
  ipcMain.handle(
    "kanban-get-task",
    (_event, taskId: string, profile?: string) =>
      kanbanGetTask(taskId, profile),
  );
  ipcMain.handle(
    "kanban-create-task",
    (_event, input: CreateTaskInput, profile?: string) =>
      kanbanCreateTask(input, profile),
  );
  ipcMain.handle(
    "select-folder",
    async (event, options?: { multiple?: boolean; includeFiles?: boolean }) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      const properties: Array<
        "openDirectory" | "openFile" | "multiSelections"
      > = [];
      if (options?.includeFiles) properties.push("openFile");
      else properties.push("openDirectory");
      if (options?.multiple) properties.push("multiSelections");
      const result = win
        ? await dialog.showOpenDialog(win, { properties })
        : await dialog.showOpenDialog({ properties });
      if (result.canceled || result.filePaths.length === 0) return null;
      return options?.multiple ? result.filePaths : result.filePaths[0];
    },
  );

  ipcMain.handle("reveal-in-explorer", async (_event, folderPath: string) => {
    if (typeof folderPath !== "string" || folderPath.length === 0) {
      return false;
    }
    const err = await shell.openPath(folderPath);
    return err === ""; // empty string means success
  });

  // --- Live watcher for the worktree/context folder (drives live explorer updates) ---
  // ponytail: recursive fs.watch is fine on Windows/macOS/Linux (Node >= 20);
  // if a platform throws (e.g. network drives), the watcher degrades to null
  // and the panel just keeps the manual reopen behavior.
  const folderWatchers = new Map<
    number,
    { watcher: FSWatcher | null; timer: NodeJS.Timeout | null }
  >();
  ipcMain.handle("watch-context-folder", (event, folder: string) => {
    const id = event.sender.id;
    folderWatchers.get(id)?.watcher?.close();
    const rec = {
      watcher: null as FSWatcher | null,
      timer: null as NodeJS.Timeout | null,
    };
    folderWatchers.set(id, rec);
    try {
      rec.watcher = watch(folder, { recursive: true }, () => {
        if (rec.timer) clearTimeout(rec.timer);
        rec.timer = setTimeout(() => {
          if (!event.sender.isDestroyed()) {
            event.sender.send("context-folder-changed");
          }
        }, 400);
      });
    } catch {
      rec.watcher = null;
    }
    event.sender.once("destroyed", () => {
      rec.watcher?.close();
      if (rec.timer) clearTimeout(rec.timer);
      folderWatchers.delete(id);
    });
  });

  // Recursive file listing for the @-mention picker. Returns relative
  // `name`s (folder/file.ext) with absolute `path`s. Skips heavy/build dirs
  // and caps the walk so huge repos don't freeze the picker.
  const MENTION_EXCLUDED_DIRS = new Set([
    "node_modules",
    ".git",
    ".hg",
    ".svn",
    "dist",
    "build",
    "out",
    ".cache",
    ".next",
    "__pycache__",
    ".venv",
    "venv",
    "target",
  ]);
  ipcMain.handle("get-path-modified-time", async (_event, path: unknown) => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" || conn.mode === "remote") return null;
    if (typeof path !== "string" || !isAbsolute(path) || path.includes("\0"))
      return null;
    try {
      return (await stat(path)).mtimeMs;
    } catch {
      return null;
    }
  });

  const MENTION_MAX_ENTRIES = 10000;
  ipcMain.handle("list-files-recursive", async (_event, root: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" || conn.mode === "remote") return null;
    const out: { name: string; isDirectory: boolean; path: string }[] = [];
    const queue: { dir: string; rel: string }[] = [{ dir: root, rel: "" }];

    while (queue.length > 0 && out.length < MENTION_MAX_ENTRIES) {
      const current = queue.shift()!;
      let entries: import("fs").Dirent[];
      try {
        entries = await readdir(current.dir, { withFileTypes: true });
      } catch {
        continue;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const e of entries) {
        if (out.length >= MENTION_MAX_ENTRIES) break;
        const name = current.rel ? `${current.rel}/${e.name}` : e.name;
        const full = `${root}/${name}`;
        if (e.isDirectory()) {
          if (MENTION_EXCLUDED_DIRS.has(e.name)) continue;
          out.push({ name, isDirectory: true, path: full });
          queue.push({ dir: full, rel: name });
        } else {
          out.push({ name, isDirectory: false, path: full });
        }
      }
    }
    return out;
  });

  ipcMain.handle(
    "search-in-files",
    async (
      _event,
      roots: string[],
      query: string,
      opts?: { maxFiles?: number; maxMatchesPerFile?: number },
    ) => {
      const conn = getConnectionConfig();
      if (conn.mode === "ssh" || conn.mode === "remote") return [];
      const t0 = Date.now();
      console.info("[find-in-files] start", { roots, query });
      const result = await searchFileContents(
        Array.isArray(roots) ? roots : [],
        query,
        opts,
      );
      console.info(
        `[find-in-files] done ${((Date.now() - t0) / 1000).toFixed(1)}s`,
        {
          files: result.length,
        },
      );
      return result;
    },
  );

  ipcMain.handle(
    "git-working-tree-changes",
    async (_event, dir: string, opts?: { maxFiles?: number }) => {
      if (typeof dir !== "string" || !dir.trim()) return [];
      return getGitWorkingTreeChanges(dir, opts);
    },
  );

  ipcMain.handle(
    "everything-search",
    async (_event, query: string, rootPath?: string) => {
      if (process.platform !== "win32") return null;
      return queryEverything(query, rootPath);
    },
  );

  registerKnowledgePackageHandlers();
  ipcMain.handle("list-knowledge-bundles", async () => {
    return listKnowledgeBundles();
  });

  ipcMain.handle("create-knowledge-bundle", async (_event, name: string) => {
    return createKnowledgeBundle(name);
  });

  ipcMain.handle("delete-knowledge-bundle", async (_event, name: string) => {
    return deleteKnowledgeBundle(name);
  });

  ipcMain.handle(
    "rename-knowledge-bundle",
    async (_event, bundleName: string, newBundleName: string) => {
      return renameKnowledgeBundle(bundleName, newBundleName);
    },
  );

  ipcMain.handle(
    "move-knowledge-file",
    async (
      _event,
      bundleName: string,
      fileName: string,
      targetBundleName: string,
    ) => {
      return moveKnowledgeFile(bundleName, fileName, targetBundleName);
    },
  );

  ipcMain.handle(
    "read-knowledge-file",
    async (_event, bundleName: string, fileName: string) => {
      return readKnowledgeFile(bundleName, fileName);
    },
  );

  ipcMain.handle(
    "write-knowledge-file",
    async (_event, bundleName: string, fileName: string, content: string) => {
      return writeKnowledgeFile(bundleName, fileName, content);
    },
  );

  ipcMain.handle(
    "rename-knowledge-file",
    async (
      _event,
      bundleName: string,
      oldFileName: string,
      newFileName: string,
    ) => {
      return renameKnowledgeFile(bundleName, oldFileName, newFileName);
    },
  );

  ipcMain.handle(
    "delete-knowledge-file",
    async (_event, bundleName: string, fileName: string) => {
      return deleteKnowledgeFile(bundleName, fileName);
    },
  );

  ipcMain.handle(
    "import-knowledge-folder",
    async (_event, sourceFolderPath: string, bundleName: string) => {
      return importKnowledgeFolder(sourceFolderPath, bundleName);
    },
  );

  ipcMain.handle(
    "get-knowledge-index",
    async (_event, bundleNames: string[]) => {
      if (!Array.isArray(bundleNames) || bundleNames.length === 0) return "";
      return buildKnowledgeIndex(bundleNames).catch(() => "");
    },
  );

  ipcMain.handle("get-folder-index", async (_event, folders: string[]) => {
    if (!Array.isArray(folders) || folders.length === 0) return "";
    return buildFolderIndex(folders).catch(() => "");
  });

  // ── Commands store ─────────────────────────────────────────────────
  ipcMain.handle("commands:export", async (_event, payload: unknown) => {
    if (process.platform !== "win32") throw new Error("Windows launcher export is only available on Windows");
    return exportCommand(payload, getTerminalPreference());
  });
  ipcMain.handle("commands:list", async () => {
    return listCommands();
  });

  ipcMain.handle("commands:save", async (_event, record: CommandRecord) => {
    return saveCommand(record);
  });

  ipcMain.handle("commands:delete", async (_event, id: string) => {
    return deleteCommand(id);
  });

  // ── Built-in terminal sessions ─────────────────────────────────────
  ipcMain.handle("terminal:get-preference", () => getTerminalPreference());
  ipcMain.handle("terminal:set-preference", (_event, shell: unknown) => setTerminalPreference(shell));
  ipcMain.handle(
    "terminal:create",
    async (_event, payload: { cwd: string; cols: number; rows: number }) => {
      const shell = resolveShellExecutable(process.platform, process.env, undefined, getTerminalPreference());
      const id = createTerminalSession(
        shell,
        payload.cwd || process.cwd(),
        Math.max(payload.cols, 40),
        Math.max(payload.rows, 10),
        (data) => {
          if (!_event.sender.isDestroyed()) {
            _event.sender.send("terminal:data", { id, data });
          }
        },
        (deadId) => {
          if (!_event.sender.isDestroyed()) {
            _event.sender.send("terminal:exit", { id: deadId });
          }
        },
      );
      return { id, shell };
    },
  );

  ipcMain.handle(
    "terminal:write",
    async (_event, payload: { id: string; data: string; cwd?: string }) => {
      try {
        writeToSession(payload.id, payload.data, payload.cwd);
        return { ok: true };
      } catch {
        return { ok: false };
      }
    },
  );

  ipcMain.handle(
    "terminal:resize",
    async (_event, payload: { id: string; cols: number; rows: number }) => {
      resizeSession(payload.id, payload.cols, payload.rows);
      return { ok: true };
    },
  );

  ipcMain.handle("terminal:kill", async (_event, id: string) => {
    killSession(id);
    return { ok: true };
  });

  ipcMain.handle(
    "command:run",
    async (
      _event,
      payload: { commandId: string; cwd: string; command: string },
    ) => {
      const shell = resolveShellExecutable(process.platform, process.env, undefined, getTerminalPreference());
      const kind = shellKindFor(shell);
      const scriptPath = await writeTempScript(payload.command, kind);
      scheduleScriptCleanup(scriptPath);
      const id = createTerminalSession(
        shell,
        payload.cwd || process.cwd(),
        80,
        24,
        (data) => {
          if (!_event.sender.isDestroyed()) {
            _event.sender.send("terminal:data", { id, data });
          }
        },
        (deadId) => {
          if (!_event.sender.isDestroyed()) {
            _event.sender.send("terminal:exit", { id: deadId });
          }
        },
      );
      writeToSession(id, buildFeedLine(scriptPath, kind));
      return { id, shell };
    },
  );

  ipcMain.handle(
    "command:run-os",
    async (
      _event,
      payload: { commandId: string; cwd: string; command: string },
    ): Promise<{ ok: boolean; error?: string }> => {
      try {
        const ok = await runCommandInOsTerminal(payload.command, payload.cwd);
        return { ok };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
  );

  // Read directory contents for worktree panel
  ipcMain.handle(
    "read-directory",
    async (
      _event,
      dirPath: string,
    ): Promise<{ name: string; isDirectory: boolean }[] | null> => {
      const remote = parseRemotePath(dirPath);
      if (remote) {
        const connection = findExplorerSshConnection(remote.connectionId);
        if (!connection) return null;
        const result = await sshExplorerList(connection, remote.path);
        return result.ok ? result.entries : null;
      }
      const conn = getConnectionConfig();
      if (conn.mode === "ssh" && conn.ssh) {
        return sshReadDirectory(conn.ssh, dirPath);
      }
      if (conn.mode === "remote") {
        return null;
      }
      try {
        const entries = await readdir(dirPath, { withFileTypes: true });
        return entries
          .map((entry) => ({
            name: entry.name,
            isDirectory: entry.isDirectory(),
          }))
          .sort(
            (a, b) =>
              Number(b.isDirectory) - Number(a.isDirectory) ||
              a.name.localeCompare(b.name),
          );
      } catch {
        return null;
      }
    },
  );

  // Read file contents for file viewer
  ipcMain.handle(
    "read-file",
    async (
      _event,
      filePath: string,
      maxBytes?: number,
    ): Promise<{ content: string; truncated: boolean } | null> => {
      try {
        // 0 = unlimited (the in-app editor must load the FULL file — a capped
        // read + autosave would silently destroy everything past the cap).
        const remote = parseRemotePath(filePath);
        if (remote) {
          const connection = findExplorerSshConnection(remote.connectionId);
          if (!connection) return null;
          const result = await sshExplorerRead(
            connection,
            remote.path,
            maxBytes === 0 ? 0 : (maxBytes ?? 102400),
          );
          return result.ok ? { content: result.content, truncated: result.truncated } : null;
        }
        const limit = maxBytes === 0 ? Infinity : (maxBytes ?? 102400);
        const buffer = await readFile(filePath);
        const truncated = buffer.byteLength > limit;
        const content = truncated
          ? buffer.subarray(0, limit).toString("utf-8")
          : buffer.toString("utf-8");
        return { content, truncated };
      } catch {
        return null;
      }
    },
  );

  // Write file contents (used by the in-app file editor)
  ipcMain.handle(
    "write-file",
    async (
      _event,
      filePath: string,
      content: string,
    ): Promise<{ ok: boolean; error?: string }> => {
      const remote = parseRemotePath(filePath);
      if (remote) {
        const connection = findExplorerSshConnection(remote.connectionId);
        if (!connection) return { ok: false, error: "SSH connection not found" };
        return sshExplorerWrite(connection, remote.path, content);
      }
      try {
        await writeFile(filePath, content, "utf-8");
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
  );

  // File-explorer mutations (rename / create / trash / copy). Each call is
  // scoped to the opened root and rejects paths that resolve outside it.
  // A root that starts with ssh:// is served by the remote connection instead.
  const remoteRootFor = (
    path: string,
  ): { connection: ExplorerSshConnection; root: string } | null => {
    const parsed = parseRemotePath(path);
    if (!parsed) return null;
    const connection = findExplorerSshConnection(parsed.connectionId);
    return connection ? { connection, root: parsed.path } : null;
  };

  ipcMain.handle("explorer-rename", async (_event, root: string, path: string, name: string) => {
    const remote = remoteRootFor(root);
    if (remote) {
      const target = parseRemotePath(path)?.path;
      if (!target) return { ok: false, error: "Invalid remote path" };
      return sshExplorerRename(remote.connection, remote.root, target, name);
    }
    return renameExplorerEntry(root, path, name);
  });
  ipcMain.handle(
    "explorer-create",
    async (_event, root: string, parent: string, name: string, kind: "file" | "directory") => {
      const remote = remoteRootFor(root);
      if (remote) {
        const target = parseRemotePath(parent)?.path;
        if (!target) return { ok: false, error: "Invalid remote path" };
        return sshExplorerCreate(remote.connection, remote.root, target, name, kind);
      }
      return createExplorerEntry(root, parent, name, kind);
    },
  );
  ipcMain.handle("explorer-delete", async (_event, root: string, path: string) => {
    const remote = remoteRootFor(root);
    if (remote) {
      const target = parseRemotePath(path)?.path;
      if (!target) return { ok: false, error: "Invalid remote path" };
      return sshExplorerDelete(remote.connection, remote.root, target);
    }
    return deleteExplorerEntry(root, path, (target) => shell.trashItem(target));
  });
  ipcMain.handle(
    "explorer-copy",
    async (_event, root: string, source: string, destination: string) => {
      const remote = remoteRootFor(root);
      if (remote) {
        const from = parseRemotePath(source)?.path;
        const to = parseRemotePath(destination)?.path;
        if (!from || !to) return { ok: false, error: "Invalid remote path" };
        return sshExplorerCopy(remote.connection, remote.root, from, to);
      }
      return copyExplorerEntry(root, source, destination);
    },
  );
  ipcMain.handle("explorer-import", (_event, root: string, source: string, destination: string) =>
    root.startsWith("ssh://")
      ? { ok: false, error: "Copying between your computer and an SSH host is not supported yet" }
      : importExplorerEntry(root, source, destination),
  );

  // ── Explorer SSH connections ───────────────────────────────────────────────
  ipcMain.handle("ssh-list-connections", () => listExplorerSshConnections());
  ipcMain.handle("ssh-save-connection", (_event, input: Partial<ExplorerSshConnection>) =>
    saveExplorerSshConnection(input),
  );
  ipcMain.handle("ssh-delete-connection", (_event, id: string) => deleteExplorerSshConnection(id));
  ipcMain.handle("ssh-test-connection", async (_event, id: string, password?: string) => {
    const connection = findExplorerSshConnection(id);
    if (!connection) return { ok: false, error: "Connection not found" };
    const result = await sshExplorerTest(connection, password);
    if (result.ok) updateExplorerSshRoot(id, connection.rootPath || result.home);
    return result;
  });
  ipcMain.handle("explorer-read-clipboard", () => readClipboardFilePaths());
  ipcMain.handle("explorer-write-clipboard", (_event, paths: string[]) =>
    writeClipboardFilePaths(paths),
  );

  // Open file in default application
  ipcMain.handle("open-file-in-editor", async (_event, filePath: string) => {
    if (parseRemotePath(filePath)) return false;
    try {
      await shell.openPath(filePath);
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle("open-terminal", async (_event, dirPath: string) => {
    if (isRemoteOnlyMode() || parseRemotePath(dirPath)) return false;
    if (typeof dirPath !== "string" || dirPath.trim().length === 0)
      return false;
    try {
      const info = await stat(dirPath);
      if (!info.isDirectory()) return false;
      return await openTerminalInDirectory(dirPath);
    } catch {
      return false;
    }
  });

  // ── Source Control (git) ─────────────────────────────────────────────
  const gitTokensFile = join(app.getPath("userData"), "git-tokens.json");
  const gitCipher: TokenCipher = {
    encrypt: (plain: string) =>
      safeStorage.isEncryptionAvailable()
        ? safeStorage.encryptString(plain).toString("base64")
        : Buffer.from(plain, "utf8").toString("base64"),
    decrypt: (encrypted: string) =>
      safeStorage.isEncryptionAvailable()
        ? safeStorage.decryptString(Buffer.from(encrypted, "base64"))
        : Buffer.from(encrypted, "base64").toString("utf8"),
  };
  let gitTokens: Map<string, string> = new Map();
  void loadGitTokens(gitTokensFile, gitCipher).then((loaded) => {
    gitTokens = loaded;
    setGitTokenProvider((host) => gitTokens.get(host) ?? null);
  });

  ipcMain.handle(
    "git-set-token",
    async (_event, host: string, token: string): Promise<boolean> => {
      const cleanHost = (host || "").trim().toLowerCase();
      const cleanToken = (token || "").trim();
      if (!cleanHost) return false;
      if (cleanToken) gitTokens.set(cleanHost, cleanToken);
      else gitTokens.delete(cleanHost);
      await saveGitTokens(gitTokensFile, gitTokens, gitCipher).catch(() => {
        /* best-effort persistence */
      });
      return true;
    },
  );
  ipcMain.handle(
    "git-get-token",
    (_event, host: string): string | null =>
      gitTokens.get((host || "").trim().toLowerCase()) ?? null,
  );
  ipcMain.handle("git-remote-host", async (_event, dir: string) =>
    gitRemoteHost(dir),
  );
  ipcMain.handle("git-ignore-list", (_event, dir: string, offset: number, query?: string, sort?: "name" | "date") => gitIgnoreList(dir, offset, query, sort));
  ipcMain.handle("git-ignore-unignore", (_event, dir: string, path: string, version: string) => gitIgnoreEdit(dir, { unignore: path, version }));
  ipcMain.handle("git-ignore-add", (_event, dir: string, path: string) => gitIgnoreEdit(dir, { path }));
  ipcMain.handle("git-ignore-add-many", (_event, dir: string, paths: string[]) => gitIgnoreAddMany(dir, paths));
  ipcMain.handle("git-ignore-remove", (_event, dir: string, line: number, pattern: string, version: string) => gitIgnoreEdit(dir, { line, pattern, version }));
  ipcMain.handle("git-rename-check", (_event, dir: string, hash: string) => gitRenameCheck(dir, hash));
  ipcMain.handle("git-rename-commit", (_event, dir: string, hash: string, message: string) => gitRenameCommit(dir, hash, message));
  ipcMain.handle("git-branches", (_event, dir: string) => gitBranches(dir));
  ipcMain.handle("git-stash-list", (_event, dir: string) => gitStashList(dir));
  ipcMain.handle("git-stash-create", (_event, dir: string, paths: string[]) => gitStashCreate(dir, paths));
  ipcMain.handle("git-stash-apply", (_event, dir: string, hashes: string[]) => gitStashApply(dir, hashes));
  ipcMain.handle("git-stash-drop", (_event, dir: string, hashes: string[]) => gitStashDrop(dir, hashes));
  ipcMain.handle("git-stash-diff", (_event, dir: string, hash: string) => gitStashDiff(dir, hash));
  ipcMain.handle("git-stash-files", (_event, dir: string, hash: string) => gitStashFiles(dir, hash));
  ipcMain.handle("git-stash-file-diff", (_event, dir: string, hash: string, path: string) => gitStashFileDiff(dir, hash, path));
  ipcMain.handle("git-stash-restore-files", (_event, dir: string, selections: GitStashFileSelection[]) => gitStashRestoreFiles(dir, selections));
  ipcMain.handle("git-stash-delete-files", (_event, dir: string, selections: GitStashFileSelection[]) => gitStashDeleteFiles(dir, selections));
  ipcMain.handle("git-branch-change", (_event, dir: string, action: GitBranchAction, name: string, current: string | null) => gitBranchChange(dir, action, name, current));
  ipcMain.handle("git-remote-add", (_event, dir: string, name: string, url: string) => gitRemoteAdd(dir, name, url));
  ipcMain.handle("git-remote-set-url", (_event, dir: string, name: string, url: string, pushUrl?: string) => gitRemoteSetUrl(dir, name, url, pushUrl));
  ipcMain.handle("git-remote-rename", (_event, dir: string, oldName: string, newName: string) => gitRemoteRename(dir, oldName, newName));
  ipcMain.handle("git-branch-upstream", (_event, dir: string, action: "set" | "unset" | "publish", branch: string, remote: string, target: string, fingerprint?: string) => gitBranchUpstream(dir, action, branch, remote, target, fingerprint));
  ipcMain.handle("capture-workspace-snapshot", (_event, folder: string) => captureWorkspaceSnapshot(folder));
  // Cross-process turn liveness: a stored session's state.db lease is the only
  // signal for a turn running outside this window's backend.
  ipcMain.handle("session-turn-activity", (_event, sessionId: string) =>
    getSessionTurnActivity(sessionId),
  );
  ipcMain.handle("stop-session-turn", (_event, sessionId: string) =>
    stopSessionTurn(sessionId),
  );
  ipcMain.handle("git-init", (_event, dir: string) => gitInit(dir));
  ipcMain.handle("git-repo-status", async (_event, dir: string) =>
    gitRepoStatus(dir),
  );
  // Read-only history for the Source Control graph (bounded by max-count).
  ipcMain.handle(
    "git-log",
    async (_event, dir: string, opts?: { max?: number; from?: string; to?: string }) => gitLog(dir, opts),
  );
  ipcMain.handle("git-commit-diff", async (_event, dir: string, hash: string) =>
    gitCommitDiff(dir, hash),
  );
  ipcMain.handle(
    "git-diff",
    async (_event, dir: string, path: string, staged: boolean) =>
      gitDiff(dir, path, staged),
  );
  ipcMain.handle("git-discard", async (_event, dir: string, path: string) => gitDiscard(dir, path));
  ipcMain.handle("git-stage", async (_event, dir: string, paths: string[]) =>
    gitStage(dir, paths),
  );
  ipcMain.handle("git-unstage", async (_event, dir: string, paths: string[]) =>
    gitUnstage(dir, paths),
  );
  ipcMain.handle("git-commit", async (_event, dir: string, message: string) =>
    gitCommit(dir, message),
  );
  ipcMain.handle("git-pull", async (_event, dir: string) => gitPull(dir));
  ipcMain.handle("git-push", async (_event, dir: string) => gitPush(dir));
  ipcMain.handle("git-fetch", async (_event, dir: string) => gitFetch(dir));
  ipcMain.handle(
    "git-conflict-resolve",
    async (_event, dir: string, path: string, side: "ours" | "theirs") =>
      gitResolveConflict(dir, path, side),
  );
  ipcMain.handle("git-revert", async (_event, dir: string, hash: string) =>
    gitRevert(dir, hash),
  );
  ipcMain.handle("git-revert-abort", async (_event, dir: string) =>
    gitRevertAbort(dir),
  );

  // Read image file as data URL for preview
  ipcMain.handle(
    "read-image-file",
    async (_event, filePath: string): Promise<string | null> => {
      try {
        const buffer = await readFile(filePath);
        const ext = extname(filePath).toLowerCase().slice(1);
        const mimeType =
          ext === "png"
            ? "image/png"
            : ext === "jpg" || ext === "jpeg"
              ? "image/jpeg"
              : ext === "gif"
                ? "image/gif"
                : ext === "webp"
                  ? "image/webp"
                  : ext === "svg"
                    ? "image/svg+xml"
                    : ext === "bmp"
                      ? "image/bmp"
                      : ext === "ico"
                        ? "image/x-icon"
                        : "application/octet-stream";
        const base64 = buffer.toString("base64");
        return `data:${mimeType};base64,${base64}`;
      } catch {
        return null;
      }
    },
  );
  ipcMain.handle(
    "kanban-assign-task",
    (_event, taskId: string, assignee: string | null, profile?: string) =>
      kanbanAssignTask(taskId, assignee, profile),
  );
  ipcMain.handle(
    "kanban-complete-task",
    (_event, taskId: string, result?: string, profile?: string) =>
      kanbanCompleteTask(taskId, result, profile),
  );
  ipcMain.handle(
    "kanban-block-task",
    (_event, taskId: string, reason?: string, profile?: string) =>
      kanbanBlockTask(taskId, reason, profile),
  );
  ipcMain.handle(
    "kanban-unblock-task",
    (_event, taskId: string, profile?: string) =>
      kanbanUnblockTask(taskId, profile),
  );
  ipcMain.handle(
    "kanban-archive-task",
    (_event, taskId: string, profile?: string) =>
      kanbanArchiveTask(taskId, profile),
  );
  ipcMain.handle(
    "kanban-promote-task",
    (_event, taskId: string, profile?: string) =>
      kanbanPromoteTask(taskId, profile),
  );
  ipcMain.handle(
    "kanban-schedule-task",
    (_event, taskId: string, reason?: string, profile?: string) =>
      kanbanScheduleTask(taskId, reason, profile),
  );
  ipcMain.handle(
    "kanban-specify-task",
    (_event, taskId: string, profile?: string) =>
      kanbanSpecifyTask(taskId, profile),
  );
  ipcMain.handle(
    "kanban-reclaim-task",
    (_event, taskId: string, reason?: string, profile?: string) =>
      kanbanReclaimTask(taskId, reason, profile),
  );
  ipcMain.handle(
    "kanban-comment-task",
    (_event, taskId: string, body: string, profile?: string) =>
      kanbanCommentTask(taskId, body, profile),
  );
  ipcMain.handle(
    "kanban-dispatch-once",
    (_event, dryRun?: boolean, profile?: string) =>
      kanbanDispatchOnce(dryRun, profile),
  );
  ipcMain.handle("kanban-list-claw3d-hq-tasks", () =>
    kanbanListClaw3dHqTasks(),
  );

  // Shell
  ipcMain.handle("open-external", (_event, url: string) => {
    openExternalUrl(url);
  });

  // Backup / Import
  ipcMain.handle("run-hermes-backup", (_event, profile?: string) =>
    runHermesBackup(profile),
  );
  ipcMain.handle(
    "run-hermes-import",
    (_event, archivePath: string, profile?: string) =>
      runHermesImport(archivePath, profile),
  );

  // Debug dump
  ipcMain.handle("run-hermes-dump", () => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh) return sshRunDump(conn.ssh);
    return runHermesDump();
  });

  // About diagnostics never patch local or remote installations.
  ipcMain.handle("check-backend-compat", () => {
    const conn = getConnectionConfig();
    if (conn.mode !== "local") {
      return {
        ...remoteHttpCompatibilityResult(),
        target: conn.mode === "ssh" ? "ssh" : "remote-http",
        detail: "Remote source audit unavailable. Nothing was changed. Run diagnosis on the remote host; use upstream maintenance commands for repair.",
      };
    }
    return inspectLocalDashboardCompatibility();
  });

  // MCP servers
  ipcMain.handle("list-mcp-servers", (_event, profile?: string) =>
    listMcpServers(profile),
  );
  ipcMain.handle(
    "add-mcp-server",
    (_event, input: McpServerInput, profile?: string) =>
      addMcpServer(input, profile),
  );
  ipcMain.handle(
    "update-mcp-server",
    (_event, originalName: string, input: McpServerInput, profile?: string) =>
      updateMcpServer(originalName, input, profile),
  );
  ipcMain.handle(
    "remove-mcp-server",
    (_event, name: string, profile?: string) => removeMcpServer(name, profile),
  );
  ipcMain.handle(
    "set-mcp-server-enabled",
    (_event, name: string, enabled: boolean, profile?: string) =>
      setMcpServerEnabled(name, enabled, profile),
  );
  ipcMain.handle("test-mcp-server", (_event, name: string, profile?: string) =>
    testMcpServer(name, profile),
  );
  ipcMain.handle("list-mcp-catalog", (_event, profile?: string) =>
    listMcpCatalog(profile),
  );
  ipcMain.handle(
    "install-mcp-catalog-entry",
    (_event, name: string, env?: Record<string, string>, profile?: string) =>
      installMcpCatalogEntry(name, env, profile),
  );

  // Model extras: Mixture-of-Agents presets + the fallback chain editor.
  ipcMain.handle("get-moa-config", (_event, profile?: string) =>
    getMoaConfig(profile),
  );
  ipcMain.handle(
    "save-moa-config",
    (_event, config: MoaConfig, profile?: string) =>
      saveMoaConfig(config, profile),
  );
  ipcMain.handle("get-fallback-providers", (_event, profile?: string) =>
    getFallbackProviders(profile),
  );

  // Agent plugins (Capabilities → Plugins)
  ipcMain.handle("list-plugins", (_event, profile?: string) =>
    listDashboardPlugins(profile),
  );
  const petProfile = (profile: unknown): string | undefined => (typeof profile === "string" ? profile : undefined);
  ipcMain.handle("active-pet", (_event, profile?: string) => getActivePet(petProfile(profile)));
  ipcMain.handle("pet-gallery", (_event, profile?: string) => getPetGallery(petProfile(profile)));
  ipcMain.handle("pet-select", (_event, slug: unknown, profile?: string) => selectPet(slug, petProfile(profile)));
  ipcMain.handle("pet-disable", (_event, profile?: string) => disablePet(petProfile(profile)));
  ipcMain.handle("pet-thumb", (_event, slug: unknown, url: unknown, profile?: string) => getPetThumb(slug, url, petProfile(profile)));
  ipcMain.handle(
    "plugin-catalog-list",
    (_event, profile?: string, force?: boolean) =>
      fetchPluginCatalog({ home: pluginCatalogHome(profile), force: force === true }),
  );
  ipcMain.handle(
    "manage-plugin",
    (
      _event,
      action: string,
      fields: Record<string, unknown> | undefined,
      profile?: string,
    ) => manageDashboardPlugin(action, fields ?? {}, profile),
  );

  // Discover marketplace (community registry)
  ipcMain.handle("registry-fetch", (_event, force?: boolean) =>
    fetchRegistry(!!force),
  );
  ipcMain.handle("registry-fetch-models", (_event, force?: boolean) =>
    fetchModelRegistry(!!force),
  );
  ipcMain.handle("registry-list-installed", (_event, profile?: string) =>
    listInstalledRegistry(profile),
  );
  ipcMain.handle(
    "registry-detail",
    (_event, kind: RegistryKind, item: RegistryItem) =>
      fetchRegistryDetail(kind, item),
  );
  ipcMain.handle(
    "registry-install",
    (_event, kind: RegistryKind, item: RegistryItem, profile?: string) =>
      installRegistryItem(kind, item, profile),
  );

  // Memory providers
  ipcMain.handle("discover-memory-providers", (_event, profile?: string) => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh)
      return sshDiscoverMemoryProviders(conn.ssh, profile);
    return discoverMemoryProviders(profile);
  });

  // Log viewer
  ipcMain.handle("read-logs", (_event, logFile?: string, lines?: number) => {
    const conn = getConnectionConfig();
    if (conn.mode === "ssh" && conn.ssh)
      return sshReadLogs(conn.ssh, logFile, lines);
    return readLogs(logFile, lines);
  });
}
