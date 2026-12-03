import { useCallback, useEffect, useRef, useState } from "react";
import { cancelTurn, explicitModelLimit, probeTurn, providerRetry, type ProviderRetry } from "../providerRetry";
import { useActiveSubagents, type ActiveSubagent } from "./useActiveSubagents";
import { LOCAL_PRESETS } from "../../../constants";
import { tokenUsageDelta, type TokenCounts } from "./useUsageTracker";
import {
  clearStaleTurnErrors,
  isBubbleMessage,
  markActiveTurnFailed,
  normalizeMessageText,
} from "../chatMessages";
import { isAutoInjectedPrompt } from "../autoPrompts";
import { lastManualPromptIndex, mergePromptFileChanges, promptFileChangeOwner, updatePromptFileSummary } from "../fileChangeSummary";
import { ChildFileChangeCollector } from "../childFileChanges";
import { workspaceChanges, workspaceWarning } from "../workspaceChanges";
import type { WorkspaceSnapshot } from "../../../../../shared/workspace-snapshot"; // desktop-only snapshot contract
import { appConfirm } from "../../../components/modal/appConfirm";
import {
  INLINE_VISUALIZATION_PROMPT,
  readInlineVisualizations,
} from "../../../components/settings/inlineVisualizations";
import {
  applyDashboardStreamEvent,
  type DashboardStreamEvent,
} from "../dashboardEventAdapter";
import {
  extractToolPath,
  fileEditPaths,
  isFileEditTool,
  changedFilesFromToolRows,
  normalizePathKey,
} from "../fileChanges";
import {
  dbItemsToChatMessages,
  reconcileTailAfterDbRefresh,
  dbTailShowsLiveTurnDone,
  highestDbId,
  type DbHistoryItem,
} from "../sessionHistory";
import { DashboardGatewayClient } from "../dashboardGatewayClient";
import { executeSlash, type SlashExecOutcome } from "../slashExec";
import type { AgentCommandsCatalogResponse } from "../slash/types";
import type {
  ActiveTurn,
  Attachment,
  ChatMessage,
  FileChange,
  UsageState,
} from "../types";
import type { DesktopSessionContinuationItem } from "../../../../../shared/session-continuation";
import type { SessionModelOverride } from "../../../../../shared/model-override";
import { knowledgeChange, knowledgeKey, knowledgeNeedsDelivery, type KnowledgeDelivery } from "./knowledgeChange";
import { encodeKnowledgePrompt } from "../../../../../shared/knowledge-envelope";
import {
  buildRecoveryPrompt,
  detectWedgedSubagent,
  initialSubagentWatch,
  nextRecoveryAction,
} from "../recoveryEngine";
import {
  fallbackChainFor,
  loadFallbackModels,
  primaryKeyOf,
  publishFallbackChainToConfig,
  refreshFallbackModelsFromConfig,
  type FallbackModel,
} from "../fallbackModels";

/** First non-empty string field among the given keys (mirrors the adapter's
 *  canonical payload keys — gateway events vary between them). */
function payloadText(
  payload: Record<string, unknown>,
  ...keys: string[]
): string {
  for (const key of keys) {
    const value = payload[key];
    if (typeof value === "string" && value) return value;
  }
  return "";
}

function isPayloadOverflow(message: string): boolean {
  return /input exceeds proxy payload limit\b|\bcontext_length_exceeded\b|\bmaximum context length\b|\bcontext window exceeded\b|\brequest (?:body|payload) too large\b/i.test(message);
}

interface SessionResponse {
  info?: unknown;
  messages?: unknown[];
  message_count?: number;
  resumed?: string;
  session_id: string;
  stored_session_id?: string | null;
  /** Liveness flags from a LAZY/watch resume. For a subagent watch window the
   *  gateway reports the delegated child's run state here (`_child_run_active`),
   *  which is the only way the renderer can see that a child is busy. */
  running?: boolean;
  status?: string;
}

interface ModelOptionsResponse {
  model?: string;
  provider?: string;
  providers?: ModelOptionProvider[];
}

interface ModelOptionProvider {
  api_url?: string;
  base_url?: string;
  baseUrl?: string;
  is_current?: boolean;
  models?: string[];
  name?: string;
  slug: string;
}

interface ImageAttachBytesResponse {
  attached?: boolean;
  message?: string;
  path?: string;
}

interface FileAttachResponse {
  attached?: boolean;
  message?: string;
  path?: string;
  ref_text?: string;
}

interface DashboardPromptClient {
  request<T = unknown>(method: string, params?: unknown): Promise<T>;
}

interface EnsureDashboardRuntimeSessionParams {
  client: DashboardPromptClient;
  contextFolder?: string | null;
  excludeSeedUserId?: string | null;
  forceCreate?: boolean;
  messages: ReadonlyArray<ChatMessage>;
  profile?: string;
  storedSessionId?: string | null;
  /** Folder hint for a newly created session, never Knowledge state. */
  folderContext?: string;
  model?: string;
  provider?: string;
  /** Attach as a LAZY watch window (gateway `session.resume` `lazy: true`):
   *  registers the live session WITHOUT building an agent, so a delegated
   *  child's live-mirror events can stream into it. The session upgrades to a
   *  real agent on the first `prompt.submit`. */
  lazy?: boolean;
}

interface EnsureDashboardRuntimeSessionResult {
  created: boolean;
  usageBaseline?: TokenCounts;
  runtimeSessionId: string;
  storedSessionId: string;
  /** True while the gateway reports the child still running (watch windows). */
  running?: boolean;
}

interface UseDashboardChatTransportArgs {
  activeTurnRef: React.MutableRefObject<ActiveTurn | null>;
  /**
   * Whether this run's tab is the VISIBLE one. Every open tab keeps a mounted
   * <Chat> (Layout hides inactive ones with `display: none`), so without this
   * flag each open tab would keep polling the gateway forever: the 2s
   * foreign-turn poller does a `session.active_list` RPC plus a full
   * `getSessionMessages` + transcript reconcile per tick, per tab. On a
   * long-history session that derivation is exactly the periodic main-thread
   * stutter, multiplied by the number of long tabs left open. An inactive tab
   * needs no foreign-turn detection its own visibility will not show; it
   * reconciles once on activation (and Chat already jumps to present).
   */
  active: boolean;
  contextFolder: string | null;
  /**
   * Every attached folder (the first is `contextFolder`, the agent cwd). Each
   * one gets its own Git workspace baseline so script-driven edits in any
   * attached folder reach the file-changes chip. Defaults to `contextFolder`.
   */
  contextFolders?: readonly string[];
  connectionMode: DashboardConnectionMode;
  enabled: boolean;
  fallbackOnUnavailable: boolean;
  /**
   * SUBAGENT watch window: resume the session LAZILY so the gateway mirrors the
   * child's live events into this window. An eager resume builds a real agent,
   * and the child-mirror refuses to feed a session that owns one.
   */
  watchChild?: boolean;
  hermesSessionId: string | null;
  messages: ChatMessage[];
  sessionModelOverrideRef?: React.MutableRefObject<SessionModelOverride | undefined>;
  model?: string;
  modelBaseUrl?: string;
  reasoningEffort?: string;
  profile?: string;
  provider?: string;
  /** Global knowledge bundle names attached to this session. Their content
   *  index is included as user-supplied reference data so the gateway-side agent
   *  can reference/update those files with its file tools. */
  knowledgeBundles?: string[];
  /** PLAN mode: inject a system-role instruction forbidding file mutations. */
  planMode?: boolean;
  setHermesSessionId: (id: string) => void;
  setIsLoading: (loading: boolean) => void;
  setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  setToolProgress: (tool: string | null) => void;
  setUsage: React.Dispatch<React.SetStateAction<UsageState | null>>;
  /** Authoritative completed-turn delta, separate from context-gauge state. */
  onUsage?: (usage: UsageState, sourceId?: string) => void;
  /** Called once per connection when the dashboard transport is found to be
   *  unavailable on a remote/SSH connection and the renderer is falling back to
   *  the legacy HTTP transport. Lets the UI surface a one-time notice. */
  onDashboardUnavailable?: (reason: string) => void;
  /** Reports selection changes that take effect on the next turn. */
  onKnowledgeChanged?: (summary: string) => void;
  /**
   * Switch the active model for auto-recovery. Owned by the model config (Chat
   * passes it in). When absent, recovery never switches models — the safe
   * default, so no caller gets auto-switching without opting in.
   */
  onSwitchModel?: (
    provider: string,
    model: string,
    baseUrl: string,
  ) => Promise<void> | void;
  /**
   * Surface WHAT auto-recovery just did (retried / switched to X). Without a
   * visible notice a switch looks like the app changed the model on its own.
   */
  onRecoveryNotice?: (notice: {
    kind: "retried" | "switched";
    observed?: boolean;
    attempt?: number;
    model?: string;
  }) => void;
  /**
   * A model selection the backend did not confirm. Without this the picker
   * showed the new model while the runtime silently kept the old one.
   */
  onModelApplyError?: (message: string) => void;
  /** Observed runtime only; never a durable selection or a model setter. */
  onRuntimeModel?: (identity: { provider: string; model: string } | null) => void;
  /** Setter accepted the selection, but status cannot establish its route. */
  onModelApplyWarning?: (message: string) => void;
}

interface UseDashboardChatTransportResult {
  getOnFinishActivity: () => { busy: boolean; cancelled: boolean; revision: string };
  canSwitchProvider: boolean;
  providerWait: ProviderRetry | null;
  switchProviderNow: () => Promise<void>;
  activeSubagents: ActiveSubagent[];
  abort: () => void;
  enabled: boolean;
  sendMessage: (text: string, attachments?: Attachment[]) => Promise<boolean>;
  /**
   * Answer an inline clarify card (`clarify.respond`) over the live dashboard
   * WebSocket and resume the turn. Returns false when the gateway rejects the
   * answer (request already resolved / expired) so the card can surface an
   * error instead of falsely marking itself resolved.
   */
  respondClarify: (requestId: string, answer: string) => Promise<boolean>;
  /**
   * Un-send the last user turn: truncate the gateway's live history via
   * `session.undo` AND the renderer transcript (remove the last user message +
   * everything after). Returns false when the gateway rejects (e.g. a turn is
   * running — undo requires an idle session). The caller re-populates the
   * composer with the removed text for edit+resend.
   */
  undoLastUser: () => Promise<boolean>;
  /**
   * Run a slash command through the gateway's `slash.exec` pipeline instead of
   * submitting it to the model as a literal prompt. `sys` renders command
   * output into the transcript; a `send` outcome hands an agent prompt back to
   * the caller so it can run a normal streaming turn.
   */
  execSlash: (
    command: string,
    sys: (text: string) => void,
  ) => Promise<SlashExecOutcome>;
  getCommandCatalog: () => Promise<AgentCommandsCatalogResponse>;
  /**
   * Launch a background (`/btw`, `/bg`, `/background`) prompt via the gateway's
   * `prompt.background` RPC. It runs a separate agent concurrently with the
   * main turn — so it never blocks or queues — and the answer arrives later as
   * a `background.complete` event rendered into the transcript.
   */
  runBackground: (text: string) => Promise<{ taskId?: string; error?: string }>;
  /** Immediately persist a session-scoped model override via config.set RPC. */
  applyModelOverride: (provider: string, model: string) => Promise<void>;
}

interface DashboardSeedMessage {
  content: string;
  role: "assistant" | "system" | "user";
}

interface DashboardSeedOptions {
  excludeUserId?: string | null;
}

type DashboardConnectionMode = "local" | "remote" | "ssh";

export function dashboardChatEnabledFromEnv(
  value: string | undefined,
): boolean {
  return value !== "0" && value?.toLowerCase() !== "false";
}

export function dashboardChatEnabledForConnection(
  envValue: string | undefined,
  connectionModeLoaded: boolean,
  mode: "local" | "remote" | "ssh",
  preference: "auto" | "dashboard" | "legacy",
): boolean {
  if (!dashboardChatEnabledFromEnv(envValue) || !connectionModeLoaded) {
    return false;
  }
  if (preference === "legacy") return false;
  if (mode === "local") return true;
  if (mode === "remote") return true;
  return mode === "ssh";
}

export function dashboardShouldPersistLocalOverlays(
  _mode: DashboardConnectionMode,
): boolean {
  return true;
}

export function isDashboardSessionNotFoundError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /session not found/i.test(message);
}

export function isDashboardSlashWorkerExitError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /slash worker exited/i.test(message);
}

const reasoningDefaults = new WeakMap<object, Map<string, string>>();

export async function applyDashboardReasoning(client: DashboardPromptClient, sessionId: string, effort?: string): Promise<void> {
  if (!effort) return;
  if (!sessionId) throw new Error("Session reasoning requires a live session id");
  let defaults = reasoningDefaults.get(client);
  if (!defaults) { defaults = new Map(); reasoningDefaults.set(client, defaults); }
  if (effort === "auto" && !defaults.has(sessionId)) return;
  if (!defaults.has(sessionId)) {
    const result = await client.request<{ value: string }>("config.get", { key: "reasoning", session_id: sessionId });
    if (!result?.value) throw new Error("Hermes did not report the session reasoning level");
    defaults.set(sessionId, result.value);
  }
  const value = effort === "auto" ? defaults.get(sessionId)! : effort;
  const result = await client.request<{ value: string }>("config.set", { key: "reasoning", value, scope: "session", session_id: sessionId });
  if (result?.value !== value) throw new Error("Hermes did not confirm the session reasoning level");
}

export async function submitDashboardPromptWithRecovery(
  client: DashboardPromptClient,
  params: {
    onRecoveredSessionId?: (sessionId: string) => void;
    cancelled?: () => boolean;
    sessionId: string;
    storedSessionId?: string | null;
    reasoningEffort?: string;
    text: string;
    /** Scopes the turn to this profile on the UNIFIED machine dashboard. Without
     *  it, prompt.submit runs in the dashboard's launch profile (default), so a
     *  named profile's chat would answer as `default`. session create/resume
     *  already pass it; prompt.submit must too. */
    profile?: string;
  },
): Promise<string> {
  const profileParam =
    params.profile && params.profile !== "default"
      ? { profile: params.profile }
      : {};
  try {
    if (params.cancelled?.()) return params.sessionId;
    await applyDashboardReasoning(client, params.sessionId, params.reasoningEffort);
    if (params.cancelled?.()) return params.sessionId;
    await client.request("prompt.submit", {
      session_id: params.sessionId,
      text: params.text,
      ...profileParam,
    });
    return params.sessionId;
  } catch (err) {
    if (!params.storedSessionId || !isDashboardSessionNotFoundError(err)) {
      throw err;
    }

    if (params.cancelled?.()) return params.sessionId;
    const resumed = await client.request<SessionResponse>("session.resume", {
      session_id: params.storedSessionId,
      ...profileParam,
    });
    if (params.cancelled?.()) return params.sessionId;
    const recoveredSessionId = resumed?.session_id;
    if (!recoveredSessionId) {
      throw err;
    }

    params.onRecoveredSessionId?.(recoveredSessionId);
    await applyDashboardReasoning(client, recoveredSessionId, params.reasoningEffort);
    if (params.cancelled?.()) return recoveredSessionId;
    await client.request("prompt.submit", {
      session_id: recoveredSessionId,
      text: params.text,
      ...profileParam,
    });
    return recoveredSessionId;
  }
}

export async function ensureDashboardRuntimeSession(
  params: EnsureDashboardRuntimeSessionParams,
): Promise<EnsureDashboardRuntimeSessionResult> {
  const cols = 96;
  const stored = params.forceCreate ? null : params.storedSessionId || null;

  if (stored) {
    try {
      const resumed = await params.client.request<SessionResponse>(
        "session.resume",
        {
          session_id: stored,
          cols,
          ...(params.lazy ? { lazy: true } : {}),
          ...(params.profile ? { profile: params.profile } : {}),
        },
      );
      if (!resumed.session_id) {
        throw new Error("session.resume returned no session_id");
      }
      // Resume already returns the pre-turn counters. Using the first
      // completion as a baseline silently discarded that entire first turn.
      let baselinePayload = asRecord(asRecord(resumed.info).usage);
      if (!Object.keys(baselinePayload).length) {
        try {
          baselinePayload = asRecord(await params.client.request("session.usage", {
            session_id: resumed.session_id,
          }));
        } catch { /* Older gateways may omit usage; never invent historical deltas. */ }
      }
      const baseline = usageFromPayload({ usage: baselinePayload });
      const counterKeys = ["input", "output", "prompt", "completion", "prompt_tokens", "completion_tokens", "promptTokens", "completionTokens"];
      const zeroBaseline = counterKeys.some((key) => key in baselinePayload) &&
        counterKeys.every((key) => !(key in baselinePayload) || baselinePayload[key] === 0);
      return {
        created: false,
        usageBaseline: (baseline && counterKeys.some((key) => key in baselinePayload)) || zeroBaseline ? {
          inputTokens: baseline?.promptTokens ?? 0,
          outputTokens: baseline?.completionTokens ?? 0,
        } : undefined,
        runtimeSessionId: resumed.session_id,
        storedSessionId: resumed.stored_session_id || resumed.resumed || stored,
        running: resumed.running === true,
      };
    } catch (err) {
      if (!isDashboardSessionNotFoundError(err)) {
        throw err;
      }
    }
  }

  const seedMessages = dashboardSeedMessagesFromTranscript(params.messages, {
    excludeUserId: params.excludeSeedUserId ?? null,
  });
  if (params.folderContext && params.folderContext.trim()) {
    seedMessages.unshift({
      role: "system",
      content: params.folderContext,
    });
  }
  const created = await params.client.request<SessionResponse>(
    "session.create",
    {
      cols,
      ...(seedMessages.length > 0 ? { messages: seedMessages } : {}),
      ...(params.contextFolder ? { cwd: params.contextFolder } : {}),
      ...(params.profile ? { profile: params.profile } : {}),
      ...(params.model ? { model: params.model } : {}),
      ...(params.provider && params.provider !== "auto" ? { provider: params.provider } : {}),
    },
  );

  return {
    created: true,
    runtimeSessionId: created.session_id,
    storedSessionId: created.stored_session_id || created.session_id,
  };
}

export function dashboardModelCommand(
  provider: string | undefined,
  model: string | undefined,
): string | null {
  if (!provider || provider === "auto" || !model) return null;
  return `/model ${model} --provider ${provider}`;
}

function normalizeBaseUrl(value: string | undefined): string {
  try {
    const url = new URL(value || "");
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) return "";
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  } catch { return ""; }
}

function providerBaseUrl(provider: ModelOptionProvider): string {
  return provider.api_url || provider.base_url || provider.baseUrl || "";
}

function modelIsListedByProvider(
  provider: ModelOptionProvider,
  model: string,
): boolean {
  return (provider.models ?? []).some((candidate) => candidate === model);
}

function builtInProviderForCustomBaseUrl(
  requestedBaseUrl: string,
  requestedModel: string,
  live: ModelOptionsResponse | null | undefined,
): string | null {
  const normalizedBaseUrl = normalizeBaseUrl(requestedBaseUrl);
  if (!normalizedBaseUrl) return null;

  const preset = LOCAL_PRESETS.find(
    (candidate) => normalizeBaseUrl(candidate.baseUrl) === normalizedBaseUrl,
  );
  if (!preset) return null;

  const provider = (live?.providers ?? []).find(
    (candidate) => candidate.slug === preset.id,
  );
  if (!provider || !modelIsListedByProvider(provider, requestedModel)) {
    return null;
  }

  return preset.id;
}

function modelOptionsSummary(
  live: ModelOptionsResponse | null | undefined,
): string {
  const providers = live?.providers ?? [];
  const custom = providers
    .filter((provider) => provider.slug?.toLowerCase().startsWith("custom:"))
    .slice(0, 8)
    .map((provider) => {
      const models = (provider.models ?? []).slice(0, 3).join(", ");
      const modelSuffix = models ? ` models=[${models}]` : "";
      const url = normalizeBaseUrl(providerBaseUrl(provider));
      const urlSuffix = url ? ` url=${url}` : "";
      return `${provider.slug}${urlSuffix}${modelSuffix}`;
    });

  return custom.length ? custom.join("; ") : "no custom providers listed";
}

function base64FromDataUrl(dataUrl: string | undefined): string {
  if (!dataUrl) return "";
  const comma = dataUrl.indexOf(",");
  return comma >= 0 ? dataUrl.slice(comma + 1) : "";
}

function safeAttachmentFilename(
  name: string | undefined,
  index: number,
): string {
  const trimmed = (name || "").trim();
  return trimmed || `image-${index + 1}.png`;
}

function safeFileAttachmentName(attachment: Attachment, index: number): string {
  const trimmed = (attachment.name || "").trim();
  if (trimmed) return trimmed;
  return `attachment-${index + 1}`;
}

function base64EncodeUtf8(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function dashboardDataUrlForTextAttachment(
  attachment: Attachment,
): string | null {
  if (attachment.kind !== "text-file" || typeof attachment.text !== "string") {
    return null;
  }
  const mime = attachment.mime || "text/plain";
  return `data:${mime};base64,${base64EncodeUtf8(attachment.text)}`;
}

function dashboardAttachmentUnsupportedError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /unknown method|method not found|not found|unsupported/i.test(message);
}

export function dashboardPromptTextForAttachments(
  text: string,
  attachments?: Attachment[],
): string | null {
  if (!attachments?.length) return text;
  const supported = attachments.every(
    (attachment) =>
      attachment.kind === "image" ||
      attachment.kind === "text-file" ||
      attachment.kind === "path-ref",
  );
  if (!supported) return null;
  const images = attachments.filter(
    (attachment) => attachment.kind === "image",
  );
  if (images.some((image) => !base64FromDataUrl(image.dataUrl))) return null;
  const files = attachments.filter((attachment) => attachment.kind !== "image");
  const hasAttachableFiles = files.every((attachment) => {
    if (attachment.kind === "text-file") {
      return typeof attachment.text === "string";
    }
    return attachment.kind === "path-ref" && !!attachment.path;
  });
  if (!hasAttachableFiles) return null;
  if (text.trim()) return text;
  return images.length > 0 ? "What do you see in this image?" : "";
}

export function dashboardPromptTextWithAttachmentRefs(
  text: string,
  refs: string[],
): string {
  return [refs.join("\n").trim(), text.trim()].filter(Boolean).join("\n\n");
}

export async function syncDashboardAttachmentsForSubmit(
  client: DashboardPromptClient,
  sessionId: string,
  attachments?: Attachment[],
): Promise<{ handled: boolean; refs: string[] }> {
  const images = (attachments ?? []).filter(
    (attachment) => attachment.kind === "image",
  );
  const files = (attachments ?? []).filter(
    (attachment) => attachment.kind !== "image",
  );
  if (images.length === 0 && files.length === 0) {
    return { handled: true, refs: [] };
  }

  let attachedCount = 0;
  for (let index = 0; index < images.length; index++) {
    const image = images[index];
    const contentBase64 = base64FromDataUrl(image.dataUrl);
    if (!contentBase64) return { handled: false, refs: [] };

    try {
      const result = await client.request<ImageAttachBytesResponse>(
        "image.attach_bytes",
        {
          session_id: sessionId,
          content_base64: contentBase64,
          filename: safeAttachmentFilename(image.name, index),
        },
      );
      if (!result?.attached) {
        throw new Error(result?.message || `Could not attach ${image.name}`);
      }
      attachedCount += 1;
    } catch (err) {
      if (attachedCount === 0 && dashboardAttachmentUnsupportedError(err)) {
        return { handled: false, refs: [] };
      }
      throw err;
    }
  }

  const refs: string[] = [];
  for (let index = 0; index < files.length; index++) {
    const attachment = files[index];
    const name = safeFileAttachmentName(attachment, index);
    const params: Record<string, unknown> = {
      session_id: sessionId,
      name,
    };

    if (attachment.kind === "text-file") {
      const dataUrl = dashboardDataUrlForTextAttachment(attachment);
      if (!dataUrl) return { handled: false, refs: [] };
      params.data_url = dataUrl;
    } else if (attachment.kind === "path-ref" && attachment.path) {
      params.path = attachment.path;
    } else {
      return { handled: false, refs: [] };
    }

    try {
      const result = await client.request<FileAttachResponse>(
        "file.attach",
        params,
      );
      if (!result?.attached || !result.ref_text) {
        throw new Error(result?.message || `Could not attach ${name}`);
      }
      refs.push(result.ref_text);
      attachedCount += 1;
    } catch (err) {
      if (attachedCount === 0 && dashboardAttachmentUnsupportedError(err)) {
        return { handled: false, refs: [] };
      }
      throw err;
    }
  }

  return { handled: true, refs };
}

export function resolveDashboardProviderForModel(
  requestedProvider: string | undefined,
  requestedModel: string | undefined,
  modelBaseUrl: string | undefined,
  live: ModelOptionsResponse | null | undefined,
): string | undefined {
  if (!requestedProvider || !requestedModel) {
    return requestedProvider;
  }

  // If already a named slug (e.g. 9r-command-code, 9r-anti-gravity), return it directly
  if (requestedProvider !== "custom" && requestedProvider !== "auto") {
    return requestedProvider;
  }

  const providers = live?.providers ?? [];
  const requestedBaseUrl = normalizeBaseUrl(modelBaseUrl);
  const model = requestedModel.trim();

  if (requestedBaseUrl) {
    const builtInProvider = builtInProviderForCustomBaseUrl(
      modelBaseUrl || "",
      model,
      live,
    );
    if (builtInProvider) return builtInProvider;
  }

  const customProviders = providers.filter((provider) =>
    provider.slug?.toLowerCase().startsWith("custom:"),
  );

  if (requestedBaseUrl) {
    // Match ANY provider row on the requested endpoint — named user providers
    // from config.yaml `providers:` (e.g. the mirrored `hermesone` entry) as
    // well as legacy `custom:<name>` rows. Falling through to bare "custom"
    // is the failure mode this avoids: the agent resolves `--provider custom`
    // against the session's *current* base URL, so a session sitting on
    // another provider would send this model to the wrong endpoint (the
    // hermesone-swift → Nous-proxy 404).
    const baseMatches = providers.filter(
      (provider) =>
        !!provider.slug &&
        normalizeBaseUrl(providerBaseUrl(provider)) === requestedBaseUrl,
    );
    return (
      baseMatches.find((provider) => modelIsListedByProvider(provider, model))
        ?.slug ||
      baseMatches.find((provider) => provider.is_current)?.slug ||
      baseMatches[0]?.slug ||
      requestedProvider
    );
  }

  return (
    customProviders.find((provider) => modelIsListedByProvider(provider, model))
      ?.slug ||
    customProviders.find((provider) => provider.is_current)?.slug ||
    requestedProvider
  );
}

export function dashboardModelMatches(
  requestedProvider: string | undefined,
  requestedModel: string | undefined,
  live: ModelOptionsResponse | null | undefined,
): boolean {
  if (!requestedProvider || requestedProvider === "auto" || !requestedModel) {
    return true;
  }

  const liveProvider = (live?.provider || "").trim().toLowerCase();
  const liveModel = (live?.model || "").trim();
  const provider = requestedProvider.trim().toLowerCase();
  const model = requestedModel.trim();

  if (!liveProvider || !liveModel) return false;
  if (liveModel !== model) return false;
  if (liveProvider === provider) return true;

  // A named `providers:` entry reports `custom:<slug>` from the catalog's
  // canonical identity (session.status only carries the billing class
  // `custom`). The slug is the same configured route, not a bare custom pick.
  const stripCustomPrefix = (value: string): string =>
    value.startsWith("custom:") ? value.slice("custom:".length) : value;
  if (stripCustomPrefix(liveProvider) === stripCustomPrefix(provider)) return true;

  // Named custom providers can be reported by Hermes Agent as custom:<slug>
  // while Hermes One's older model config still treats them as custom rows.
  return provider === "custom" && liveProvider.startsWith("custom:");
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function payloadTextLength(
  payload: Record<string, unknown>,
  key: string,
): number {
  return typeof payload[key] === "string" ? payload[key].length : 0;
}

interface DashboardEventSummary {
  eventSessionId: string | null;
  hasUsage: boolean;
  payloadKeys: string[];
  reasoningLength: number;
  renderedLength: number;
  runtimeSessionId: string | null;
  status: "accepted" | "adopted" | "dropped";
  textLength: number;
  timestamp: string;
  type: string;
}

/** True when the current turn has a tool call that never received its
 *  result — a tool is legitimately in flight (possibly for minutes), so the
 *  stall watchdog must not fail the turn. */
function hasUnresolvedTool(messages: ReadonlyArray<ChatMessage>): boolean {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "user") break;
    const kind = (m as { kind?: string }).kind;
    if (kind === "tool_call") {
      const call = m as unknown as { callId?: string };
      let matched = false;
      for (let j = i + 1; j < messages.length; j++) {
        const n = messages[j];
        if (
          (n as { kind?: string }).kind === "tool_result" &&
          (n as unknown as { callId?: string }).callId === call.callId
        ) {
          matched = true;
          break;
        }
      }
      if (!matched) return true;
      continue;
    }
    if (kind === "reasoning" || kind === "tool_result" || kind === "clarify") {
      continue;
    }
    break;
  }
  return false;
}

type SendStage = "send-start" | "client-ready" | "session-ready" | "model-ready" | "submit" | "submit-ack" | "first-delta";
let nextDiagnosticSend = 0;

declare global {
  interface Window {
    __HERMES_DASHBOARD_EVENTS__?: DashboardEventSummary[];
    __HERMES_SEND_TIMINGS__?: { send: number; stage: SendStage; elapsedMs: number }[];
  }
}

function logDashboardEvent(
  event: DashboardStreamEvent,
  status: "accepted" | "adopted" | "dropped",
  runtimeSessionId: string | null,
): void {
  if (import.meta.env.VITE_HERMES_DESKTOP_DASHBOARD_EVENT_LOG !== "1") return;
  const payload = asRecord(event.payload);
  const summary: DashboardEventSummary = {
    timestamp: new Date().toISOString(),
    status,
    type: event.type,
    eventSessionId: event.session_id || null,
    runtimeSessionId,
    payloadKeys: Object.keys(payload).sort(),
    textLength: payloadTextLength(payload, "text"),
    renderedLength: payloadTextLength(payload, "rendered"),
    reasoningLength: payloadTextLength(payload, "reasoning"),
    hasUsage: !!payload.usage,
  };

  const events = window.__HERMES_DASHBOARD_EVENTS__ ?? [];
  events.push(summary);
  window.__HERMES_DASHBOARD_EVENTS__ = events.slice(-200);
  console.info("[Hermes dashboard event]", summary);
}

export function usageFromPayload(payload: unknown, includeZeroCounters = false): Partial<UsageState> | null {
  const usage = asRecord(asRecord(payload).usage);
  // The Hermes gateway (`_get_usage` in tui_gateway/server.py) emits
  // snake-case, non-`_tokens` keys: input/output/prompt/completion/total plus
  // context_used/context_max/context_percent when the context compressor is
  // active. Older OpenAI-style payloads use prompt_tokens/promptTokens. Read
  // every spelling so the context gauge works regardless of which backend/
  // provider produced the usage record — no chars/4 estimate needed because
  // the gateway already reports exact counts.
  const promptTokens = Number(
    usage.input ??
      usage.prompt ??
      usage.prompt_tokens ??
      usage.promptTokens ??
      0,
  );
  const completionTokens = Number(
    usage.output ??
      usage.completion ??
      usage.completion_tokens ??
      usage.completionTokens ??
      0,
  );
  const totalTokens = Number(
    usage.total ??
      usage.total_tokens ??
      usage.totalTokens ??
      promptTokens + completionTokens,
  );
  // Session input is cumulative billing usage, NOT context occupancy. Missing
  // occupancy stays unknown; the gauge may estimate it, the ledger never does.
  const rawContextUsed =
    usage.context_used == null ? undefined : Number(usage.context_used);
  const contextMax = Number(usage.context_max ?? 0);
  // A single prompt cannot exceed the model window. Older gateways reported
  // the pair unclamped; clamp here so the gauge never receives used > max.
  const contextUsed =
    rawContextUsed != null && contextMax > 0
      ? Math.min(rawContextUsed, contextMax)
      : rawContextUsed;
  if (![promptTokens, completionTokens, totalTokens, contextUsed ?? 0, contextMax].every(
    (count) => Number.isSafeInteger(count) && count >= 0,
  )) return null;
  if (!promptTokens && !completionTokens && !totalTokens && !contextUsed && !includeZeroCounters) {
    return null;
  }
  return {
    promptTokens,
    completionTokens,
    totalTokens,
    contextTokens: contextUsed,
    contextWindowTokens: contextMax || undefined,
  };
}

function messageChars(message: ChatMessage): number {
  if ("content" in message) return message.content?.length ?? 0;
  switch (message.kind) {
    case "reasoning":
      return message.text.length;
    case "tool_call":
      return message.name.length + message.args.length;
    case "clarify":
      return message.question.length;
    default:
      return 0;
  }
}

/**
 * Rough context-occupancy estimate (~4 chars/token) from the transcript.
 * Before provider usage arrives, pass false to include the entire locally
 * loaded context; completion-time fallback excludes the latest reply.
 *
 * `contextTokens` means the turn's PROMPT-side occupancy, and by the time
 * `message.complete` is handled the just-finished assistant reply has already
 * been reconciled into `messagesRef.current` — so the last assistant bubble
 * (specifically the bubble, not trailing tool/reasoning sub-rows, which were
 * part of the prompt loop) is subtracted back out.
 *
 * Inherently a floor: system prompt, tool schemas, and attachments aren't
 * visible to the renderer.
 */
export function estimateContextTokens(
  messages: ReadonlyArray<ChatMessage>,
  excludeLatestReply = true,
): number {
  let totalChars = 0;
  let lastAssistantBubbleChars = 0;
  for (const message of messages) {
    const chars = messageChars(message);
    totalChars += chars;
    const isBubble = message.kind === undefined || message.kind === "assistant";
    if (message.role === "agent" && isBubble) {
      lastAssistantBubbleChars = chars;
    }
  }
  return Math.max(Math.round((totalChars - (excludeLatestReply ? lastAssistantBubbleChars : 0)) / 4), 0);
}

/** Bounded budget for a session-scoped model config.set call. */
export const MODEL_SWITCH_TIMEOUT_MS = 20_000;
class ModelRouteUnverifiedError extends Error {}
/** Bounded budget for one queued model application: connect + one switch call. */
export const MODEL_APPLICATION_CEILING_MS = MODEL_SWITCH_TIMEOUT_MS * 2 + 5_000;
/**
 * Timing seam for tests only: a hung `/model` call would otherwise need fake
 * timers (or 45 real seconds) to prove the queue advances. Production code
 * never mutates this.
 */
export const MODEL_SWITCH_BUDGET = {
  callMs: MODEL_SWITCH_TIMEOUT_MS,
  ceilingMs: MODEL_APPLICATION_CEILING_MS,
};

/** The backend's selection-guard ask: a model switch above
 *  `model.switch_context_confirm_tokens` (default 100k tokens) returns a confirm
 *  request instead of applying the switch. `/model` routes this through
 *  `slash.exec`, whose result carries only `warning` — so the guard text is the
 *  signal. Treating it as a switch FAILURE rejected the send and demanded a
 *  confirm the client never surfaced. */
export function isModelSwitchConfirmation(response: {
  output?: string;
  warning?: string;
} | null | undefined): boolean {
  const text = `${response?.warning || ""}\n${response?.output || ""}`;
  return (
    /LARGE CONTEXT MODEL SWITCH|switch_context_confirm_tokens/i.test(text) ||
    /Confirm only if you intend to switch/i.test(text)
  );
}

/**
 * Did `/model` itself report the switch as APPLIED?
 *
 * Legacy text parser only; never authorizes a model mutation or prompt submit.
 */
export function modelSwitchReportedSuccess(response: {
  output?: string;
  warning?: string;
} | null | undefined): boolean {
  const text = `${response?.output || ""}\n${response?.warning || ""}`;
  return /model switched|switched to|✓\s*model switched/i.test(text);
}

export function completionFailed(payload: unknown): boolean {
  const row = asRecord(payload);
  const status = String(row.status || "").toLowerCase();
  if (status === "error" || status === "failed") return true;
  if (typeof row.error === "string" && row.error.trim()) return true;
  if (row.ok === false || row.success === false) return true;
  const text = String(row.text || row.rendered || "").trim();
  return (/^(?:Provider said:\s*)?(?:HTTP\s+\d+:|\[\d+\]:)/i.test(text) && isPayloadOverflow(text)) || /^(error:\s*)?(error code:\s*\d+|api call failed after \d+ retries|hermes dashboard did not switch\b)/i.test(
    text,
  );
}

function completionErrorMessage(payload: unknown): string {
  const row = asRecord(payload);
  const raw = String(row.error || row.text || row.rendered || "").trim();
  return raw.replace(/^error\s*:\s*/i, "") || "Hermes reported an error";
}

function userContentById(
  messages: ReadonlyArray<ChatMessage>,
  userId: string | null | undefined,
): string {
  if (!userId) return "";
  const message = messages.find(
    (candidate) =>
      isBubbleMessage(candidate) &&
      candidate.role === "user" &&
      candidate.id === userId,
  );
  return message && isBubbleMessage(message) ? message.content || "" : "";
}

function previousUserIdBefore(
  messages: ReadonlyArray<ChatMessage>,
  beforeIndex: number,
): string | null {
  for (let i = beforeIndex - 1; i >= 0; i--) {
    const message = messages[i];
    if (isBubbleMessage(message) && message.role === "user") return message.id;
    if (
      isBubbleMessage(message) &&
      message.role === "agent" &&
      !message.error
    ) {
      return null;
    }
  }
  return null;
}

export function dashboardSeedMessagesFromTranscript(
  messages: ReadonlyArray<ChatMessage>,
  options: DashboardSeedOptions = {},
): DashboardSeedMessage[] {
  const failedUserIds = new Set<string>();
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (isBubbleMessage(message) && message.role === "agent" && message.error) {
      const userId = previousUserIdBefore(messages, i);
      if (userId) failedUserIds.add(userId);
    }
  }

  const seed: DashboardSeedMessage[] = [];
  for (const message of messages) {
    if (!isBubbleMessage(message)) continue;
    if (message.role === "user" && message.id === options.excludeUserId)
      continue;
    if (message.localOnly || message.error || message.pending) continue;
    if (failedUserIds.has(message.id)) continue;
    const content = normalizeMessageText(message.content);
    if (!content) continue;
    seed.push({
      role: message.role === "agent" ? "assistant" : "user",
      content,
    });
  }
  return seed;
}

export function dashboardContinuationItemsFromTranscript(
  messages: ReadonlyArray<ChatMessage>,
  options: DashboardSeedOptions = {},
): DesktopSessionContinuationItem[] {
  const items: DesktopSessionContinuationItem[] = [];

  for (const message of messages) {
    if (isBubbleMessage(message)) {
      if (message.role === "user" && message.id === options.excludeUserId) {
        continue;
      }

      if (message.role === "user") {
        const content = message.content || "";
        if (message.localOnly || isAutoInjectedPrompt(content)) continue;
        if (!normalizeMessageText(content) && !message.attachments?.length) {
          continue;
        }
        items.push({
          kind: "user",
          content,
          ...(message.attachments?.length
            ? { attachments: message.attachments }
            : {}),
        });
        continue;
      }

      const content = message.content || "";
      const error = message.error || "";
      if (
        !normalizeMessageText(content) &&
        !normalizeMessageText(error) &&
        !message.attachments?.length
      ) {
        continue;
      }
      items.push({
        kind: "assistant",
        content,
        ...(error ? { error } : {}),
        ...(message.attachments?.length
          ? { attachments: message.attachments }
          : {}),
      });
      continue;
    }

    if (message.kind === "reasoning") {
      if (!normalizeMessageText(message.text)) continue;
      items.push({ kind: "reasoning", text: message.text });
      continue;
    }

    if (message.kind === "tool_call") {
      items.push({
        kind: "tool_call",
        callId: message.callId,
        name: message.name,
        args: message.filePreviewArgs || message.args,
      });
      continue;
    }

    if (message.kind === "tool_result") {
      const content = message.content || "";
      if (!normalizeMessageText(content) && !message.attachments?.length) {
        continue;
      }
      items.push({
        kind: "tool_result",
        callId: message.callId,
        name: message.name,
        content,
        ...(message.attachments?.length
          ? { attachments: message.attachments }
          : {}),
      });
    }
  }

  return items;
}


export function useDashboardChatTransport({
  active,
  activeTurnRef,
  contextFolder,
  contextFolders,
  connectionMode,
  enabled,
  fallbackOnUnavailable,
  hermesSessionId,
  messages,
  model,
  modelBaseUrl,
  sessionModelOverrideRef,
  profile,
  provider,
  knowledgeBundles,
  planMode,
  watchChild,
  setHermesSessionId,
  setIsLoading,
  setMessages,
  setToolProgress,
  setUsage,
  onUsage,
  onDashboardUnavailable,
  onSwitchModel,
  onRecoveryNotice,
  onModelApplyError,
  onModelApplyWarning,
  onRuntimeModel,
  onKnowledgeChanged,
  reasoningEffort,
}: UseDashboardChatTransportArgs): UseDashboardChatTransportResult {
  const reasoningEffortRef = useRef(reasoningEffort);
  reasoningEffortRef.current = reasoningEffort;
  const sendTimingRef = useRef<{ send: number; started: number; submitted: boolean; firstDelta: boolean } | null>(null);
  const markSendStage = (stage: SendStage): void => {
    const timing = sendTimingRef.current;
    if (!timing) return;
    const rows = window.__HERMES_SEND_TIMINGS__ ?? [];
    rows.push({ send: timing.send, stage, elapsedMs: Math.round(performance.now() - timing.started) });
    window.__HERMES_SEND_TIMINGS__ = rows.slice(-200);
  };
  const clientRef = useRef<DashboardGatewayClient | null>(null);
  const connectingRef = useRef<Promise<DashboardGatewayClient> | null>(null);
  const clientGenerationRef = useRef(0);
  const sendGenerationRef = useRef(0);
  // Sticky "dashboard transport can't connect on this remote/SSH connection"
  // flag. The dashboard WebSocket (`/api/ws`) never connects against a tunneled
  // `hermes gateway` (issue #667), so once we've learned it's unavailable we
  // fail `ensureClient` fast on every later message instead of re-running the
  // multi-second status+probe — letting the caller fall back to legacy HTTP
  // immediately. Reset on connection change (see the effect below).
  const dashboardUnavailableRef = useRef(false);
  const runtimeSessionIdRef = useRef<string | null>(null);
  // Whether the runtime session we attached to reported `running` on attach.
  // `ensureRuntimeSession` resolves only the id, so the resume response's own
  // flag is captured here for the reopen bootstrap.
  const runtimeWasRunningRef = useRef(false);
  const usageBaselineRef = useRef<TokenCounts | null>(null);
  const seenUsageSourcesRef = useRef(new Set<string>());
  const onUsageRef = useRef(onUsage);
  onUsageRef.current = onUsage;
  const { activeSubagents, hasActiveSubagents, getSubagentRevision, onSubagentEvent } = useActiveSubagents(
    enabled,
    runtimeSessionIdRef,
    clientRef,
    active,
  );
  const runtimeSessionPromiseRef = useRef<Promise<string> | null>(null);
  const storedSessionIdRef = useRef<string | null>(hermesSessionId);
  const messagesRef = useRef<ChatMessage[]>(messages);
  const modelRef = useRef(model);
  const modelBaseUrlRef = useRef(modelBaseUrl);
  const providerRef = useRef(provider);
  // Keep routing identity current during render. The picker can be followed by
  // an immediate send before React runs effects or publishes another render.
  messagesRef.current = messages;
  modelRef.current = model;
  modelBaseUrlRef.current = modelBaseUrl;
  providerRef.current = provider;
  const reasoningSegmentClosedRef = useRef(false);
  const appliedModelRef = useRef<string | null>(null);
  /**
   * A named `providers:` route verified through the catalog after
   * `session.status` reported only the billing class (`custom`). Keeps the
   * next send from re-applying the same switch just because status stays
   * ambiguous.
   */
  const verifiedCustomRouteRef = useRef<{ key: string; model: string } | null>(null);
  const modelOptionsCacheRef = useRef<{
    key: string;
    client: DashboardGatewayClient;
    expiresAt: number;
    value: ModelOptionsResponse;
  } | null>(null);
  const recreateRuntimeSessionRef = useRef(false);
  const lastRuntimeSessionWasCreatedRef = useRef(false);
  // Foreign-turn watcher bookkeeping (see the active_list poller effect):
  // whether we're mirroring a turn started by another client, the refresh
  // sequence guard, and the last LOCAL turn activity timestamp (a grace
  // window after a local turn ends prevents re-entering foreign mode while
  // the gateway still reports the session as working).
  const foreignTurnRef = useRef(false);
  const foreignRefreshSeqRef = useRef(0);
  const lastLocalActivityAtRef = useRef(0);
  const childTurnRef = useRef<ActiveTurn | null>(null);
  // ── Auto-recovery bookkeeping (see recoveryEngine.ts for the rules) ──────
  // Attempts spent on the CURRENT turn; reset when a fresh user turn starts.
  const recoveryAttemptsRef = useRef(0);
  // Index into the fallback chain the turn is currently running on (0=primary).
  const recoveryChainIndexRef = useRef(0);
  // Latches once the user presses stop. Cleared only by a NEW user turn, so a
  // late-arriving failure can never resurrect recovery after an interrupt.
  const recoveryCancelledRef = useRef(false);
  // Per-episode latch: one recovery per stuck episode, so a genuinely dead run
  // is not "Continued" every poll tick.
  const recoveryFiredForEpisodeRef = useRef(false);
  // Subagent no-progress tracking (id → last tool/count + when it last moved).
  const subagentWatchRef = useRef(initialSubagentWatch());
  // The text of the turn being recovered, captured at send time.
  const originalPromptRef = useRef("");
  // The chain in use, snapshotted at send time (the picker can change later).
  const fallbackChainRef = useRef<FallbackModel[]>([]);
  /**
   * Indirection for runRecovery.
   *
   * Recovery calls `sendMessage`, but the stall watchdog that must TRIGGER it is
   * declared long before `sendMessage` exists. Routing through a ref breaks that
   * ordering knot: the trigger sites only need "something to call", and the
   * real implementation is assigned once it is defined.
   */
  const runRecoveryRef = useRef<(fromWedge: boolean, error?: string) => void>(() => undefined);
  const compactAttemptedRef = useRef(false);
  const recoveryInFlightRef = useRef(false);
  const streamRevisionRef = useRef(0);
  const [providerWait, setProviderWait] = useState<ProviderRetry | null>(null);
  const providerWaitRef = useRef<ProviderRetry | null>(null);
  const switchingProviderRef = useRef(false);
  const clearProviderWait = useCallback(() => {
    providerWaitRef.current = null;
    setProviderWait(null);
  }, []);
  const beginChildTurn = useCallback((): void => {
    if (!activeTurnRef.current) {
      activeTurnRef.current = {
        turnId: `child-${Date.now()}`,
        userId: "",
        startIndex: messagesRef.current.length,
        status: "running",
      };
      childTurnRef.current = activeTurnRef.current;
    }
    setIsLoading(true);
  }, [activeTurnRef, setIsLoading]);
  /**
   * Mirror a turn started by another client (official desktop, a dashboard tab,
   * an external app driving the gateway). Everything the user sees — spinner,
   * interrupt button, tab orb — flows from `setIsLoading`, so this must run as
   * soon as we KNOW the session is running, not only when a poll notices.
   */
  const beginForeignTurn = useCallback((): void => {
    if (activeTurnRef.current) return;
    foreignTurnRef.current = true;
    activeTurnRef.current = {
      turnId: `foreign-${Date.now()}`,
      userId: "",
      startIndex: messagesRef.current.length,
      status: "running",
    };
    setToolProgress(null);
    setIsLoading(true);
  }, [activeTurnRef, setIsLoading, setToolProgress]);
  // Delayed post-complete DB reconcile (intermediate answers) — cleared on
  // transport reset so it can't fire into a different session.
  const completeSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  // Highest state.db message id the renderer knows is canonical in
  // `messagesRef`. Lets the end-of-turn refresh read and reconcile only the
  // rows newer than this instead of re-reading + re-reconciling the whole
  // transcript (the ~1.5 s completion lock — see lat.md/chat-completion-latency.md).
  // Reset on any session/connection change; 0 means "no canonical prefix yet".
  const lastSyncedDbIdRef = useRef<number>(0);
  // Per-manual-prompt capture: earliest before/latest after, retained through
  // automatic continuations and published as one cumulative footer.
  const fileChangesRef = useRef<Map<string, FileChange>>(new Map());
  // Before-snapshots are provisional until the matching edit actually lands.
  const landedFilePathsRef = useRef<Set<string>>(new Set());
  // Only the latest finalize may publish; resumed work invalidates async reads.
  const fileChangesRevisionRef = useRef(0);

  // A completion can precede canonical DB reconciliation. Keep each prompt's
  // save separate until its exact user row id arrives; never save to "latest".
  const pendingFileArchivesRef = useRef(new Map<string, { sessionId: string; changes: FileChange[] }>());
  const archiveWriteRef = useRef<Promise<void>>(Promise.resolve());
  const flushFileArchives = useCallback((): void => {
    archiveWriteRef.current = archiveWriteRef.current.catch(() => undefined).then(async () => {
      const record = window.hermesAPI.recordSessionFileChanges;
      if (!dashboardShouldPersistLocalOverlays(connectionMode) || typeof record !== "function") return;
      for (const [promptId, pending] of pendingFileArchivesRef.current) {
        if (pending.sessionId !== storedSessionIdRef.current) continue;
        const owner = promptFileChangeOwner(messagesRef.current, promptId);
        if (owner === null) continue;
        try {
          const saved = await record(pending.sessionId, pending.changes, owner);
          if (saved && pendingFileArchivesRef.current.get(promptId) === pending) {
            pendingFileArchivesRef.current.delete(promptId);
          }
        } catch {
          // Retry on the next canonical reconciliation; no unowned fallback.
        }
      }
    });
  }, [connectionMode]);
  useEffect(() => {
    if (pendingFileArchivesRef.current.size) flushFileArchives();
  }, [messages, flushFileArchives]);
  const childFileCollectorRef = useRef<ChildFileChangeCollector | null>(null);
  useEffect(() => {
    if (!enabled || connectionMode !== "local") return;
    const collector = new ChildFileChangeCollector(
      (childId, beforeId, limit) => window.hermesAPI.getSessionMessagesBefore(childId, beforeId, limit),
      (owner, changes) => {
        if (owner.sessionId !== storedSessionIdRef.current) return;
        const next = updatePromptFileSummary(messagesRef.current, changes, owner.promptId);
        if (next === messagesRef.current) return;
        messagesRef.current = next;
        setMessages(next);
        const ownerIndex = next.findIndex((row) => row.id === owner.promptId);
        const cumulative = next.slice(ownerIndex + 1).find((row) => row.kind === "file_changes");
        const previous = pendingFileArchivesRef.current.get(owner.promptId);
        pendingFileArchivesRef.current.set(owner.promptId, {
          sessionId: owner.sessionId,
          changes: cumulative?.kind === "file_changes" ? cumulative.changes
            : mergePromptFileChanges(previous?.changes ?? [], changes),
        });
        flushFileArchives();
      },
    );
    childFileCollectorRef.current = collector;
    return () => {
      collector.dispose();
      if (childFileCollectorRef.current === collector) childFileCollectorRef.current = null;
    };
  }, [enabled, connectionMode, hermesSessionId, flushFileArchives, setMessages]);
  // Retain the same baseline through continuations/recovery. Workspace changes
  // prove timing only, never attribution to the agent.
  const gitSnapshotRef = useRef<{
    promptId: string;
    snapshots: Array<{ folder: string; snapshot: WorkspaceSnapshot }>;
  } | null>(null);
  // Stable identity for the attached folder set (arrays are rebuilt per render).
  const workspaceFoldersKey = (contextFolders ?? (contextFolder ? [contextFolder] : []))
    .map((folder) => folder.trim())
    .filter(Boolean)
    .join("\0");

  const workspaceEpochRef = useRef(0);
  const reportWorkspaceWarning = useCallback((warning: string | undefined, promptId: string): void => {
    if (!warning) return;
    const rows = messagesRef.current;
    const owner = rows.findIndex((row) => row.id === promptId);
    if (owner < 0) return;
    const id = `workspace-warning-${rows[owner].id}`;
    const content = `Workspace change detection: ${warning}`;
    const existing = rows[owner + 1];
    if (existing?.id === id && "content" in existing && existing.content === content) return; // Same prompt notice already current.
    const notice: ChatMessage = { id, role: "agent", localOnly: true, content };
    messagesRef.current = [...rows.slice(0, owner + 1), notice, ...rows.slice(owner + 1).filter((row) => row.id !== id)];
    setMessages(messagesRef.current);
  }, [setMessages]);

  useEffect(() => {
    workspaceEpochRef.current++;
    gitSnapshotRef.current = null;
  }, [hermesSessionId, connectionMode, workspaceFoldersKey]);
  useEffect(() => () => {
    workspaceEpochRef.current++;
    gitSnapshotRef.current = null;
  }, []); // release baseline on unmount
  const pendingClarifyRequestIdRef = useRef<string | null>(null);
  const pendingRecoveredContinuationRef = useRef<
    DesktopSessionContinuationItem[]
  >([]);
  const lastSyncedCwdRef = useRef<string | null>(null);
  const selectedKnowledgeRef = useRef(knowledgeBundles ?? []);
  selectedKnowledgeRef.current = knowledgeBundles ?? [];
  // Notices never change backend session identity or historical context.
  const notifiedKnowledgeKeyRef = useRef<string | null>(null);
  /** Index the current session's history already holds; see knowledgeNeedsDelivery. */
  const deliveredKnowledgeRef = useRef<KnowledgeDelivery | null>(null);
  /** Latest backend context-compression count reported in turn usage. */
  const compressionCountRef = useRef<number | null>(null);
  /** A knowledge change observed mid-turn, applied when the turn ends. */
  const pendingKnowledgeKeyRef = useRef<string | null>(null);
  const pendingKnowledgeSummaryRef = useRef<string | null>(null);
  /** Reports a mid-session knowledge change so the UI can explain the timing. */
  const onKnowledgeChangeRef = useRef<((summary: string) => void) | undefined>(
    undefined,
  );
  onKnowledgeChangeRef.current = onKnowledgeChanged;
  const planModeRef = useRef<boolean>(Boolean(planMode));
  useEffect(() => {
    planModeRef.current = Boolean(planMode);
  }, [planMode]);

  useEffect(() => {
    if (enabled) notifyKnowledgeChange(knowledgeBundles ?? []);
  }, [enabled, knowledgeBundles]);

  /** Defer selection notices until idle; actual delivery is independent per turn. */
  function notifyKnowledgeChange(next: readonly string[]): void {
    const seeded = notifiedKnowledgeKeyRef.current;
    if (seeded === null) return;
    const change = knowledgeChange(seeded ? seeded.split("\u0000") : [], next);
    if (!change) return;
    // Always latch the pending change: if we bailed out because a turn is in
    // flight, the flag must still be applied once it ends — otherwise the
    // toggle is silently lost, which is the exact bug this guards against.
    pendingKnowledgeKeyRef.current = knowledgeKey(next);
    if (change.summary) pendingKnowledgeSummaryRef.current = change.summary;
    flushKnowledgeNotice();
  }

  /** Flush the pending UI notice while idle. */
  function flushKnowledgeNotice(): void {
    if (pendingKnowledgeKeyRef.current === null) return;
    if (activeTurnRef.current) return; // re-applied when the turn completes
    const summary = pendingKnowledgeSummaryRef.current;
    notifiedKnowledgeKeyRef.current = pendingKnowledgeKeyRef.current;
    pendingKnowledgeKeyRef.current = null;
    pendingKnowledgeSummaryRef.current = null;
    if (summary) onKnowledgeChangeRef.current?.(summary);
  }

  /** Initialize the UI notice baseline when attaching a runtime. */
  function rememberKnowledgeSelection(): void {
    notifiedKnowledgeKeyRef.current = knowledgeKey(knowledgeBundles ?? []);
  }

  // Attached workspace folder → system-prompt index (like the knowledge
  // bundles): the model learns the folder's structure by DEFAULT, without
  // requiring an @mention tag in the message. Built once per session creation
  // (same single-shot limitation as the knowledge index).
  const folderIndexRef = useRef<string>("");
  useEffect(() => {
    let cancelled = false;
    const folder = contextFolder?.trim();
    if (!enabled || !folder) {
      folderIndexRef.current = "";
      return;
    }
    void window.hermesAPI
      .getFolderIndex([folder])
      .then((index) => {
        if (!cancelled) folderIndexRef.current = index ?? "";
      })
      .catch(() => {
        folderIndexRef.current = "";
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, contextFolder]);

  useEffect(() => {
    // `messagesRef` is the synchronous source of truth for `handleGatewayEvent`:
    // it reads the ref, applies a stream delta, writes the ref back, then calls
    // `setMessages`. Every `setMessages` in this hook stores that exact array in
    // the ref, so when React finally commits our own push, `messages` is the
    // very same reference and there is nothing to do. Re-syncing on that commit
    // is what dropped streaming chunks (#757): a second delta could land on an
    // older `messages` snapshot and reset the ref behind the deltas already
    // applied. Skip when the identity matches (our push); adopt any other array,
    // which can only come from Chat state changing underneath us — a new user
    // turn (grows), `handleClear` (`setMessages([])`, shrinks), or a clarify
    // card resolving in place (same length). A length check misses the last two.
    if (messages !== messagesRef.current) {
      messagesRef.current = messages;
    }
  }, [messages]);

  useEffect(() => {
    if (hermesSessionId === storedSessionIdRef.current) return;
    clearProviderWait();
    storedSessionIdRef.current = hermesSessionId;
    runtimeSessionIdRef.current = null;
    runtimeSessionPromiseRef.current = null;
    reasoningSegmentClosedRef.current = false;
    appliedModelRef.current = null;
    modelOptionsCacheRef.current = null;
    recreateRuntimeSessionRef.current = false;
    lastRuntimeSessionWasCreatedRef.current = false;
    pendingClarifyRequestIdRef.current = null;
    lastSyncedCwdRef.current = null;
    lastSyncedDbIdRef.current = 0;
    if (completeSyncTimerRef.current !== null) {
      clearTimeout(completeSyncTimerRef.current);
      completeSyncTimerRef.current = null;
    }
  }, [hermesSessionId]);

  useEffect(() => {
    clearProviderWait();
    appliedModelRef.current = null;
    modelOptionsCacheRef.current = null;
  }, [model, provider, modelBaseUrl, clearProviderWait]);

  useEffect(() => {
    clientGenerationRef.current += 1;
    dashboardUnavailableRef.current = false;
    clientRef.current?.close();
    clientRef.current = null;
    connectingRef.current = null;
    runtimeSessionIdRef.current = null;
    runtimeSessionPromiseRef.current = null;
    runtimeWasRunningRef.current = false;
    reasoningSegmentClosedRef.current = false;
    appliedModelRef.current = null;
    modelOptionsCacheRef.current = null;
    recreateRuntimeSessionRef.current = false;
    lastRuntimeSessionWasCreatedRef.current = false;
    pendingClarifyRequestIdRef.current = null;
    pendingRecoveredContinuationRef.current = [];
    lastSyncedCwdRef.current = null;
    lastSyncedDbIdRef.current = 0;
    // Foreign-turn bookkeeping: re-baseline so a stale tail signature from a
    // previous session can't flag loading on the new one.
    foreignTurnRef.current = false;
    // Opening a session is NOT local activity: a 5s "let the gateway settle"
    // grace here delayed the spinner for a turn another app was already
    // running. Only real local sends/finishes stamp this.
    lastLocalActivityAtRef.current = 0;
  }, [connectionMode, profile]);

  // Turn stall watchdog: `prompt.submit` is only an ACK — the turn completes
  // via async `message.complete` notifications. If the provider/gateway stalls
  // after the ack (overload, dropped request), nothing ever completes and the
  // chat would show the typing indicator forever. Any accepted stream event
  // resets the timer; firing fails the turn with a clear error.
  const stallTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const TURN_STALL_TIMEOUT_MS = 120_000;
  /**
   * How long a successful `model.options` result is reused before the catalog
   * is probed again. The catalog only changes on a connection / profile / model
   * -selection change, and every one of those paths clears the cache
   * explicitly, so a long TTL is safe. An uncached call re-probes the custom
   * provider's `/v1/models` (2.7-4.6 s measured) and used to run on essentially
   * every send.
   */
  const MODEL_OPTIONS_CACHE_MS = 5 * 60_000;

  const clearStallTimer = useCallback((): void => {
    if (stallTimerRef.current !== null) {
      clearTimeout(stallTimerRef.current);
      stallTimerRef.current = null;
    }
  }, []);

  const resetStallTimer = useCallback((): void => {
    clearStallTimer();
    stallTimerRef.current = setTimeout(async () => {
      stallTimerRef.current = null;
      const activeTurn = activeTurnRef.current;
      // Watch runs can legitimately be silent; only their completion ends them.
      if (!activeTurn || activeTurn === childTurnRef.current) return;
      // A TOOL may be legitimately running for a long time with no stream
      // events (multi-minute flutter build, slow network op). That is not a
      // stall — failing the turn here would flip isLoading false (spinner
      // disappears, interrupt→send) while the gateway is still working and
      // the transcript keeps streaming. Extend the deadline instead; the
      // user still has the interrupt button.
      if (hasUnresolvedTool(messagesRef.current)) {
        resetStallTimer();
        return;
      }
      const generation = sendGenerationRef.current;
      const revision = streamRevisionRef.current;
      const sessionId = runtimeSessionIdRef.current;
      const client = clientRef.current;
      const verdict = client && sessionId
        ? await probeTurn(client.request.bind(client), sessionId) : "unknown";
      if (revision !== streamRevisionRef.current || generation !== sendGenerationRef.current || activeTurnRef.current !== activeTurn ||
          hasUnresolvedTool(messagesRef.current) || activeTurn === childTurnRef.current) return;
      if (verdict !== "failed") {
        // Silence is not a failure, even when the backend reports idle.
        // Keep Stop available; user may explicitly cancel and switch.
        if (!providerWaitRef.current) setProviderWait({ deadline: null });
        resetStallTimer();
        return;
      }
      const message = "The backend confirmed the turn failed.";
      activeTurn.status = "failed";
      const failedMessages = markActiveTurnFailed(
        messagesRef.current,
        message,
        activeTurn,
      );
      messagesRef.current = failedMessages;
      setMessages(failedMessages);
      activeTurnRef.current = null;
      setToolProgress(null);
      setIsLoading(false);
      lastLocalActivityAtRef.current = Date.now();
      // A stalled turn is a failure like any other — same recovery rules.
      // Called through a ref: runRecovery is defined later (it needs sendMessage).
      runRecoveryRef.current(false, message);
    }, TURN_STALL_TIMEOUT_MS);
  }, [clearStallTimer, setMessages, setToolProgress, setIsLoading]);

  useEffect(() => clearStallTimer, [clearStallTimer]);

  // Quiet-finalize fallback: the gateway sometimes completes a turn WITHOUT
  // delivering `message.complete` (the renderer then never materializes the
  // final answer — with renderAssistantDeltas:false there is no streamed
  // partial either, so the answer only appears after a tab reopen re-reads
  // state.db). If the turn goes quiet for 10s while loading, pull the
  // canonical rows from state.db and reconcile them in — the same recovery
  // the legacy transport performs on `chat-done`. Only finalizes when the DB
  // actually shows a completed answer for the last turn; otherwise it re-arms
  // (a long-running tool or a slow model just pauses >10s).
  const quietFinalizeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const QUIET_FINALIZE_MS = 10_000;
  // Bounded retries for the quiet-finalize read. A transient IPC/sqlite error
  // used to re-arm forever with no settle, so a turn that could not be read
  // stayed "loading" until the tab was reopened. After this many consecutive
  // failures the recovery stops retrying and lets the stall watchdog own it.
  const QUIET_FINALIZE_MAX_ERRORS = 5;
  const quietFinalizeErrorsRef = useRef(0);
  // After the first quiet read, wait again and re-read before finalizing.
  // The gateway writes assistant rows INCREMENTALLY, and the transport renders
  // answer deltas with renderAssistantDeltas:false — so the answer text is
  // generated in TOTAL silence (no events to re-arm the timer), and a single
  // read cannot distinguish "partial answer, still generating" from
  // "complete". If the tail grew between the two reads, the turn is alive.
  const QUIET_FINALIZE_CONFIRM_MS = 4_000;

  // Signature of everything after the last user row — the answer region.
  // Any growth (or a new user message) changes it.
  const answerTailSignature = (msgs: ChatMessage[]): string => {
    let lastUserIdx = -1;
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === "user") {
        lastUserIdx = i;
        break;
      }
    }
    return JSON.stringify(
      msgs.slice(lastUserIdx + 1).map((m) =>
        "kind" in m
          ? `k:${m.kind}`
          : `${m.role}:${String(m.content)}:${String(m.pending ?? "")}`,
      ),
    );
  };


  const clearQuietFinalize = useCallback((): void => {
    if (quietFinalizeTimerRef.current !== null) {
      clearTimeout(quietFinalizeTimerRef.current);
      quietFinalizeTimerRef.current = null;
    }
  }, []);


  // FOREIGN-TURN liveness is handled by the active_list poller (see the
  // foreign-turn watcher effect below).

  // Per-prompt summary combines confirmed edits with separately labelled
  // workspace evidence. Pre-existing unchanged dirt is never included.
  const finalizeFileChanges = useCallback((): void => {
    const revision = ++fileChangesRevisionRef.current;
    const generation = sendGenerationRef.current;
    const turnMessages = messagesRef.current;
    const prompt = turnMessages[lastManualPromptIndex(turnMessages)];
    if (!prompt) return;
    const storedSessionId = storedSessionIdRef.current;
    const workspaceBaseline = gitSnapshotRef.current;
    const captured = Array.from(fileChangesRef.current.values()).filter((change) => landedFilePathsRef.current.has(normalizePathKey(change.path)));
    console.info("[file-changes] captured", {
      toolPaths: captured.map((c) => c.path),
    });
    // Retain capture across interim completions; transcript paths also recover
    // edits missed by stream payloads. Only a manual prompt resets capture.
    void (async () => {
      const byPath = new Map<string, FileChange>();
      // Merge helper: normalized (case-insensitive) keys so the same file
      // reported by different sources with different case/separators lands on
      // ONE row; first source wins per field, later sources fill gaps.
      const add = (path: string, entry: Partial<FileChange>): void => {
        const key = normalizePathKey(path);
        const existing = byPath.get(key);
        if (existing) {
          if (existing.before === null && entry.before !== undefined)
            existing.before = entry.before;
          if (existing.after === null && entry.after !== undefined)
            existing.after = entry.after;
          if (entry.beforeKnown) existing.beforeKnown = true;
          if (entry.removed && !existing.removed) existing.removed = entry.removed;
          if (entry.added && !existing.added) existing.added = entry.added;
          return;
        }
        byPath.set(key, {
          path,
          before: entry.before ?? null,
          after: entry.after ?? null,
          beforeKnown: entry.beforeKnown ?? false,
          removed: entry.removed,
          added: entry.added,
        });
      };

      // 1. Live stream capture (tool.start/tool.complete path heuristics).
      for (const c of captured) add(c.path, c);

      // 2. Transcript tool rows — the OFFICIAL derivation. Catches edits the
      //    stream capture missed (payload shapes) AND files that were already
      //    dirty before the turn, which the git diff below cannot attribute
      //    (its snapshot comparison deliberately excludes pre-existing dirt).
      const folder = contextFolder?.trim();
      const transcriptBaseDir =
        folder && folder.length > 0
          ? folder
          : (lastSyncedCwdRef.current?.trim() || null);
      const lastUserIdx = lastManualPromptIndex(turnMessages);
      const transcriptPaths = changedFilesFromToolRows(
        turnMessages,
        lastUserIdx + 1,
        transcriptBaseDir,
      );
      console.info("[file-changes] transcript", { transcriptPaths });
      for (const p of transcriptPaths) add(p, {});

      // 3. Git-backed byte comparison supplements explicit tools without
      // claiming concurrent workspace changes were necessarily agent edits.
      //    Every attached folder has its own baseline.
      if (connectionMode === "local" && workspaceBaseline?.promptId === prompt.id) {
        const warnings: Array<{ folder: string; warning: string }> = [];
        for (const { folder, snapshot } of workspaceBaseline.snapshots) {
          if (!snapshot.root) continue;
          try {
            const after = await window.hermesAPI.captureWorkspaceSnapshot(folder);
            if (gitSnapshotRef.current !== workspaceBaseline || generation !== sendGenerationRef.current || revision !== fileChangesRevisionRef.current) return;
            if (after.warning) warnings.push({ folder, warning: after.warning });
            for (const change of workspaceChanges(snapshot, after)) {
              const key = normalizePathKey(change.path);
              const direct = byPath.get(key);
              byPath.set(key, direct ? {
                ...direct, before: change.before, beforeKnown: change.beforeKnown,
                after: change.after, afterKnown: change.afterKnown,
                removed: undefined, added: undefined,
              } : change);
            }
          } catch {
            if (gitSnapshotRef.current !== workspaceBaseline || generation !== sendGenerationRef.current) return;
            warnings.push({ folder, warning: "comparison unavailable; direct tool edits only." });
          }
        }
        reportWorkspaceWarning(workspaceWarning(warnings, workspaceBaseline.snapshots.length), prompt.id);
      }

      // 4. Fill after-content for entries still missing it (async reads —
      //    files that no longer exist stay null; deletions are kept only when
      //    the before is known).
      for (const c of byPath.values()) {
        if (c.after !== null || c.afterKnown !== undefined) continue;
        try {
          const res = await window.hermesAPI.readFile(c.path);
          c.after = res?.content ?? null;
        } catch {
          c.after = null;
        }
      }

      // A landed edit is still a change when deleted, remote, unreadable or
      // too large to snapshot. Content availability must not hide its path.
      const changes = Array.from(byPath.values());
      if (generation !== sendGenerationRef.current || revision !== fileChangesRevisionRef.current || !changes.length) return;
      const next = updatePromptFileSummary(messagesRef.current, changes);
      messagesRef.current = next;
      setMessages(next);
      const summary = next.at(-1);
      const cumulative = summary?.kind === "file_changes" ? summary.changes : changes;
      if (dashboardShouldPersistLocalOverlays(connectionMode) && storedSessionId) {
        pendingFileArchivesRef.current.set(prompt.id, { sessionId: storedSessionId, changes: cumulative });
        flushFileArchives();
      }
    })().catch(() => undefined);
  }, [connectionMode, contextFolder, setMessages, flushFileArchives, reportWorkspaceWarning]);

  const resetQuietFinalize = useCallback((): void => {
    clearQuietFinalize();
    quietFinalizeTimerRef.current = setTimeout(() => {
      quietFinalizeTimerRef.current = null;
      const activeTurn = activeTurnRef.current;
      const storedSessionId = storedSessionIdRef.current;
      // A stable DB tail can be interim commentary while the child still runs.
      if (!activeTurn || activeTurn === childTurnRef.current || !storedSessionId || providerWaitRef.current) return;
      void (async () => {
        try {
          console.info("[quiet-finalize] firing", {
            storedSessionId,
            isLoading: true,
          });
          // Read only the rows newer than the highest id already reconciled.
          // This path used to re-read the WHOLE session: on a long one that is
          // ~450 ms of blocking main-process sqlite plus a multi-MB IPC payload
          // — the turn-end stall. A canonical prefix is already in the
          // transcript, so only the un-reconciled tail can differ.
          const afterId = lastSyncedDbIdRef.current;
          const items = (await window.hermesAPI.getSessionMessages(
            storedSessionId,
            afterId > 0 ? afterId : undefined,
          )) as DbHistoryItem[];
          const dbMessages = dbItemsToChatMessages(items);
          console.info("[quiet-finalize] db rows", {
            dbMessages: dbMessages.length,
            lastRoles: dbMessages
              .slice(-4)
              .map((m) =>
                "kind" in m
                  ? m.kind
                  : `${m.role}(len ${String(m.content).length})`,
              ),
          });
          // Guard: only finalize when state.db (or a prior reconcile) already
          // holds the answer for the live turn. Finalizing early would delete
          // the just-sent message and resurrect the previous answer — the
          // "sent message vanished, old answer got fuller" bug. The tail read
          // carries no settled prefix, so the test works from the tail plus
          // the live transcript (see `dbTailShowsLiveTurnDone`).
          const dbCaughtUp = dbTailShowsLiveTurnDone(
            messagesRef.current,
            dbMessages,
          );
          console.info("[quiet-finalize] dbCaughtUp", { dbCaughtUp });
          if (!dbCaughtUp) {
            // DB is behind the live transcript — keep waiting, do NOT touch
            // the messages.
            resetQuietFinalize();
            return;
          }
          // STABILITY GATE: the read passed, but the answer may still be
          // GROWING (incremental db writes during a silent generation). Re-read
          // the tail after a short window; if the answer tail changed, the turn
          // is alive — re-arm (which also pushes the stall watchdog out, since
          // db growth is proof the gateway is working).
          const firstSig = answerTailSignature(dbMessages);
          console.info("[quiet-finalize] answer sig len", firstSig.length);
          await new Promise((resolve) =>
            setTimeout(resolve, QUIET_FINALIZE_CONFIRM_MS),
          );
          const confirmItems = (await window.hermesAPI.getSessionMessages(
            storedSessionId,
            afterId > 0 ? afterId : undefined,
          )) as DbHistoryItem[];
          const confirmMessages = dbItemsToChatMessages(confirmItems);
          const confirmSig = answerTailSignature(confirmMessages);
          if (confirmSig !== firstSig) {
            console.info(
              "[quiet-finalize] answer grew during confirm window — still generating, re-arm",
            );
            resetQuietFinalize();
            resetStallTimer();
            return;
          }
          // Splice the reconciled tail onto the untouched prefix instead of
          // re-normalizing the whole transcript (~700 ms on a long session).
          messagesRef.current = reconcileTailAfterDbRefresh(
            messagesRef.current,
            confirmMessages,
            { activeTurn, lastSyncedDbId: afterId },
          );
          // Re-baseline the tail cursor to the ids just reconciled — the next
          // completion then reads only the new tail instead of the session.
          lastSyncedDbIdRef.current = highestDbId(messagesRef.current);
          setMessages(messagesRef.current);
          activeTurnRef.current = null;
          setToolProgress(null);
          setIsLoading(false);
          lastLocalActivityAtRef.current = Date.now();
          clearProviderWait();
          // A successful settle clears the failure streak.
          quietFinalizeErrorsRef.current = 0;
              // FILE-CHANGES: emit the summary chip (lost message.complete must
          // not lose the badge either).
          finalizeFileChanges();
          // Same as the message.complete path: the turn's rows just landed in
          // state.db, so the sidebar's last-activity ordering is now stale.
          window.dispatchEvent(new Event("hermes-session-db-synced"));
        } catch {
          // Count consecutive read failures. Retrying forever left the turn
          // spinning with no way out except a reopen; past the cap, stop and
          // let the stall watchdog surface the failure to the user.
          quietFinalizeErrorsRef.current += 1;
          if (quietFinalizeErrorsRef.current >= QUIET_FINALIZE_MAX_ERRORS) {
            console.warn(
              "[quiet-finalize] giving up after repeated read failures",
              { attempts: quietFinalizeErrorsRef.current },
            );
            quietFinalizeErrorsRef.current = 0;
            return;
          }
          resetQuietFinalize();
        }
      })();
    }, QUIET_FINALIZE_MS);
  }, [
    clearQuietFinalize,
    finalizeFileChanges,
    resetStallTimer,
    setMessages,
    setToolProgress,
    setIsLoading,
  ]);

  useEffect(() => () => {
    clearQuietFinalize();
    if (completeSyncTimerRef.current !== null) {
      clearTimeout(completeSyncTimerRef.current);
      completeSyncTimerRef.current = null;
    }
  }, [clearQuietFinalize]);

  // Pull the canonical rows for THIS session and reconcile them in live,
  // flagging loading when the tail is growing under a foreign writer. Runs on
  // every sessions.changed broadcast (the gateway's change watcher fires it
  // when the shared state.db mtime moves — any process's writes included).

  const handleGatewayEvent = useCallback(
    (event: DashboardStreamEvent): void => {
      if (event.type.startsWith("subagent.")) {
        const prompt = messagesRef.current[lastManualPromptIndex(messagesRef.current)];
        const sessionId = storedSessionIdRef.current;
        childFileCollectorRef.current?.event(event, runtimeSessionIdRef.current,
          prompt && sessionId ? { sessionId, promptId: prompt.id } : null);
        onSubagentEvent(event);
        return;
      }
      const runtimeSessionId = runtimeSessionIdRef.current;
      if (
        event.session_id &&
        runtimeSessionId &&
        event.session_id !== runtimeSessionId
      ) {
        // Auto-compact (or another gateway-initiated session switch) can move
        // the conversation to a NEW runtime session mid-turn while keeping the
        // same STORED (canonical) session id. Adopt it so the live view keeps
        // streaming — otherwise every post-switch event is dropped and the
        // turn freezes until a session reopen shows the progress from state.db.
        if (event.session_id === storedSessionIdRef.current) {
          logDashboardEvent(event, "adopted", runtimeSessionId);
          runtimeSessionIdRef.current = event.session_id;
        } else {
          logDashboardEvent(event, "dropped", runtimeSessionId);
          // A dropped event must NOT also stop the recovery clock. The turn may
          // still be running (e.g. the gateway rotated the runtime id and this
          // event belonged to the previous one); returning here without
          // re-arming left the spinner frozen until the tab was reopened — the
          // "prompt looks stopped, I have to reopen the session" report. The
          // quiet-finalize read is the tie-breaker: if state.db shows the turn
          // finished it settles, otherwise it re-arms again.
          if (activeTurnRef.current) {
            resetStallTimer();
            resetQuietFinalize();
          }
          return;
        }
      }
      logDashboardEvent(event, "accepted", runtimeSessionId);
      if (["message.start", "message.delta", "reasoning.delta", "thinking.delta", "tool.start", "tool.progress", "tool.complete"].includes(event.type)) {
        fileChangesRevisionRef.current++;
        // A model continuation can resume after an interim completion, without
        // another user send. Hide the footer and resume liveness immediately.
        if (!watchChild && !activeTurnRef.current && !recoveryCancelledRef.current) {
          const startIndex = lastManualPromptIndex(messagesRef.current);
          if (startIndex >= 0) {
            activeTurnRef.current = { turnId: `resume-${Date.now()}`, userId: messagesRef.current[startIndex].id, startIndex, status: "running" };
            setIsLoading(true);
          }
        }
      }
      if (event.type === "status.update") {
        // The backend announces an automatic fallback with the only
        // authoritative route it has: "⚠️ Model fallback: <old> via <old_provider>
        // unavailable (...); using <new> via <new_provider>." Polling
        // session.status cannot see this on backends that collapse a named
        // custom provider to bare `custom`, so read the announcement itself.
        const text = String((event.payload as { text?: unknown } | undefined)?.text ?? "");
        const fallback = text.match(/using\s+(\S+)\s+via\s+([^\s.]+)/);
        if (fallback && /fallback/i.test(text)) {
          const announced = `${fallback[2]}/${fallback[1]}`;
          // The same switch is announced once per activation; a duplicate frame
          // must not re-notify. A later switch to a DIFFERENT route still does.
          if (announcedFallbackRef.current !== announced) {
            announcedFallbackRef.current = announced;
            runtimeCallbacksRef.current.onRuntimeModel?.({ provider: fallback[2], model: fallback[1] });
            runtimeCallbacksRef.current.onRecoveryNotice?.({
              kind: "switched",
              observed: true,
              model: announced,
            });
          }
        }
      }
      if (["status.update", "message.complete"].includes(event.type)) refreshRuntimeRef.current();
      streamRevisionRef.current++;
      if (activeTurnRef.current && event.session_id === runtimeSessionIdRef.current && !recoveryCancelledRef.current) {
        const retry = providerRetry(event, Date.now());
        if (retry) {
          providerWaitRef.current = retry;
          setProviderWait(retry);
        } else if (["message.delta", "reasoning.delta", "tool.start", "tool.progress", "tool.complete", "message.complete"].includes(event.type)) {
          clearProviderWait();
        }
      }
      const timing = sendTimingRef.current;
      if (timing?.submitted && !timing.firstDelta && activeTurnRef.current &&
          event.session_id === runtimeSessionIdRef.current &&
          ["message.delta", "reasoning.delta", "thinking.delta"].includes(event.type) &&
          payloadText(asRecord(event.payload), "text", "delta", "reasoning", "content")) {
        timing.firstDelta = true;
        markSendStage("first-delta");
      }
      if (
        watchChild &&
        event.session_id &&
        (event.session_id === runtimeSessionId ||
          event.session_id === storedSessionIdRef.current) &&
        ["message.start", "message.delta", "reasoning.delta", "thinking.delta",
          "tool.start", "tool.progress", "tool.complete"].includes(event.type)
      ) {
        beginChildTurn();
      }
      // Any accepted event = the turn is alive; push the stall deadline out.
      resetStallTimer();
      // Also re-arm the quiet-finalize fallback (fires if NO further events
      // arrive for 10s — a lost message.complete).
      resetQuietFinalize();

      // Change-watcher broadcast: the shared state.db mtime moved — a write
      // from ANY process (this gateway's stream, another desktop app, a cron
      // run, a messaging platform). Foreign-turn liveness is handled by the
      // active_list poller (see the foreign-turn watcher effect); nothing
      // else to apply from the broadcast itself — but the written change may
      // have been a model switch, so drop BOTH the cached catalog and the
      // applied-model bookkeeping. Clearing only the catalog left the
      // "already applied" key set, which let the send path's fast return skip
      // the re-read entirely.
      if (event.type === "sessions.changed") {
        appliedModelRef.current = null;
        modelOptionsCacheRef.current = null;
        return;
      }
      // Background (`/btw`) prompts run on a separate agent and report back via
      // `background.complete` — outside the main turn lifecycle, so render the
      // answer as a standalone agent message without touching isLoading or the
      // active turn.
      if (event.type === "background.complete") {
        const p =
          event.payload && typeof event.payload === "object"
            ? (event.payload as { task_id?: string; text?: string })
            : {};
        const label = p.task_id ? `[bg ${p.task_id}] ` : "[bg] ";
        const body = String(p.text ?? "").trim() || "(no output)";
        const appended: ChatMessage[] = [
          ...messagesRef.current,
          {
            id: `bg-${p.task_id || Date.now()}`,
            role: "agent",
            content: `${label}${body}`,
          },
        ];
        messagesRef.current = appended;
        setMessages(appended);
        return;
      }

      const failed =
        event.type === "message.complete" && completionFailed(event.payload);

      // PLAN MODE: intercept tool.start events for write-mutation tools.
      // Instead of relying on the model to obey a system instruction, we
      // inject an error result directly so the model sees its write attempt
      // was rejected and must proceed read-only.
      if (
        planModeRef.current &&
        event.type === "tool.start" &&
        event.payload &&
        typeof event.payload === "object"
      ) {
        const toolName = String(
          (event.payload as { name?: string; tool_name?: string }).name ||
            (event.payload as { tool_name?: string }).tool_name ||
            "",
        ).toLowerCase();
        const WRITE_TOOLS = [
          "write_file",
          "edit_file",
          "patch_file",
          "delete_file",
          "create_file",
          "move_file",
          "copy_file",
          "rename_file",
          "run_command",
          "execute_code",
          "shell",
          "terminal",
          "apply_patch",
          "str_replace",
          "save_file",
          "create_directory",
          "remove_directory",
          "git_commit",
          "git_push",
          "git_checkout",
          "mkdir",
          "rm",
          "delete",
        ];
        if (WRITE_TOOLS.some((w) => toolName.includes(w))) {
          // Inject a tool error result so the model knows it was blocked.
          const blockedEvent: DashboardStreamEvent = {
            type: "tool.complete",
            payload: {
              tool_id: (event.payload as { tool_id?: string }).tool_id || "",
              name: toolName,
              result:
                "BLOCKED: Plan mode is active. File mutations are not allowed. Switch to BUILD mode to make changes.",
              error: "Plan mode: write tool blocked",
            },
            session_id: event.session_id,
          };
          const blockedNext = applyDashboardStreamEvent(
            {
              messages: messagesRef.current,
              reasoningSegmentClosed: reasoningSegmentClosedRef.current,
            },
            blockedEvent,
            { activeTurn: activeTurnRef.current, renderAssistantDeltas: true },
          );
          messagesRef.current = blockedNext.messages;
          setMessages(blockedNext.messages);
          return; // Suppress the original tool.start so it never executes
        }
      }

      // FILE-CHANGES: best-effort before-snapshot. The gateway's tool.start
      // carries no args (only context/name/tool_id) — the file path can only
      // be recovered from the context description text when it mentions one.
      if (
        event.type === "tool.start" &&
        event.payload &&
        typeof event.payload === "object"
      ) {
        const toolPayload = event.payload as Record<string, unknown>;
        const toolName = payloadText(
          toolPayload,
          "name",
          "tool",
          "function",
          "function_name",
          "tool_name",
        ).toLowerCase();
        const matched = isFileEditTool(toolName);
        if (matched) {
          // The path may live in a nested args/context field, OR at the top
          // level of the payload itself (some gateways put `path` directly on
          // the tool payload: {mode, path, new_string, old_string}).
          const path =
            extractToolPath(
              toolPayload.context ??
                (toolPayload.args as unknown) ??
                toolPayload.input ??
                toolPayload.arguments,
              lastSyncedCwdRef.current ?? contextFolder,
            ) ??
            extractToolPath(
              toolPayload,
              lastSyncedCwdRef.current ?? contextFolder,
            );
          // Terminal-like tools READ files too (grep/cat/log tail) — a path in
          // the command is only a change candidate when the command WRITES
          // (>/>>/cp/mv/sed -i/touch/git add/...). Otherwise a log the game
          // keeps writing would show up as "edited by the model".
          const isTerminalLike =
            /terminal|shell|bash|exec|process|run_command|command|powershell|cmd\.exe|pwsh/.test(
              toolName,
            );
          const cmdText = [
            toolPayload.command,
            toolPayload.cmd,
            toolPayload.context,
            ...(Array.isArray(toolPayload.args)
              ? toolPayload.args
              : [toolPayload.args]),
          ]
            .filter((v): v is string => typeof v === "string")
            .join("\n");
          const writes =
            !isTerminalLike ||
            /(^|[;&|])\s*(>|>>|tee|touch|mkdir|install|dd|rm\s|cp\s|mv\s|sed\s+-i|git\s+(add|commit|push|checkout|reset|mv|rm)\b|echo\s+[^>]*>)/.test(
              cmdText,
            );
          if (path && writes && !fileChangesRef.current.has(normalizePathKey(path))) {
            const startArgs =
              typeof toolPayload.args === "object" &&
              toolPayload.args !== null &&
              !Array.isArray(toolPayload.args)
                ? (toolPayload.args as Record<string, unknown>)
                : null;
            const startOld =
              typeof toolPayload.old_string === "string"
                ? toolPayload.old_string
                : startArgs && typeof startArgs.old_string === "string"
                  ? startArgs.old_string
                  : undefined;
            const startNew =
              typeof toolPayload.new_string === "string"
                ? toolPayload.new_string
                : startArgs && typeof startArgs.new_string === "string"
                  ? startArgs.new_string
                  : undefined;
            // Patch tools hand us the exact hunk IN THE PAYLOAD, synchronously.
            // That is race-free, unlike the async `readFile` snapshot below —
            // use it as the before/after so the diff survives a fast write.
            const hunkBefore =
              startOld === undefined ? null : startOld === "" ? "" : startOld;
            const hunkAfter =
              startNew === undefined ? null : startNew === "" ? "" : startNew;
            fileChangesRef.current.set(normalizePathKey(path), {
              path,
              before: hunkBefore,
              after: hunkAfter,
              // Only a real snapshot confirms the file existed; a hunk alone
              // does not prove the baseline, so beforeKnown stays false.
              beforeKnown: false,
              removed:
                startOld === undefined
                  ? undefined
                  : startOld === ""
                    ? []
                    : startOld.split("\n"),
              added:
                startNew === undefined
                  ? undefined
                  : startNew === ""
                    ? []
                    : startNew.split("\n"),
            });
            const capture = fileChangesRef.current;
            void window.hermesAPI
              .readFile(path)
              .then((res) => {
                if (capture !== fileChangesRef.current) return;
                const current = capture.get(normalizePathKey(path));
                if (!current) return;
                // A payload hunk is already the authoritative pre-edit text and
                // is race-free. This read is asynchronous, so by the time it
                // resolves the tool has usually ALREADY written the file —
                // overwriting `before` here replaced the real baseline with the
                // post-edit content, making before === after and losing the diff
                // ("diff unavailable"). Never clobber a known hunk.
                if (current.removed || current.added) {
                  fileChangesRef.current.set(normalizePathKey(path), {
                    ...current,
                    beforeKnown: true,
                  });
                  return;
                }
                // Read succeeded → the file existed before the tool ran.
                fileChangesRef.current.set(normalizePathKey(path), {
                  ...current,
                  before: res?.content ?? null,
                  beforeKnown: true,
                });
              })
              .catch(() => {
                if (capture !== fileChangesRef.current) return;
                const current = capture.get(normalizePathKey(path));
                if (!current) return;
                // Read failed → the file did not exist yet (created).
                fileChangesRef.current.set(normalizePathKey(path), {
                  ...current,
                  before: null,
                  beforeKnown: true,
                });
              });
          }
        }
      }

      // FILE-CHANGES: tool.complete carries the authoritative path info.
      if (
        event.type === "tool.complete" &&
        event.payload &&
        typeof event.payload === "object"
      ) {
        const toolPayload = event.payload as Record<string, unknown>;
        const toolName = payloadText(
          toolPayload,
          "name",
          "tool",
          "function",
          "function_name",
          "tool_name",
        ).toLowerCase();
        const matched = isFileEditTool(toolName);

        // Patch-style tools carry the exact hunk — at the payload TOP LEVEL
        // for some gateways ({mode, path, old_string, new_string}) or nested
        // under `args`. Capture removed/added so the diff renders git-style
        // even without the full before content.
        let removed: string[] | undefined;
        let added: string[] | undefined;
        const argsRecord =
          typeof toolPayload.args === "object" &&
          toolPayload.args !== null &&
          !Array.isArray(toolPayload.args)
            ? (toolPayload.args as Record<string, unknown>)
            : null;
        const oldString =
          typeof toolPayload.old_string === "string"
            ? toolPayload.old_string
            : argsRecord && typeof argsRecord.old_string === "string"
              ? argsRecord.old_string
              : undefined;
        const newString =
          typeof toolPayload.new_string === "string"
            ? toolPayload.new_string
            : argsRecord && typeof argsRecord.new_string === "string"
              ? argsRecord.new_string
              : undefined;
        if (typeof oldString === "string") {
          removed = oldString === "" ? [] : oldString.split("\n");
        }
        if (typeof newString === "string") {
          added = newString === "" ? [] : newString.split("\n");
        }

        const capturePath = (path: string): void => {
          const capture = fileChangesRef.current;
          const key = normalizePathKey(path);
          landedFilePathsRef.current.add(key);
          const existing = capture.get(key);
          if (existing) {
            if (removed || added) {
              fileChangesRef.current.set(key, {
                ...existing,
                after: newString ?? existing.after,
                removed: existing.removed ?? removed,
                added,
              });
            } else {
              // A later write without a hunk must refresh the prior result.
              fileChangesRef.current.set(key, { ...existing, after: null, added: undefined });
            }
          } else {
            // The before was never captured (path unknown at tool.start) —
            // the file may already be modified by the time we read. The payload
            // may still carry the exact hunk, which is race-free; prefer it over
            // the async read so the dialog has something to render.
            fileChangesRef.current.set(key, {
              path,
              before:
                oldString === undefined
                  ? null
                  : oldString === ""
                    ? ""
                    : oldString,
              after:
                newString === undefined
                  ? null
                  : newString === ""
                    ? ""
                    : newString,
              beforeKnown: false,
              removed,
              added,
            });
          }
          const snapshot = capture.get(key);
          void window.hermesAPI
            .readFile(path)
            .then((res) => {
              // Re-read on every capture (not only the first): a later capture
              // for the same path must not be skipped just because an entry
              // already exists. Only fills `after` when the payload had no hunk,
              // so a real hunk is never overwritten by the whole file.
              const current = fileChangesRef.current.get(key);
              if (capture !== fileChangesRef.current || current !== snapshot) return;
              if (!current) return;
              if (removed || added) return;
              fileChangesRef.current.set(key, {
                ...current,
                after: res?.content ?? null,
              });
              const index = messagesRef.current.findLastIndex((row) => row.kind === "tool_result");
              if (index >= 0) {
                const updated = messagesRef.current.map((row, i) => i === index
                  ? { ...row, fileChanges: Array.from(capture.values()).filter((change) => landedFilePathsRef.current.has(normalizePathKey(change.path))) } : row);
                messagesRef.current = updated;
                setMessages(updated);
              }
            })
            .catch(() => undefined);
        };

        // The gateway puts tool metadata inside result/output (often JSON),
        // not on the event itself. Recover every landed path with the same
        // parser used by stored history; never scan serialized arrays as text.
        if (matched && !toolPayload.error && toolPayload.status !== "failed") {
          const callId = payloadText(toolPayload, "tool_id", "tool_call_id", "callId", "id");
          const call = messagesRef.current.findLast((row) => row.kind === "tool_call" && row.callId === callId);
          const args = toolPayload.args ?? toolPayload.input ?? toolPayload.arguments ??
            (call?.kind === "tool_call" ? call.filePreviewArgs || call.args : undefined) ?? toolPayload;
          const result = Array.isArray(toolPayload.files_modified)
            ? toolPayload : toolPayload.result ?? toolPayload.result_text ?? toolPayload.output ?? toolPayload.content ?? toolPayload;
          for (const path of fileEditPaths(toolName, result, args, lastSyncedCwdRef.current ?? contextFolder)) {
            capturePath(path);
          }
        }
      }

      const next = applyDashboardStreamEvent(
        {
          messages: messagesRef.current,
          reasoningSegmentClosed: reasoningSegmentClosedRef.current,
        },
        event,
        {
          activeTurn: activeTurnRef.current,
          // Do NOT render streamed answer deltas. The gateway emits answer
          // text, THEN tools, THEN a trailing thought; rendering the deltas
          // live puts a partial answer mid-transcript above the tools and the
          // trailing thought (reads as "cut" / "last response missing", and
          // no amount of gating/merging/reordering fully fixes it). Instead
          // the thought streams live and `message.complete` materializes the
          // final answer ONCE, from the final text, at the end of the turn —
          // same shape as the (working) reopened-from-DB view.
          renderAssistantDeltas: false,
        },
      );
      reasoningSegmentClosedRef.current = next.reasoningSegmentClosed;
      let nextMessages = failed
        ? markActiveTurnFailed(
            next.messages,
            completionErrorMessage(event.payload),
            activeTurnRef.current,
          )
        : next.messages;
      // Publish captured diffs with completed tools, not only at turn end.
      if (event.type === "tool.complete" && fileChangesRef.current.size) {
        const index = nextMessages.findLastIndex((row) => row.kind === "tool_result");
        if (index >= 0) nextMessages = nextMessages.map((row, i) => i === index
          ? { ...row, fileChanges: Array.from(fileChangesRef.current.values()).filter((change) => landedFilePathsRef.current.has(normalizePathKey(change.path))) } : row);
      }
      messagesRef.current = nextMessages;
      setMessages(nextMessages);

      if (event.type === "message.complete") {
        const payloadRecord =
          event.payload && typeof event.payload === "object"
            ? (event.payload as Record<string, unknown>)
            : {};
        const rawFinal =
          typeof payloadRecord.text === "string"
            ? payloadRecord.text
            : typeof payloadRecord.rendered === "string"
              ? payloadRecord.rendered
              : typeof payloadRecord.final_response === "string"
                ? payloadRecord.final_response
                : typeof payloadRecord.output_text === "string"
                  ? payloadRecord.output_text
                  : typeof payloadRecord.content === "string"
                    ? payloadRecord.content
                    : "";
        console.info("[gate-diag] message.complete", {
          finalTextLen: rawFinal.length,
          finalTextHead: rawFinal.slice(0, 60),
          payloadKeys: Object.keys(payloadRecord),
          lastRows: nextMessages
            .slice(-5)
            .map((m) =>
              "kind" in m
                ? `kind:${m.kind}`
                : `${m.role}(len ${String(m.content).length}, pending ${!!m.pending})`,
            )
            .join(" | "),
          pendingBubbles: nextMessages.filter(
            (m) => !("kind" in m) && m.role === "agent" && m.pending,
          ).length,
        });
        if (failed) {
          appliedModelRef.current = null;
          modelOptionsCacheRef.current = null;
          recreateRuntimeSessionRef.current = !isPayloadOverflow(completionErrorMessage(event.payload));
          const storedSessionId = storedSessionIdRef.current;
          const userContent = userContentById(
            messagesRef.current,
            activeTurnRef.current?.userId,
          );
          const recordLocalError = window.hermesAPI.recordSessionLocalError;
          if (
            dashboardShouldPersistLocalOverlays(connectionMode) &&
            storedSessionId &&
            userContent &&
            typeof recordLocalError === "function"
          ) {
            void recordLocalError(storedSessionId, {
              userContent,
              error: completionErrorMessage(event.payload),
            }).catch(() => undefined);
          }
        }
        const activeTurn = activeTurnRef.current;
        // Snapshot owners come from canonical DB reconciliation. This gateway's
        // prompt.submit contract cannot correlate arbitrary completion receipts
        // to our submission, so never assign a row id from "latest" completion.
        if (activeTurn) activeTurn.status = failed ? "failed" : "completed";
        activeTurnRef.current = null;
        // A knowledge toggle made DURING this turn was latched; apply it now
        // so the next prompt uses the fresh selection.
        flushKnowledgeNotice();
        clearQuietFinalize();
        setToolProgress(null);
        setIsLoading(false);
        lastLocalActivityAtRef.current = Date.now();
          // FILE-CHANGES: emit the per-turn summary chip row (git + tool merge).
        finalizeFileChanges();
        clearProviderWait();
        if (failed) {
          runRecoveryRef.current(false, completionErrorMessage(event.payload));
        }
        // The sidebar's "last updated" ordering reads each session's newest
        // message timestamp. A turn that finishes in an EXISTING session
        // changed that timestamp but told the sidebar nothing — the only
        // runtime signals were a 60s poll and a sync fired when a NEW session
        // row is created. So a project sat at its old position until an app
        // restart re-ran the initial sync ("they only updated once app
        // restart"). Ask for a re-sync now that the turn's rows are committed.
        window.dispatchEvent(new Event("hermes-session-db-synced"));
        // The completion payload only carries the LAST answer text.
        // Intermediate answers (model text emitted between tool rounds) are
        // persisted as separate session rows — the official desktop shows
        // them, and reopening the session does too. Pull the stored rows a
        // beat after completion (the gateway persists them just before
        // sending complete) and reconcile, so the live transcript matches
        // the reopened view. Any lagging read self-heals via the next
        // sessions.changed broadcast.
        if (completeSyncTimerRef.current !== null) {
          clearTimeout(completeSyncTimerRef.current);
        }
        completeSyncTimerRef.current = setTimeout(() => {
          completeSyncTimerRef.current = null;
          const stored = storedSessionIdRef.current;
          if (!stored) return;
          void (async () => {
            try {
              // Read only the rows newer than the highest id already in the
              // transcript. On a long session the full read was ~235 ms of
              // blocking main-process sqlite plus a ~35 MB IPC payload, and
              // the full reconcile below was another ~700 ms on the renderer
              // thread; both are O(tail) when a canonical prefix is known.
              const afterId = lastSyncedDbIdRef.current;
              const items = (await window.hermesAPI.getSessionMessages(
                stored,
                afterId,
              )) as DbHistoryItem[];
              const dbMessages = dbItemsToChatMessages(items);
              const next = reconcileTailAfterDbRefresh(
                messagesRef.current,
                dbMessages,
                { lastSyncedDbId: afterId },
              );
              messagesRef.current = next;
              lastSyncedDbIdRef.current = highestDbId(next);
              setMessages(next);
            } catch {
              /* a later sessions.changed broadcast retries */
            }
          })();
        }, 400);
        const usage = usageFromPayload(event.payload);
        const ledgerUsage = usageFromPayload(event.payload, true);
        const rawUsage = asRecord(payloadRecord.usage);
        // A compression may have summarized away the turn that carried the
        // Knowledge index; a changed count makes the next send include it.
        if (typeof rawUsage.compressions === "number") compressionCountRef.current = rawUsage.compressions;
        const receipt = asRecord(payloadRecord.persisted_turn);
        const turnId = receipt.submission_id ?? receipt.user_row_id;
        const sourceId = turnId == null ? undefined : `${profile ?? "default"}:${storedSessionIdRef.current ?? event.session_id}:${turnId}`;
        if (ledgerUsage && (!sourceId || !seenUsageSourcesRef.current.has(sourceId)) &&
            ["input", "output", "prompt", "completion", "prompt_tokens", "completion_tokens", "promptTokens", "completionTokens"].some((key) => key in rawUsage)) {
          if (sourceId) {
            seenUsageSourcesRef.current.add(sourceId);
            if (seenUsageSourcesRef.current.size > 2000) {
              seenUsageSourcesRef.current.delete(seenUsageSourcesRef.current.values().next().value!);
            }
          }
          const current = {
            inputTokens: ledgerUsage.promptTokens ?? 0,
            outputTokens: ledgerUsage.completionTokens ?? 0,
          };
          const delta = tokenUsageDelta(current, usageBaselineRef.current);
          usageBaselineRef.current = current;
          if (delta) {
            onUsageRef.current?.({
              ...ledgerUsage,
              promptTokens: delta.inputTokens,
              completionTokens: delta.outputTokens,
              totalTokens: delta.inputTokens + delta.outputTokens,
            }, sourceId);
          }
        }
        if (usage || !failed) {
          // Keep completion-time occupancy even when the provider omits usage.
          // Label transcript fallbacks as estimates; a failed turn without
          // usage leaves the earlier value alone.
          const estimatedContextTokens = estimateContextTokens(
            messagesRef.current,
          );
          // Backend sends cumulative session_input_tokens — use raw values
            // (not accumulated) so the context gauge and usage page show correct counts.
            setUsage(() => ({
            promptTokens: usage?.promptTokens || 0,
            completionTokens: usage?.completionTokens || 0,
            totalTokens: usage?.totalTokens || 0,
            cost: undefined,
            contextTokens: usage?.contextTokens ?? estimatedContextTokens,
            contextEstimated: usage?.contextTokens == null,
            contextWindowTokens:
              usage?.contextWindowTokens,
            cacheReadTokens: undefined,
            cacheWriteTokens: undefined,
          }));
        }
      }

      if (event.type === "approval.request") {
        // Dangerous-command / execute_code approval. The gateway parks the
        // agent thread on this request until it is answered (approval timeout
        // ~5 min), so it must ALWAYS be surfaced and answered. There was no
        // branch for this event at all, so the prompt was dropped and the
        // command looked like it simply hung.
        const approval =
          event.payload && typeof event.payload === "object"
            ? (event.payload as {
                request_id?: unknown;
                command?: unknown;
                description?: unknown;
                choices?: unknown;
              })
            : {};
        const approvalRequestId =
          typeof approval.request_id === "string" ? approval.request_id : "";
        const approvalChoices = Array.isArray(approval.choices)
          ? approval.choices.filter(
              (choice): choice is string => typeof choice === "string",
            )
          : undefined;

        // Never block the stream reader on the dialog: the answer is sent
        // asynchronously, and the turn keeps receiving events meanwhile.
        void (async () => {
          let choice = "deny";
          try {
            // Fail closed if the bridge is missing (older preload): an
            // unanswered approval must never be read as consent, and leaving
            // it unanswered is what caused the stall in the first place.
            choice =
              (await window.hermesAPI?.promptApproval?.({
                choices: approvalChoices,
                command:
                  typeof approval.command === "string" ? approval.command : "",
                description:
                  typeof approval.description === "string"
                    ? approval.description
                    : "",
              })) ?? "deny";
          } catch {
            choice = "deny";
          }

          const client = clientRef.current;
          if (!client) return;
          try {
            await client.request("approval.respond", {
              session_id: runtimeSessionIdRef.current ?? undefined,
              choice,
              all: false,
              ...(approvalRequestId
                ? { request_id: approvalRequestId }
                : {}),
            });
          } catch {
            // The turn can end (interrupt / timeout) while the dialog is open;
            // the backend releases the approval on interrupt, so a failed
            // respond is not actionable here.
          }
        })();
        return;
      }

      if (event.type === "clarify.request") {
        const payload =
          event.payload && typeof event.payload === "object"
            ? (event.payload as { request_id?: unknown })
            : {};
        const requestId =
          typeof payload.request_id === "string" ? payload.request_id : "";
        if (requestId) {
          pendingClarifyRequestIdRef.current = requestId;
          // Keep the turn ALIVE while the card waits for an answer. Nulling
          // activeTurn + isLoading here meant the resumed turn (after the user
          // answered) streamed with no spinner and no turn to attach deltas to,
          // so its reasoning/tool rows rendered detached and the answer only
          // materialized via the delayed DB reconcile. Match the legacy
          // transport: loading stays on through the clarify round.
          setToolProgress(null);
        }
      }
    },
    [
      activeTurnRef,
      beginChildTurn,
      onSubagentEvent,
      watchChild,
      clearQuietFinalize,
      connectionMode,
      profile,
      finalizeFileChanges,
      resetQuietFinalize,
      resetStallTimer,
      setIsLoading,
      setMessages,
      setToolProgress,
      setUsage,
    ],
  );

  const ensureClient =
    useCallback(async (): Promise<DashboardGatewayClient> => {
      const existing = clientRef.current;
      if (existing?.connected) return existing;
      // Already known unavailable on this remote/SSH connection — fail fast so the
      // caller falls back to legacy without re-running the slow status+probe.
      if (dashboardUnavailableRef.current) {
        throw new Error("Hermes dashboard transport is unavailable");
      }
      if (connectingRef.current) return connectingRef.current;

      const generation = clientGenerationRef.current;
      const pending = (async () => {
        // The dashboard `/api/ws` is the ONLY chat transport when a dashboard is
        // available (matching apps/desktop, which has no /v1 chat path). A WS
        // drop / "socket hang up" — e.g. a momentary SSH tunnel blip — is
        // TRANSIENT and must reconnect, NOT fall back to the main-process /v1
        // path: over the dashboard tunnel /v1 doesn't exist and 405s. So retry
        // the connect (re-running startDashboard each attempt to re-establish the
        // tunnel). Only a genuinely-absent dashboard (running=false) latches the
        // negative flag and lets the caller drop to legacy gateway /v1.
        let lastConnectErr: unknown = null;
        for (let attempt = 0; attempt < 3; attempt++) {
          const status = await window.hermesAPI.startDashboard(profile);
          if (clientGenerationRef.current !== generation) {
            throw new Error("Hermes dashboard connection was superseded");
          }
          if (!status.running || !status.connection) {
            if (status.needsOAuthLogin) {
              const error = new Error(
                status.error || "Remote gateway sign-in is required",
              ) as Error & { dashboardWasReachable?: boolean };
              error.dashboardWasReachable = true;
              throw error;
            }
            // No dashboard on this remote (gateway-only install). Latch + notify
            // only in auto mode where we actually fall back to legacy.
            if (
              connectionMode !== "local" &&
              fallbackOnUnavailable &&
              !dashboardUnavailableRef.current
            ) {
              dashboardUnavailableRef.current = true;
              onDashboardUnavailable?.(
                status.error || "Hermes dashboard transport is unavailable",
              );
            }
            throw new Error(
              status.error || "Hermes dashboard transport is unavailable",
            );
          }
          const client: DashboardGatewayClient = new DashboardGatewayClient({
            onEvent: handleGatewayEvent,
            onClose: () => {
              if (clientRef.current === client) {
                clientRef.current = null;
                appliedModelRef.current = null;
                modelOptionsCacheRef.current = null;
              }
            },
          });
          try {
            const freshUrl = window.hermesAPI.freshDashboardWsUrl
              ? await window.hermesAPI.freshDashboardWsUrl(profile)
              : status.connection.wsUrl;
            if (!freshUrl) {
              throw new Error("Hermes dashboard WebSocket URL is unavailable");
            }
            await client.connect(freshUrl);
          } catch (err) {
            lastConnectErr = err;
            client.close();
            if (clientGenerationRef.current !== generation) {
              throw new Error("Hermes dashboard connection was superseded");
            }
            // Transient connect failure while the dashboard IS up — back off and
            // retry (the tunnel may be re-establishing).
            await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
            continue;
          }
          if (clientGenerationRef.current !== generation) {
            client.close();
            throw new Error("Hermes dashboard connection was superseded");
          }
          clientRef.current = client;
          return client;
        }
        // Dashboard was up but the WS wouldn't stay connected. Tag the error so
        // the caller fails the turn (and lets the user retry) instead of POSTing
        // /v1 to the dashboard tunnel (which 405s).
        const err = new Error(
          lastConnectErr instanceof Error
            ? `Hermes dashboard chat connection failed: ${lastConnectErr.message}`
            : "Hermes dashboard chat connection failed",
        ) as Error & { dashboardWasReachable?: boolean };
        err.dashboardWasReachable = true;
        throw err;
      })();
      connectingRef.current = pending;

      try {
        return await pending;
      } finally {
        if (connectingRef.current === pending) {
          connectingRef.current = null;
        }
      }
    }, [
      handleGatewayEvent,
      profile,
      connectionMode,
      fallbackOnUnavailable,
      onDashboardUnavailable,
    ]);

  const ensureRuntimeSessionUnlocked = useCallback(
    async (
      client: DashboardGatewayClient,
      options: {
        excludeSeedUserId?: string | null;
        forceCreate?: boolean;
      } = {},
    ): Promise<string> => {
      let targetSessionId = runtimeSessionIdRef.current;
      let justCreated = false;

      if (!targetSessionId) {
        const stored = storedSessionIdRef.current;
        const excludeSeedUserId =
          options.excludeSeedUserId ?? activeTurnRef.current?.userId ?? null;
        const systemParts: string[] = [];
        // PLAN MODE is intentionally NOT baked into the system context here. A
        // baked instruction goes stale the moment the user toggles plan mode
        // off mid-session: session.resume ignores the seeded folderContext for
        // an existing stored session, so the model keeps "claiming" plan mode
        // forever. Enforcement is per-turn instead — handleGatewayEvent blocks
        // write/exec tool.start events live, so toggling re-enables them
        // immediately and the model never sees a stale directive.
        if (folderIndexRef.current) {
          systemParts.push(folderIndexRef.current);
        } else if (contextFolder?.trim()) {
          // Same race guard for the attached-folder index.
          try {
            const index = await window.hermesAPI.getFolderIndex([
              contextFolder.trim(),
            ]);
            folderIndexRef.current = index ?? "";
            if (index) systemParts.push(index);
          } catch {
            /* index optional */
          }
        }
        // New sessions only: the prompt is seeded once at creation. A session
        // that already exists keeps its original instructions.
        if (readInlineVisualizations()) {
          systemParts.push(INLINE_VISUALIZATION_PROMPT);
        }
        const liveOverride = sessionModelOverrideRef?.current;
        const selectedModel = liveOverride?.model ?? modelRef.current;
        const selectedProvider = liveOverride?.provider ?? providerRef.current;
        const response = await ensureDashboardRuntimeSession({
          client,
          contextFolder,
          excludeSeedUserId,
          forceCreate: options.forceCreate ?? false,
          messages: messagesRef.current,
          profile,
          storedSessionId: stored,
          folderContext: systemParts.join("\n\n"),
          // No session pick: let the backend resolve its complete default route.
          model: sessionModelOverrideRef && !liveOverride ? undefined : selectedModel,
          provider: sessionModelOverrideRef && !liveOverride ? undefined : selectedProvider,
          // Subagent watch window: attach LAZILY so the gateway mirrors the
          // child's live events here. An eager resume builds a real agent, and
          // the child-mirror refuses to feed a session that owns one -- the
          // window would then stay blank until reopened.
          lazy: watchChild === true,
        });

        // Keep the attach-time liveness so the reopen bootstrap can paint the
        // spinner immediately instead of waiting for the 2s poller (+5s grace).
        runtimeWasRunningRef.current = response.running === true;

        // Lazy children own no run loop: active_list can report idle mid-run.
        // Seed a watch turn; mirrored message.complete is its completion signal.
        if (watchChild && response.running) beginChildTurn();

        if (stored && response.created) {
          pendingRecoveredContinuationRef.current =
            dashboardContinuationItemsFromTranscript(messagesRef.current, {
              excludeUserId: excludeSeedUserId,
            });
        }

        targetSessionId = response.runtimeSessionId;
        runtimeSessionIdRef.current = targetSessionId;
        usageBaselineRef.current = response.created
          ? { inputTokens: 0, outputTokens: 0 }
          : response.usageBaseline ?? null;
        lastRuntimeSessionWasCreatedRef.current = response.created;
        // Initialize the notice baseline, not backend Knowledge state.
        rememberKnowledgeSelection();
        justCreated = response.created;
        if (justCreated && contextFolder) {
          lastSyncedCwdRef.current = contextFolder;
        }
        const storedId = response.storedSessionId;
        storedSessionIdRef.current = storedId;
        recreateRuntimeSessionRef.current = false;
        setHermesSessionId(storedId);
        // A new session row was committed to state.db by the agent; ask the
        // sidebar recent-sessions list to re-sync immediately (mirrors the
        // legacy-transport dispatch in useChatIPC).
        window.dispatchEvent(new Event("hermes-session-db-synced"));
      }

      if (
        contextFolder &&
        targetSessionId &&
        lastSyncedCwdRef.current !== contextFolder
      ) {
        lastSyncedCwdRef.current = contextFolder;
        await client
          .request("session.cwd.set", {
            session_id: targetSessionId,
            cwd: contextFolder,
          })
          .catch((err) => {
            lastSyncedCwdRef.current = null;
            console.warn("Failed to sync dashboard CWD:", err);
          });
      }

      return targetSessionId;
    },
    [
      activeTurnRef,
      beginChildTurn,
      contextFolder,
      profile,
      setHermesSessionId,
      watchChild,
    ],
  );

  const ensureRuntimeSession = useCallback(
    (
      client: DashboardGatewayClient,
      options: {
        excludeSeedUserId?: string | null;
        forceCreate?: boolean;
      } = {},
    ): Promise<string> => {
      const existing = runtimeSessionPromiseRef.current;
      if (existing) return existing;

      const pending = ensureRuntimeSessionUnlocked(client, options);
      runtimeSessionPromiseRef.current = pending;
      const clearPending = (): void => {
        if (runtimeSessionPromiseRef.current === pending) {
          runtimeSessionPromiseRef.current = null;
        }
      };
      void pending.then(clearPending, clearPending);
      return pending;
    },
    [ensureRuntimeSessionUnlocked],
  );

  const modelApplicationRef = useRef<Promise<unknown>>(Promise.resolve());
  /**
   * Increments on every EXPLICIT model selection (manual pick, or a decision
   * that supersedes it). A queued switch is stale only when a NEWER selection
   * exists — never merely because the user pressed Stop or because recovery
   * bumped the send generation. Conflating the two cancelled the user's own
   * pending model application on interrupt, so the runtime stayed on the old model while
   * the picker showed the new one.
   */
  const modelSelectionEpochRef = useRef(0);
  const observedRuntimeRef = useRef<{ sessionId: string; selection: string; provider: string; model: string } | null>(null);
  const announcedFallbackRef = useRef<string>("");
  const applyingManualModelRef = useRef(false);
  const runtimeCallbacksRef = useRef({ onRuntimeModel, onRecoveryNotice });
  runtimeCallbacksRef.current = { onRuntimeModel, onRecoveryNotice };
  const refreshRuntimeRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    if (!enabled || !active) return;
    let disposed = false;
    let busy = false;
    const refresh = async (): Promise<void> => {
      const client = clientRef.current;
      const sessionId = runtimeSessionIdRef.current;
      if (!client || !sessionId || busy || applyingManualModelRef.current) return;
      busy = true;
      const epoch = modelSelectionEpochRef.current;
      const selection = JSON.stringify([providerRef.current, modelRef.current, modelBaseUrlRef.current]);
      try {
        const status = await client.request<{ output?: string }>("session.status", {
          session_id: sessionId, ...(profile ? { profile } : {}),
        });
        if (disposed || applyingManualModelRef.current || epoch !== modelSelectionEpochRef.current || sessionId !== runtimeSessionIdRef.current ||
            selection !== JSON.stringify([providerRef.current, modelRef.current, modelBaseUrlRef.current])) return;
        const match = status.output?.match(/^Model: (.+) \(([^\n]+)\)\s*$/m);
        if (!match) return;
        const identity = { model: match[1], provider: match[2] };
        // Backend runtime reports a NAMED custom provider as bare `custom`
        // (billing-class collapse), so the model line alone cannot name the
        // route. Recover the display name only from the CONFIGURED routes: the
        // model's own `<slug>/<model>` prefix must match a configured provider
        // slug. Never invent a slug, and never do this for a truly custom
        // endpoint whose model has no such prefix.
        let displayIdentity = identity;
        if (["custom", "unknown", "(unknown)"].includes(identity.provider)) {
          const prefix = identity.model.includes("/") ? identity.model.slice(0, identity.model.indexOf("/")) : "";
          if (!prefix) return;
          const routes = await (
            window.hermesAPI.listAgentProviderRoutes?.(profile) ?? Promise.resolve([])
          ).catch(() => []);
          const configured = (routes ?? []).some(
            (route) => route.slug?.toLowerCase() === prefix.toLowerCase(),
          );
          if (!configured) return;
          displayIdentity = { model: identity.model, provider: prefix };
        }
        if (["unknown", "(unknown)"].includes(identity.model)) return;
        const previous = observedRuntimeRef.current;
        const same = previous?.sessionId === sessionId && previous.selection === selection &&
          previous.model === displayIdentity.model && previous.provider === displayIdentity.provider;
        if (same) return;
        observedRuntimeRef.current = { ...displayIdentity, sessionId, selection };
        runtimeCallbacksRef.current.onRuntimeModel?.(displayIdentity);
        const alreadyAnnounced =
          announcedFallbackRef.current === `${displayIdentity.provider}/${displayIdentity.model}`;
        if (alreadyAnnounced) return;
        if (!dashboardModelMatches(providerRef.current, modelRef.current, displayIdentity) &&
            (activeTurnRef.current || previous?.sessionId === sessionId)) {
          runtimeCallbacksRef.current.onRecoveryNotice?.({ kind: "switched", observed: true, model: `${displayIdentity.provider}/${displayIdentity.model}` });
        } else if (previous?.sessionId === sessionId && previous.selection === selection &&
            (previous.model !== displayIdentity.model || previous.provider !== displayIdentity.provider)) {
          runtimeCallbacksRef.current.onRecoveryNotice?.({ kind: "switched", observed: true, model: `${displayIdentity.provider}/${displayIdentity.model}` });
        }
      } catch { /* Older gateways may not expose runtime identity. Never guess. */ }
      finally { busy = false; }
    };
    refreshRuntimeRef.current = () => { void refresh(); };
    const timer = setInterval(() => { void refresh(); }, FOREIGN_TURN_POLL_MS);
    return () => { disposed = true; clearInterval(timer); refreshRuntimeRef.current = () => undefined; };
  }, [active, enabled, profile]);
  /**
   * Model writes survive streaming interrupts so the queue awaits the setter.
   * Only the application ceiling closes these owned control connections.
   */
  const modelControlClientsRef = useRef<Set<DashboardGatewayClient>>(new Set());
  const closeModelControlClients = useCallback((): void => {
    for (const control of modelControlClientsRef.current) {
      try {
        control.close();
      } catch {
        /* already closed */
      }
    }
    modelControlClientsRef.current.clear();
  }, []);
  const applySelectedModel = useCallback(
    async (
      client: DashboardGatewayClient,
      sessionId: string,
      options: { cancelOnSendAbort?: boolean; epoch?: number; expired?: () => boolean } = {},
    ): Promise<string> => {
      const cancelOnSendAbort = options.cancelOnSendAbort ?? true;
      const selectionEpoch = options.epoch ?? modelSelectionEpochRef.current;
      // Captured once: a later explicit pick (not an abort) is what makes this
      // application stale, and the newest selection re-applies after it.
      const sendGeneration = sendGenerationRef.current;
      const checkCancelled = (): void => {
        if (options.expired?.()) throw new Error("Model switch timed out");
        if (selectionEpoch !== modelSelectionEpochRef.current) {
          throw new Error("Model selection superseded");
        }
        if (cancelOnSendAbort && sendGeneration !== sendGenerationRef.current) {
          throw new Error("Send cancelled");
        }
      };
      const liveOverride = sessionModelOverrideRef?.current;
      const selectedModel = liveOverride?.model ?? modelRef.current;
      const selectedProvider = liveOverride?.provider ?? providerRef.current;
      const selectedBaseUrl = liveOverride?.baseUrl ?? modelBaseUrlRef.current;
      // An inherited default is not a model-switch request. Preserve backend
      // endpoint/auth resolution; explicit picks still undergo route checks.
      if (sessionModelOverrideRef && !liveOverride) return sessionId;
      const observed = observedRuntimeRef.current;
      if (observed?.sessionId === sessionId && !dashboardModelMatches(selectedProvider, selectedModel, observed) &&
          observed.selection === JSON.stringify([selectedProvider, selectedModel, selectedBaseUrl])) return sessionId;
      const command = dashboardModelCommand(selectedProvider, selectedModel);
      if (!command) return sessionId;
      const selectionKey = (id: string): string => JSON.stringify([
        id, selectedProvider, selectedModel, selectedBaseUrl ?? "", profile ?? "default",
      ]);
      const readOptions = async (id: string, fresh = false): Promise<ModelOptionsResponse> => {
        const key = selectionKey(id);
        const cached = modelOptionsCacheRef.current;
        if (!fresh && cached?.client === client && cached.key === key && Date.now() < cached.expiresAt) {
          return cached.value;
        }
        // The catalog only changes when the connection/profile/model selection
        // changes — every one of those paths clears modelOptionsCacheRef
        // explicitly (see the null assignments on connection/profile effects).
        // A short TTL therefore bought nothing and, combined with the
        // unconditional invalidate above, meant a re-probe on essentially every
        // send. The backend's uncached path re-probes the custom provider's
        // /v1/models (2.7-4.6 s measured).
        const expiresAt = Date.now() + MODEL_OPTIONS_CACHE_MS;
        const value = await client.request<ModelOptionsResponse>("model.options", { session_id: id });
        modelOptionsCacheRef.current = { key, client, value, expiresAt };
        return value;
      };
      /**
       * Live runtime identity, unlike the potentially stale catalog selection.
       */
      const readLiveIdentity = async (
        id: string,
      ): Promise<{ provider: string; model: string } | null> => {
        const status = await client
          .request<{ output?: string }>("session.status", {
            session_id: id,
            ...(profile ? { profile } : {}),
          })
          .catch((err: unknown) => {
            if (/unknown method|method not found|unsupported/i.test(String(err))) {
              return null;
            }
            throw err;
          });
        const match = status?.output?.match(/^Model: (.+) \(([^\n]+)\)\s*$/m);
        return match ? { model: match[1], provider: match[2] } : null;
      };

      /**
       * Canonical route identity for a live session. `session.status` prints
       * the billing class only (`custom`) for a named `providers:` entry, so a
       * bare-custom status cannot name `9r`; `model.options` resolves the
       * endpoint through `canonical_custom_identity` and returns `custom:9r`.
       * This runs only when the status is ambiguous, not on every send.
       */
      const readCatalogIdentity = async (
        id: string,
      ): Promise<{ provider: string; model: string } | null> => {
        const options = await client
          .request<ModelOptionsResponse>("model.options", { session_id: id })
          .catch((err: unknown) => {
            if (/unknown method|method not found|unsupported/i.test(String(err))) {
              return null;
            }
            throw err;
          });
        return options?.provider && options?.model
          ? { provider: options.provider, model: options.model }
          : null;
      };

      const switchAndValidate = async (
        targetSessionId: string,
      ): Promise<string> => {
        // Read live identity on every send: foreign clients need not broadcast a
        // model change. Unlike model.options, status does not discover catalogs.
        const status = await client.request<{ output?: string }>("session.status", {
          session_id: targetSessionId,
          ...(profile ? { profile } : {}),
        }).catch((err: unknown) => {
          if (/unknown method|method not found|unsupported/i.test(String(err))) return null;
          throw err;
        });
        const match = status?.output?.match(/^Model: (.+) \(([^\n]+)\)\s*$/m);
        const identity = match ? { model: match[1], provider: match[2] } : null;
        // Without an endpoint constraint, exact live identity needs no catalog.
        // URL-bound selections must first resolve their configured route below.
        if (!selectedBaseUrl && dashboardModelMatches(selectedProvider, selectedModel, identity)) {
          appliedModelRef.current = selectionKey(targetSessionId);
          return targetSessionId;
        }
        // Invalidate the cached catalog ONLY when the session's live identity
        // CONTRADICTS the model we believe is applied. The old code did
        // `if (identity) cache = null`, and `identity` parses on virtually every
        // send — so the cache was dropped on the line immediately before it was
        // read, making the reuse check below dead code and re-running the
        // `model.options` RPC (2.7-4.6 s measured; the backend probes the custom
        // provider's /v1/models on every uncached call) for every message.
        const appliedKey = selectionKey(targetSessionId);
        // A named route already proved through the catalog stays applied:
        // status keeps printing `custom`, but re-sending config.set would
        // repeat a multi-second probe on every message for nothing.
        if (
          appliedModelRef.current === appliedKey &&
          verifiedCustomRouteRef.current?.key === appliedKey &&
          verifiedCustomRouteRef.current.model === selectedModel &&
          identity?.provider.trim().toLowerCase() === "custom" &&
          identity?.model === selectedModel
        ) {
          return targetSessionId;
        }
        if (identity && appliedModelRef.current !== appliedKey) {
          // Nothing applied for this selection yet — do not trust a stale entry.
          appliedModelRef.current = null;
          verifiedCustomRouteRef.current = null;
          modelOptionsCacheRef.current = null;
        } else if (
          identity &&
          !dashboardModelMatches(selectedProvider, selectedModel, {
            provider: identity.provider,
            model: identity.model,
          } as ModelOptionsResponse)
          // A named route already proved through the catalog keeps status's
          // bare `custom` label from forcing the same switch again.
          && !(
            verifiedCustomRouteRef.current?.key === appliedKey &&
            verifiedCustomRouteRef.current.model === selectedModel &&
            identity.provider.trim().toLowerCase() === "custom" &&
            identity.model === selectedModel
          )
        ) {
          // The backend is live on a DIFFERENT model than the one we applied
          // (someone switched it out from under us) — the cached inventory is
          // no longer authoritative.
          appliedModelRef.current = null;
          verifiedCustomRouteRef.current = null;
          modelOptionsCacheRef.current = null;
        }
        const before = await readOptions(targetSessionId);
        let dashboardProvider = resolveDashboardProviderForModel(selectedProvider, selectedModel, selectedBaseUrl, before);
        if (selectedBaseUrl && !normalizeBaseUrl(selectedBaseUrl)) {
          throw new Error("Hermes dashboard selected endpoint is invalid");
        }
        if (selectedBaseUrl && connectionMode === "local") {
          // config.set accepts provider flags, not an endpoint. Read config's
          // actual keys, never infer a slug from a display label or providers.json.
          const routes = await window.hermesAPI.listAgentProviderRoutes?.(profile || undefined) ?? [];
          checkCancelled();
          const matches = routes.filter((route) =>
            normalizeBaseUrl(route.baseUrl) === normalizeBaseUrl(selectedBaseUrl) &&
            /^[a-z0-9][a-z0-9._-]*$/.test(route.slug),
          );
          const route = matches.find((row) => row.slug === selectedProvider) ??
            (selectedProvider === "custom" && matches.length === 1 ? matches[0] : undefined);
          if (route) dashboardProvider = route.slug;
          else if (dashboardProvider === "custom" || !before.providers?.some((row) =>
            row.slug === dashboardProvider && normalizeBaseUrl(providerBaseUrl(row)) === normalizeBaseUrl(selectedBaseUrl),
          )) {
            throw new Error("Hermes dashboard has no unambiguous configured provider route for the selected endpoint");
          }
        }
        checkCancelled();
        if (selectedBaseUrl && connectionMode !== "local" && !before.providers?.some((row) =>
          row.slug === dashboardProvider && normalizeBaseUrl(providerBaseUrl(row)) === normalizeBaseUrl(selectedBaseUrl),
        )) {
          throw new Error("Hermes dashboard has no endpoint-bound remote provider route");
        }
        if (selectedBaseUrl && dashboardProvider === "custom") {
          throw new Error(`Hermes dashboard custom provider is not ready; custom inventory: ${modelOptionsSummary(before)}`);
        }
        // Reapply URL-bound picks: status has no endpoint and cannot prove an
        // existing named runtime still uses the configured URL. Never equate
        // bare custom/custom:<other> with the exact route after the setter.

        // Model changes are in-place; close/resume discards a healthy runtime.
        const resolvedCommand = dashboardModelCommand(dashboardProvider, selectedModel);
        if (!resolvedCommand) return targetSessionId;
        const key = selectionKey(targetSessionId);
        appliedModelRef.current = null;
        modelOptionsCacheRef.current = null;
        checkCancelled();
        // Keep the write alive across a streaming-socket interrupt. Serialization
        // waits for the live setter, not an isolated CLI worker's acknowledgement.
        const control = new DashboardGatewayClient({ onEvent: () => undefined });
        modelControlClientsRef.current.add(control);
        try {
          const url = await window.hermesAPI.freshDashboardWsUrl(profile);
          checkCancelled();
          await control.connect(url);
          checkCancelled();
          const params = {
            session_id: targetSessionId,
            key: "model",
            value: `${resolvedCommand.slice("/model ".length)} --session`,
            ...(profile ? { profile } : {}),
          };
          type ModelSetResponse = {
            key?: string; scope?: string; warning?: string;
            confirm_required?: boolean; confirm_message?: string; deferred?: boolean;
          };
          let result = await control.request<ModelSetResponse>(
            "config.set", params, MODEL_SWITCH_BUDGET.callMs,
          );
          checkCancelled();
          // The user authorized the pick, including the existing cost guard.
          // Confirm against the SAME live setter once, never /approve or recursion.
          if (result.confirm_required) {
            result = await control.request<ModelSetResponse>("config.set", {
              ...params, confirm_expensive_model: true,
            }, MODEL_SWITCH_BUDGET.callMs);
            checkCancelled();
          }
          if (result.key !== "model" || result.scope !== "session" || result.confirm_required || result.deferred) {
            throw new Error(`Hermes dashboard model switch was not applied: ${result.confirm_message || result.warning || "unsupported or deferred config.set response"}`);
          }
        } finally {
          modelControlClientsRef.current.delete(control);
          control.close();
        }
        // No worker text or stale catalog may overrule the live runtime.
        let liveIdentity = await readLiveIdentity(targetSessionId);
        // config.set can pin a pre-build override without a live agent yet.
        // Wait only for missing identity; a contradictory runtime still fails closed.
        for (let attempt = 0; (liveIdentity?.model === "(unknown)" || liveIdentity?.provider === "unknown") && attempt < 20; attempt++) {
          checkCancelled();
          await new Promise((resolve) => setTimeout(resolve, 250));
          checkCancelled();
          liveIdentity = await readLiveIdentity(targetSessionId);
        }
        checkCancelled();
        if (!dashboardModelMatches(dashboardProvider, selectedModel, liveIdentity)) {
          // A valid setter acknowledgement is not endpoint proof. Distinguish
          // accepted intent from a failed mutation, without permitting a send.
          if (dashboardProvider !== "custom" && liveIdentity?.provider === "custom" && liveIdentity.model === selectedModel) {
            // `session.status` reports the billing class, not the configured
            // entry. Ask the catalog (which resolves the live endpoint through
            // canonical_custom_identity) before refusing a named route.
            const catalogIdentity = await readCatalogIdentity(targetSessionId);
            checkCancelled();
            if (catalogIdentity && dashboardModelMatches(dashboardProvider, selectedModel, catalogIdentity)) {
              appliedModelRef.current = key;
              verifiedCustomRouteRef.current = { key, model: selectedModel };
              return targetSessionId;
            }
            throw new ModelRouteUnverifiedError(
              `Selection accepted for ${dashboardProvider}/${selectedModel}; route not verified: live status reports custom without an endpoint. Sending remains blocked until runtime identity can be verified.`,
            );
          }
          throw new Error(
            `Hermes dashboard did not switch to ${dashboardProvider}/${selectedModel}; live model is ${liveIdentity?.provider || "unknown"}/${liveIdentity?.model || "unknown"}; custom inventory: ${modelOptionsSummary(before)}`,
          );
        }
        appliedModelRef.current = key;
        return targetSessionId;
      };

      return switchAndValidate(sessionId);
    },
    [profile, connectionMode],
  );

  /**
   * Serialize model applications so an older config.set completion cannot land
   * after a newer pick. Two rules keep that ordering from becoming a trap:
   *   - a queued application is stale only when a NEWER selection was made, so
   *     pressing Stop (or recovery bumping the send generation) can no longer
   *     discard the selection the user made;
   *   - every entry has a hard ceiling; expired continuations cannot mutate
   *     or validate a later selection.
   */
  const ensureSelectedModel = useCallback(
    (
      client: DashboardGatewayClient,
      sessionId: string,
      options: { cancelOnSendAbort?: boolean } = {},
    ): Promise<string> => {
      const epoch = modelSelectionEpochRef.current;
      const sendGeneration = sendGenerationRef.current;
      let expired = false;
      const chained = modelApplicationRef.current
        .catch(() => undefined)
        .then(async () => {
          // A newer explicit selection is already queued behind us: let it own
          // the outcome instead of applying an outdated model first.
          if (epoch !== modelSelectionEpochRef.current) return sessionId;
          const applyOptions = {
            cancelOnSendAbort: options.cancelOnSendAbort ?? true,
            epoch,
            expired: () => expired,
          };
          try {
            return await applySelectedModel(client, sessionId, applyOptions);
          } catch (error) {
            // A detached runtime can disappear before status/config validation,
            // not only at prompt.submit. Resume once without replaying a prompt.
            if (!isDashboardSessionNotFoundError(error) || expired ||
                epoch !== modelSelectionEpochRef.current ||
                (applyOptions.cancelOnSendAbort && sendGeneration !== sendGenerationRef.current)) throw error;
            if (runtimeSessionIdRef.current === sessionId) runtimeSessionIdRef.current = null;
            appliedModelRef.current = null;
            modelOptionsCacheRef.current = null;
            lastSyncedCwdRef.current = null;
            const resumedId = await ensureRuntimeSession(client);
            if (expired || epoch !== modelSelectionEpochRef.current ||
                (applyOptions.cancelOnSendAbort && sendGeneration !== sendGenerationRef.current)) throw error;
            return applySelectedModel(client, resumedId, applyOptions);
          }
        });
      // Bound the application, including optional confirmation. Late continuations
      // are invalidated before the queue advances.
      const application = Promise.race([
        chained,
        new Promise<never>((_, reject) => {
          const timer = setTimeout(() => {
            expired = true;
            closeModelControlClients();
            reject(new Error("Model switch timed out"));
          }, MODEL_SWITCH_BUDGET.ceilingMs);
          void chained.finally(() => clearTimeout(timer)).catch(() => undefined);
        }),
      ]);
      // Store a swallowed copy: the chain must survive a rejection, and a
      // superseded application's rejection is not an unhandled one.
      modelApplicationRef.current = application.catch(() => undefined);
      return application;
    },
    [applySelectedModel, closeModelControlClients, ensureRuntimeSession],
  );

  const syncDashboardAttachments = useCallback(
    async (
      client: DashboardGatewayClient,
      sessionId: string,
      attachments?: Attachment[],
    ): Promise<{ handled: boolean; refs: string[] }> => {
      return syncDashboardAttachmentsForSubmit(client, sessionId, attachments);
    },
    [],
  );

  // ── Foreign-turn watcher ─────────────────────────────────────────────────
  // A turn started by ANOTHER client (the official desktop, a dashboard tab,
  // a second instance) streams to THAT client's transport — not ours. The
  // gateway still exposes every live session through `session.active_list`
  // (the official desktop polls it at 1.5s). Poll it too, so an open session
  // whose turn we did not start still: paints the loading state (spinner,
  // interrupt button, tab orb — everything flows from setIsLoading), keeps
  // the transcript fresh at the poll cadence, and finalizes on completion —
  // no reopen needed. This REPLACES the old sessions.changed-broadcast
  // sync, which never fired when our WebSocket was disconnected (the client
  // connects lazily on first send) — the exact "needs reopen" report.
  //
  // REOPEN: on a reopened session the runtime id starts null (it is only
  // established lazily on the first send), so `tick` bails before ever
  // polling `active_list` and an in-flight turn stays invisible until the
  // user sends something or reopens again. Re-attach once up front so a
  // reopened, still-processing session paints its live state immediately.
  // Pull canonical rows for the tail and reconcile them in place. Shared by the
  // reopen bootstrap and the 2s poller; the sequence guard drops stale replies.
  const reconcileForeignTail = useCallback(async (abandoned?: () => boolean): Promise<void> => {
    const stored = storedSessionIdRef.current;
    if (!stored) return;
    const seq = ++foreignRefreshSeqRef.current;
    try {
      const afterId = lastSyncedDbIdRef.current;
      const items = (await window.hermesAPI.getSessionMessages(
        stored,
        afterId,
      )) as DbHistoryItem[];
      if (abandoned?.() || seq !== foreignRefreshSeqRef.current) return;
      const dbMessages = dbItemsToChatMessages(items);
      messagesRef.current = reconcileTailAfterDbRefresh(
        messagesRef.current,
        dbMessages,
        { activeTurn: activeTurnRef.current, lastSyncedDbId: afterId },
      );
      lastSyncedDbIdRef.current = highestDbId(messagesRef.current);
      setMessages(messagesRef.current);
    } catch {
      /* transient — the next tick retries */
    }
  }, [activeTurnRef, setMessages]);

  // Latest callbacks for the polling effects below. Keeping them out of the
  // dependency arrays stops a re-render from tearing down and restarting the
  // one-shot reopen bootstrap mid-flight.
  const beginForeignTurnRef = useRef(beginForeignTurn);
  beginForeignTurnRef.current = beginForeignTurn;
  const reconcileForeignTailRef = useRef(reconcileForeignTail);
  reconcileForeignTailRef.current = reconcileForeignTail;

  /**
   * Is a turn running on this stored session in ANY process? A session driven
   * by another app (a `hermes` CLI/oneshot run, the installed gateway, another
   * window) never appears in THIS backend's `session.active_list`, but every
   * runtime takes the same state.db turn lease — main reads it for us.
   */
  const readSessionTurnActivity = useCallback(async (storedId: string): Promise<boolean> => {
    const api = window.hermesAPI;
    if (!storedId || !api?.getSessionTurnActivity) return false;
    try {
      const activity = await api.getSessionTurnActivity(storedId);
      return activity?.active === true;
    } catch {
      return false;
    }
  }, []);
  const readSessionTurnActivityRef = useRef(readSessionTurnActivity);
  readSessionTurnActivityRef.current = readSessionTurnActivity;
  // `ensureClient`/`ensureRuntimeSession` are recreated whenever a transport
  // dependency changes. A poller that listed them as deps was torn down (and
  // its cleanup cleared the spinner) by any such re-render mid-turn.
  const ensureClientRef = useRef(ensureClient);
  ensureClientRef.current = ensureClient;
  const ensureRuntimeSessionRef = useRef(ensureRuntimeSession);
  ensureRuntimeSessionRef.current = ensureRuntimeSession;

  useEffect(() => {
    if (!enabled || !hermesSessionId) return;
    if (runtimeSessionIdRef.current) return;
    let cancelled = false;
    void (async () => {
      try {
        const client = await ensureClientRef.current();
        if (cancelled) return;
        await ensureRuntimeSessionRef.current(client);
        if (cancelled) return;
        // `session.resume` already reports whether the session was running. Paint
        // the live state NOW: waiting for the 2s poll also waits out the 5s
        // post-local-turn grace, so a turn started by another client (or an
        // external app) finished before this tab ever showed a spinner.
        // Same backend → resume already told us. Different process (an app that
        // drives its own `hermes` run, the installed gateway) → the state.db
        // turn lease is the only evidence, and it also covers a resume this
        // backend refused because the session is owned elsewhere.
        const runningElsewhere = runtimeWasRunningRef.current
          ? false
          : await readSessionTurnActivityRef.current(hermesSessionId);
        if (cancelled) return;
        if (runtimeWasRunningRef.current || runningElsewhere) {
          beginForeignTurnRef.current();
          await reconcileForeignTailRef.current();
        }
      } catch {
        /* poller / next send retries */
      }
    })();
    return () => {
      cancelled = true;
    };
    // Callbacks are read through refs: an unrelated re-render must not cancel
    // and restart the one-shot bootstrap before its resume lands.
  }, [enabled, hermesSessionId]);

  const FOREIGN_TURN_POLL_MS = 2_000;
  // After a LOCAL turn ends the gateway can still report the session as
  // working for a moment; don't re-enter foreign mode during that window.
  const FOREIGN_TURN_GRACE_MS = 5_000;

  useEffect(() => {
    // Only the VISIBLE tab polls. Inactive tabs stay mounted (Layout hides them
    // with `display: none`), so without this guard every open long-history tab
    // would run this 2s tick forever — an `session.active_list` RPC plus a full
    // tail reconcile per tick, per tab. That is the periodic stutter that scales
    // with how many long sessions are left open. An inactive tab reconciles on
    // activation instead (Chat jumps to present when it becomes active).
    if (!enabled || !active) return;
    let disposed = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    // Whether THIS effect run painted the spinner. A dependency change must not
    // clear a live turn's loading state that another run owns.
    let beganForeign = false;

    const reconcileFromDb = (): Promise<void> =>
      reconcileForeignTailRef.current(() => disposed);

    const tick = async (): Promise<void> => {
      const runtimeId = runtimeSessionIdRef.current;
      // A session started by an external client (another app driving the
      // gateway) is listed under ITS runtime id. Our own attach can produce a
      // different id — or be refused — so match the stored session key too and
      // keep polling even when no runtime id was established here.
      const storedId = storedSessionIdRef.current;
      if (!runtimeId && !storedId) return;
      // A LOCAL turn owns the UI — never fight it. A foreign turn this poller
      // painted itself must keep polling: its synthetic activeTurn is what the
      // spinner reads, and only a later tick can see it end.
      if (activeTurnRef.current && !foreignTurnRef.current) return;
      const client =
        clientRef.current ?? (await ensureClientRef.current().catch(() => null));
      if (!client || disposed) return;
      // Two independent liveness sources: this backend's live TUI sessions and
      // the cross-process state.db lease (a turn another app is running).
      const [res, leaseActive] = await Promise.all([
        client.request("session.active_list").catch(() => null) as Promise<
          { sessions?: Array<{ id?: string; status?: string; session_key?: string }> } | null
        >,
        storedId
          ? readSessionTurnActivityRef.current(storedId)
          : Promise.resolve(false),
      ]);
      if (disposed) return;
      const entry = res?.sessions?.find(
        (s) =>
          (!!runtimeId && s.id === runtimeId) ||
          (!!storedId && (s.session_key === storedId || s.id === storedId)),
      );
      const busy =
        leaseActive ||
        entry?.status === "working" ||
        entry?.status === "waiting";
      // NOTE: "starting" is deliberately NOT treated as busy. On a cold resume
      // the gateway schedules a lazy agent build (agent_build_started, ready
      // unset) which reports "starting" for a few seconds while NOTHING is
      // actually running — treating it as busy painted a false "processing"
      // spinner every reopen. A genuinely in-flight turn reports "working"
      // (running=True); "starting" only means the agent is still being built.
      const wasForeign = foreignTurnRef.current;
      if (!busy) {
        if (wasForeign) {
          // Foreign turn finished: pull the complete answer in (same
          // machinery as quiet-finalize) and drop the loading state.
          foreignTurnRef.current = false;
          beganForeign = false;
          await reconcileFromDb();
          activeTurnRef.current = null;
          setToolProgress(null);
          setIsLoading(false);
        }
        return;
      }
      if (!wasForeign) {
        if (
          Date.now() - lastLocalActivityAtRef.current <
          FOREIGN_TURN_GRACE_MS
        ) {
          return; // a local turn just ended — let the gateway settle
        }
        beginForeignTurnRef.current();
        beganForeign = true;
        await reconcileFromDb();
        return;
      }
      await reconcileFromDb();
    };

    timer = setInterval(() => {
      void tick();
    }, FOREIGN_TURN_POLL_MS);
    return () => {
      disposed = true;
      if (timer) clearInterval(timer);
      if (beganForeign && foreignTurnRef.current) {
        beganForeign = false;
        foreignTurnRef.current = false;
        activeTurnRef.current = null;
        setIsLoading(false);
      }
    };
  }, [active, enabled, setIsLoading]);

  const sendMessage = useCallback(
    async (text: string, attachments?: Attachment[], recoveryGeneration?: number, onModelVerified?: () => void): Promise<boolean> => {
      if (!enabled) return false;
      const isRecovery = recoveryGeneration !== undefined;
      if (isRecovery && (recoveryCancelledRef.current || recoveryGeneration !== sendGenerationRef.current)) return true;
      const sendGeneration = isRecovery ? recoveryGeneration : ++sendGenerationRef.current;
      clearProviderWait();
      if (!isRecovery) {
        compactAttemptedRef.current = false;
        recoveryCancelledRef.current = false;
        recoveryAttemptsRef.current = 0;
        recoveryChainIndexRef.current = 0;
        originalPromptRef.current = text;
        // `config.yaml` `fallback_providers` is the official chain, and the
        // Providers page editor writes there. Adopt it before reading the
        // cache so a chain configured there (or by the CLI) wins a failed turn.
        await refreshFallbackModelsFromConfig(profile);
        fallbackChainRef.current = fallbackChainFor(loadFallbackModels(), primaryKeyOf(providerRef.current ?? "", modelBaseUrlRef.current ?? "", modelRef.current ?? ""));
      }
      if (!isRecovery) recoveryFiredForEpisodeRef.current = false;
      const cancelled = () => sendGeneration !== sendGenerationRef.current;
      sendTimingRef.current = { send: ++nextDiagnosticSend, started: performance.now(), submitted: false, firstDelta: false };
      markSendStage("send-start");
      // Stamp LOCAL activity BEFORE the send's await window (ensureClient →
      // ensureRuntimeSession → ensureSelectedModel → syncAttachments can take
      // 1-3s) — during it activeTurnRef is still null, and without a fresh
      // stamp the 2s foreign poll would see the gateway already "working",
      // enter foreign mode and run a full DB reconcile on the UI thread.
      lastLocalActivityAtRef.current = Date.now();
      // Automatic recovery and runtime notices belong to the same manual prompt.
      fileChangesRevisionRef.current++;
      if (!isRecovery && !isAutoInjectedPrompt(text) && !pendingClarifyRequestIdRef.current) {
        fileChangesRef.current = new Map();
        landedFilePathsRef.current = new Set();
        gitSnapshotRef.current = null;
      }
      // Fresh turn, fresh recovery budget.
      quietFinalizeErrorsRef.current = 0;
      // Start a fresh quiet-finalize window. The stall watchdog is armed
      // immediately after the optimistic turn is registered below, so setup
      // stalls are covered too.
      resetQuietFinalize();
      const pendingClarifyRequestId = pendingClarifyRequestIdRef.current;
      if (pendingClarifyRequestId) {
        pendingClarifyRequestIdRef.current = null;
        try {
          const client = await ensureClient();
          if (cancelled()) return true;
          await client.request("clarify.respond", {
            request_id: pendingClarifyRequestId,
            answer: text,
          });
          return true;
        } catch (err) {
          if (cancelled()) return true;
          pendingClarifyRequestIdRef.current = pendingClarifyRequestId;
          const message = err instanceof Error ? err.message : String(err);
          const activeTurn = activeTurnRef.current;
          if (activeTurn) activeTurn.status = "failed";
          setMessages((prev) => {
            const failedMessages = markActiveTurnFailed(
              prev,
              message,
              activeTurn,
            );
            messagesRef.current = failedMessages;
            return failedMessages;
          });
          activeTurnRef.current = null;
          setToolProgress(null);
          setIsLoading(false);
          return true;
        }
      }
      // OPTIMISTIC UI: the gateway may still be booting (model spawn can
      // take 10-20s+ on a cold gateway). Show the user's message + loading
      // IMMEDIATELY so the first seconds aren't a dead void; the submit
      // proceeds when the gateway answers. The DB reconcile dedupes by
      // role+content, so the echoed row replaces this one without a
      // duplicate bubble.
      // useChatActions already owns an optimistic bubble for manual sends.
      // Keep its identity (also used for file-change ownership and seed
      // exclusion); standalone transport callers still need their own bubble.
      const callerTurn = activeTurnRef.current;
      const callerOwnsPrompt = !isRecovery && callerTurn?.status === "running" && messagesRef.current.some(
        (message) => message.id === callerTurn.userId && isBubbleMessage(message) &&
          message.role === "user" && message.content === text && message.canonicalDbId === undefined,
      );
      const optimisticUser: ChatMessage | null = isRecovery || callerOwnsPrompt
        ? null
        : {
            id: `local-send-${Date.now()}-${sendGeneration}`,
            role: "user",
            content: text,
            ...(attachments?.length ? { attachments } : {}),
          };

      if (optimisticUser) {
        messagesRef.current = [
          ...clearStaleTurnErrors(messagesRef.current),
          optimisticUser,
        ];
        setMessages(messagesRef.current);
      }
      activeTurnRef.current = callerOwnsPrompt ? callerTurn : {
        turnId: `send-${Date.now()}`,
        userId: optimisticUser?.id ?? "",
        startIndex: optimisticUser
          ? messagesRef.current.length - 1
          : messagesRef.current.length,
        status: "running",
      };
      setToolProgress(null);
      setIsLoading(true);
      resetStallTimer();
      // Tell the sidebar a turn has started in this session.
      //
      // The sidebar's ordering reads each session's NEWEST message timestamp,
      // which only moved for the sidebar when a session row was CREATED or a
      // turn COMPLETED. So sending a prompt into a brand-new session left the
      // new conversation invisible on the left until the 60s poll (or, per the
      // report, an app restart): the user sent, got a reply, and still saw no
      // new entry. Dispatching here closes the window between "user pressed
      // send" and "session appears", and the completion dispatch already
      // covers the ordering update afterwards.
      //
      // Cheap: the listener calls `refresh(true)`, which runs
      // `syncSessionCache` — a full read of state.db measured at <5ms for
      // 1000+ rows — and the existing throttle/scroll-deferral still applies,
      // so a burst of sends cannot hammer the DB or move rows mid-gesture.
      window.dispatchEvent(new Event("hermes-session-db-synced"));
      const dashboardText = dashboardPromptTextForAttachments(
        text,
        attachments,
      );
      // Workspace baseline is captured immediately before prompt submission.
      const mergePendingRecoveredContinuation = (
        existing: DesktopSessionContinuationItem[],
      ): DesktopSessionContinuationItem[] => {
        if (pendingRecoveredContinuationRef.current.length === 0) {
          return existing;
        }
        const pending = pendingRecoveredContinuationRef.current;
        pendingRecoveredContinuationRef.current = [];
        return existing.length > 0 ? existing : pending;
      };
      const recordContinuationItems = async (
        items: DesktopSessionContinuationItem[],
      ): Promise<void> => {
        const storedSessionId = storedSessionIdRef.current;
        const recordContinuation = window.hermesAPI.recordSessionContinuation;
        if (
          dashboardShouldPersistLocalOverlays(connectionMode) &&
          storedSessionId &&
          items.length > 0 &&
          typeof recordContinuation === "function"
        ) {
          await recordContinuation(storedSessionId, items).catch(
            () => undefined,
          );
        }
      };

      let submitted = false;
      const failActiveTurn = (message: string): true => {
        const activeTurn = activeTurnRef.current;
        if (activeTurn) activeTurn.status = "failed";
        let failedMessages: ChatMessage[] | null = null;
        setMessages((prev) => {
          failedMessages = markActiveTurnFailed(prev, message, activeTurn);
          messagesRef.current = failedMessages;
          return failedMessages;
        });
        const storedSessionId = storedSessionIdRef.current;
        const userContent = userContentById(
          failedMessages ?? messagesRef.current,
          activeTurn?.userId,
        );
        const recordLocalError = window.hermesAPI.recordSessionLocalError;
        if (
          dashboardShouldPersistLocalOverlays(connectionMode) &&
          storedSessionId &&
          userContent &&
          typeof recordLocalError === "function"
        ) {
          void recordLocalError(storedSessionId, {
            userContent,
            error: message,
          }).catch(() => undefined);
        }
        activeTurnRef.current = null;
        setToolProgress(null);
        setIsLoading(false);
        // Auto-recovery: a failed turn is the retry trigger. Guarded inside
        // runRecovery (interrupt latch, one-per-episode, attempt cap), and a
        // no-op when no chain/switch callback is configured. Through a ref
        // because runRecovery is declared below (it needs sendMessage).
        if (submitted || explicitModelLimit(message) || isPayloadOverflow(message)) runRecoveryRef.current(false, message);
        return true;
      };
      if (dashboardText === null) {
        if (fallbackOnUnavailable) return false;
        return failActiveTurn(
          "Dashboard chat supports image attachments only in this build. Use Auto or Legacy for mixed file attachments.",
        );
      }
      const promptText = dashboardText;

      let client: DashboardGatewayClient;
      try {
        client = await ensureClient();
        markSendStage("client-ready");
        if (cancelled()) return true;
      } catch (err) {
        if (cancelled()) return true;
        const message = err instanceof Error ? err.message : String(err);
        // On 429 rate limit or 400 bad request or dashboard error, do NOT double-send via fallback
        if (
          /429|resource|exhausted|quota|400|unsupported/i.test(message) ||
          (err as { dashboardWasReachable?: boolean })?.dashboardWasReachable
        ) {
          return failActiveTurn(message);
        }
        if (fallbackOnUnavailable) {
          console.warn("Falling back to legacy chat transport.", err);
          return false;
        }
        return failActiveTurn(message);
      }

      try {
        let continuationItems: DesktopSessionContinuationItem[] = [];
        if (recreateRuntimeSessionRef.current) {
          continuationItems = dashboardContinuationItemsFromTranscript(
            messagesRef.current,
            { excludeUserId: activeTurnRef.current?.userId ?? null },
          );
          const staleRuntimeSessionId = runtimeSessionIdRef.current;
          if (staleRuntimeSessionId) {
            await client
              .request("session.close", { session_id: staleRuntimeSessionId })
              .catch(() => undefined);
          }
          if (cancelled()) return true;
          runtimeSessionIdRef.current = null;
          reasoningSegmentClosedRef.current = false;
          appliedModelRef.current = null;
          modelOptionsCacheRef.current = null;
        }
        // Do NOT force-create a new stored session on failure recovery: that
        // mints a brand-new row in the sidebar ("random new section" bug).
        // Resuming the same stored session gives a fresh runtime bound to the
        // existing id; session.create only happens if resume truly fails
        // (session not found), which is the correct fallback.
        const runtimeSessionId = await ensureRuntimeSession(client, {
          forceCreate: false,
        });
        if (cancelled()) return true;
        runtimeSessionIdRef.current = runtimeSessionId;
        markSendStage("session-ready");
        // A freshly created session now has its row in state.db, so the sidebar
        // can list it. Dispatch AGAIN here (the earlier one at send-start fired
        // before the row existed) so a new conversation appears the moment it is
        // established rather than after the turn ends — the reported "send a
        // chat, get a response, still nothing on the left until I reopen the
        // app". Only meaningful when a create actually happened, but
        // dispatching unconditionally is harmless: the listener is throttled and
        // `syncSessionCache` is a <5ms full read.
        if (lastRuntimeSessionWasCreatedRef.current) {
          window.dispatchEvent(new Event("hermes-session-db-synced"));
        }
        if (
          lastRuntimeSessionWasCreatedRef.current ||
          pendingRecoveredContinuationRef.current.length > 0
        ) {
          continuationItems =
            mergePendingRecoveredContinuation(continuationItems);
        } else {
          continuationItems = [];
        }
        await recordContinuationItems(continuationItems);
        if (cancelled()) return true;
        const selectedSessionId = await ensureSelectedModel(
          client,
          runtimeSessionId,
        );
        markSendStage("model-ready");
        if (cancelled()) return true;
        onModelVerified?.();
        // A guarded switch is now auto-accepted inside ensureSelectedModel, so
        // there is nothing pending to surface here — the send continues on the
        // model the switch actually landed on.
        await recordContinuationItems(mergePendingRecoveredContinuation([]));
        if (cancelled()) return true;
        const syncedAttachments = await syncDashboardAttachments(
          client,
          selectedSessionId,
          attachments,
        );
        if (cancelled()) return true;
        if (!syncedAttachments.handled) {
          if (fallbackOnUnavailable) return false;
          return failActiveTurn(
            "Hermes dashboard could not attach the selected file. Use Auto or Legacy to fall back to the legacy attachment path.",
          );
        }
        const submitText = dashboardPromptTextWithAttachmentRefs(
          promptText,
          syncedAttachments.refs,
        );
        // ── Auto-recovery: arm the episode ────────────────────────────────
        // Recovery attempts retain the original prompt and budget; manual sends reset them at entry.
        if (cancelled()) return true;
        recoveryFiredForEpisodeRef.current = false;
        subagentWatchRef.current = initialSubagentWatch();
        // Remember what to replay, and which chain this turn rides. Snapshotted
        // (not read live) so editing the picker mid-turn cannot change a
        // recovery already in flight.
        // Keep the exact manual prompt, not attachment/context-expanded transport text.
        if (!isRecovery) fallbackChainRef.current = fallbackChainFor(
          loadFallbackModels(),
          primaryKeyOf(
            providerRef.current ?? "",
            modelBaseUrlRef.current ?? "",
            modelRef.current ?? "",
          ),
        );
        // Publish the picker's chain so the BACKEND fails over to the models
        // the user actually listed.
        //
        // The renderer chain (localStorage) and the backend chain
        // (`config.yaml` `fallback_providers`) were independent: the picker
        // edited one and the gateway read the other, so a failure could switch
        // to a model the user never chose while the dialog showed their list.
        // The picker is the source of truth, so it is mirrored into config here.
        //
        // Fire-and-forget: a send must not fail because this write did, and the
        // renderer chain still recovers the turn on its own.
        void publishFallbackChainToConfig(fallbackChainRef.current, profile);
        // Arm the stall watchdog: if the gateway never answers (provider
        // overload / dropped request), fail the turn instead of loading
        // forever. Any accepted stream event pushes the deadline out.
        resetStallTimer();

        let wireText = submitText;
        let delivery: KnowledgeDelivery | null = null;
        // Snapshot immediately before submit; selection changes discard in-flight reads.
        for (;;) {
          const selected = [...selectedKnowledgeRef.current];
          const key = knowledgeKey(selected);
          let index = "";
          try {
            index = selected.length ? await window.hermesAPI.getKnowledgeIndex(selected) : "";
          } catch (error) {
            if (cancelled()) return true;
            if (key !== knowledgeKey(selectedKnowledgeRef.current)) continue;
            return failActiveTurn(`Knowledge index could not be loaded: ${error instanceof Error ? error.message : String(error)}`);
          }
          if (cancelled()) return true;
          if (key !== knowledgeKey(selectedKnowledgeRef.current)) continue;
          if (selected.length && (typeof index !== "string" || !index.trim())) {
            return failActiveTurn("Knowledge index could not be loaded: selected bundles returned an empty index.");
          }
          if (index) {
            delivery = {
              session: storedSessionIdRef.current || selectedSessionId,
              index,
              compressions: compressionCountRef.current,
            };
            if (knowledgeNeedsDelivery(deliveredKnowledgeRef.current, delivery)) {
              wireText = encodeKnowledgePrompt(text, index, submitText);
            }
          }
          break;
        }
        const workspaceFolders = workspaceFoldersKey ? workspaceFoldersKey.split("\0") : [];
        const workspacePrompt = messagesRef.current[lastManualPromptIndex(messagesRef.current)];
        if (connectionMode === "local" && workspaceFolders.length && workspacePrompt && !gitSnapshotRef.current) {
          const capture = window.hermesAPI.captureWorkspaceSnapshot;
          if (typeof capture === "function") {
            const epoch = workspaceEpochRef.current;
            const snapshots: Array<{ folder: string; snapshot: WorkspaceSnapshot }> = [];
            const warnings: Array<{ folder: string; warning: string }> = [];
            for (const folder of workspaceFolders) {
              try {
                const snapshot = await capture(folder);
                if (cancelled() || epoch !== workspaceEpochRef.current) return true; // stale session/folder capture
                snapshots.push({ folder, snapshot });
                if (snapshot.warning) warnings.push({ folder, warning: snapshot.warning });
              } catch {
                if (cancelled()) return true;
                warnings.push({ folder, warning: "baseline unavailable; direct tool edits only." });
              }
            }
            gitSnapshotRef.current = { promptId: workspacePrompt.id, snapshots };
            reportWorkspaceWarning(workspaceWarning(warnings, workspaceFolders.length), workspacePrompt.id);
          } else reportWorkspaceWarning("desktop rebuild/restart required; direct tool edits only.", workspacePrompt.id);
        }
        submitted = true;
        if (sendTimingRef.current) sendTimingRef.current.submitted = true;
        markSendStage("submit");
        await submitDashboardPromptWithRecovery(client, {
          sessionId: selectedSessionId,
          storedSessionId: storedSessionIdRef.current,
          text: wireText,
          reasoningEffort: reasoningEffortRef.current,
          profile,
          cancelled,
          onRecoveredSessionId: (recoveredSessionId) => {
            runtimeSessionIdRef.current = recoveredSessionId;
            appliedModelRef.current = null;
            modelOptionsCacheRef.current = null;
          },
        });
        if (cancelled()) return true;
        // Accepted, so the session's history now holds this index (or the
        // selection is empty and a later selection must be sent fresh).
        deliveredKnowledgeRef.current = delivery;
        markSendStage("submit-ack");
        // The turn was accepted, so any recorded failure for THIS prompt is
        // resolved. Without this the stored error row (written when the prompt
        // previously failed, e.g. the provider 401 before a model switch) is
        // replayed by mergeSessionLocalErrors on the next load and the user sees
        // an error for a turn that is now working.
        const resolvedSessionId = storedSessionIdRef.current;
        const resolvedUserContent = userContentById(
          messagesRef.current,
          activeTurnRef.current?.userId,
        );
        const resolveLocalError = window.hermesAPI.resolveSessionLocalError;
        if (
          dashboardShouldPersistLocalOverlays(connectionMode) &&
          resolvedSessionId &&
          resolvedUserContent &&
          typeof resolveLocalError === "function"
        ) {
          void resolveLocalError(resolvedSessionId, resolvedUserContent).catch(
            () => undefined,
          );
        }
        return true;
      } catch (err) {
        if (cancelled()) return true;
        clearStallTimer();
        appliedModelRef.current = null;
        modelOptionsCacheRef.current = null;
        const message = err instanceof Error ? err.message : String(err);
        recreateRuntimeSessionRef.current = !isPayloadOverflow(message);
        return failActiveTurn(message);
      }
    },
    [
      activeTurnRef,
      clearStallTimer,
      connectionMode,
      contextFolder,
      enabled,
      fallbackOnUnavailable,
      ensureClient,
      ensureRuntimeSession,
      ensureSelectedModel,
      resetQuietFinalize,
      syncDashboardAttachments,
      reportWorkspaceWarning,
      setIsLoading,
      setMessages,
      setToolProgress,
      profile,
    ],
  );

  const execSlash = useCallback(
    async (
      command: string,
      sys: (text: string) => void,
    ): Promise<SlashExecOutcome> => {
      if (!enabled) {
        return { kind: "error", message: "dashboard transport disabled" };
      }
      try {
        const client = await ensureClient();
        const runtimeSessionId = await ensureRuntimeSession(client);
        const sessionId = await ensureSelectedModel(client, runtimeSessionId);
        appliedModelRef.current = null;
        modelOptionsCacheRef.current = null;
        // Slash commands can compress, undo, retry or reset the history.
        deliveredKnowledgeRef.current = null;
        return await executeSlash({
          command,
          sessionId,
          request: (method, params, timeoutMs) =>
            client.request(method, params, timeoutMs),
          sys,
        });
      } catch (err) {
        return {
          kind: "error",
          message: err instanceof Error ? err.message : String(err),
        };
      }
    },
    [enabled, ensureClient, ensureRuntimeSession, ensureSelectedModel],
  );

  const getCommandCatalog =
    useCallback(async (): Promise<AgentCommandsCatalogResponse> => {
      if (!enabled) {
        throw new Error("dashboard transport disabled");
      }
      const client = await ensureClient();
      return client.request<AgentCommandsCatalogResponse>(
        "commands.catalog",
        {},
      );
    }, [enabled, ensureClient]);

  const runBackground = useCallback(
    async (text: string): Promise<{ taskId?: string; error?: string }> => {
      if (!enabled) return { error: "dashboard transport disabled" };
      try {
        const client = await ensureClient();
        const runtimeSessionId = await ensureRuntimeSession(client);
        const sessionId = await ensureSelectedModel(client, runtimeSessionId);
        let wireText = text;
        const generation = sendGenerationRef.current;
        for (;;) {
          const selected = [...selectedKnowledgeRef.current];
          const key = knowledgeKey(selected);
          const index = selected.length ? await window.hermesAPI.getKnowledgeIndex(selected) : "";
          if (generation !== sendGenerationRef.current) return { error: "Background send cancelled" };
          if (key !== knowledgeKey(selectedKnowledgeRef.current)) continue;
          if (selected.length && (typeof index !== "string" || !index.trim())) throw new Error("Knowledge index could not be loaded: selected bundles returned an empty index.");
          if (index) wireText = encodeKnowledgePrompt(text, index);
          break;
        }
        const r = await client.request<{ task_id?: string }>(
          "prompt.background",
          {
            session_id: sessionId,
            text: wireText,
            ...(profile && profile !== "default" ? { profile } : {}),
          },
        );
        return { taskId: r?.task_id };
      } catch (err) {
        return {
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
    [enabled, ensureClient, ensureRuntimeSession, ensureSelectedModel, profile],
  );

  const respondClarify = useCallback(
    async (
      requestId: string,
      answer: string,
      questionId?: string,
    ): Promise<boolean> => {
      if (!enabled) return false;
      try {
        const client = await ensureClient();
        await client.request("clarify.respond", {
          request_id: requestId,
          // Batch clarify: the gateway locks answers one question at a time, so
          // a question's `qid` must be echoed back as `question_id`. Omitting it
          // answers/cancels the request as a whole (the single-question shape).
          ...(questionId ? { question_id: questionId } : {}),
          answer,
        });
        // The turn resumes from the clarify answer; keep loading until the
        // next message.complete (mirrors sendMessage's clarify branch).
        pendingClarifyRequestIdRef.current = null;
        resetStallTimer();
        resetQuietFinalize();
        lastLocalActivityAtRef.current = Date.now();
        return true;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const activeTurn = activeTurnRef.current;
        if (activeTurn) activeTurn.status = "failed";
        setMessages((prev) => {
          const failedMessages = markActiveTurnFailed(
            prev,
            message,
            activeTurn,
          );
          messagesRef.current = failedMessages;
          return failedMessages;
        });
        activeTurnRef.current = null;
        setToolProgress(null);
        setIsLoading(false);
        return false;
      }
    },
    [
      enabled,
      ensureClient,
      resetStallTimer,
      resetQuietFinalize,
      setMessages,
      setIsLoading,
      setToolProgress,
    ],
  );

  const undoLastUser = useCallback(async (): Promise<boolean> => {
    if (!enabled) return false;
    const sessionId = runtimeSessionIdRef.current;
    if (!sessionId) return false;
    try {
      // Truncate the GATEWAY's live history first so the next prompt.submit
      // builds context WITHOUT the unsent message (skipping this re-sent the
      // "unsent" text into the model on every resend — the duplicate-resend
      // bug). Rejects when a turn is running; unsend only fires while idle.
      const client = await ensureClient();
      await client.request("session.undo", { session_id: sessionId });
      deliveredKnowledgeRef.current = null;
      return true;
    } catch {
      return false;
    }
  }, [enabled, ensureClient]);

  const abort = useCallback(() => {
    if (!enabled) return;
    clearProviderWait();
    clearStallTimer();
    sendGenerationRef.current++;
    // NOTE: do NOT close the `/model` control socket here. Closing it only
    // rejects OUR promise — the gateway still executes the switch, so the old
    // model could land AFTER the pick the user just made. The serialized queue
    // waits for that acknowledgement (bounded), then applies the newest
    // selection last, which is what keeps the manual pick authoritative.
    // THE interrupt guarantee: latch recovery OFF before anything else. A
    // failure that lands after this must never trigger an automatic
    // switch-and-resend — the app typing on the user's behalf after they
    // pressed stop is the one outcome that must be impossible.
    recoveryCancelledRef.current = true;
    const sessionId = runtimeSessionIdRef.current;
    // STOP receiving FIRST: close the shared streaming client so no late
    // events keep updating the transcript after the interrupt.
    const streaming = clientRef.current;
    if (streaming) {
      streaming.close();
      clientRef.current = null;
    }
    if (sessionId) {
      void (async () => {
        // Throwaway CONTROL connection: the user pressed STOP — we must NOT
        // re-arm the streaming channel. Connect fresh, send the interrupt,
        // close. A dead socket can never eat the interrupt again (the old
        // code sent it over the very WS it was about to close — and when
        // that socket was already closed the interrupt silently dropped,
        // hence the two-press bug).
        let ctrl: DashboardGatewayClient | null = null;
        try {
          const freshUrl = window.hermesAPI.freshDashboardWsUrl
            ? await window.hermesAPI.freshDashboardWsUrl(profile)
            : null;
          if (freshUrl) {
            ctrl = new DashboardGatewayClient({
              onEvent: () => undefined,
              onClose: () => undefined,
            });
            await ctrl.connect(freshUrl);
            await ctrl.request("session.interrupt", {
              session_id: sessionId,
            });
          }
        } catch {
          // Gateway unreachable — nothing is streaming anyway.
        } finally {
          ctrl?.close();
        }
      })();
    } else {
      // No runtime session here: the turn is running in ANOTHER process (an app
      // driving its own `hermes` run, the installed gateway, another window).
      // Our gateway cannot interrupt it — the only way to stop it is to end
      // that process, so ask before doing something destructive.
      const storedId = storedSessionIdRef.current;
      const api = window.hermesAPI;
      if (storedId && api?.getSessionTurnActivity && api.stopSessionTurn) {
        void (async () => {
          const activity = await api
            .getSessionTurnActivity(storedId)
            .catch(() => null);
          if (!activity?.active) return;
          const who = activity.holderPid
            ? `${activity.platform ?? "another process"}, pid ${activity.holderPid}`
            : activity.platform ?? "another process";
          const accepted = await appConfirm(
            `This turn is running in ${who}, outside this window, so it cannot be interrupted here.\n\n` +
              `End that process to stop the turn? The transcript is already saved; ` +
              `the other app may need to be restarted.`,
          );
          if (!accepted) {
            // Still running — put the live state back.
            beginForeignTurnRef.current();
            await reconcileForeignTailRef.current();
            return;
          }
          const result = await api.stopSessionTurn(storedId).catch(() => null);
          if (!result?.stopped) {
            beginForeignTurnRef.current();
            await reconcileForeignTailRef.current();
          }
        })();
      }
    }
    // Clear loading immediately — don't wait for the gateway to confirm.
    activeTurnRef.current = null;
    clearQuietFinalize();
    setIsLoading(false);
    lastLocalActivityAtRef.current = Date.now();
    setToolProgress(null);
  }, [clearProviderWait, clearQuietFinalize, enabled, ensureClient, profile, setIsLoading, setToolProgress]);

  /**
   * Run ONE recovery step: decide from the engine, switch the model if the
   * engine says so, then re-send the recovery prompt.
   *
   * Everything that could make this dangerous is gated here rather than in the
   * engine: the engine decides the SHAPE, this refuses to act when acting would
   * be wrong (interrupted, already fired this episode, nothing to send).
   */
  const runRecovery = useCallback(
    async (fromWedge: boolean, error?: string): Promise<void> => {
      // Interrupt is absolute — re-checked at the moment of action, not just
      // when the trigger fired, because the user may have pressed stop during
      // the async gap.
      const generation = sendGenerationRef.current;
      const cancelled = () => recoveryCancelledRef.current || generation !== sendGenerationRef.current;
      if (cancelled()) return;
      // One recovery per stuck episode.
      if (recoveryFiredForEpisodeRef.current || recoveryInFlightRef.current) return;
      // Only recover a turn we actually started.
      const original = originalPromptRef.current;
      if (!original) return;

      if (error && isPayloadOverflow(error)) {
        if (compactAttemptedRef.current) return;
        compactAttemptedRef.current = true;
        recoveryFiredForEpisodeRef.current = true;
        clearStallTimer();
        clearQuietFinalize();
        recoveryInFlightRef.current = true;
        try {
          const client = await ensureClient();
          if (cancelled()) return;
          const sessionId = runtimeSessionIdRef.current;
          if (!sessionId) return;
          // Official desktop compression action: replay only after committed success.
          const result = await client.request<{ status?: string; summary?: { aborted?: boolean } }>(
            "session.compress", { session_id: sessionId }, 660_000,
          );
          if (cancelled()) return;
          if (result?.status !== "compressed" || result.summary?.aborted) return;
          deliveredKnowledgeRef.current = null;
          recreateRuntimeSessionRef.current = false;
          await sendMessage(buildRecoveryPrompt(original), undefined, generation);
        } catch {
          // Keep the original failure visible; failed compression must not resend.
        } finally { recoveryInFlightRef.current = false; }
        return;
      }

      if (!fromWedge && (hasUnresolvedTool(messagesRef.current) || activeSubagents.length || childTurnRef.current === activeTurnRef.current && activeTurnRef.current)) return;
      recoveryInFlightRef.current = true;
      try {
      if (!fromWedge) {
        const client = await ensureClient();
        if (cancelled()) return;
        const sessionId = runtimeSessionIdRef.current;
        const verdict = sessionId ? await probeTurn(client.request.bind(client), sessionId) : "unknown";
        if (cancelled()) return;
        if (verdict !== "idle" && verdict !== "failed") {
          setProviderWait({ deadline: null });
          return;
        }
      }
      const action = nextRecoveryAction({
        state: {
          attempts: recoveryAttemptsRef.current,
          chainIndex: recoveryChainIndexRef.current,
          userCancelled: recoveryCancelledRef.current,
          firedForEpisode: recoveryFiredForEpisodeRef.current,
        },
        chain: fallbackChainRef.current,
        fromWedge: fromWedge || explicitModelLimit(error ?? ""),
      });
      if (action.kind === "give-up") return;
      recoveryFiredForEpisodeRef.current = true;
      recoveryAttemptsRef.current = action.attempt;

      if (action.kind === "switch-model") {
        // The switch itself lives with the model config (Chat owns it); the
        // transport only decides WHEN. Absent callback = no auto-switch, which
        // is the safe default for any caller that has not opted in.
        if (!onSwitchModel) return;
        try {
          await onSwitchModel(
            action.model.provider,
            action.model.model,
            action.model.baseUrl,
          );
        } catch {
          // Could not switch (unknown provider / bad URL). Do not send on a
          // model we failed to select — that would replay the prompt into the
          // same broken setup.
          return;
        }
        if (cancelled()) return;
        recoveryChainIndexRef.current += 1;
        // Announce only once the replay has verified the selected runtime.
      } else {
        onRecoveryNotice?.({ kind: "retried", attempt: action.attempt });
      }

      // The action may have been decided a moment ago; re-check before sending.
      if (cancelled()) return;
      recoveryInFlightRef.current = false;
      await sendMessage(buildRecoveryPrompt(original), undefined, generation,
        action.kind === "switch-model" ? () => onRecoveryNotice?.({
          kind: "switched", model: action.model.label || action.model.model,
        }) : undefined,
      );
      } finally { recoveryInFlightRef.current = false; }
    },
    [onRecoveryNotice, onSwitchModel, sendMessage, ensureClient, clearStallTimer, clearQuietFinalize, activeSubagents],
  );

  const switchProviderNow = useCallback(async (): Promise<void> => {
    if (switchingProviderRef.current || !providerWait || !originalPromptRef.current ||
        !onSwitchModel || !fallbackChainRef.current[recoveryChainIndexRef.current]) return;
    switchingProviderRef.current = true;
    const generation = ++sendGenerationRef.current;
    recoveryCancelledRef.current = true;
    const cancelled = () => generation !== sendGenerationRef.current;
    clearStallTimer();
    clearQuietFinalize();
    try {
      const client = await ensureClient();
      if (cancelled()) return;
      const sessionId = runtimeSessionIdRef.current;
      if (!sessionId || !await cancelTurn(client.request.bind(client), sessionId, cancelled)) return;
      if (cancelled()) return;
      childTurnRef.current = null;
      activeTurnRef.current = null;
      clearProviderWait();
      setIsLoading(false);
      setToolProgress(null);
      recoveryCancelledRef.current = false;
      recoveryFiredForEpisodeRef.current = false;
      await runRecovery(true);
    } catch {
      // Keep the recovery control visible; no confirmation means no replacement.
    } finally {
      switchingProviderRef.current = false;
    }
  }, [providerWait, onSwitchModel, ensureClient, clearStallTimer, clearQuietFinalize, clearProviderWait, runRecovery, setIsLoading, setToolProgress]);

  // Publish the implementation for the trigger sites declared earlier (the
  // stall watchdog and the fail path), which cannot reference it directly.
  useEffect(() => {
    runRecoveryRef.current = (fromWedge: boolean, error?: string): void => {
      void runRecovery(fromWedge, error);
    };
  }, [runRecovery]);

  /**
   * Subagent wedge watcher: a child that has been running a long time AND whose
   * tool progress has stopped advancing is wedged. Time alone is not enough —
   * a healthy 10-minute build must not be interrupted (see recoveryEngine).
   */
  useEffect(() => {
    if (!enabled || !active) return;
    if (activeSubagents.length === 0) {
      // Roster empty: drop stale tracking so a finished child's old timestamp
      // cannot later read as "quiet for ages".
      subagentWatchRef.current = initialSubagentWatch();
      return;
    }
    // Only meaningful while OUR turn is running.
    if (!activeTurnRef.current) return;
    const wedged = detectWedgedSubagent(
      subagentWatchRef.current,
      activeSubagents.map((c) => ({
        id: c.subagent_id,
        startedAt: c.started_at,
        toolCount: c.tool_count,
        lastTool: c.last_tool,
      })),
      Date.now(),
    );
    // No-progress heuristics cannot authorize replay while children may still work.
    if (wedged && !providerWait && !recoveryCancelledRef.current) setProviderWait({ deadline: null });
  }, [active, activeSubagents, enabled, providerWait]);

  useEffect(
    () => () => {
      clientRef.current?.close();
      clientRef.current = null;
    },
    [],
  );

  /** Immediately persist a session-scoped model override via config.set RPC.
   *  Called by handleSelectModel so the backend switches on pick, not on next send. */
  const applyModelOverride = useCallback(
    async (provider: string, model: string): Promise<void> => {
      if (!enabled) return;
      clearProviderWait();
      sendGenerationRef.current += 1;
      recoveryCancelledRef.current = true;
      recoveryFiredForEpisodeRef.current = true;
      const command = dashboardModelCommand(provider, model);
      if (!command) return;
      // This pick supersedes anything already queued. The epoch — not the send
      // generation — is what a queued application is checked against, so
      // interrupting a retrying turn cannot silently discard this selection.
      const epoch = ++modelSelectionEpochRef.current;
      applyingManualModelRef.current = true;
      observedRuntimeRef.current = null;
      runtimeCallbacksRef.current.onRuntimeModel?.(null);
      appliedModelRef.current = null;
      modelOptionsCacheRef.current = null;
      const attempt = async (attemptEpoch: number): Promise<void> => {
        try {
          const client = await ensureClient();
          let sessionId = runtimeSessionIdRef.current;
          if (!sessionId) {
            sessionId = await ensureRuntimeSession(client);
          }
          await ensureSelectedModel(client, sessionId, { cancelOnSendAbort: false });
        } catch (err) {
          // A newer pick owns the outcome; its own application reports failures.
          if (attemptEpoch !== modelSelectionEpochRef.current) return;
          const reason = err instanceof Error ? err.message : String(err);
          if (err instanceof ModelRouteUnverifiedError) onModelApplyWarning?.(reason);
          else onModelApplyError?.(`Could not switch to ${provider}/${model}: ${reason}`);
        } finally {
          appliedModelRef.current = null;
          modelOptionsCacheRef.current = null;
        }
      };
      try { await attempt(epoch); }
      finally { if (epoch === modelSelectionEpochRef.current) applyingManualModelRef.current = false; }
    },
    [enabled, ensureClient, ensureRuntimeSession, ensureSelectedModel, onModelApplyError, onModelApplyWarning],
  );

  return {
    canSwitchProvider: !!onSwitchModel && !!fallbackChainRef.current[recoveryChainIndexRef.current],
    getOnFinishActivity: () => ({
      busy: hasActiveSubagents() || !!providerWaitRef.current || !!providerWait ||
        recoveryInFlightRef.current || switchingProviderRef.current,
      cancelled: recoveryCancelledRef.current,
      revision: `${sendGenerationRef.current}:${streamRevisionRef.current}:${getSubagentRevision()}`,
    }),
    providerWait,
    switchProviderNow,
    activeSubagents,
    abort,
    enabled,
    sendMessage,
    respondClarify,
    undoLastUser,
    execSlash,
    getCommandCatalog,
    runBackground,
    applyModelOverride,
  };
}
