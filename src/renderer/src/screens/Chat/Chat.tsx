import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import toast from "react-hot-toast";
import { KNOWLEDGE_RENAMED, renameSelectedKnowledge, type KnowledgeRename } from "../Knowledge/knowledgeSelection";

import {
  Globe,
  ClipboardList,
  Hammer,
  SlidersHorizontal,
  Terminal,
  Eye,
  FolderSearch,
  History,
  FileText,
  Smartphone,
} from "lucide-react";
import { Spinner } from "../../assets/icons";

import { ChatInput, type ChatInputHandle } from "./ChatInput";
import { LocalSessionCounter } from "./LocalSessionCounter";
import { useSessionRefresh } from "./hooks/useSessionRefresh";
import {
  ON_FINISH_CHANGE_EVENT,
  isOnFinishArmed,
  migrateOnFinishSelection,
  readOnFinishSelection,
} from "./onFinish";
import { useOnFinishRunner } from "./useOnFinishRunner";
import { useSettledOnFinish } from "./useSettledOnFinish";
import { OnFinishChip } from "./OnFinishChip";
import { FloatingDialog } from "./FloatingDialog";
import { useWindowTerminalStyle } from "../../components/settings/windowTerminalStyle";

import { SpeedDialFAB } from "./SpeedDialFAB";
import type { TerminalDockHandle } from "../Command/TerminalDock";
import { TerminalDock } from "../Command/TerminalDock";

import { ChatEmptyState } from "./ChatEmptyState";

import { MessageList, PinnedMessagesBar, PinnedMessageReader } from "./MessageList";

import type { MessageListModel } from "./MessageList";

import { FileChangesDialog } from "./FileChangesDialog";
import { ToolFilePreview } from "./ToolFilePreview";
import { toolRequestKey } from "./toolFilePreviewModel";
import { VisualizationPreview } from "./ChatVisualizationPreview";
import { extractInlineVisualization, chooseSidePreview } from "./visualizationPreview";
import { useFilePreviewAgents } from "./useFilePreviewAgents";
import { useToolCallsAnimation } from "../../components/settings/toolCallsAnimation";
import { useInlineVisualizations } from "../../components/settings/inlineVisualizations";
import { FileChangeHistoryDialog } from "./FileChangeHistoryDialog";
import { SourceControlShortcut } from "./SourceControlShortcut";
import { ChatLogsDialog } from "./ChatLogsDialog";
import { AndroidLogcat } from "./AndroidLogcat";

import { ModelPicker } from "./ModelPicker";

import { ReasoningEffortPicker } from "./ReasoningEffortPicker";
import { setChatDisplayControls } from "./HistoryRow";
import { migratePlanMode, readPlanMode, writePlanMode } from "./planMode";
import {
  migratePinnedMessages,
  pinnedPreview,
  readPinnedMessages,
  writePinnedMessages,
  type PinnedMessageRef,
} from "./pinnedMessages";

import { ContextFolderChip } from "./ContextFolderChip";

import { forceReleaseAllReasoning } from "./reasoningStall";

import { WorktreePanel } from "./WorktreePanel";
import { RemoteFolderPicker } from "./RemoteFolderPicker";

import { WebPreviewPanel } from "./WebPreviewPanel";

import { useChatScroll } from "./hooks/useChatScroll";

import { ChatNavArrow, JumpToLatest } from "./ChatNavArrows";
import { LastPromptChip } from "./LastPromptChip";

import { useChatIPC } from "./hooks/useChatIPC";

import { useChatActions, parseBackgroundCommand } from "./hooks/useChatActions";

import {
  useModelConfig,
  effectiveOverrideBaseUrl,
  effectiveProviderForModel,
} from "./hooks/useModelConfig";

import { useFastMode } from "./hooks/useFastMode";

import { useReasoningEffort } from "./hooks/useReasoningEffort";

import { useLocalCommands } from "./hooks/useLocalCommands";

import {
  dashboardChatEnabledForConnection,
  estimateContextTokens,
  useDashboardChatTransport,
} from "./hooks/useDashboardChatTransport";

import { useI18n } from "../../components/useI18n";
import { matchesShortcut, shortcutLabel } from "../../utils/keyboardShortcuts";

import { buildChatTranscript } from "./transcriptUtils";

import { ConfigHealthBanner } from "../../components/ConfigHealthBanner";

import FollowUsModal from "../../components/FollowUsModal";

import type { Attachment } from "../../../../shared/attachments";

import type { SessionModelOverride } from "../../../../shared/model-override";

import type {
  ActiveTurn,
  ChatBubbleMessage,
  ChatMessage,
  FileChange,
  UsageState,
} from "./types";
import { buildSessionHandoff, type HandoffSessionContext } from "./sessionHandoff";
import { knowledgeChangeNotice } from "./hooks/knowledgeChange";
import { sessionStartKnowledge } from "../../components/settings/defaultKnowledge";
import { recoveryNoticeMessage } from "./recoveryEngine";

import type { ContextUsage } from "./ContextGauge";
import { ContextCompressionSettings } from "./ContextCompressionSettings";

import { contextWindowForModel } from "./contextWindows";

import { useUsageTracker } from "./hooks/useUsageTracker";

import { QueuedMessages } from "./QueuedMessages";

import { ProviderRetryStatus } from "./ProviderRetryStatus";
import { ChatTurnStatus } from "./ChatTurnStatus";
import { ChatSubagentPanel } from "./ChatSubagentPanel";
import { ChatSearch } from "./ChatSearch";

import { dbItemsToChatMessages,
  type DbHistoryItem, hasPendingToolInTail } from "./sessionHistory";

import { SLASH_COMMANDS, type SlashCommand } from "./slashCommands";

import { reconcileSlashCatalog } from "./slash/commandCatalog";

import {
  DESKTOP_SLASH_COMMANDS,
  LOCAL_DESKTOP_SLASH_COMMANDS,
} from "./slash/desktopCommands";

import type {
  AgentCommandsCatalogResponse,
  AgentSlashCommand,
} from "./slash/types";

interface QueuedMessage {
  text: string;

  attachments: Attachment[];
}

export type { ChatMessage } from "./types";

// A single shared AudioContext for the "agent finished" chime. Creating a new

// context per turn leaks them — Chromium caps concurrent contexts (~6) and

// never reclaims unclosed ones, after which construction throws and the chime

// silently dies. One lazily-created, reused context avoids the leak entirely.

let finishChimeCtx: AudioContext | null = null;

function playFinishChime(): void {
  try {
    finishChimeCtx ??= new AudioContext();

    const ctx = finishChimeCtx;

    // Autoplay policy may park the context as "suspended"; the user has been

    // interacting with the composer, so resuming is permitted.

    if (ctx.state === "suspended") void ctx.resume();

    const osc = ctx.createOscillator();

    const gain = ctx.createGain();

    osc.connect(gain);

    gain.connect(ctx.destination);

    osc.type = "sine";

    // Two quick ascending tones.

    osc.frequency.setValueAtTime(880, ctx.currentTime);

    osc.frequency.setValueAtTime(1100, ctx.currentTime + 0.08);

    gain.gain.setValueAtTime(0.12, ctx.currentTime);

    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.2);

    osc.start(ctx.currentTime);

    osc.stop(ctx.currentTime + 0.2);
  } catch {
    // AudioContext may be unavailable in some environments — ignore.
  }
}

interface ChatProps {
  /** Stable id for this conversation/run. One <Chat> is mounted per run; all

   *  remain mounted (background sessions) and only the active one is shown. */

  runId: string;

  /** Seed transcript when re-opening a session from history; empty for new chats. */

  initialMessages?: ChatMessage[];

  /** Gateway session id when resuming a known session; null for a new chat. */

  initialSessionId?: string | null;

  /** Persisted (possibly user-renamed) title; suppresses auto-title derivation. */

  initialTitle?: string;

  /** Workspace context folders to pre-attach when mounting. */

  initialContextFolders?: string[];
  initialModelOverride?: SessionModelOverride;
  initialKnowledgeBundles?: string[];

  /**
   * Oldest DB row id in `initialMessages`. Long sessions open on their newest
   * page, so older rows remain in state.db; "Show earlier" pages back from here.
   */

  initialOldestId?: number | null;

  /** True when the DB holds rows older than `initialMessages`. */

  initialHasMoreHistory?: boolean;

  /** Highest DB row id in `initialMessages`; seeds the refresh cursor. */

  initialNewestId?: number | null;

  /**
   * SUBAGENT watch window: this run is a delegated child session opened from
   * history. It attaches lazily so the gateway mirrors the child's live events
   * into it (see ChatRun.watchChild).
   */

  watchChild?: boolean;

  /**
   * READ-ONLY viewer: this run shows a transcript another writer owns (a
   * delegated child opened to watch). The composer is replaced by a notice so a
   * second client can never submit into a turn it does not own.
   */
  readOnly?: boolean;

  /** Open a subagent's own session in a new tab (subagent panel View button). */
  onOpenSubagent?: (sessionId: string) => void;

  /** Whether this run is the one currently shown (drives keyboard handlers). */

  active?: boolean;

  profile?: string;

  onSessionStarted?: () => void;

  onNewChat?: () => void;

  /** Start a FRESH session seeded with a handoff of this conversation's
   *  working state (last turns verbatim + outline of earlier prompts).
   *  Layout mints the new tab; Chat supplies the seed. */
  onNewSessionWithContext?: (
    seed: ChatMessage[],
    title: string,
    context?: HandoffSessionContext,
  ) => void;

  /** Optional callback to open Settings — from the config-health banner's

   *  "Show details" (no section) or a `/settings <section>` command, which

   *  passes the section name to scroll to. */

  onOpenDiagnose?: (section?: string) => void;

  /** Reports the agent generating state so the sidebar / active-sessions bar

   *  can show a spinner on each running session. */

  onLoadingChange?: (runId: string, loading: boolean) => void;

  /** Reports the gateway session id once known, so the parent can map

   *  runId ↔ sessionId (live re-attach, spinners, titles). */

  onSessionIdChange?: (runId: string, sessionId: string | null) => void;

  /** Reports the first user message as a best-effort conversation title. */

  onTitleChange?: (runId: string, title: string) => void;

  /** Resolved avatar/colour of `profile`, so idle agent avatars in the

   *  transcript show the agent's profile picture instead of the loading gif. */

  agentAppearance?: { color?: string | null; avatar?: string | null };
}

function Chat({
  runId,

  initialMessages,

  initialSessionId,

  initialTitle,

  initialContextFolders,
  initialModelOverride,
  initialKnowledgeBundles,

  initialOldestId,

  initialHasMoreHistory,

  initialNewestId,

  active = true,

  profile,

  onSessionStarted,

  onNewChat,

  onNewSessionWithContext,

  onOpenDiagnose,

  onLoadingChange,

  onSessionIdChange,

  onTitleChange,

  agentAppearance,

  watchChild,

  readOnly,

  onOpenSubagent,
}: ChatProps): React.JSX.Element {
  const { t } = useI18n();

  // Identity + appearance of the agent this conversation is with. Passed to the

  // transcript so idle avatars render the agent's profile picture (the loading

  // gif is only shown while a turn is generating).

  const agentAvatar = useMemo(
    () => ({
      name: profile ?? "default",

      color: agentAppearance?.color,

      avatar: agentAppearance?.avatar,
    }),

    [profile, agentAppearance?.color, agentAppearance?.avatar],
  );

  const [messages, setMessages] = useState<ChatMessage[]>(
    initialMessages ?? [],
  );

  // Backward paging: the oldest row currently loaded, and whether older rows
  // still exist in state.db. A long session opens on its newest page instead of
  // reading every row (measured ~450ms + 14MB on a 29k-row session), so the
  // transcript needs a way to walk back on demand.

  const oldestLoadedIdRef = useRef<number | null>(initialOldestId ?? null);

  const [hasMoreHistory, setHasMoreHistory] = useState(
    initialHasMoreHistory ?? false,
  );

  const [loadingEarlier, setLoadingEarlier] = useState(false);

  const [isLoading, setIsLoadingRaw] = useState(false);

  // Diagnostic: WHO flipped isLoading to false while the turn was active —

  // several call sites can do it (message.complete, quiet-finalize, stall

  // watchdog, clarify, legacy chat-done). The stack names the culprit for the

  // "spinner disappeared but the chat keeps streaming" report.

  const setIsLoading = useCallback((loading: boolean): void => {
    if (!loading && isLoadingRef.current) {
      console.info(
        "[loading-diag] isLoading -> false",

        new Error().stack?.split("\n").slice(1, 5).join("\n"),
      );
    }

    setIsLoadingRaw(loading);
  }, []);

  const isLoadingRef = useRef(false);

  // Settings → Notifications owns these switches (device-local, main-process
  // persisted). Read once, then follow live changes broadcast by the pane.
  const chimeEnabledRef = useRef(true);
  useEffect(() => {
    let cancelled = false;
    const apply = (prefs: { enabled: boolean; soundEnabled: boolean }): void => {
      chimeEnabledRef.current = prefs.enabled && prefs.soundEnabled;
    };
    void window.hermesAPI
      .getNotificationPrefs?.()
      .then((prefs) => {
        if (!cancelled) apply(prefs);
      })
      .catch(() => {
        /* Keep the shipped default when the bridge is unavailable. */
      });
    const onChange = (event: Event): void => {
      const detail = (event as CustomEvent<{ enabled: boolean; soundEnabled: boolean }>).detail;
      if (detail) apply(detail);
    };
    window.addEventListener("notification-prefs:changed", onChange);
    return () => {
      cancelled = true;
      window.removeEventListener("notification-prefs:changed", onChange);
    };
  }, []);

  useEffect(() => {
    isLoadingRef.current = isLoading;
  }, [isLoading]);

  useEffect(() => {
    onLoadingChange?.(runId, isLoading);
  }, [runId, isLoading, onLoadingChange]);

  // Desktop → Keep Awake: main holds the power-save blocker only while this
  // window reports real work, so an idle app never pins the machine awake.
  useEffect(() => {
    void window.hermesAPI.setKeepAwakeWorking?.(isLoading);
    return () => {
      if (isLoading) void window.hermesAPI.setKeepAwakeWorking?.(false);
    };
  }, [isLoading]);

  // Play a notification sound when the agent finishes responding

  const prevLoadingRef = useRef(isLoading);

  // Latest transcript, readable from the chime effect without adding `messages`
  // to its dep array (which must stay [isLoading] so the effect fires only on
  // the loading transition).
  const messagesForChimeRef = useRef(messages);
  messagesForChimeRef.current = messages;

  useEffect(() => {
    const wasLoading = prevLoadingRef.current;

    prevLoadingRef.current = isLoading;

    if (!wasLoading || isLoading) return;

    // Guard against a FALSE settle mid-turn. The transport can briefly flip
    // isLoading false between a first response and continued work (the model
    // writes interim text, then runs a tool). A still-pending tool means the
    // turn is alive, so this transition is not a real completion — do NOT chime,
    // and do NOT release the reasoning gates (which would reset the
    // thinking/tool timers mid-turn).
    if (hasPendingToolInTail(messagesForChimeRef.current)) return;

    // Agent just finished — play a short notification chime (shared context),
    // unless Settings → Notifications switched sounds off.
    if (chimeEnabledRef.current) playFinishChime();

    // Final safety net: the turn is PROVABLY over (isLoading flipped false),

    // so release every answer/tool gate unconditionally — covers any path

    // where the gate state could otherwise stay stuck. Reset on the next

    // send so the thought→response sequencing keeps working.

    forceReleaseAllReasoning();

  }, [isLoading]);

  const [hermesSessionId, setHermesSessionId] = useState<string | null>(
    initialSessionId ?? null,
  );

  // Surface the gateway session id upward whenever it resolves/changes.

  useEffect(() => {
    onSessionIdChange?.(runId, hermesSessionId);
  }, [runId, hermesSessionId, onSessionIdChange]);

  // A draft chat has no session id until its first turn, so the PLAN/BUILD
  // toggle writes under the run id. Once the session id exists, move that value
  // across and re-key future writes to the session (see planMode.ts).
  useEffect(() => {
    if (!hermesSessionId) return;

    if (planModeIdentityRef.current === hermesSessionId) return;

    migratePlanMode(planModeIdentityRef.current, hermesSessionId);

    planModeIdentityRef.current = hermesSessionId;
  }, [hermesSessionId]);

  // Same re-keying for pinned chat messages: pins made while this chat was a
  // draft live under the run id, so move them onto the session id before that
  // run id disappears with the tab.
  const pinnedIdentityRef = useRef<string>(initialSessionId ?? runId);
  useEffect(() => {
    if (!hermesSessionId) return;
    if (pinnedIdentityRef.current === hermesSessionId) return;
    migratePinnedMessages(pinnedIdentityRef.current, hermesSessionId);
    pinnedIdentityRef.current = hermesSessionId;
  }, [hermesSessionId]);

  // Same re-keying for the On-Finish queue: it was written under the run id
  // while this chat was still a draft, so move it to the session id. Without
  // this the queue would be orphaned under a run id that disappears with the
  // tab, and the user would lose their selection on the first turn.
  useEffect(() => {
    if (!hermesSessionId) return;
    if (onFinishIdentityRef.current === hermesSessionId) return;
    migrateOnFinishSelection(onFinishIdentityRef.current, hermesSessionId);
    onFinishIdentityRef.current = hermesSessionId;
    // Re-read so the chip and dock reflect the migrated queue immediately.
    setOnFinishSelected(readOnFinishSelection(hermesSessionId));
  }, [hermesSessionId]);

  // Best-effort title from the first user bubble (for the active-sessions bar).

  // Suppressed when a persisted title was restored (e.g. user-renamed) — the

  // auto-derived first-message title must not clobber it on reopen.

  const reportedTitleRef = useRef(false);

  useEffect(() => {
    if (reportedTitleRef.current) return;

    if (initialTitle) {
      reportedTitleRef.current = true;

      return;
    }

    const firstUser = messages.find(
      (m) => m.role === "user" && "content" in m && m.content.trim(),
    );

    if (firstUser && "content" in firstUser) {
      reportedTitleRef.current = true;

      onTitleChange?.(runId, firstUser.content.slice(0, 60));
    }
  }, [runId, messages, onTitleChange, initialTitle]);

  const [toolProgress, setToolProgress] = useState<string | null>(null);

  const [displayControlsOpen, setDisplayControlsOpen] = useState(false);
  const [showAllThoughts, setShowAllThoughts] = useState(false);
  const [showAllTools, setShowAllTools] = useState(false);
  const [toolCallsAnimation] = useToolCallsAnimation();
  const [inlineVisualizations] = useInlineVisualizations();
  // Which surface owns the right rail when both are available. `null` keeps
  // the automatic choice: files while a turn runs, the visualization after.
  const [sidePreviewChoice, setSidePreviewChoice] = useState<
    "files" | "visualization" | null
  >(null);
  const [dismissedVisualization, setDismissedVisualization] = useState<
    string | null
  >(null);
  const [dismissedFilesPreview, setDismissedFilesPreview] = useState<string | null>(null);
  // In-chat search (floating find bar next to the display controls).
  const [chatSearchOpen, setChatSearchOpen] = useState(false);
  // Message the search wants brought into the rendered window.
  const [searchRevealId, setSearchRevealId] = useState<string | null>(null);
  const [searchPage, setSearchPage] = useState<ChatMessage[] | null>(null);
  const searchNavigationRef = useRef(0);
  const searchSessionId = hermesSessionId ?? initialSessionId ?? null;
  useEffect(() => {
    searchNavigationRef.current++;
    setSearchPage(null);
    setSearchRevealId(null);
  }, [searchSessionId, chatSearchOpen]);
  const searchHistory = useCallback(async (query: string) => {
    if (!searchSessionId) return [];
    const rows = await window.hermesAPI.searchSessionHistory(searchSessionId, query);
    return dbItemsToChatMessages(rows as DbHistoryItem[]);
  }, [searchSessionId]);
  const revealSearchMessage = useCallback((id: string) => {
    const request = ++searchNavigationRef.current;
    setSearchRevealId(id);
    if (messagesRef.current.some((message) => message.id === id)) {
      setSearchPage(null);
      return;
    }
    const storedId = /^db-(?:r-|tr-|tc-|clarify-)?(\d+)/.exec(id)?.[1];
    if (!searchSessionId || !storedId) return;
    void window.hermesAPI.getSessionMessagesBefore(searchSessionId, Number(storedId) + 1, 40).then((page) => {
      if (request !== searchNavigationRef.current) return;
      setSearchPage(dbItemsToChatMessages(page.items as DbHistoryItem[]));
    }).catch(() => {
      if (request === searchNavigationRef.current) setSearchPage(null);
    });
  }, [searchSessionId]);

  const [usage, setUsage] = useState<UsageState | null>(null);

  // Long-lived usage log: every usage update (from either the local CLI

  // transport or the dashboard/gateway transport) appends a record to a

  // localStorage-backed history. The Usage page reads the same store.

  const usageTracker = useUsageTracker();

  const [dragActive, setDragActive] = useState(false);

  const [remoteMode, setRemoteMode] = useState(false);

  // File-changes dialog: non-null = open with the given changes. Feeds the

  // per-turn FileChangesRow chip only — the in-bubble badge was removed.

  const [fileChangeHistoryOpen, setFileChangeHistoryOpen] = useState(false);
  const [logsModalOpen, setLogsModalOpen] = useState(false);
  const [logcatOpen, setLogcatOpen] = useState(false);
  const [fileChangesOpen, setFileChangesOpen] = useState<{ changes: FileChange[]; summaryId?: string } | null>(
    null,
  );

  const [connectionMode, setConnectionMode] = useState<
    "local" | "remote" | "ssh"
  >("local");

  const [chatTransportPreference, setChatTransportPreference] = useState<
    "auto" | "dashboard" | "legacy"
  >("auto");

  const [connectionModeLoaded, setConnectionModeLoaded] = useState(false);

  // Working folder bound to this conversation (issue #27). Per-conversation;

  // persisted per session so a re-opened conversation restores its folder, and

  // reset on new chat below.

  const [contextFolders, setContextFolders] = useState<string[]>(
    initialContextFolders ?? [],
  );

  const [attachedKnowledgeBundles, setAttachedKnowledgeBundles] = useState<
    string[]
  >(() =>
    sessionStartKnowledge(initialSessionId, initialKnowledgeBundles),
  );

  // PLAN / BUILD mode toggle. Persisted PER SESSION so a re-opened

  // conversation restores its own mode and toggling it never affects another

  // open session (see planMode.ts). When PLAN, write/exec tool.start events are

  // blocked live by the transport, and the legacy transport also injects a

  // system instruction.

  // Identity the mode is stored under: the session id when known, else the run

  // id (a new chat has no session id until its first turn).

  const planModeIdentityRef = useRef<string>(initialSessionId ?? runId);

  const [planMode, setPlanMode] = useState<boolean>(() =>
    readPlanMode(initialSessionId ?? runId),
  );

  // ── On-Finish: auto-run the ticked commands after every completed turn ──
  // The SELECTION is the single source of truth: an ordered id list persisted
  // in localStorage and edited from the On-Finish chip's dropdown (and mirrored
  // on the Commands page). ARMED is DERIVED from it — a non-empty queue means
  // armed — so "armed but nothing ticks" cannot happen.
  //
  // PER SESSION: the queue is keyed by this chat's identity, mirroring
  // planMode. A new chat has no session id until its first turn, so it is keyed
  // by runId and MIGRATED when the session id arrives (see the effect below) —
  // otherwise every new chat would share one queue and silently arm each other.
  const onFinishIdentityRef = useRef<string>(initialSessionId ?? runId);
  const [onFinishSelected, setOnFinishSelected] = useState<string[]>(() =>
    readOnFinishSelection(initialSessionId ?? runId),
  );
  const onFinishArmed = isOnFinishArmed(onFinishSelected);
  // Commands are read fresh on each finish so Commands-page edits apply without
  // remounting the chat.
  const onFinishDockRef = useRef<TerminalDockHandle | null>(null);
  const [windowTerminalStyle] = useWindowTerminalStyle();
  // The terminal dialog is opened from the composer toolbar or Ctrl/Cmd+T.
  // Keep state so opening can trigger a refit — see below.
  const [onFinishDockOpen, setOnFinishDockOpen] = useState(false);
  /**
   * Latched once the dialog has been opened at least once.
   *
   * xterm is permanent once created, so the dialog must not unmount after the
   * first open (that would dispose the terminal). But mounting it on EVERY
   * chat would create xterm instances for users who never open it, so the
   * mount is deferred until first use and then kept.
   */
  const [onFinishEverOpened, setOnFinishEverOpened] = useState(false);
  // Arming also mounts it (hidden): the runner attaches its ptys through the
  // dock ref, so a never-opened dock would drop every On-Finish run's tab/output.
  useEffect(() => {
    if (onFinishDockOpen || onFinishArmed) setOnFinishEverOpened(true);
  }, [onFinishDockOpen, onFinishArmed]);

  // Re-fit when the dialog opens. xterm measures ~zero while hidden, so
  // without this the first output after reopening wraps at the wrong column
  // count until something else resizes the window.
  useEffect(() => {
    if (!onFinishDockOpen) return;
    onFinishDockRef.current?.refit();
  }, [onFinishDockOpen]);

  // NOTE: the dialog is deliberately NOT collapsed when the queue disarms. The
  // terminal is a general tool, independent of On-Finish, so closing it on
  // disarm would yank an open terminal away mid-use.

  const attachOnFinishSession = useCallback(
    (id: string, title: string): void => {
      onFinishDockRef.current?.attachSession(id, title);
    },
    [],
  );
  const getOnFinishTerminals = useCallback(() => onFinishDockRef.current?.getLiveSessions() ?? [], []);
  const onFinishRunner = useOnFinishRunner(attachOnFinishSession, getOnFinishTerminals);



  /**
   * New terminal from the dialog's "+" button.
   *
   * Was passed as `() => undefined`, so the button silently did nothing — no
   * session was ever created and no tab appeared. This is the real
   * implementation, mirroring the Commands page: create the pty in the main
   * process, then attach it so a tab shows up.
   */
  const onFinishCreatingRef = useRef(false);
  const handleNewOnFinishSession = useCallback(
    (options?: { reuseExisting?: boolean }): void => {
      if (onFinishCreatingRef.current) return;
      onFinishCreatingRef.current = true;
      void (async () => {
        try {
          // Spawn in the chat's project folder when it has one, so the terminal
          // opens where the work actually is instead of the Hermes home dir.
          // `contextFolders[0]` is the active context folder (see ContextFolderChip).
          const cwd = (contextFolders[0] ?? "").trim();
          const dock = onFinishDockRef.current;
          // One terminal per directory ONLY for the automatic spawn: opening the
          // dock should not pile up copies, but an explicit "+" must always give
          // the user a new shell in the same project.
          if (options?.reuseExisting && cwd) {
            const existing = dock?.findSessionByCwd(cwd);
            if (existing) {
              dock?.focusSession(existing);
              return;
            }
          }
          const { id } = await window.hermesAPI.terminalCreate({
            cwd,
            cols: 80,
            rows: 24,
          });
          dock?.attachSession(
            id,
            cwd
              ? cwd.split(/[\\/]/).filter(Boolean).pop() || "Terminal"
              : "Terminal",
            cwd || undefined,
          );
        } catch {
          // Surface it: silently swallowing was how this button appeared broken.
          toast.error("Failed to start terminal session.");
        } finally {
          onFinishCreatingRef.current = false;
        }
      })();
    },
    [contextFolders],
  );

  // The chip's dropdown owns selection edits. It lives in this same tree, so it
  // cannot raise a `storage` event (those only fire cross-document) — instead
  // the chip dispatches a CustomEvent and we re-read.
  //
  // SCOPE-FILTERED: the event carries the scope it was written for, and a chat
  // only reacts to its OWN scope. Without this, editing the queue in one chat
  // would rewrite every other open chat's chip state — the same cross-session
  // bleed the per-session queue exists to prevent.
  useEffect(() => {
    const syncSelection = (event: Event): void => {
      const detail = (event as CustomEvent<{ scope?: string }>).detail;
      if (detail?.scope && detail.scope !== onFinishIdentityRef.current) return;
      setOnFinishSelected(readOnFinishSelection(onFinishIdentityRef.current));
    };
    window.addEventListener(ON_FINISH_CHANGE_EVENT, syncSelection);
    return () =>
      window.removeEventListener(ON_FINISH_CHANGE_EVENT, syncSelection);
  }, []);
  const togglePlanMode = useCallback(() => {
    setPlanMode((prev) => {
      const next = !prev;

      // Persist against THIS conversation's identity (session id once known,
      // else the run id for a draft). A global key made PLAN leak into every
      // other open session -- see planMode.ts.
      writePlanMode(planModeIdentityRef.current, next);

      return next;
    });
  }, []);

  // Gate folder persistence until the stored value for a resumed session has

  // been loaded — otherwise the initial null would overwrite the saved folder

  // before the load resolves. A brand-new chat (no initialSessionId) has

  // nothing to load, so it starts unblocked.

  const contextFolderLoadedRef = useRef<boolean>(!initialSessionId);

  // Restore the folder linked to a resumed session (once, on mount).

  useEffect(() => {
    if (!initialSessionId) return;

    let cancelled = false;

    void (async () => {
      try {
        const folders =
          await window.hermesAPI.getSessionContextFolder(initialSessionId);

        if (!cancelled && folders && folders.length > 0)
          setContextFolders(folders);
      } catch {
        /* best-effort — a missing folder just leaves the session unlinked */
      } finally {
        if (!cancelled) contextFolderLoadedRef.current = true;
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [initialSessionId]);

  // Load attached knowledge bundles for this session

  useEffect(() => {
    if (!hermesSessionId) {
      return;
    }

    try {
      const raw = localStorage.getItem(
        `hermes.session.knowledge.${hermesSessionId}`,
      );

      if (raw) {
        setAttachedKnowledgeBundles(JSON.parse(raw));
      } else {
        // If bundles were attached during a new chat before hermesSessionId was assigned,

        // persist them under the new session ID so they don't auto-reset to empty.

        setAttachedKnowledgeBundles((prev) => {
          // Persist defaults for a brand-new chat even when the user cleared
          // them, so reopening that session never re-applies the defaults.
          if (prev.length > 0 || !initialSessionId) {
            try {
              localStorage.setItem(
                `hermes.session.knowledge.${hermesSessionId}`,

                JSON.stringify(prev),
              );
            } catch {
              /* ignore */
            }
          }

          return prev;
        });
      }
    } catch {
      /* ignore */
    }
  }, [hermesSessionId]);

  useEffect(() => {
    const renamed = (event: Event): void => {
      const change = (event as CustomEvent<KnowledgeRename>).detail;
      setAttachedKnowledgeBundles((names) => renameSelectedKnowledge(names, change));
    };
    window.addEventListener(KNOWLEDGE_RENAMED, renamed);
    return () => window.removeEventListener(KNOWLEDGE_RENAMED, renamed);
  }, []);

  const handleToggleKnowledgeBundle = useCallback(
    (bundleName: string) => {
      setAttachedKnowledgeBundles((prev) => {
        const next = prev.includes(bundleName)
          ? prev.filter((b) => b !== bundleName)
          : [...prev, bundleName];

        if (hermesSessionId) {
          try {
            localStorage.setItem(
              `hermes.session.knowledge.${hermesSessionId}`,

              JSON.stringify(next),
            );
          } catch {
            /* ignore */
          }
        }

        return next;
      });
    },

    [hermesSessionId],
  );

  useEffect(() => {
    // No hermesSessionId gate: a folder picked on a sessionless blank tab must

    // still propagate (sessionId: null) so the title-bar search / Find-in-Files

    // can adopt it. Listeners scope by session id, so null only matches the

    // active tab that also has no session yet.

    if (!contextFolderLoadedRef.current) return;

    const payload = {
      sessionId: hermesSessionId,

      folders: contextFolders,
    };

    const broadcast = (): void => {
      window.dispatchEvent(
        new CustomEvent("hermes-session-context-folder-changed", {
          detail: payload,
        }),
      );
    };

    if (!hermesSessionId) {
      broadcast();

      return;
    }

    void window.hermesAPI

      .setSessionContextFolder(hermesSessionId, contextFolders)

      .then(broadcast)

      .catch(() => {
        /* best-effort sidebar refresh signal */
      });
  }, [hermesSessionId, contextFolders]);

  // Whether the worktree panel is visible (only applies when folders are set)

  // Default false so the panel doesn't open automatically and interfere with scrolling

  const [worktreeVisible, setWorktreeVisible] = useState<boolean>(false);
  // A folder the explorer was explicitly pointed at (File > Open Folder, or a
  // directory picked in the top search bar). Distinct from `contextFolders`,
  // which is the SESSION's context: pointing the explorer at a folder must not
  // silently retarget the agent's context. Cleared when the dialog closes so
  // the next open shows the session folders again.
  const [explorerFocusFolder, setExplorerFocusFolder] = useState<string | null>(
    null,
  );

  const [folderPickerOpen, setFolderPickerOpen] = useState<boolean>(false);

  const [webPreviewVisible, setWebPreviewVisible] = useState<boolean>(false);
  /**
   * Latched once each panel has been opened at least once.
   *
   * Both dialogs stay mounted after first use so their contents survive being
   * closed (the webview keeps its page and history; the file tree keeps its
   * expanded folders). Mounting them eagerly would do that work for users who
   * never open them.
   */
  const [webPreviewEverOpened, setWebPreviewEverOpened] = useState(false);
  const [worktreeEverOpened, setWorktreeEverOpened] = useState(false);
  useEffect(() => {
    if (webPreviewVisible) setWebPreviewEverOpened(true);
  }, [webPreviewVisible]);
  useEffect(() => {
    if (worktreeVisible) setWorktreeEverOpened(true);
  }, [worktreeVisible]);

  // A folder picked elsewhere (the top search bar's directory results) opens
  // the explorer POINTED AT that folder. Deliberately only sets the explorer's
  // focus folder, never `contextFolders` — browsing a folder is not the same as
  // attaching it to the session. `worktreeEverOpened` is set through
  // `worktreeVisible` below.
  useEffect(() => {
    const onOpenFolder = (e: Event): void => {
      const detail = (e as CustomEvent<string | { path?: string }>).detail;
      const path =
        typeof detail === "string" ? detail : (detail?.path ?? "");
      if (!path) return;
      setExplorerFocusFolder(path);
      setWorktreeVisible(true);
    };
    window.addEventListener("hermes-open-folder-in-explorer", onOpenFolder);
    return () =>
      window.removeEventListener("hermes-open-folder-in-explorer", onOpenFolder);
  }, []);

  const [webPreviewUrl, setWebPreviewUrl] =
    useState<string>("https://google.com");

  // Explicit session-scoped model override — set only when the user picks

  // from the chat-screen picker (persist:false). Undefined until then so the

  // TUI gateway bypass in sendMessageViaBestApi is not triggered for normal

  // chats where the user never changed the model (issue #688).

  const [sessionModelOverride, setSessionModelOverride] = useState<
    SessionModelOverride | undefined
  >(initialModelOverride);
  const [runtimeModel, setRuntimeModel] = useState<{ provider: string; model: string } | null>(null);
  useEffect(() => { setRuntimeModel(null); }, [hermesSessionId, profile]);

  const sessionModelOverrideRef = useRef<SessionModelOverride | undefined>(
    initialModelOverride,
  );

  const sessionModelOverrideLoadedRef = useRef<boolean>(!initialSessionId);

  const dragCounter = useRef(0);

  const chatInputRef = useRef<ChatInputHandle>(null);

  const queueRef = useRef<QueuedMessage[]>([]);

  const [queuedMessages, setQueuedMessages] = useState<QueuedMessage[]>([]);

  const activeTurnRef = useRef<ActiveTurn | null>(null);

  const dashboardChatEnabled = dashboardChatEnabledForConnection(
    import.meta.env.VITE_HERMES_DESKTOP_DASHBOARD_CHAT,

    connectionModeLoaded,

    connectionMode,

    chatTransportPreference,
  );

  useEffect(() => {
    let cancelled = false;

    const loadConnectionConfig = async (): Promise<void> => {
      try {
        const conn = await window.hermesAPI.getConnectionConfig();

        let remoteAuthMode = conn.remoteAuthMode ?? "auto";

        if (conn.mode === "remote" && conn.remoteUrl.trim()) {
          try {
            remoteAuthMode = (
              await window.hermesAPI.probeRemoteAuthMode(conn.remoteUrl)
            ).authMode;
          } catch {
            // Keep stored transport choice when public status is unreachable.
          }
        }

        if (!cancelled) {
          setConnectionMode(conn.mode);

          setRemoteMode(conn.mode !== "local");

          setChatTransportPreference(
            conn.mode === "local"
              ? (conn.localChatTransport ?? "auto")
              : conn.mode === "ssh"
                ? (conn.sshChatTransport ?? "auto")
                : remoteAuthMode === "oauth"
                  ? "dashboard"
                  : (conn.remoteChatTransport ?? "auto"),
          );
        }
      } catch {
        if (!cancelled) {
          setConnectionMode("ssh");

          setRemoteMode(true);

          setChatTransportPreference("legacy");
        }
      } finally {
        if (!cancelled) setConnectionModeLoaded(true);
      }
    };

    void loadConnectionConfig();

    const unsubscribe = window.hermesAPI.onConnectionConfigChanged((conn) => {
      setConnectionModeLoaded(true);

      setConnectionMode(conn.mode);

      setRemoteMode(conn.mode !== "local");

      setChatTransportPreference(
        conn.mode === "local"
          ? (conn.localChatTransport ?? "auto")
          : conn.mode === "ssh"
            ? (conn.sshChatTransport ?? "auto")
            : conn.remoteAuthMode === "oauth"
              ? "dashboard"
              : (conn.remoteChatTransport ?? "auto"),
      );
    });

    return (): void => {
      cancelled = true;

      unsubscribe();
    };
  }, []);

  const {
    containerRef,
    contentRef,
    bottomRef,
    jumpToPresent,
    scrolledUpAtom,
    stopFollow,
  } = useChatScroll(messages);

  // Phase 2: scroll ownership moved to use-stick-to-bottom (official). The

  // virtual window's MessageListModel is now stale during the transition.

  // Chat.tsx keeps the ref shape so ChatNavArrow still compiles, but the real

  // pinned/follow behavior is `useStickToBottom.isAtBottom`.

  const messageListModelRef = useRef<MessageListModel | null>(null);

  const modelConfig = useModelConfig(profile);

  const chatCurrentModel =
    sessionModelOverride?.model ?? modelConfig.currentModel;

  const chatCurrentProvider =
    sessionModelOverride?.provider ?? modelConfig.currentProvider;

  const chatCurrentBaseUrl =
    sessionModelOverride?.baseUrl ?? modelConfig.currentBaseUrl;

  const chatDisplayModel = sessionModelOverride
    ? modelConfig.modelGroups
        .flatMap((group) => group.models)
        .find(
          (model) =>
            model.provider === sessionModelOverride.provider &&
            model.model === sessionModelOverride.model &&
            (model.baseUrl || "") === (sessionModelOverride.baseUrl || ""),
        )?.label ||
      sessionModelOverride.model.split("/").pop() ||
      sessionModelOverride.model
    : modelConfig.displayModel;

  const { recordUsage } = usageTracker;
  // Record transport events, not context-gauge renders. The old effect lost
  // resumed first turns and rapid completions, and mixed legacy deltas with
  // dashboard session totals. Each transport now supplies the correct delta.
  const handleUsage = useCallback((entry: UsageState, sourceId?: string) => {
    if (entry.promptTokens === 0 && entry.completionTokens === 0) return;
    recordUsage({
      provider: runtimeModel?.provider || chatCurrentProvider || "default",
      model: runtimeModel?.model || chatCurrentModel || "unknown",
      inputTokens: entry.promptTokens,
      outputTokens: entry.completionTokens,
      totalTokens: entry.promptTokens + entry.completionTokens,
      contextTokens: entry.contextEstimated ? undefined : entry.contextTokens,
      contextMax: entry.contextWindowTokens,
      cost: entry.cost,
      sourceId,
    });
  }, [recordUsage, runtimeModel, chatCurrentProvider, chatCurrentModel]);

  // Restore the model/provider linked to a resumed session. The saved value is

  // applied only to this chat's local picker state (`persist:false`) so it never

  // rewrites the global config.yaml default.

  useEffect(() => {
    if (!initialSessionId) return;

    let cancelled = false;

    void (async () => {
      try {
        const override =
          await window.hermesAPI.getSessionModelOverride(initialSessionId);

        if (!cancelled && override) {
          setSessionModelOverride(override);

          await modelConfig.selectModel(
            override.provider,

            override.model,

            override.baseUrl,

            { persist: false },
          );
        }
      } catch {
        /* best-effort — sessions without a saved pick use the global default */
      } finally {
        if (!cancelled) sessionModelOverrideLoadedRef.current = true;
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [initialSessionId, modelConfig.selectModel]);

  // Persist the chat-local model/provider once a session exists. This stores

  // only routing identity, never API keys, and is gated so a resumed session's

  // initial undefined state cannot erase its saved model before restore.

  useEffect(() => {
    if (!hermesSessionId || !sessionModelOverrideLoadedRef.current) return;

    void window.hermesAPI.setSessionModelOverride(
      hermesSessionId,

      sessionModelOverride ?? null,
    );
  }, [hermesSessionId, sessionModelOverride]);

  const {
    fastMode,

    toggle: toggleFastMode,

    set: setFastTier,
  } = useFastMode(profile);

  const { reasoningEffort, setReasoningEffort } = useReasoningEffort(profile, hermesSessionId, runId);

  // Pre-send readiness — fail-open check that disables Send + shows

  // an inline banner when the desktop can predict that the gateway

  // will reject the request (e.g. provider configured but its API

  // key is missing from .env). Re-runs on profile/model/baseUrl

  // change so the banner reflects the current state.

  const [readiness, setReadiness] = useState<{
    ok: boolean;

    code?: string;

    message?: string;

    fixLocation?: string;

    expectedEnvKey?: string;
  }>({ ok: true });

  useEffect(() => {
    let cancelled = false;

    (async (): Promise<void> => {
      try {
        const r = await window.hermesAPI.validateChatReadiness(profile);

        if (!cancelled) setReadiness(r);
      } catch {
        // Fail open on IPC error — never block Send on validation failure

        if (!cancelled) setReadiness({ ok: true });
      }
    })();

    return (): void => {
      cancelled = true;
    };
  }, [profile, chatCurrentModel, chatCurrentProvider, chatCurrentBaseUrl]);

  // Authoritative context-window size for the active model, resolved from the

  // provider's /models catalogue (issue #597). Null until/unless the provider

  // advertises it — the gauge then falls back to the static heuristic.

  const [realContextWindow, setRealContextWindow] = useState<number | null>(
    null,
  );

  useEffect(() => {
    let cancelled = false;

    setRealContextWindow(null);

    if (!chatCurrentModel) return;

    window.hermesAPI

      .getModelContextWindow(
        chatCurrentProvider,

        chatCurrentModel,

        chatCurrentBaseUrl,

        profile,
      )

      .then((w) => {
        if (!cancelled && typeof w === "number" && w > 0) {
          setRealContextWindow(w);
        }
      })

      .catch(() => {
        /* fall back to heuristic */
      });

    return (): void => {
      cancelled = true;
    };
  }, [profile, chatCurrentModel, chatCurrentProvider, chatCurrentBaseUrl]);

  const visibleSessionScopeId = hermesSessionId ?? null;

  // Attach the preview to the tab bar: Layout opens (or focuses) a web tab.
  const openWebPreviewInTab = useCallback((url: string): void => {
    window.dispatchEvent(
      new CustomEvent("hermes-open-web-preview", { detail: url }),
    );
    setWebPreviewVisible(false);
  }, []);

  useChatIPC({
    runId,

    sessionScopeId: visibleSessionScopeId,

    initialLastSyncedId: initialNewestId ?? null,
    onUsage: handleUsage,

    setMessages,

    setHermesSessionId,

    setToolProgress,

    setIsLoading,

    setUsage,

    activeTurnRef,
  });

  // No parent-driven reset effects: each run is its own <Chat key={runId}>

  // instance. A new chat is a fresh mount, and switching sessions just flips

  // which mounted instance is shown — local state (session id, context folder,

  // queue) belongs to this run and persists while it streams in the background.

  // When this run becomes the active tab, jump to the present (latest message).

  // Each run's <Chat> stays mounted while hidden, so the one-time mount snap in

  // useChatScroll does NOT re-fire on tab switch — without this a conversation

  // opened in the background lands wherever it was scrolled, not at the bottom.

  const wasActiveRef = useRef(active);

  useLayoutEffect(() => {
    const wasActive = wasActiveRef.current;

    wasActiveRef.current = active;

    if (active && !wasActive) {
      // The pane flips `display:none → flex` on activation. useLayoutEffect

      // snaps BEFORE paint so the tab never blinks at the stale (pre-hide)

      // scroll position; jumpToPresent's rAF/timeout retrials then ride out

      // late layout. Force=true so a transient stale-max read during a

      // processing stream can't flip the pinned flag and abort the settle.

      return jumpToPresent(true);
    }

    return undefined;
  }, [active, jumpToPresent]);

  // Cmd/Ctrl+T toggles the terminal; Cmd/Ctrl+N starts a new chat. Only the
  // active (visible) run handles shortcuts, avoiding parallel actions from
  // mounted background Chats.

  useEffect(() => {
    if (!active) return;

    function onKey(e: KeyboardEvent): void {
      if (matchesShortcut(e, "toggleTerminal")) {
        if (e.repeat) return;
        e.preventDefault();
        setOnFinishDockOpen((open) => !open);
      } else if (matchesShortcut(e, "newChat")) {
        e.preventDefault();
        onNewChat?.();
      }
    }

    window.addEventListener("keydown", onKey);

    return () => window.removeEventListener("keydown", onKey);
  }, [active, onNewChat]);

  // Listen for in-app link clicks to load in the split-screen Web Preview panel

  useEffect(() => {
    if (!active) return;

    const handleNavigate = (e: Event): void => {
      const customEvent = e as CustomEvent<string>;

      const url = customEvent.detail;

      if (url) {
        setWebPreviewUrl(url);

        setWebPreviewVisible(true);
      }
    };

    document.addEventListener("web-preview:navigate", handleNavigate);

    return () => {
      document.removeEventListener("web-preview:navigate", handleNavigate);
    };
  }, [active]);

  // "Copy entire chat" context-menu items (issue #298) — serialise the whole

  // conversation in the requested format and copy it. A ref keeps the latest

  // messages without re-registering the IPC listener on every chunk.

  const { refreshing, refresh: refreshSession } = useSessionRefresh(
    hermesSessionId,
    isLoading || loadingEarlier,
    messages,
    setMessages,
    () => {
      setHasMoreHistory(false);
      oldestLoadedIdRef.current = null;
    },
  );
  const messagesRef = useRef(messages);

  /**
   * Run the SAME refresh the DB button runs, automatically, once when a session
   * opens.
   *
   * Session open uses a deliberately cheap path: `getSessionMessagesBefore`
   * reads only the NEWEST PAGE (a full read is ~450ms of blocking SQLite and
   * ~14MB across IPC on a 29k-row session), and the startup-preload fast path
   * reads nothing at all. That left the transcript as whatever was loaded at
   * open time, and hidden staleness cleared only when the user pressed the DB
   * refresh button. One full `getSessionMessages` pass on open is the stronger,
   * more reliable source of truth.
   *
   * Guarded per session id so it fires ONCE per open — `refreshSession` is
   * recreated whenever `messages` changes, so without the ref this would re-run
   * on every streamed chunk. It self-skips while a turn is loading
   * (`useSessionRefresh` bails on `isLoading` and re-validates before applying),
   * so it never fights an in-flight turn or a switched session.
   */
  const autoRefreshedSessionRef = useRef<string | null>(null);
  useEffect(() => {
    if (!hermesSessionId) return;
    if (autoRefreshedSessionRef.current === hermesSessionId) return;
    if (isLoading || loadingEarlier) return;
    autoRefreshedSessionRef.current = hermesSessionId;
    void refreshSession();
  }, [hermesSessionId, isLoading, loadingEarlier, refreshSession]);

  useEffect(() => {
    messagesRef.current = messages;
  });

  useEffect(() => {
    if (!active) return;

    return window.hermesAPI.onContextMenuCopyChat((format) => {
      const msgs = messagesRef.current;

      if (msgs.length === 0) return;

      void window.hermesAPI.copyToClipboard(buildChatTranscript(msgs, format));
    });
  }, [active]);

  // "Select All" on a message (issue #298): the native selectAll role would

  // select the entire window, so scope it to the .chat-bubble under the

  // cursor — the user can then Copy that message.

  useEffect(() => {
    if (!active) return;

    return window.hermesAPI.onContextMenuSelectBubble(({ x, y }) => {
      const bubble = document.elementFromPoint(x, y)?.closest(".chat-bubble");

      if (!bubble) return;

      const selection = window.getSelection();

      selection?.removeAllRanges();

      selection?.selectAllChildren(bubble);
    });
  }, [active]);

  // Restrict the native context menu to chat bubbles and editable fields

  // so it doesn't appear on random UI chrome (sessions list, settings, etc.).

  useEffect(() => {
    if (!active) return;

    const onContextMenu = (e: MouseEvent): void => {
      const target = e.target as Element | null;

      const inBubble = target?.closest(".chat-bubble") != null;

      const inEditable =
        target?.closest("input, textarea, [contenteditable='true']") != null;

      if (!inBubble && !inEditable) {
        e.preventDefault();
      }
    };

    document.addEventListener("contextmenu", onContextMenu);

    return () => document.removeEventListener("contextmenu", onContextMenu);
  }, [active]);

  // Load the previous page of history and PREPEND it. The transcript keeps a
  // bottom-anchored scroll position, so an older page grows upward without
  // jumping (MessageList re-anchors on prepend).
  const loadEarlierHistory = useCallback(async () => {
    const sessionId = hermesSessionId ?? initialSessionId ?? null;
    const beforeId = oldestLoadedIdRef.current;
    if (!sessionId || !beforeId || loadingEarlier || refreshing) return;
    setLoadingEarlier(true);
    try {
      const page = await window.hermesAPI.getSessionMessagesBefore(
        sessionId,
        beforeId,
      );
      if (page.items.length > 0) {
        const older = dbItemsToChatMessages(page.items);
        setMessages((prev) => [...older, ...prev]);
      }
      oldestLoadedIdRef.current = page.oldestId ?? beforeId;
      setHasMoreHistory(page.hasMore);
    } catch {
      // A failed page load is non-fatal: the already-loaded transcript stands
      // and the button stays available to retry.
    } finally {
      setLoadingEarlier(false);
    }
  }, [
    hermesSessionId,
    initialSessionId,
    loadingEarlier,
    refreshing,
    setMessages,
  ]);

  const addAgentMessage = useCallback(
    (content: string) => {
      setMessages((prev) => [
        ...prev,

        {
          id: `agent-local-${Date.now()}`,
          role: "agent",
          content,
          // No state.db row exists for a renderer notice; marking it local keeps
          // it out of the gateway seed while `localOnly` preservation keeps it
          // visible across DB refreshes.
          localOnly: true,
        },
      ]);
    },

    [setMessages],
  );

  // Flip an inline clarify card to its resolved (read-only) state once the user

  // has answered or skipped. The gateway resumes the turn from here, so loading

  // stays active until the next onChatDone.

  const handleClarifyResolved = useCallback(
    (requestId: string, answer: string, questionId?: string) => {
      setMessages((prev) =>
        prev.map((m) =>
          m.kind === "clarify" &&
          m.requestId === requestId &&
          // A batch shares one requestId across all of its questions — resolve
          // only the card that was actually answered.
          (questionId ? m.questionId === questionId : true)
            ? { ...m, answer, resolved: true }
            : m,
        ),
      );
    },

    [setMessages],
  );

  const handleClear = useCallback(() => {
    if (isLoading) {
      window.hermesAPI.abortChat(runId);

      setIsLoading(false);
    }

    const idToDelete = hermesSessionId;

    if (idToDelete) {
      void window.hermesAPI.deleteSession(idToDelete);

      void window.hermesAPI.clearStagedAttachments(idToDelete);
    }

    setMessages([]);

    setHermesSessionId(null);

    setContextFolders([]);

    // Clearing the conversation reverts to the global default model — the

    // session-scoped pick belongs to the conversation being cleared (#688).

    setSessionModelOverride(undefined);

    void modelConfig.reload();

    activeTurnRef.current = null;

    setUsage(null);

    setToolProgress(null);

    queueRef.current = [];

    setQueuedMessages([]);
  }, [isLoading, runId, hermesSessionId, setMessages, modelConfig.reload]);

  const localCommands = useLocalCommands({
    profile,

    usage,

    setFastMode: setFastTier,

    onNewChat,

    onClear: handleClear,

    addAgentMessage,
  });

  // Fired once per connection when the dashboard WebSocket transport can't

  // connect (e.g. SSH tunnel → `hermes gateway`, which has no `/api/ws`, issue

  // #667) and we fall back to legacy chat. A fixed toast id dedupes.

  const handleDashboardUnavailable = useCallback(() => {
    toast(t("chat.dashboardUnavailableFallback"), {
      id: "dashboard-unavailable-fallback",

      icon: "ℹ️",

      duration: 8000,
    });
  }, [t]);

  const dashboardTransport = useDashboardChatTransport({
    active,

    activeTurnRef,

    contextFolder: contextFolders[0] ?? null,

    contextFolders,

    connectionMode,

    enabled: dashboardChatEnabled,
    onUsage: handleUsage,

    fallbackOnUnavailable: chatTransportPreference === "auto",

    hermesSessionId,

    knowledgeBundles: attachedKnowledgeBundles,

    planMode,

    messages,

    sessionModelOverrideRef,

    model: chatCurrentModel,

    modelBaseUrl: chatCurrentBaseUrl,

    reasoningEffort,

    profile,

    provider: chatCurrentProvider,

    watchChild,

    setHermesSessionId,

    setIsLoading,

    setMessages,

    setToolProgress,

    setUsage,

    onDashboardUnavailable: handleDashboardUnavailable,
    onRuntimeModel: setRuntimeModel,
    onKnowledgeChanged: (summary) => {
      // The next prompt carries the new selection; prior context persists, so say so
      // rather than let the user assume the toggle applied retroactively.
      addAgentMessage(knowledgeChangeNotice(summary));
    },
    // Auto-recovery: the transport decides WHEN, Chat owns the switch itself
    // (session-scoped, so the user's saved default model is not overwritten).
    onSwitchModel: async (provider, model, baseUrl) => {
      const override = { provider, model, baseUrl };
      sessionModelOverrideRef.current = override;
      setSessionModelOverride(override);
      await modelConfig.selectModel(provider, model, baseUrl, {
        persist: false,
      });
    },
    onRecoveryNotice: (notice) => {
      // Always tell the user: an unannounced switch looks like the app changing
      // the model on its own.
      const message = recoveryNoticeMessage(notice);
      addAgentMessage(message);
      if (notice.kind === "switched") toast(message);
    },
    // A pick the backend never confirmed used to fail silently: the picker
    // showed the new model while requests kept using the old one.
    onModelApplyError: (message) => addAgentMessage(message),
    onModelApplyWarning: (message) => {
      addAgentMessage(message);
      toast(message);
    },
  });

  const cancelPendingOnFinish = useSettledOnFinish({
    loading: isLoading,
    active,
    identity: hermesSessionId ?? runId,
    armed: onFinishArmed,
    getActivity: () => ({
      ...dashboardTransport.getOnFinishActivity(),
      busy: !!activeTurnRef.current || hasPendingToolInTail(messagesForChimeRef.current) ||
        dashboardTransport.getOnFinishActivity().busy,
    }),
    runQueue: (ids, commands, valid) => onFinishRunner.runQueue(ids, commands, valid),
  });

  const [agentCommandCatalog, setAgentCommandCatalog] =
    useState<AgentCommandsCatalogResponse | null>(null);

  const getCommandCatalog = dashboardTransport.getCommandCatalog;

  const commandCatalogEnabled = dashboardTransport.enabled;

  useEffect(() => {
    if (!commandCatalogEnabled) {
      setAgentCommandCatalog(null);

      return;
    }

    if (!active) return;

    let cancelled = false;

    void getCommandCatalog()
      .then((catalog) => {
        if (!cancelled) setAgentCommandCatalog(catalog);
      })

      .catch(() => {
        if (!cancelled) setAgentCommandCatalog(null);
      });

    return () => {
      cancelled = true;
    };
  }, [active, commandCatalogEnabled, getCommandCatalog, profile]);

  const slashCatalog = useMemo(() => {
    const desktopCommands = [
      ...DESKTOP_SLASH_COMMANDS,

      ...LOCAL_DESKTOP_SLASH_COMMANDS,
    ];

    const desktopNames = new Set(
      desktopCommands.map((command) => command.name),
    );

    const fallbackAgentCommands: AgentSlashCommand[] = SLASH_COMMANDS.filter(
      (command) => !desktopNames.has(command.name.replace(/^\//, "")),
    ).map((command) => ({
      name: command.name,

      description: command.description,

      category: command.category,

      source: "agent",

      target: "agent",

      allowWhileBusy: true,

      supportsAttachments: false,
    }));

    return reconcileSlashCatalog({
      catalog: agentCommandCatalog,

      desktopCommands,

      fallbackAgentCommands,
    });
  }, [agentCommandCatalog]);

  const slashMenuCommands = useMemo<SlashCommand[]>(
    () =>
      slashCatalog.commands.map((command) => ({
        name: `/${command.name}`,

        description: command.description,

        category:
          command.target === "desktop"
            ? "info"
            : command.target === "model"
              ? "tools"
              : "agent",

        local: command.target === "desktop",

        takesArgs:
          command.target === "agent" ||
          command.target === "model" ||
          Boolean(command.argsHint),
      })),

    [slashCatalog],
  );

  // Defer a message onto the busy queue (used when a slash command resolves to

  // an agent prompt while a turn is already in flight).

  const enqueueMessage = useCallback(
    (text: string, attachments: Attachment[] = []) => {
      queueRef.current.push({ text, attachments });

      setQueuedMessages([...queueRef.current]);
    },

    [],
  );

  const previewAgents = useFilePreviewAgents(dashboardTransport.activeSubagents,
    toolCallsAnimation && active && (isLoading || dashboardTransport.activeSubagents.length > 0), hermesSessionId ?? runId);

  /**
   * Latest complete HTML visualization in the transcript. Incomplete fences
   * keep the panel closed until the turn closes the block, so a half-written
   * document never executes.
   */
  const visualization = useMemo(() => {
    if (!inlineVisualizations) return null;
    const floor = Math.max(0, messages.length - 40);
    for (let index = messages.length - 1; index >= floor; index--) {
      const message = messages[index];
      if (message.role !== "agent" || !("content" in message)) continue;
      const found = extractInlineVisualization(message.content);
      if (found?.complete) return found;
    }
    return null;
  }, [inlineVisualizations, messages]);

  const visualizationKey = visualization
    ? `${visualization.title}\u0000${visualization.html.length}\u0000${visualization.html.slice(0, 120)}`
    : null;
  const visualizationVisible =
    visualization !== null && visualizationKey !== dismissedVisualization;
  const turnRunning = isLoading || dashboardTransport.activeSubagents.length > 0;
  // The pane stays on the last request's tool calls after the turn; closing it hides only until the next tool call.
  const toolRequest = useMemo(
    () => (toolCallsAnimation ? toolRequestKey(messages) : null),
    [toolCallsAnimation, messages],
  );
  const filesPreviewVisible =
    toolCallsAnimation &&
    active &&
    (turnRunning || toolRequest !== null) &&
    (toolRequest === null || toolRequest !== dismissedFilesPreview);
  const sidePreview = chooseSidePreview(
    // After the turn a finished visualization still wins the default.
    sidePreviewChoice ?? (turnRunning ? null : "visualization"),
    filesPreviewVisible,
    visualizationVisible,
  );

  const actions = useChatActions({

    runId,

    profile,

    hermesSessionId,

    messages,

    isLoading,

    setIsLoading,

    setMessages,

    onSessionStarted,

    chatInputRef,

    localCommands,

    slashCatalog,

    onOpenSettings: onOpenDiagnose,

    activeTurnRef,

    contextFolders,

    knowledgeBundles: attachedKnowledgeBundles,

    planMode,
    sessionModel: sessionModelOverride,
    reasoningEffort,
    sessionModelOverrideRef,
    sendViaDashboard: dashboardTransport.enabled
      ? dashboardTransport.sendMessage
      : undefined,

    execSlashViaDashboard: dashboardTransport.enabled
      ? dashboardTransport.execSlash
      : undefined,

    runBackgroundViaDashboard: dashboardTransport.enabled
      ? dashboardTransport.runBackground
      : undefined,

    addAgentMessage,

    enqueueMessage,

    abortDashboard: dashboardTransport.enabled
      ? dashboardTransport.abort
      : undefined,
  });

  // Stable ref to handleSend so the drain effect doesn't re-trigger on

  // identity changes (regression #5 from PR #315).

  const handleSendRef = useRef(actions.handleSend);

  const handleBackgroundRef = useRef(actions.handleBackground);

  useEffect(() => {
    handleSendRef.current = actions.handleSend;

    handleBackgroundRef.current = actions.handleBackground;
  });

  // Drain queued messages one at a time when the agent finishes.

  useEffect(() => {
    if (isLoading) return;

    const next = queueRef.current.shift();

    if (!next) return;

    setQueuedMessages([...queueRef.current]);

    handleSendRef.current(next.text, next.attachments, true).catch(() => {
      // Put the message back at the front so it isn't silently lost if

      // the send fails (e.g. IPC error before onChatError fires).

      queueRef.current.unshift(next);

      setQueuedMessages([...queueRef.current]);
    });
  }, [isLoading]);

  const handleRemoveQueued = useCallback((index: number) => {
    queueRef.current.splice(index, 1);

    setQueuedMessages([...queueRef.current]);
  }, []);

  const handleSubmitOrQueue = useCallback(
    (text: string, attachments: Attachment[]) => {
      // Side questions (`/btw`) run on a concurrent background agent, so they

      // must never queue — fire them immediately even while the main turn is in

      // flight. This is the whole point of "ask without affecting context".

      const bgQuestion = parseBackgroundCommand(text);

      if (bgQuestion !== null) {
        if (bgQuestion)
          void handleBackgroundRef.current(bgQuestion, attachments);

        return;
      }

      // The central slash router owns queueing policy. Dispatch every slash

      // command immediately so Desktop commands can run, Agent commands can use

      // the concurrent worker, and model-bound commands can format once before

      // they are queued.

      if (text.startsWith("/")) {
        void handleSendRef.current(text, attachments, true);

        return;
      }

      if (isLoading) {
        queueRef.current.push({ text, attachments });

        setQueuedMessages([...queueRef.current]);

        return;
      }

      void handleSendRef.current(text, attachments);
    },

    [isLoading],
  );

  const handleSuggestion = useCallback((text: string) => {
    chatInputRef.current?.setText(text);
  }, []);

  const handlePickFolder = useCallback(async () => {
    if (remoteMode) {
      setFolderPickerOpen(true);

      return;
    }

    const picked = await window.hermesAPI.selectFolder({ multiple: true });

    if (!picked) return;

    const added = Array.isArray(picked) ? picked : [picked];

    setContextFolders((prev) => {
      const seen = new Set(prev);

      return [...prev, ...added.filter((p) => !seen.has(p))];
    });
  }, [remoteMode]);

  const handleRemoveFolder = useCallback((path: string) => {
    setContextFolders((prev) => prev.filter((p) => p !== path));
  }, []);

  const handleSetBaseFolder = useCallback((path: string) => {
    setContextFolders((prev) => {
      if (!prev.includes(path) || prev[0] === path) return prev;
      return [path, ...prev.filter((folder) => folder !== path)];
    });
  }, []);

  // Stable toolbar callbacks so the memoized ModelPicker / ContextFolderChip

  // don't re-render on every streaming chunk (each chunk re-renders <Chat>).

  const handleSelectModel = useCallback(
    (
      provider: string,
      model: string,
      baseUrl: string,
      providerLabel?: string,
    ) => {
      const effectiveProvider = effectiveProviderForModel(
        provider,
        providerLabel,
      );
      const override = model
        ? {
            provider: effectiveProvider,
            providerLabel,

            model,

            baseUrl: effectiveOverrideBaseUrl(provider, baseUrl),
          }
        : undefined;

      // Explicit selection wins over any in-flight automatic fallback replay.
      cancelPendingOnFinish();
      if (isLoading) dashboardTransport.abort();
      sessionModelOverrideRef.current = override;

      void modelConfig.selectModel(provider, model, baseUrl, {
        persist: false,
      });

      // Carry the full identity (not just the model name) so a cross-provider

      // switch reaches the right backend. Mirror the baseUrl rule selectModel

      // applies so they can't drift.

      setSessionModelOverride(override);
      // Immediately apply to backend so the model is live before the next send.
      if (dashboardTransport.enabled && provider !== "auto") {
        void dashboardTransport.applyModelOverride(effectiveProvider, model);
      }
    },

    [modelConfig.selectModel, dashboardTransport, isLoading, cancelPendingOnFinish],
  );

  const handleSelectRecentFolder = useCallback((path: string) => {
    setContextFolders((prev) => (prev.includes(path) ? prev : [...prev, path]));
  }, []);

  // Revert file-system to a prior turn via /rollback (gateway-side checkpoint

  // restore — same as AntiGravity's "revert to checkpoint").

  const handleRevertCheckpoint = useCallback(
    async (_msgId: string) => {
      const execSlash = dashboardTransport.enabled
        ? dashboardTransport.execSlash
        : undefined;

      if (!execSlash) return;

      try {
        const result = await execSlash("/rollback", () => {});

        if (result.kind === "error") {
          addAgentMessage?.(`revert error: ${result.message}`);
        }
      } catch {
        /* best-effort */
      }
    },

    [dashboardTransport, addAgentMessage],
  );

  // Un-send the last user message: remove it (and everything after) from the

  // renderer transcript and put the text back in the input box for editing.

  // We skip the gateway /undo call because it can hang. The next message

  // builds context from the truncated renderer state.

  // Pinned bubbles are persisted per conversation so closing the chat tab (or
  // reloading / restarting the app) does not drop them. Live messages carry the
  // authoritative text; the stored refs cover ids whose history page is not
  // loaded yet (long sessions open on their newest page).
  //
  // STATE, not a useMemo keyed on the session id. The memo only re-read the
  // store when `hermesSessionId` changed, so pinning/unpinning updated the store
  // and the message flag but left `pinnedRefs` (and therefore the floating bar,
  // which reads through `pinnedMessages`) showing the OLD list — the pin only
  // appeared after closing and reopening the tab. `handlePinToggle` now owns the
  // update, so the bar re-renders immediately.
  const [pinnedRefs, setPinnedRefs] = useState<PinnedMessageRef[]>(() =>
    readPinnedMessages(pinnedIdentityRef.current),
  );

  // Re-read on session switch (and on first mount): the persisted pins belong to
  // the conversation, so opening a different session must load ITS pins rather
  // than keep the previous session's.
  useEffect(() => {
    setPinnedRefs(readPinnedMessages(pinnedIdentityRef.current));
  }, [hermesSessionId]);

  // Re-apply the persisted pin flags to freshly-loaded history. Transcript rows
  // arrive from state.db with no `pinned` field, so without this a reopened
  // session painted every bubble unpinned even though its pins were stored.
  // Only ids present in this render are touched (a Set guard keeps it from
  // re-rendering on every store read).
  useEffect(() => {
    if (pinnedRefs.length === 0) return;
    setMessages((prev) => {
      let changed = false;
      const pinnedIds = new Set(pinnedRefs.map((ref) => ref.id));
      const next = prev.map((m) => {
        const shouldPin = pinnedIds.has(m.id);
        const isPinnedNow = !!(m as ChatBubbleMessage).pinned;
        if (isPinnedNow === shouldPin) return m;
        changed = true;
        return { ...m, pinned: shouldPin };
      });
      return changed ? next : prev;
    });
  }, [pinnedRefs]);

  const pinnedMessages = useMemo(() => {
    const live = messages.filter(
      (m): m is ChatBubbleMessage => m.role === "user" || m.role === "agent",
    );
    const byId = new Map(live.map((m) => [m.id, m]));
    return pinnedRefs
      .map((ref) => {
        const found = byId.get(ref.id);
        if (found) return found;
        if (!ref.preview) return null;
        return {
          id: ref.id,
          role: ref.role,
          content: ref.preview,
        } as ChatBubbleMessage;
      })
      .filter((m): m is ChatBubbleMessage => m !== null);
  }, [messages, pinnedRefs]);

  // Which pinned message is open in the reader dialog (null = closed). Lives
  // here, not in the bar, so the dialog can mount outside the bar's
  // absolutely-positioned box (see PinnedMessageReader).
  const [pinnedReaderId, setPinnedReaderId] = useState<string | null>(null);

  const handlePinToggle = useCallback(
    (msgId: string, pinned: boolean) => {
      setMessages((prev) =>
        prev.map((m) => (m.id === msgId ? { ...m, pinned } : m)),
      );
      const identity = pinnedIdentityRef.current;
      const current = readPinnedMessages(identity);
      const next = pinned
        ? current.some((ref) => ref.id === msgId)
          ? current
          : [
              ...current,
              ((): PinnedMessageRef => {
                const target = messages.find((m) => m.id === msgId);
                const content =
                  target && "content" in target
                    ? String(target.content ?? "")
                    : "";
                return {
                  id: msgId,
                  role: target?.role === "user" ? "user" : "agent",
                  preview: pinnedPreview(content),
                };
              })(),
            ]
        : current.filter((ref) => ref.id !== msgId);
      writePinnedMessages(identity, next);
      // Drive the render from the SAME array we just persisted, so the floating
      // bar reflects the change immediately instead of waiting for a remount.
      setPinnedRefs(next);
    },
    [messages],
  );

  const handleUnsendLastUser = useCallback(
    async (_msgId: string, content: string, attachments?: Attachment[]) => {
      // Truncate the GATEWAY's live history too (dashboard mode). Without this

      // the next resend builds context with the "unsent" text still present,

      // so the model re-answers it — the duplicate-resend bug. Renderer-only

      // truncation below is the immediate UI update; session.undo fixes the

      // durable context.

      if (dashboardTransport.enabled) {
        void dashboardTransport.undoLastUser();
      }

      // Truncate renderer-side: remove the last user message + everything after it.

      setMessages((prev) => {
        let lastUserIdx = -1;

        for (let i = prev.length - 1; i >= 0; i--) {
          const m = prev[i];

          if (
            typeof m === "object" &&
            "role" in m &&
            (m as { role: string }).role === "user" &&
            !("kind" in m)
          ) {
            lastUserIdx = i;

            break;
          }
        }

        if (lastUserIdx < 0) return prev;

        return prev.slice(0, lastUserIdx);
      });

      // Populate the input box with the unsent text so the user can edit + resend.

      chatInputRef.current?.clear();

      chatInputRef.current?.setText(content, attachments);

      chatInputRef.current?.focus();

      activeTurnRef.current = null;

      setIsLoading(false);
    },

    [setMessages, chatInputRef, setIsLoading, dashboardTransport],
  );

  // Drag-and-drop: filter for dragenter events carrying files (suppresses

  // text-drag noise from the textarea autocomplete and other in-app drags).

  const eventHasFiles = useCallback((e: React.DragEvent): boolean => {
    const types = e.dataTransfer?.types;

    if (!types) return false;

    for (let i = 0; i < types.length; i++) {
      if (types[i] === "Files") return true;
    }

    return false;
  }, []);

  const handleDragEnter = useCallback(
    (e: React.DragEvent) => {
      if (!eventHasFiles(e)) return;

      e.preventDefault();

      dragCounter.current += 1;

      if (dragCounter.current === 1) setDragActive(true);
    },

    [eventHasFiles],
  );

  const handleDragOver = useCallback(
    (e: React.DragEvent) => {
      if (!eventHasFiles(e)) return;

      e.preventDefault();

      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    },

    [eventHasFiles],
  );

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();

    dragCounter.current = Math.max(0, dragCounter.current - 1);

    if (dragCounter.current === 0) setDragActive(false);
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      if (!eventHasFiles(e)) return;

      e.preventDefault();

      dragCounter.current = 0;

      setDragActive(false);

      const files = Array.from(e.dataTransfer.files);

      if (files.length === 0) return;

      void chatInputRef.current?.addFiles(files);
    },

    [eventHasFiles],
  );

  // Display local occupancy immediately; provider usage takes priority when available.

  // Denominator priority: gateway-reported context_max (authoritative — knows

  // the actual model config) > provider /models catalogue > static heuristic.

  const localContextTokens = useMemo(
    () => usage?.contextTokens == null ? estimateContextTokens(messages, false) : 0,
    [messages, usage?.contextTokens],
  );
  const contextUsage: ContextUsage = {
    used: usage?.contextTokens ?? localContextTokens,
    window: usage?.contextWindowTokens ?? realContextWindow ?? contextWindowForModel(chatCurrentModel),
    estimated: usage?.contextTokens == null || usage.contextEstimated === true,
    limitEstimated: usage?.contextWindowTokens == null && realContextWindow == null,
    cacheReadTokens: usage?.cacheReadTokens,
    cacheWriteTokens: usage?.cacheWriteTokens,
  };

  const prettyPrintHTML = (html: string): string => {
    const formatNode = (node: Node, level: number = 0): string => {
      const indent = "  ".repeat(level);

      if (node.nodeType === Node.TEXT_NODE) {
        const text = node.textContent?.trim();

        return text ? `${indent}${text}\n` : "";
      }

      if (node.nodeType === Node.COMMENT_NODE) {
        return `${indent}<!--${node.textContent}-->\n`;
      }

      if (node.nodeType === Node.ELEMENT_NODE) {
        const el = node as Element;

        const tagName = el.tagName.toLowerCase();

        let attrs = "";

        for (let i = 0; i < el.attributes.length; i++) {
          const attr = el.attributes[i];

          attrs += ` ${attr.name}="${attr.value}"`;
        }

        const isVoid = [
          "area",

          "base",

          "br",

          "col",

          "embed",

          "hr",

          "img",

          "input",

          "link",

          "meta",

          "param",

          "source",

          "track",

          "wbr",
        ].includes(tagName);

        if (isVoid) {
          return `${indent}<${tagName}${attrs}>\n`;
        }

        if (
          el.childNodes.length === 1 &&
          el.firstChild?.nodeType === Node.TEXT_NODE
        ) {
          const text = el.firstChild.textContent?.trim();

          return text
            ? `${indent}<${tagName}${attrs}>${text}</${tagName}>\n`
            : `${indent}<${tagName}${attrs}></${tagName}>\n`;
        }

        if (el.childNodes.length === 0) {
          return `${indent}<${tagName}${attrs}></${tagName}>\n`;
        }

        let childrenHtml = "";

        for (let i = 0; i < el.childNodes.length; i++) {
          childrenHtml += formatNode(el.childNodes[i], level + 1);
        }

        return `${indent}<${tagName}${attrs}>\n${childrenHtml}${indent}</${tagName}>\n`;
      }

      return "";
    };

    try {
      const parser = new DOMParser();

      const doc = parser.parseFromString(html, "text/html");

      const body = doc.body;

      if (body.childNodes.length > 0) {
        let result = "";

        for (let i = 0; i < body.childNodes.length; i++) {
          result += formatNode(body.childNodes[i], 0);
        }

        return result.trim();
      }
    } catch (e) {
      console.error("Failed to pretty print HTML", e);
    }

    return html;
  };

  const handleInspectElement = useCallback(
    (payload: {
      tagName: string;

      id: string;

      className: string;

      outerHTML: string;
    }) => {
      const formattedHtml = prettyPrintHTML(payload.outerHTML);

      const formatted = `Here is the HTML for the \`<${payload.tagName}>\` component to debug:\n\`\`\`html\n${formattedHtml}\n\`\`\``;

      chatInputRef.current?.appendText(formatted);
    },

    [],
  );

  return (
    <div
      className="chat-container"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <ConfigHealthBanner profile={profile} onOpenDiagnose={onOpenDiagnose} />

      {/* Pins share the FAB containing block, outside the scrollport. */}
      {pinnedMessages.length > 0 && (
        <div className="chat-pinned-float">
          <PinnedMessagesBar
            messages={pinnedMessages}
            onUnpin={(id) => handlePinToggle(id, false)}
            onOpenMessage={setPinnedReaderId}
            className="chat-pinned-bar--floating"
          />
        </div>
      )}
      <div className="chat-display-controls">
        <SpeedDialFAB
          items={[
            {
              key: "search",
              element: (
                <ChatSearch
                  key={searchSessionId ?? "unsaved"}
                  onQueryChange={() => { searchNavigationRef.current++; setSearchPage(null); setSearchRevealId(null); }}
                  messages={messages}
                  containerRef={containerRef}
                  open={chatSearchOpen}
                  onOpenChange={(next) => {
                    setChatSearchOpen(next);
                    if (next) {
                      setDisplayControlsOpen(false);
                      setShowAllThoughts(false);
                      setShowAllTools(false);
                      setChatDisplayControls({ thoughts: "hide", tools: "hide" });
                    }
                  }}
                  searchHistory={searchHistory}
                  onRevealMessage={revealSearchMessage}
                  onBeforeScroll={stopFollow}
                />
              ),
            },
            {
              key: "logs",
              element: (
                <button
                  type="button"
                  className={`chat-display-controls-trigger${logsModalOpen ? " is-active" : ""}`}
                  aria-label={t("chat.logs.title", { defaultValue: "Logs" })}
                  title={t("chat.logs.title", { defaultValue: "Logs" })}
                  aria-haspopup="dialog"
                  aria-expanded={logsModalOpen}
                  onClick={() => {
                    setLogsModalOpen((open) => !open);
                    setDisplayControlsOpen(false);
                    setChatSearchOpen(false);
                  }}
                >
                  <FileText size={15} />
                </button>
              ),
            },
            {
              key: "android-logcat",
              element: (
                <button
                  type="button"
                  className={`chat-display-controls-trigger${logcatOpen ? " is-active" : ""}`}
                  aria-label="Android Logcat"
                  title="Android Logcat"
                  aria-haspopup="dialog"
                  aria-expanded={logcatOpen}
                  onClick={() => setLogcatOpen((open) => !open)}
                >
                  <Smartphone size={15} />
                </button>
              ),
            },
            {
              key: "display-controls",
              element: (
                <>
                  <button
                    type="button"
                    className="chat-display-controls-trigger"
                    aria-label="Display controls"
                    aria-expanded={displayControlsOpen}
                    onClick={() => {
                      setDisplayControlsOpen((open) => !open);
                      setChatSearchOpen(false);
                    }}
                  >
                    <SlidersHorizontal size={16} />
                  </button>
                  {displayControlsOpen && (
                    <div
                      className="chat-display-controls-menu"
                      role="dialog"
                      aria-label="Display controls"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          const next = !showAllThoughts;
                          setShowAllThoughts(next);
                          setChatDisplayControls({ thoughts: next ? "show" : "hide" });
                        }}
                      >
                        {showAllThoughts ? "Hide all thoughts" : "Show all thoughts"}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const next = !showAllTools;
                          setShowAllTools(next);
                          setChatDisplayControls({ tools: next ? "show" : "hide" });
                        }}
                      >
                        {showAllTools ? "Hide all tools" : "Show all tools"}
                      </button>
                    </div>
                  )}
                </>
              ),
            },
            ...(webPreviewUrl
              ? [
                  {
                    key: "web-preview",
                    element: (
                      <button
                        type="button"
                        className={`chat-display-controls-trigger${webPreviewVisible ? " is-active" : ""}`}
                        onClick={() => {
                          setWebPreviewVisible((v) => !v);
                          setDisplayControlsOpen(false);
                          setChatSearchOpen(false);
                        }}
                        aria-label="Web preview"
                        aria-expanded={webPreviewVisible}
                        title="Web preview"
                      >
                        <Globe size={15} />
                      </button>
                    ),
                  },
                ]
              : []),
            ...[
                  {
                    key: "file-explorer",
                    element: (
                      <button
                        type="button"
                        className={`chat-display-controls-trigger${worktreeVisible ? " is-active" : ""}`}
                        onClick={() => {
                          setWorktreeVisible((v) => !v);
                          setDisplayControlsOpen(false);
                          setChatSearchOpen(false);
                        }}
                        aria-label="File explorer"
                        aria-expanded={worktreeVisible}
                        title="File explorer"
                      >
                        <FolderSearch size={15} />
                      </button>
                    ),
                  },
                ],
          ]}
        />
      </div>

      <div className="chat-body">
        <div className="chat-transcript-column">
        <LocalSessionCounter
          sessionId={hermesSessionId}
          isLoading={isLoading}
          refreshing={refreshing}
          onRefresh={refreshSession}
        />
        <div className="chat-messages" ref={containerRef}>
          <div ref={contentRef}>
            <ChatNavArrow
              position="top"
              messages={messages}
              containerRef={containerRef}
              modelRef={messageListModelRef}
            />

            {messages.length === 0 ? (
              <ChatEmptyState onSelectSuggestion={handleSuggestion} />
            ) : (
              <MessageList
                active={active}
                messages={chatSearchOpen && searchPage ? searchPage : messages}
                olderAvailable={!searchPage && hasMoreHistory}
                onLoadEarlier={loadEarlierHistory}
                loadingEarlier={loadingEarlier}
                isLoading={isLoading}
                toolProgress={toolProgress}
                onApprove={actions.handleApprove}
                onDeny={actions.handleDeny}
                onClarifyResolved={handleClarifyResolved}
                onClarifyStuck={() => {
                  // The answer was submitted but the gateway never acknowledged it
                  // (the 5-minute clarify.respond timeout used to leave the turn
                  // spinning with no way forward). End it with a visible notice.
                  const activeTurn = activeTurnRef.current;
                  if (activeTurn) activeTurn.status = "failed";
                  setMessages((prev) => {
                    const next = [
                      ...prev,
                      {
                        id: `clarify-stuck-${Date.now()}`,
                        role: "agent" as const,
                        content: t("chat.clarify.stuck"),
                      },
                    ];
                    messagesRef.current = next;
                    return next;
                  });
                  activeTurnRef.current = null;
                  setIsLoading(false);
                }}
                onClarifyRespond={
                  dashboardTransport.enabled
                    ? dashboardTransport.respondClarify
                    : undefined
                }
                agentAvatar={agentAvatar}
                onRevertCheckpoint={handleRevertCheckpoint}
                onUnsendLastUser={handleUnsendLastUser}
                onOpenFileChanges={(changes, summaryId) => setFileChangesOpen({ changes, summaryId })}
                onPinToggle={handlePinToggle}
                pinnedMessages={pinnedMessages}
                containerRef={containerRef}
                modelRef={messageListModelRef}
                sessionKey={hermesSessionId}
                revealMessageId={chatSearchOpen ? searchRevealId : null}
              />
            )}

            <div ref={bottomRef} />

            <ChatNavArrow
              position="bottom"
              messages={messages}
              containerRef={containerRef}
              modelRef={messageListModelRef}
            />

            <JumpToLatest
              containerRef={containerRef}
              onJump={() => jumpToPresent(true)}
              scrolledUpAtom={scrolledUpAtom}
            />
          </div>
        </div>

        {/* "What did I last ask?" — a compact chip over the TOP-LEFT of the
            scrollport, shown only while scrolled up (at the bottom the real
            prompt is already on screen). A sibling of .chat-messages, NOT a
            child of the scrolling content: inside the scroller a sticky chip's
            containing block ends where it sits in the flow, so it scrolled out
            of view ("shows then disappears"). Anchored to the transcript
            column, so the live file preview narrowing that column also
            narrows the chip instead of leaving it at full-body width. */}
        <LastPromptChip
          messages={messages}
          containerRef={containerRef}
          scrolledUpAtom={scrolledUpAtom}
        />
        </div>

        {sidePreview === "files" ? (
          <ToolFilePreview
            messages={messages}
            agents={previewAgents}
            enabled={toolCallsAnimation}
            running={filesPreviewVisible}
            onClose={() => setDismissedFilesPreview(toolRequest)}
            active={active}
            local={connectionMode === "local"}
            baseDir={contextFolders[0]}
            profile={profile}
            onShowVisualization={
              visualizationVisible
                ? () => setSidePreviewChoice("visualization")
                : undefined
            }
          />
        ) : sidePreview === "visualization" && visualization ? (
          <VisualizationPreview
            visualization={visualization}
            onSwitchToFiles={
              filesPreviewVisible
                ? () => setSidePreviewChoice("files")
                : undefined
            }
            onClose={() => setDismissedVisualization(visualizationKey)}
          />
        ) : null}

        {/* The pinned reader is mounted HERE, at the same level as the pinned
            bar's container rather than inside it. `.chat-pinned-float` is
            `position: absolute`, and an absolutely positioned ancestor becomes
            the containing block for `position: fixed` descendants — so a dialog
            nested in the bar sized its overlay to the bar's ~360px box ("side
            mini dialog") instead of the window. As a direct child of the chat
            body the overlay spans the viewport, matching the last-prompt
            reader. */}
        <PinnedMessageReader
          message={
            pinnedReaderId
              ? (pinnedMessages.find((m) => m.id === pinnedReaderId) ?? null)
              : null
          }
          onClose={() => setPinnedReaderId(null)}
        />

        {/* The worktree and web-preview panels are DIALOGS now, not inline
            panes — see the floating rail below. Rendering them here as
            siblings of .chat-messages is what made them take horizontal space
            from the transcript. */}
      </div>

      <div className="chat-input-area">
        <ProviderRetryStatus wait={dashboardTransport.providerWait}
          canSwitch={dashboardTransport.canSwitchProvider}
          onSwitch={dashboardTransport.switchProviderNow} />
        <ChatTurnStatus
          isLoading={isLoading}
          messages={messages}
          activeSubagentCount={dashboardTransport.activeSubagents.length}
        />

        {!readOnly && (
          <ChatSubagentPanel
            subagents={dashboardTransport.activeSubagents}
            onOpenSubagent={onOpenSubagent}
          />
        )}

        {readOnly ? (
          <div className="chat-readonly-notice" role="note">
            <Eye size={13} />
            <span>
              Viewing this subagent&rsquo;s session read-only &mdash; it is
              driven by the parent run.
            </span>
          </div>
        ) : (
          <>
            <QueuedMessages
              messages={queuedMessages}
              onRemove={handleRemoveQueued}
            />

            <ChatInput
              ref={chatInputRef}
              isLoading={isLoading}
              hasSession={!!hermesSessionId}
              sessionId={hermesSessionId}
              remoteMode={remoteMode}
              contextFolders={contextFolders}
              profile={profile}
              contextUsage={contextUsage}
              readiness={readiness}
              slashCommands={slashMenuCommands}
              onSubmit={handleSubmitOrQueue}
              onQuickAsk={actions.handleQuickAsk}
              onAbort={() => { cancelPendingOnFinish(); actions.handleAbort(); }}
              toolbarExtras={
                <>
                  <ModelPicker
                    active={active}
                    currentModel={runtimeModel?.model ?? chatCurrentModel}
                    currentProvider={runtimeModel?.provider ?? chatCurrentProvider}
                    currentBaseUrl={runtimeModel ? "" : chatCurrentBaseUrl}
                    modelGroups={modelConfig.modelGroups}
                    displayModel={runtimeModel ? `${runtimeModel.provider}/${runtimeModel.model}` : chatDisplayModel}
                    onOpen={modelConfig.reload}
                    onSelectModel={handleSelectModel}
                  />

                  <ReasoningEffortPicker
                    value={reasoningEffort}
                    onChange={setReasoningEffort}
                    fastMode={fastMode}
                    onToggleFastMode={toggleFastMode}
                  />

                  {/* Fast mode moved INSIDE the reasoning dropdown (see
                  ReasoningEffortPicker): it shapes reasoning, so it sits with
                  the effort rail instead of occupying its own toolbar slot. */}

                  <OnFinishChip
                    running={onFinishRunner.state.running}
                    scope={onFinishIdentityRef.current}
                    getLiveSessions={getOnFinishTerminals}
                    lastError={onFinishRunner.state.lastError}
                  />

                  <ContextFolderChip
                    contextFolders={contextFolders}
                    attachedKnowledgeBundles={attachedKnowledgeBundles}
                    show
                    onPickFolder={handlePickFolder}
                    onRemoveFolder={handleRemoveFolder}
                    onSetBaseFolder={handleSetBaseFolder}
                    onToggleKnowledgeBundle={handleToggleKnowledgeBundle}
                    onSelectRecentFolder={handleSelectRecentFolder}
                  />

                  <button
                    type="button"
                    className={`btn-ghost chat-source-control chat-onfinish-trigger${
                      onFinishDockOpen ? " is-active" : ""
                    }${onFinishRunner.state.running ? " is-running" : ""}`}
                    onClick={() => setOnFinishDockOpen((open) => !open)}
                    aria-label="Terminal"
                    aria-haspopup="dialog"
                    aria-expanded={onFinishDockOpen}
                    title={
                      onFinishRunner.state.running
                        ? `On-Finish: running ${onFinishRunner.state.current}/${onFinishRunner.state.total}`
                        : `Terminal (${shortcutLabel("toggleTerminal")})`
                    }
                  >
                    {onFinishRunner.state.running ? (
                      <Spinner size={15} className="chat-onfinish-spin" />
                    ) : (
                      <Terminal size={15} />
                    )}
                  </button>

                  <SourceControlShortcut
                    baseFolder={contextFolders[0]}
                    available={active && connectionModeLoaded && connectionMode === "local"}
                  />

                  <button
                    type="button"
                    className={`btn-ghost chat-source-control chat-file-history-trigger${
                      fileChangeHistoryOpen ? " is-active" : ""
                    }`}
                    onClick={() => setFileChangeHistoryOpen(true)}
                    aria-label={t("chat.fileChangeHistory.title")}
                    title={t("chat.fileChangeHistory.title")}
                    aria-haspopup="dialog"
                    aria-expanded={fileChangeHistoryOpen}
                  >
                    <History size={15} />
                  </button>

                  <button
                    type="button"
                    className={`btn-ghost chat-tool-btn ${
                      planMode ? "chat-tool-btn-active" : ""
                    }`}
                    onClick={togglePlanMode}
                    title={
                      planMode
                        ? "PLAN mode — agent must not modify files. Click to switch to BUILD."
                        : "BUILD mode — agent may modify files. Click to switch to PLAN."
                    }
                    style={{
                      display: "inline-flex",

                      alignItems: "center",

                      justifyContent: "center",

                      width: 28,

                      height: 28,

                      padding: 0,

                      borderRadius: 6,

                      gap: 4,

                      color: planMode
                        ? "var(--accent-text)"
                        : "var(--text-secondary)",

                      background: planMode
                        ? "color-mix(in srgb, var(--accent-text) 12%, transparent)"
                        : "transparent",
                    }}
                  >
                    {planMode ? (
                      <ClipboardList size={14} />
                    ) : (
                      <Hammer size={14} />
                    )}

                    <span style={{ fontSize: "calc(10px * var(--font-scale))", fontWeight: 600 }}>
                      {planMode ? "PLAN" : "BUILD"}
                    </span>
                  </button>

                  {/* On-Finish lives in the input footer next to the folder chip
                  (see OnFinishChip), not as a toolbar toggle: the chip is the
                  picker AND the switch, so one click both opens the command
                  list and (on tick) arms the auto-run. */}

                  {/* Web preview and file explorer moved to the floating rail as
                  icons that open dialogs — see .chat-display-controls. */}
                </>
              }
              onCompactContext={() => actions.handleSend("/compact")}
              contextSettings={connectionModeLoaded && connectionMode === "local" ? <ContextCompressionSettings key={`${connectionMode}:${profile ?? "default"}`} profile={profile} /> : undefined}
              onNewSessionWithContext={() => {
                // Build the compact handoff from the live transcript and hand it
                // to Layout, which mints the seeded tab. Guarded upstream: the
                // gauge is interactive only when no turn is streaming.
                if (isLoading) return;
                const { message, info } = buildSessionHandoff(messages);
                onNewSessionWithContext?.([message], info.title, {
                  contextFolders: contextFolders.length ? [...contextFolders] : undefined,
                  modelOverride: sessionModelOverrideRef.current ?? sessionModelOverride,
                  reasoningEffort,
                  onFinishSelected: onFinishSelected.length ? [...onFinishSelected] : undefined,
                  knowledgeBundles: attachedKnowledgeBundles.length ? [...attachedKnowledgeBundles] : undefined,
                  planMode,
                });
              }}
            />
          </>
        )}
      </div>

      {dragActive && (
        <div className="chat-drop-overlay" aria-hidden>
          <div className="chat-drop-overlay-inner">
            {t("chat.dropToAttach")}
          </div>
        </div>
      )}

      <RemoteFolderPicker
        initialPath={contextFolders[0] ?? null}
        open={folderPickerOpen}
        onCancel={() => setFolderPickerOpen(false)}
        onSelect={(path) => {
          setContextFolders((prev) =>
            prev.includes(path) ? prev : [...prev, path],
          );

          setFolderPickerOpen(false);
        }}
      />

      {/* Show follow-us modal only after setup is complete */}

      {active && connectionModeLoaded && readiness.ok && <FollowUsModal />}

      {fileChangeHistoryOpen && (
        <FileChangeHistoryDialog
          key={hermesSessionId ?? runId}
          sessionId={hermesSessionId}
          messages={messages}
          onClose={() => setFileChangeHistoryOpen(false)}
          cwd={contextFolders[0]}
        />
      )}
      {fileChangesOpen && (
        <FileChangesDialog
          changes={fileChangesOpen.changes}
          summaryId={fileChangesOpen.summaryId}
          messages={messages}
          onClose={() => setFileChangesOpen(null)}
          cwd={contextFolders[0]}
        />
      )}

      {logcatOpen && active && <AndroidLogcat onClose={() => setLogcatOpen(false)} />}
      {logsModalOpen && (
        <ChatLogsDialog
          open={logsModalOpen}
          onClose={() => setLogsModalOpen(false)}
        />
      )}

      {/* Keep failed automatic terminal actions visible outside the dropdown. */}
      {onFinishRunner.state.lastError && (
        <div role="alert" className="chat-onfinish-error">{onFinishRunner.state.lastError}</div>
      )}

      {/* The dialog lives outside the floating control group so its overlay is
          not clipped by that group's stacking context. Mounted unconditionally
          (not gated on the queue being armed) because the terminal is a general
          tool; inside, it stays mounted while closed since xterm cannot be
          re-shown once disposed — closing hides it rather than unmounting. */}
      {onFinishDockOpen || onFinishEverOpened ? (
        <FloatingDialog
          open={onFinishDockOpen}
          onClose={() => setOnFinishDockOpen(false)}
          title="Terminal"
          keepMounted
          onNewSession={active ? handleNewOnFinishSession : undefined}
          placement={windowTerminalStyle}
        >
          {/* Hidden, not unmounted, while closed. */}
          <div className="terminal-dialog-holder" hidden={!onFinishDockOpen}>
            <TerminalDock
              ref={onFinishDockRef}
              commandTemplates
              open={onFinishDockOpen}
              onNewSession={handleNewOnFinishSession}
              onResizeStart={() => undefined}
              onResizeMove={() => undefined}
              onResizeEnd={() => undefined}
            />
          </div>
        </FloatingDialog>
      ) : null}

      {/* ── Web preview dialog ──────────────────────────────────────────────
          Mounted lazily (first open) then kept, so the webview keeps its page
          and history — a remount would reload the URL and lose navigation. */}
      {webPreviewEverOpened ? (
        <FloatingDialog
          open={webPreviewVisible}
          onClose={() => setWebPreviewVisible(false)}
          title="Web preview"
          size="full"
          keepMounted
        >
          <WebPreviewPanel
            initialUrl={webPreviewUrl}
            onClose={() => setWebPreviewVisible(false)}
            onInspectElement={handleInspectElement}
            onOpenInTab={openWebPreviewInTab}
            embedded
          />
        </FloatingDialog>
      ) : null}

      {/* ── File explorer dialog ────────────────────────────────────────────
          Mounted only while a folder is attached. The tree re-reads on open,
          so unlike the webview it is safe to unmount when there is no folder.
          Opens on the session's context folders, or on a folder the explorer was
          explicitly pointed at (a directory picked in the top search bar) —
          which can exist even with no context folders attached. */}
      {worktreeEverOpened ? (
        <FloatingDialog
          open={worktreeVisible}
          onClose={() => {
            setWorktreeVisible(false);
            // Drop the pointed-at folder so the next open shows the session's
            // folders again rather than a stale navigation target.
            setExplorerFocusFolder(null);
          }}
          title="File explorer"
          size="wide"
          keepMounted
        >
          <WorktreePanel
            folderPaths={
              explorerFocusFolder !== null
                ? [explorerFocusFolder]
                : contextFolders
            }
            embedded
            open={worktreeVisible}
          />
        </FloatingDialog>
      ) : null}
    </div>
  );
}

export default Chat;
