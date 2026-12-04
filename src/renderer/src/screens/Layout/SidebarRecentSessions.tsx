import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  memo,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../../components/useI18n";
import {
  ChevronDown,
  ChevronRight,
  Circle,
  Folder,
  Loader,
  MoreHorizontal,
  Pin,
  Trash,
  X,
  Search,
  Bot,
  Plus,
} from "../../assets/icons";
import { Bell, BellOff, Check, Users } from "lucide-react";
import ProfileAvatar from "../../components/common/ProfileAvatar";
import { CreateGroupChatModal } from "../../components/CreateGroupChatModal";
import {
  isRunningSubagent,
  nestSubagents,
  pageTopLevel,
  subagentLabel,
} from "./subagentGroups";
import SidebarSessionMenu, {
  type SidebarMenuProject,
  type SidebarMenuTarget,
} from "./SidebarSessionMenu";
import {
  getProjectAlias,
  projectDisplayName,
  setProjectAlias,
  useProjectAliases,
} from "./projectAliases";
import {
  applyRememberedRecency,
  rememberProjectRecency,
  setProjectSort,
  sortProjectGroups,
  useProjectSort,
  type ProjectSort,
} from "./projectSort";

interface RecentSession {
  id: string;
  title: string;
  contextFolder?: string | null;
  contextFolders?: string[];
  /** Session start time (ms). Sessions arrive newest-first from the cache, so
   *  the first entry in a project group is that project's latest activity. */
  startedAt?: number;
  /**
   * When the session was last USED (newest message time). This is the recency
   * signal the Projects sort uses — `startedAt` is when the session was opened,
   * which reads wrong for a session used long after it was created.
   */
  lastActiveAt?: number;
  /** Set for subagent runs — nested under their parent row (see subagentGroups). */
  parentSessionId?: string | null;
  /** state.db `ended_at`; null = the run is still live. */
  endedAt?: number | null;
}

interface GroupChatRecord {
  id: string;
  name: string;
  memberIds: string[];
  createdAt: number;
  lastMessage?: string;
  avatar?: string | null;
}

const GROUP_CHATS_STORAGE_KEY = "hermes.bots.groupChats";

function loadStoredGroupChats(): GroupChatRecord[] {
  try {
    const raw = localStorage.getItem(GROUP_CHATS_STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveStoredGroupChats(records: GroupChatRecord[]): void {
  try {
    localStorage.setItem(GROUP_CHATS_STORAGE_KEY, JSON.stringify(records));
  } catch {}
}

// ChatGPT-style paged conversation list under the pinned app navigation.
export const RECENT_SESSIONS_PAGE_SIZE = 30;

// Re-sync cadence while the list is visible. Deliberately slower than the
// Sessions screen (30s) — the sidebar is always on screen, so this interval
// runs for the whole app lifetime when the section is expanded.
const RECENT_REFRESH_MS = 60_000;

// Minimum gap between event-driven refreshes (focus, session switch) so a
// burst of focus/blur events doesn't hammer state.db.
const REFRESH_THROTTLE_MS = 5_000;
const INFINITE_SCROLL_THRESHOLD_PX = 180;
const PROJECTS_OPEN_KEY = "hermes.sidebar.projectsOpen";
const CHATS_OPEN_KEY = "hermes.sidebar.chatsOpen";
const FOLDERS_CLOSED_KEY = "hermes.sidebar.closedProjectFolders";
const PINNED_OPEN_KEY = "hermes.sidebar.pinnedOpen";
// Pinned session ids live in localStorage like the disclosure state — pinning
// is a desktop-only UI affordance, not part of the agent session schema.
export const PINNED_IDS_KEY = "hermes.sidebar.pinnedSessions";
export const PINNED_META_KEY = "hermes.sidebar.pinnedMetadata";

export function getPinnedIdsKey(profile?: string): string {
  return profile && profile !== "default"
    ? `hermes.sidebar.pinnedSessions.${profile}`
    : PINNED_IDS_KEY;
}

export function getPinnedMetaKey(profile?: string): string {
  return profile && profile !== "default"
    ? `hermes.sidebar.pinnedMetadata.${profile}`
    : PINNED_META_KEY;
}

export function readStoredPinned(profile = "default"): Set<string> {
  try {
    const key = getPinnedIdsKey(profile);
    const raw = localStorage.getItem(key) ?? (profile === "default" ? null : localStorage.getItem(PINNED_IDS_KEY));
    const parsed = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter(String) : []);
  } catch {
    return new Set();
  }
}

export function readStoredPinnedMeta(profile = "default"): Map<string, RecentSession> {
  try {
    const key = getPinnedMetaKey(profile);
    const raw = localStorage.getItem(key);
    const parsed: RecentSession[] = raw ? JSON.parse(raw) : [];
    const map = new Map<string, RecentSession>();
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (item && item.id) map.set(item.id, item);
      }
    }
    return map;
  } catch {
    return new Map();
  }
}

export function storePinned(
  profile = "default",
  ids: Set<string>,
  metaMap: Map<string, RecentSession>,
): void {
  try {
    const idsKey = getPinnedIdsKey(profile);
    localStorage.setItem(idsKey, JSON.stringify(Array.from(ids)));
    if (profile === "default") {
      localStorage.setItem(PINNED_IDS_KEY, JSON.stringify(Array.from(ids)));
    }
    const metaKey = getPinnedMetaKey(profile);
    const metaArray = Array.from(ids)
      .map((id) => metaMap.get(id))
      .filter((m): m is RecentSession => Boolean(m));
    localStorage.setItem(metaKey, JSON.stringify(metaArray));
  } catch {
    /* ignore persistence failures */
  }
}

function targetPathIds(
  path: string,
  chats: RecentSession[],
  pinned: RecentSession[],
  groups: Array<{ path: string; name: string; sessions: RecentSession[] }>,
): string[] {
  const list =
    path === "__chats__"
      ? chats
      : path === "__pinned__"
        ? pinned
        : (groups.find((g) => g.path === path)?.sessions ?? []);
  return list.map((s) => s.id);
}

function readStoredOpen(key: string): boolean {
  try {
    return localStorage.getItem(key) !== "false";
  } catch {
    return true;
  }
}

function readStoredClosedFolders(): Set<string> {
  try {
    const raw = localStorage.getItem(FOLDERS_CLOSED_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter(String) : []);
  } catch {
    return new Set();
  }
}

function storeClosedFolders(paths: Set<string>): void {
  try {
    localStorage.setItem(FOLDERS_CLOSED_KEY, JSON.stringify(Array.from(paths)));
  } catch {
    /* ignore persistence failures */
  }
}

function sameSessions(a: RecentSession[], b: RecentSession[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const folderA = (a[i].contextFolders?.[0] || a[i].contextFolder)?.trim() ?? null;
    const folderB = (b[i].contextFolders?.[0] || b[i].contextFolder)?.trim() ?? null;
    if (
      a[i].id !== b[i].id ||
      a[i].title !== b[i].title ||
      folderA !== folderB ||
      // Recency feeds the "sort by last update" order, so a changed timestamp
      // must count as a change or the groups would not re-order.
      a[i].startedAt !== b[i].startedAt ||
      a[i].lastActiveAt !== b[i].lastActiveAt ||
      // A subagent finishing flips its status dot, and nesting follows the parent.
      a[i].endedAt !== b[i].endedAt ||
      a[i].parentSessionId !== b[i].parentSessionId
    ) {
      return false;
    }
  }
  return true;
}

function groupSessionsByWorkspace(sessions: RecentSession[]): {
  projectGroups: Array<{
    path: string;
    name: string;
    sessions: RecentSession[];
    /** Newest session time in the group — 0 when no session reports one. */
    latestAt: number;
  }>;
  chats: RecentSession[];
} {
  const projects = new Map<string, RecentSession[]>();
  const chats: RecentSession[] = [];

  for (const session of sessions) {
    const rawFolder = session.contextFolders?.[0] || session.contextFolder;
    const contextFolder = rawFolder?.trim();
    if (!contextFolder) {
      chats.push(session);
      continue;
    }
    const existing = projects.get(contextFolder);
    if (existing) existing.push(session);
    else projects.set(contextFolder, [session]);
  }

  return {
    projectGroups: Array.from(projects.entries()).map(([path, list]) => ({
      path,
      name: projectDisplayName(path),
      sessions: list,
      // Sessions arrive newest-first, but take the MAX rather than list[0] so
      // the recency signal can't depend on the array staying pre-sorted.
      // Prefer LAST ACTIVITY (when the session was last used) over start time:
      // a session opened in the morning but used all day belongs near the top.
      latestAt: list.reduce(
        (max, s) => Math.max(max, s.lastActiveAt ?? s.startedAt ?? 0),
        0,
      ),
    })),
    chats,
  };
}

/**
 * Recent-sessions list rendered under the "Sessions" nav item in the sidebar
 * (like ChatGPT's sidebar chat list). Owns its own data so Layout re-renders
 * (view switches, update banners, …) never trigger fetches, and `memo` keeps
 * it off the render hot path entirely.
 *
 * Fetch strategy, cheapest first:
 *  - on open: instant read from the sessions.json cache (no DB), then one
 *    sync against state.db to pick up sessions created since the last sync
 *  - while open: refresh on window focus and on a slow interval, throttled
 *  - closed (collapsed section or icon-only sidebar): zero work, renders null
 */
/**
 * Decide whether the infinite-scroll loader should fetch the next page, given
 * the scroll container's metrics and the position recorded when the previous
 * page landed.
 *
 * Extracted as a pure function so the anti-cascade gate is testable: the bug it
 * prevents is one flick chaining many pages, which only shows up when a page
 * APPENDS rows while scrollTop sits near the bottom (scrollHeight grows, the
 * remaining-distance test instantly re-fires).
 *
 * @param scrollTop     container.scrollTop
 * @param scrollHeight  container.scrollHeight
 * @param clientHeight  container.clientHeight
 * @param loadedAt      scrollTop captured when the last page landed (null = none)
 */
export function shouldLoadNextPage(
  scrollTop: number,
  scrollHeight: number,
  clientHeight: number,
  loadedAt: number | null,
): boolean {
  const remaining = scrollHeight - scrollTop - clientHeight;
  if (remaining > INFINITE_SCROLL_THRESHOLD_PX) return false;
  // No page has landed yet — the threshold test alone decides (this is also the
  // path that auto-fills a list too short to overflow).
  if (loadedAt === null) return true;
  const canScroll = scrollHeight > clientHeight + 1;
  if (!canScroll) return true;
  const maxScroll = scrollHeight - clientHeight;
  // The gate is one-shot: it only suppresses while the recorded position is
  // still above the bottom. Sitting at the very end of a maxed-out list must
  // not stick and block loading forever.
  if (loadedAt >= maxScroll) return true;
  return scrollTop > loadedAt;
}

/**
 * May a background refresh APPLY its new list right now, or must it be deferred?
 *
 * A refresh replaces and re-sorts the whole list. Applying that mid-scroll moves
 * rows under the user's finger while the browser re-anchors the position — the
 * intermittent "stuck up/down" stutter (rare because it needs a refresh to land
 * during a gesture). Deferring until the scroll settles removes the race
 * entirely: the refresh still happens, just not while the user is dragging.
 *
 * Pure so the rule is testable — the timing that triggers it is not.
 *
 * @param isScrolling true while the container saw scroll activity recently
 */
export function canApplyRefreshNow(isScrolling: boolean): boolean {
  return !isScrolling;
}

export const SidebarRecentSessions = memo(function SidebarRecentSessions({
  open,
  activeProfile,
  currentSessionId,
  loadingSessionIds,
  resumingSessionId,
  onSelect,
  onSessionDeleted,
  onNewChatInProject,
  onChatWithBot,
  onOpenGroupChat,
  currentGroupChatId,
  activeBotProfile,
  searchOpen,
  onSearchOpenChange,
  scrollRootRef,
  sidebarTab,
}: {
  open: boolean;
  /** Active profile — the list is per-profile, so switching forces a reload. */
  activeProfile: string;
  currentSessionId: string | null;
  /** Session ids of every run currently generating (multiple run at once). */
  loadingSessionIds: Set<string>;
  /** A session whose history is being fetched for resume (transient spinner). */
  resumingSessionId: string | null;
  onSelect: (sessionId: string) => void;
  /** Notifies Layout when a row is deleted so it can leave a stale active chat. */
  onSessionDeleted?: (sessionId: string) => void;
  onNewChatInProject?: (folderPath: string) => void;
  onChatWithBot?: (profileName: string) => void;
  onOpenGroupChat?: (group: GroupChatRecord) => void;
  currentGroupChatId?: string | null;
  activeBotProfile?: string | null;
  /** Scroll container owned by Layout; nearing its bottom loads the next page. */
  scrollRootRef: RefObject<HTMLDivElement | null>;
  /** Session search: when true, a filter input filters the session lists. */
  searchOpen: boolean;
  onSearchOpenChange: (open: boolean) => void;
  /**
   * Which list to show. Owned by Layout because the switcher renders in the
   * navigation block above this list, not inside it.
   */
  sidebarTab: "sessions" | "bots";
}): React.JSX.Element | null {
  const { t } = useI18n();
  const [groupChats, setGroupChats] = useState<GroupChatRecord[]>(() =>
    loadStoredGroupChats(),
  );
  const [activityToasts, setActivityToasts] = useState<boolean>(() => {
    try {
      return localStorage.getItem("hermes.activityToasts") !== "false";
    } catch {
      return true;
    }
  });

  const handleCreateGroupChat = useCallback(
    (name: string, memberIds: string[]) => {
      const record: GroupChatRecord = {
        id: `group-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        name,
        memberIds,
        createdAt: Date.now(),
        lastMessage: `Group with ${memberIds.length} bots`,
      };
      setGroupChats((prev) => {
        const next = [record, ...prev];
        saveStoredGroupChats(next);
        return next;
      });
      onOpenGroupChat?.(record);
    },
    [onOpenGroupChat],
  );
  const [showBotNewMenu, setShowBotNewMenu] = useState(false);
  const [showGroupChatModal, setShowGroupChatModal] = useState(false);
  const botNewMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem("hermes.activityToasts", String(activityToasts));
    } catch {}
  }, [activityToasts]);

  useEffect(() => {
    const handleGroupChatUpdate = (event: Event) => {
      const detail = (event as CustomEvent<{
        groupId: string;
        patch: { name?: string; avatar?: string | null };
      }>).detail;
      if (!detail?.groupId || !detail.patch) return;
      setGroupChats((prev) => {
        const next = prev.map((group) =>
          group.id === detail.groupId ? { ...group, ...detail.patch } : group,
        );
        saveStoredGroupChats(next);
        return next;
      });
    };
    window.addEventListener("hermes-group-chat-update", handleGroupChatUpdate);
    return () => window.removeEventListener("hermes-group-chat-update", handleGroupChatUpdate);
  }, []);

  useEffect(() => {
    if (!showBotNewMenu) return;
    const onClickOutside = (e: MouseEvent) => {
      if (botNewMenuRef.current && !botNewMenuRef.current.contains(e.target as Node)) {
        setShowBotNewMenu(false);
      }
    };
    window.addEventListener("mousedown", onClickOutside);
    return () => window.removeEventListener("mousedown", onClickOutside);
  }, [showBotNewMenu]);
  const [profiles, setProfiles] = useState<
    Array<{
      id: string;
      name: string;
      model: string;
      provider: string;
      color?: string;
      avatar?: string | null;
      gatewayRunning: boolean;
      lastMessage?: string;
      lastActive?: number;
    }>
  >([]);
  const [sessions, setSessions] = useState<RecentSession[]>([]);
  // True when the profile has more cache rows than the sidebar has loaded.
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [projectsOpen, setProjectsOpen] = useState(() =>
    readStoredOpen(PROJECTS_OPEN_KEY),
  );
  const [chatsOpen, setChatsOpen] = useState(() =>
    readStoredOpen(CHATS_OPEN_KEY),
  );
  const [closedProjectFolders, setClosedProjectFolders] = useState<Set<string>>(
    () => readStoredClosedFolders(),
  );
  const [pinnedIds, setPinnedIds] = useState<Set<string>>(() =>
    readStoredPinned(activeProfile),
  );
  const pinnedIdsRef = useRef(pinnedIds);
  useEffect(() => {
    pinnedIdsRef.current = pinnedIds;
  }, [pinnedIds]);
  const [pinnedMeta, setPinnedMeta] = useState<Map<string, RecentSession>>(() =>
    readStoredPinnedMeta(activeProfile),
  );
  const [pinnedOpen, setPinnedOpen] = useState(() =>
    readStoredOpen(PINNED_OPEN_KEY),
  );
  // Parent ids whose subagent group is expanded. Session-only on purpose:
  // groups start collapsed so the list stays short after a restart.
  const [expandedAgentGroups, setExpandedAgentGroups] = useState<Set<string>>(
    () => new Set(),
  );
  // Row whose context menu is open, anchored to viewport coordinates.
  const [menuTarget, setMenuTarget] = useState<SidebarMenuTarget | null>(null);
  // Inline rename: the row id being edited and its working title.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const editingIdRef = useRef<string | null>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  // Project-heading context menu (right-click), anchored to the cursor.
  const [projectMenu, setProjectMenu] = useState<{
    path: string;
    x: number;
    y: number;
  } | null>(null);
  // Context menu for the "Projects" SECTION HEADING (right-click) — currently
  // just the sort order. Separate from `projectMenu`, which is per-project.
  const [projectsSectionMenu, setProjectsSectionMenu] = useState<{
    x: number;
    y: number;
  } | null>(null);
  // Inline project rename: the folder path being edited and its working alias.
  const [editingProjectPath, setEditingProjectPath] = useState<string | null>(
    null,
  );
  const [editingProjectAlias, setEditingProjectAlias] = useState("");
  const projectRenameInputRef = useRef<HTMLInputElement>(null);
  // Re-render whenever any project alias changes (see projectAliases.ts);
  // the version string also feeds the memo deps below so names recompute.
  const projectAliasesVersion = useProjectAliases();
  // Pending delete confirmation (small inline dialog in a portal-free overlay).
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  // Multi-select bulk delete state.
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkDeleteError, setBulkDeleteError] = useState<string | null>(null);
  const [pendingBulkDelete, setPendingBulkDelete] = useState<
    { title: string; ids: string[] } | null
  >(null);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const lastRefreshRef = useRef(0);
  const sessionsRef = useRef<RecentSession[]>([]);
  const hasMoreRef = useRef(false);
  const loadingMoreRef = useRef(false);
  /**
   * How many rows the CURRENT list window represents, updated SYNCHRONOUSLY
   * wherever the list is written (`appendPage`, `applyLoadedWindow`).
   *
   * This is the paging OFFSET. It deliberately is not derived from
   * `sessionsRef`, which only catches up in a post-paint effect: during the
   * await in `loadNextPage` the state has not committed yet, so a ref read
   * there returns the PREVIOUS length and re-requests the same page. That
   * page then dedupes to nothing, `scrollHeight` never grows, and the bottom
   * threshold stays satisfied — an endless load/at-bottom loop (the reported
   * "auto scroll up and down infinitely until I scroll up").
   *
   * SCOPE: this closes a zero-progress re-request. It is a correctness fix
   * for the paging offset, NOT a verified fix for the reported oscillation:
   * a component-level repro was attempted and did NOT go red against the
   * original code, so the oscillation itself remains unproven here.
   */
  const loadedCountRef = useRef(0);

  useEffect(() => {
    // Reconcile the paging offset with the list that actually rendered.
    //
    // `loadedCountRef` is advanced synchronously so an in-flight load cannot
    // re-request a page, but LOCAL mutations (delete, bulk delete, rename
    // filtering) also change the rendered length without going through
    // `appendPage`/`applyLoadedWindow`. Left alone, deleting rows would leave
    // the offset past the real end and silently skip sessions; a refresh that
    // grows the list could leave it short and re-request a page we hold.
    // Capping to the rendered length keeps the next request anchored to truth.
    //
    // Deliberately NOT lowering it below what a page request is in flight from:
    // `loadNextPage` compares its captured offset against this ref and bails if
    // it changed, so a legitimate re-anchor during an await is safe.
    if (sessions.length < loadedCountRef.current) {
      loadedCountRef.current = sessions.length;
    }
  }, [sessions]);

  useEffect(() => {
    sessionsRef.current = sessions;
  }, [sessions]);

  useEffect(() => {
    hasMoreRef.current = hasMore;
  }, [hasMore]);

  useEffect(() => {
    editingIdRef.current = editingId;
  }, [editingId]);

  useEffect(() => {
    storePinned(activeProfile, pinnedIds, pinnedMeta);
  }, [activeProfile, pinnedIds, pinnedMeta]);

  const normalizeRows = useCallback<
    (
      list: Array<{
        id: string;
        title: string;
        contextFolder?: string | null;
        contextFolders?: string[];
        startedAt?: number;
        lastActiveAt?: number;
        parentSessionId?: string | null;
        endedAt?: number | null;
      }>,
      limit?: number,
    ) => { rows: RecentSession[]; consumed: number }
  >(
    (list, limit = RECENT_SESSIONS_PAGE_SIZE) =>
      // The limit counts top-level rows; each parent's subagent runs ride along
      // (the render nests them), and `consumed` is the raw cache offset reached.
      pageTopLevel(
        list.map(
          ({
            id,
            title,
            contextFolder,
            contextFolders,
            startedAt,
            lastActiveAt,
            parentSessionId,
            endedAt,
          }) => {
            const folder =
              (Array.isArray(contextFolders) && contextFolders[0]) ||
              contextFolder ||
              null;
            return {
              id,
              title,
              contextFolder: folder?.trim() || null,
              contextFolders: Array.isArray(contextFolders)
                ? contextFolders
                : folder
                  ? [folder]
                  : [],
              startedAt: typeof startedAt === "number" ? startedAt : undefined,
              lastActiveAt:
                typeof lastActiveAt === "number" ? lastActiveAt : undefined,
              parentSessionId: parentSessionId ?? null,
              endedAt,
            };
          },
        ),
        limit,
      ),
    [],
  );

  const applyFirstPage = useCallback(
    (
      list: Array<{
        id: string;
        title: string;
        contextFolder?: string | null;
      }>,
    ): void => {
      setHasMore(list.length > RECENT_SESSIONS_PAGE_SIZE);
      const { rows: next, consumed } = normalizeRows(list);
      // This is the page the list OPENS with, so it defines the first paging
      // offset. Without this the offset stayed 0 and the first scroll
      // re-requested the page already on screen.
      loadedCountRef.current = consumed;
      // Skip the state update (and re-render) when nothing changed — the
      // common case for periodic refreshes.
      setSessions((prev) => (sameSessions(prev, next) ? prev : next));
    },
    [normalizeRows],
  );

  const applyLoadedWindow = useCallback(
    (
      list: Array<{
        id: string;
        title: string;
        contextFolder?: string | null;
      }>,
    ): void => {
      // Count top-level rows only: the limit is in top-level rows, and counting
      // nested agents would grow the window on every refresh.
      const loadedLimit = Math.max(
        RECENT_SESSIONS_PAGE_SIZE,
        nestSubagents(sessionsRef.current).topLevel.length,
      );
      setHasMore(list.length > loadedLimit);
      const { rows: next, consumed } = normalizeRows(list, loadedLimit);
      // Advance the paging offset SYNCHRONOUSLY, so a load already in flight
      // sees the new window rather than appending a stale one on top of it.
      loadedCountRef.current = consumed;
      setSessions((prev) => (sameSessions(prev, next) ? prev : next));
    },
    [normalizeRows],
  );

  const appendPage = useCallback(
    (
      list: Array<{
        id: string;
        title: string;
        contextFolder?: string | null;
      }>,
    ): void => {
      setHasMore(list.length > RECENT_SESSIONS_PAGE_SIZE);
      const page = normalizeRows(list).rows;
      if (page.length === 0) return;
      // Advance the offset by the number of rows the SERVER returned, not by how
      // many were new to this list. A page can overlap what we already hold
      // (dedupe below drops the duplicates); counting only the survivors would
      // re-request the same window forever, because the offset would never reach
      // past it. `hasMore` already told us the server had more at this offset.
      loadedCountRef.current += Math.min(
        list.length,
        RECENT_SESSIONS_PAGE_SIZE,
      );
      setSessions((prev) => {
        const seen = new Set(prev.map((s) => s.id));
        const next = [...prev];
        for (const session of page) {
          if (!seen.has(session.id)) next.push(session);
        }
        return sameSessions(prev, next) ? prev : next;
      });
    },
    [normalizeRows],
  );

  const syncPinnedFromList = useCallback(
    (
      list: Array<{
        id: string;
        title: string;
        contextFolder?: string | null;
        contextFolders?: string[];
        parentSessionId?: string | null;
      }>,
    ): void => {
      if (!Array.isArray(list) || pinnedIdsRef.current.size === 0) return;
      setPinnedMeta((prevMeta) => {
        let changed = false;
        const nextMeta = new Map(prevMeta);
        for (const item of list) {
          if (pinnedIdsRef.current.has(item.id)) {
            const folder =
              (Array.isArray(item.contextFolders) && item.contextFolders[0]) ||
              item.contextFolder ||
              null;
            const normalized: RecentSession = {
              id: item.id,
              title: item.title,
              contextFolder: folder?.trim() || null,
              contextFolders: Array.isArray(item.contextFolders)
                ? item.contextFolders
                : folder
                  ? [folder]
                  : [],
              parentSessionId: item.parentSessionId ?? null,
            };
            const existing = nextMeta.get(item.id);
            if (
              !existing ||
              existing.title !== normalized.title ||
              existing.contextFolder !== normalized.contextFolder
            ) {
              nextMeta.set(item.id, normalized);
              changed = true;
            }
          }
        }
        return changed ? nextMeta : prevMeta;
      });
    },
    [],
  );

  const refresh = useCallback(
    async (force = false): Promise<void> => {
      const now = Date.now();
      if (!force && now - lastRefreshRef.current < REFRESH_THROTTLE_MS) return;
      // Defer while the user is scrolling: the apply REPLACES and re-sorts the
      // list, so rows would move under their finger (the "stuck up/down"
      // stutter). Recorded once and run when scrolling settles — a forced
      // refresh is deferred too, since the reason for it does not change
      // whether disturbing a gesture is acceptable.
      if (!canApplyRefreshNow(isScrollingRef.current)) {
        deferredRefreshRef.current = () => void refresh(force);
        return;
      }
      lastRefreshRef.current = now;
      try {
        const synced = await window.hermesAPI.syncSessionCache();
        // Re-check: the list may have STARTED scrolling during the await, and
        // applying now would still move rows mid-gesture.
        if (!canApplyRefreshNow(isScrollingRef.current)) {
          deferredRefreshRef.current = () => {
            lastRefreshRef.current = 0; // let the retry through the throttle
            void refresh(force);
          };
          return;
        }
        applyLoadedWindow(synced);
        syncPinnedFromList(synced);
      } catch {
        // keep whatever we had — the list is best-effort UI sugar
      }
    },
    [applyLoadedWindow, syncPinnedFromList],
  );

  // Scroll position captured when a page finished loading. Auto-load stays
  // suppressed until the user scrolls past it, so one flick cannot chain pages.
  const pageLoadedAtScrollRef = useRef<number | null>(null);

  const loadNextPage = useCallback(async (): Promise<void> => {
    if (!open || !hasMoreRef.current || loadingMoreRef.current) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    // Take the OFFSET from a ref advanced SYNCHRONOUSLY, not from
    // `sessionsRef` (synced in a post-paint effect, so it can still hold the
    // PREVIOUS length). A stale read re-requests the page already held:
    // `appendPage` dedupes by id, so ZERO rows are added, `scrollHeight` does
    // not grow, and the bottom threshold stays satisfied — a zero-progress
    // re-fire. Fixed here regardless; this is NOT a confirmed repro of the
    // reported oscillation (a component repro was attempted and did not fail
    // against the original code).
    const offset = loadedCountRef.current;
    try {
      const nextPage = await window.hermesAPI.listCachedSessions(
        RECENT_SESSIONS_PAGE_SIZE + 1,
        offset,
      );
      // Guard against a refresh that replaced the list while this page was in
      // flight: the offset we asked from may no longer be valid, and appending
      // would then splice an unrelated window onto the new list.
      if (loadedCountRef.current !== offset) return;
      appendPage(nextPage);
      // Remember where the container was when this page landed. The rows just
      // grew, so the bottom-threshold test would otherwise fire again
      // immediately and chain another page from the same flick.
      pageLoadedAtScrollRef.current = scrollRootRef.current?.scrollTop ?? null;
    } catch {
      // keep the current list; scrolling can retry on the next event
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }, [appendPage, open, scrollRootRef]);

  const maybeLoadNextPage = useCallback((): void => {
    const root = scrollRootRef.current;
    if (!projectsOpen && !chatsOpen) return;
    if (!root || !hasMoreRef.current || loadingMoreRef.current) return;
    // The anti-cascade gate: after a page lands, only load again once the user
    // has actually scrolled further (see shouldLoadNextPage). Without it,
    // appending rows re-fired the bottom-threshold test and one flick dumped
    // several pages at once.
    if (
      !shouldLoadNextPage(
        root.scrollTop,
        root.scrollHeight,
        root.clientHeight,
        pageLoadedAtScrollRef.current,
      )
    ) {
      return;
    }
    void loadNextPage();
  }, [chatsOpen, loadNextPage, projectsOpen, scrollRootRef]);

  // Initial load when the section opens: paint from the JSON cache
  // immediately (no DB access), then sync once for anything new.
  // Sequenced so sync always wins over cache (avoids race where stale
  // cache overwrites fresh sync if sync resolves first).
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void (async () => {
      try {
        const cached = await window.hermesAPI.listCachedSessions(
          // One over the page size so the cache read alone can decide whether
          // another page exists without a separate count query.
          RECENT_SESSIONS_PAGE_SIZE + 1,
        );
        if (!cancelled) {
          applyFirstPage(cached);
          syncPinnedFromList(cached);
        }
      } catch {
        /* ignore cache read errors */
      }
      lastRefreshRef.current = Date.now();
      try {
        const synced = await window.hermesAPI.syncSessionCache();
        if (!cancelled) {
          applyFirstPage(synced);
          syncPinnedFromList(synced);
        }
      } catch {
        // cache read above already painted something
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, activeProfile, applyFirstPage, syncPinnedFromList]);

  const loadBotProfiles = useCallback(async () => {
    try {
      const list = await window.hermesAPI.listProfiles();
      // Fetch latest session for each bot individually using cached/session queries
      const enriched = await Promise.all(
        list.map(async (p) => {
          let lastMessage = "";
          let lastActive = 0;
          try {
            // Read cached sessions for this specific profile directly from cache
            const profileSessions = await window.hermesAPI.listCachedSessions(1);
            if (profileSessions && profileSessions.length > 0 && p.id === activeProfile) {
              lastMessage = profileSessions[0].title || "";
            }
          } catch {}
          return {
            ...p,
            lastMessage: lastMessage || (p.model ? p.model.split("/").pop() : undefined),
            lastActive,
          };
        }),
      );
      setProfiles(enriched);
    } catch {}
  }, [activeProfile]);

  useEffect(() => {
    if (open && sidebarTab === "bots") {
      void loadBotProfiles();
    }
  }, [open, sidebarTab, loadBotProfiles]);


  const handleOpenBotChat = useCallback(
    (profileId: string) => {
      onChatWithBot?.(profileId);
    },
    [onChatWithBot],
  );

  // While open: pick up background sessions (gateway, cron, other devices)
  // on focus and on a slow timer. No listeners or timers at all when closed.
  useEffect(() => {
    if (!open) return;
    const timer = setInterval(() => void refresh(), RECENT_REFRESH_MS);
    const onFocus = (): void => {
      void refresh();
    };
    const onContextFolderChanged = (): void => {
      void refresh(true);
    };
    const onSessionDbSynced = (): void => {
      void refresh(true);
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener(
      "hermes-session-context-folder-changed",
      onContextFolderChanged,
    );
    window.addEventListener("hermes-session-db-synced", onSessionDbSynced);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener(
        "hermes-session-context-folder-changed",
        onContextFolderChanged,
      );
      window.removeEventListener("hermes-session-db-synced", onSessionDbSynced);
    };
  }, [open, refresh]);

  const pendingMaybeLoadRef = useRef(false);
  // ── Scroll-aware refresh deferral ────────────────────────────────────────
  // A background refresh REPLACES the session list (applyLoadedWindow), which
  // re-sorts it by last activity. If that lands mid-scroll, rows move under the
  // user's finger and the browser's scroll anchoring fights their gesture — the
  // reported "stuck up/down" stutter. So a refresh requested while the list is
  // scrolling is DEFERRED until scrolling settles, then run once.
  const isScrollingRef = useRef(false);
  const scrollIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const deferredRefreshRef = useRef<(() => void) | null>(null);
  const SCROLL_IDLE_MS = 180;

  const onScrollActivity = useCallback((): void => {
    isScrollingRef.current = true;
    if (scrollIdleTimerRef.current !== null) {
      clearTimeout(scrollIdleTimerRef.current);
    }
    scrollIdleTimerRef.current = setTimeout(() => {
      scrollIdleTimerRef.current = null;
      isScrollingRef.current = false;
      // Run whatever was deferred, exactly once.
      const deferred = deferredRefreshRef.current;
      deferredRefreshRef.current = null;
      deferred?.();
    }, SCROLL_IDLE_MS);
  }, []);

  useEffect(() => {
    if (!open) return;
    const root = scrollRootRef.current;
    if (!root) return;
    const onScroll = (): void => {
      onScrollActivity();
      if (pendingMaybeLoadRef.current) return;
      pendingMaybeLoadRef.current = true;
      queueMicrotask(() => {
        pendingMaybeLoadRef.current = false;
        maybeLoadNextPage();
      });
    };
    root.addEventListener("scroll", onScroll, { passive: true });
    maybeLoadNextPage();
    return () => {
      root.removeEventListener("scroll", onScroll);
      pendingMaybeLoadRef.current = false;
      if (scrollIdleTimerRef.current !== null) {
        clearTimeout(scrollIdleTimerRef.current);
        scrollIdleTimerRef.current = null;
      }
      isScrollingRef.current = false;
    };
  }, [maybeLoadNextPage, onScrollActivity, open, scrollRootRef]);
  // The deferral gate must outlive the scroll effect above (which re-subscribes
  // whenever maybeLoadNextPage changes); this keeps the timer alive across that.
  useEffect(
    () => () => {
      if (scrollIdleTimerRef.current !== null) {
        clearTimeout(scrollIdleTimerRef.current);
        scrollIdleTimerRef.current = null;
      }
    },
    [],
  );

  // If the first page does not fill the sidebar, keep paging until the scroll
  // container has real overflow or the cache runs out.
  useEffect(() => {
    if (open) maybeLoadNextPage();
  }, [hasMore, maybeLoadNextPage, open, sessions.length]);

  // Resuming/switching sessions reorders recency — refresh (throttled).
  // Also refreshes when going to "New Chat" (currentSessionId becomes null)
  // so the just-left session appears in the list immediately.
  useEffect(() => {
    if (open) void refresh();
  }, [open, currentSessionId, refresh]);

  // Switching agent points the list at a different profile's DB. Force a
  // reload immediately (bypassing the throttle) so the list isn't stale.
  const prevProfileRef = useRef(activeProfile);
  useEffect(() => {
    if (prevProfileRef.current === activeProfile) return;
    prevProfileRef.current = activeProfile;
    setPinnedIds(readStoredPinned(activeProfile));
    setPinnedMeta(readStoredPinnedMeta(activeProfile));
    void refresh(true);
  }, [activeProfile, refresh]);

  // Keep the wrapper mounted so the collapse/expand animates with CSS grid
  // tracks. Effects above are still gated on `open`, so a collapsed sidebar
  // does no fetching while keeping the last-loaded list ready to animate.
  const expanded = open;

  // Pinned rows are pulled out of the normal grouping and shown in their own
  // section at the top (ChatGPT-style), preserving recency order.
  const pinnedSessions = useMemo(() => {
    const result: RecentSession[] = [];
    for (const id of pinnedIds) {
      const live = sessions.find((s) => s.id === id);
      if (live) {
        result.push(live);
      } else {
        const cached = pinnedMeta.get(id);
        if (cached) {
          result.push(cached);
        } else {
          result.push({
            id,
            title: `Session ${id.slice(0, 8)}`,
            contextFolder: null,
            contextFolders: [],
            parentSessionId: null,
          });
        }
      }
    }
    return result;
  }, [sessions, pinnedIds, pinnedMeta]);
  // Subagent runs nest under their parent row (pinned parents included), so
  // only top-level rows feed the Projects/Chats grouping.
  const { topLevel, childrenByParent } = useMemo(
    () =>
      nestSubagents(
        sessions.filter((s) => !pinnedIds.has(s.id)),
        pinnedIds,
      ),
    [sessions, pinnedIds],
  );
  const { projectGroups, chats } = useMemo(
    () => groupSessionsByWorkspace(topLevel),
    [topLevel, projectAliasesVersion],
  );
  // Bulk actions on a section also take the agents nested under its rows, so
  // deleting a project never strands its subagent runs as hidden orphans.
  const withAgents = (ids: string[]): string[] =>
    ids.flatMap((id) => [
      id,
      ...(childrenByParent.get(id) ?? []).map((c) => c.id),
    ]);
  // Ordering of the Projects section (right-click the "Projects" heading to
  // change it). Persisted in localStorage, so it survives an app restart.
  const projectSort = useProjectSort();
  // Recency is remembered across loads: a project's latestAt can only be seen
  // through the LOADED window, so without this a project whose sessions fall
  // outside that window sorts by whatever one session happened to be in it.
  const sortedProjectGroups = useMemo(() => {
    const remembered = rememberProjectRecency(projectGroups);
    return sortProjectGroups(
      applyRememberedRecency(projectGroups, remembered),
      projectSort,
    );
  }, [projectGroups, projectSort]);

  // Session search (the magnifier next to the collapse toggle): filters every
  // section by title or context folder, case-insensitively.
  const [searchQuery, setSearchQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const q = searchQuery.trim().toLowerCase();
  const matchesQuery = (s: RecentSession): boolean =>
    !q ||
    s.title.toLowerCase().includes(q) ||
    (s.contextFolder ?? "").toLowerCase().includes(q);
  // A parent stays in search results when one of its agents matches.
  const rowMatches = (s: RecentSession): boolean =>
    matchesQuery(s) || (childrenByParent.get(s.id) ?? []).some(matchesQuery);
  const filteredPinned = useMemo(
    () => (q ? pinnedSessions.filter(rowMatches) : pinnedSessions),
    [pinnedSessions, q, childrenByParent],
  );
  // While searching, matching sections force-open: the query already
  // whittled the lists to matches, so collapsing them would hide results.
  const effectiveProjectsOpen = q !== "" ? true : projectsOpen;
  const effectiveChatsOpen = q !== "" ? true : chatsOpen;

  const filteredChats = useMemo(
    () => (q ? chats.filter(rowMatches) : chats),
    [chats, q, childrenByParent],
  );
  const filteredGroups = useMemo(
    () =>
      q
        ? sortedProjectGroups
            .map((g) => ({ ...g, sessions: g.sessions.filter(rowMatches) }))
            .filter((g) => g.sessions.length > 0)
        : sortedProjectGroups,
    [sortedProjectGroups, q, childrenByParent],
  );
  const noMatches = q && filteredChats.length === 0 && filteredPinned.length === 0 && filteredGroups.length === 0;
  // Auto-focus on open; clear the query when closed.
  useEffect(() => {
    if (searchOpen) {
      searchInputRef.current?.focus();
    } else {
      setSearchQuery("");
    }
  }, [searchOpen]);

  // Every distinct project folder currently in use, so "Move to project" lists
  // them all — even ones whose only conversation is pinned or filtered out.
  const projectChoices = useMemo<SidebarMenuProject[]>(() => {
    const byPath = new Map<string, SidebarMenuProject>();
    for (const s of sessions) {
      const folder = s.contextFolder?.trim();
      if (folder && !byPath.has(folder)) {
        byPath.set(folder, { path: folder, name: projectDisplayName(folder) });
      }
    }
    return Array.from(byPath.values());
  }, [sessions, projectAliasesVersion]);

  const togglePinned = (): void => {
    setPinnedOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(PINNED_OPEN_KEY, String(next));
      } catch {
        /* ignore persistence failures */
      }
      return next;
    });
  };

  const handleTogglePin = useCallback((id: string): void => {
    setPinnedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
        const found = sessionsRef.current.find((s) => s.id === id);
        if (found) {
          setPinnedMeta((prevMeta) => {
            const nextMeta = new Map(prevMeta);
            nextMeta.set(id, found);
            return nextMeta;
          });
        }
      }
      return next;
    });
  }, []);

  useEffect(() => {
    if (sessions.length === 0 || pinnedIds.size === 0) return;
    setPinnedMeta((prevMeta) => {
      let changed = false;
      const nextMeta = new Map(prevMeta);
      for (const id of pinnedIds) {
        const found = sessions.find((s) => s.id === id);
        if (found) {
          const existing = nextMeta.get(id);
          if (
            !existing ||
            existing.title !== found.title ||
            existing.contextFolder !== found.contextFolder
          ) {
            nextMeta.set(id, found);
            changed = true;
          }
        }
      }
      return changed ? nextMeta : prevMeta;
    });
  }, [sessions, pinnedIds]);

  const startRename = useCallback((s: RecentSession): void => {
    setEditingId(s.id);
    setEditingTitle(s.title || "");
    setTimeout(() => {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }, 0);
  }, []);

  const cancelRename = useCallback((): void => {
    setEditingId(null);
    setEditingTitle("");
  }, []);

  const confirmRename = useCallback(
    async (id: string, value: string): Promise<void> => {
      const trimmed = value.trim();
      const current = sessionsRef.current.find((s) => s.id === id);
      if (!trimmed || trimmed === (current?.title ?? "")) {
        cancelRename();
        return;
      }
      const previous = current?.title ?? "";
      // Optimistic local update; roll back if the write fails.
      setSessions((prev) =>
        prev.map((s) => (s.id === id ? { ...s, title: trimmed } : s)),
      );
      if (editingIdRef.current === id) cancelRename();
      try {
        await window.hermesAPI.updateSessionTitle(id, trimmed);
        setPinnedMeta((prev) => {
          if (!prev.has(id)) return prev;
          const next = new Map(prev);
          const item = next.get(id)!;
          next.set(id, { ...item, title: trimmed });
          return next;
        });
        // Keep the top-bar session tab in sync with a sidebar rename: the
        // ActiveSessionsBar label comes from Layout's runs state, which has no
        // other way to learn about a rename performed here.
        window.dispatchEvent(
          new CustomEvent("hermes-session-title-changed", {
            detail: { sessionId: id, title: trimmed },
          }),
        );
      } catch (err) {
        console.error("Failed to rename session", id, err);
        setSessions((prev) =>
          prev.map((s) => (s.id === id ? { ...s, title: previous } : s)),
        );
      }
    },
    [cancelRename],
  );

  const startProjectRename = useCallback((path: string): void => {
    setEditingProjectPath(path);
    setEditingProjectAlias(getProjectAlias(path) ?? projectDisplayName(path));
    setTimeout(() => {
      projectRenameInputRef.current?.focus();
      projectRenameInputRef.current?.select();
    }, 0);
  }, []);

  const cancelProjectRename = useCallback((): void => {
    setEditingProjectPath(null);
    setEditingProjectAlias("");
  }, []);

  const confirmProjectRename = useCallback(
    (path: string, value: string): void => {
      const trimmed = value.trim();
      const current = getProjectAlias(path) ?? projectDisplayName(path);
      if (trimmed !== current) setProjectAlias(path, trimmed);
      cancelProjectRename();
    },
    [cancelProjectRename],
  );

  // Dismiss the project context menu on outside mousedown while it is open.
  useEffect(() => {
    if (!projectMenu) return;
    const onMouseDown = (e: MouseEvent): void => {
      const target = e.target as HTMLElement | null;
      if (!target?.closest(".sidebar-project-rename-menu")) {
        setProjectMenu(null);
      }
    };
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, [projectMenu]);

  // Dismiss the Projects-heading menu the same way.
  useEffect(() => {
    if (!projectsSectionMenu) return;
    const onMouseDown = (e: MouseEvent): void => {
      const target = e.target as HTMLElement | null;
      if (!target?.closest(".sidebar-project-sort-menu")) {
        setProjectsSectionMenu(null);
      }
    };
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, [projectsSectionMenu]);

  const handleMoveToProject = useCallback(
    async (id: string, folder: string | null): Promise<void> => {
      const normalized = folder?.trim() || null;
      const current = sessionsRef.current.find((s) => s.id === id);
      if ((current?.contextFolder ?? null) === normalized) return;
      const previous = current?.contextFolder ?? null;
      setSessions((prev) =>
        prev.map((s) =>
          s.id === id ? { ...s, contextFolder: normalized } : s,
        ),
      );
      try {
        await window.hermesAPI.setSessionContextFolder(id, normalized);
        setPinnedMeta((prev) => {
          if (!prev.has(id)) return prev;
          const next = new Map(prev);
          const item = next.get(id)!;
          next.set(id, { ...item, contextFolder: normalized });
          return next;
        });
        // Other surfaces (chat view, Sessions screen) listen for this to
        // refresh their own grouping.
        window.dispatchEvent(
          new CustomEvent("hermes-session-context-folder-changed"),
        );
      } catch (err) {
        console.error("Failed to move session to project", id, err);
        setSessions((prev) =>
          prev.map((s) =>
            s.id === id ? { ...s, contextFolder: previous } : s,
          ),
        );
      }
    },
    [],
  );

  const handlePickNewFolder = useCallback(
    async (id: string): Promise<void> => {
      try {
        const folder = await window.hermesAPI.selectFolder();
        if (folder) await handleMoveToProject(id, folder);
      } catch (err) {
        console.error("Folder selection failed", err);
      }
    },
    [handleMoveToProject],
  );

  const confirmDelete = useCallback(
    async (id: string): Promise<void> => {
      setDeleting(true);
      setSessions((prev) => prev.filter((s) => s.id !== id));
      setPinnedIds((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      setPinnedMeta((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Map(prev);
        next.delete(id);
        return next;
      });
      try {
        await window.hermesAPI.deleteSession(id);
        onSessionDeleted?.(id);
      } catch (err) {
        console.error("Failed to delete session", id, err);
      } finally {
        setDeleting(false);
        setPendingDeleteId(null);
        void refresh(true);
      }
    },
    [onSessionDeleted, refresh],
  );

  const confirmBulkDelete = useCallback(
    async (ids: string[]): Promise<void> => {
      setBulkDeleting(true);
      const idSet = new Set(ids);
      setSessions((prev) => prev.filter((s) => !idSet.has(s.id)));
      setPinnedIds((prev) => {
        let changed = false;
        const next = new Set(prev);
        for (const id of ids) {
          if (next.has(id)) {
            next.delete(id);
            changed = true;
          }
        }
        return changed ? next : prev;
      });
      setPinnedMeta((prev) => {
        let changed = false;
        const next = new Map(prev);
        for (const id of ids) {
          if (next.has(id)) {
            next.delete(id);
            changed = true;
          }
        }
        return changed ? next : prev;
      });
      // Rows the backend kept (a live turn owns them, or the request failed)
      // stay selected with a visible error instead of silently reappearing.
      let kept: string[] = [];
      try {
        const result = await window.hermesAPI.deleteSessions(ids);
        kept = result?.failed ?? [];
      } catch (err) {
        console.error("Failed to bulk delete sessions", ids, err);
        kept = ids;
      }
      const keptSet = new Set(kept);
      for (const id of ids) if (!keptSet.has(id)) onSessionDeleted?.(id);
      setBulkDeleting(false);
      setPendingBulkDelete(null);
      if (kept.length > 0) {
        setSelectedIds(keptSet);
        setSelectMode(true);
        setBulkDeleteError(
          kept.length === ids.length
            ? "Couldn't delete"
            : `Couldn't delete ${kept.length}`,
        );
      } else {
        setSelectedIds(new Set());
        setSelectMode(false);
        setBulkDeleteError(null);
      }
      void refresh(true);
    },
    [onSessionDeleted, refresh],
  );

  // `linked` = the row's nested agents, which follow the parent's checkbox.
  const handleToggleSelect = useCallback(
    (id: string, linked: string[] = []): void => {
      setBulkDeleteError(null);
      setSelectedIds((prev) => {
        const next = new Set(prev);
        const on = !next.has(id);
        for (const x of [id, ...linked]) {
          if (on) next.add(x);
          else next.delete(x);
        }
        return next;
      });
    },
    [],
  );

  // Add one row to the selection, entering selection mode first. Used by the
  // row menu's "Select" item and by Ctrl/Cmd-click.
  // Takes the row plus its nested agents (see withAgents).
  const addToSelection = useCallback((ids: string[]): void => {
    setSelectMode(true);
    setSelectedIds((prev) => new Set([...prev, ...ids]));
  }, []);

  const exitSelection = useCallback((): void => {
    setSelectMode(false);
    setSelectedIds(new Set());
    setBulkDeleteError(null);
  }, []);

  useEffect(() => {
    if (!selectMode) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === "Escape" && !pendingBulkDelete) exitSelection();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectMode, pendingBulkDelete, exitSelection]);

  const enterSelectionForProject = useCallback((groupIds: string[]): void => {
    setSelectedIds(new Set());
    setSelectMode(true);
    const next = new Set<string>();
    for (const id of groupIds) next.add(id);
    setSelectedIds(next);
  }, []);

  const requestDeleteAllInProject = useCallback(
    (projectName: string, groupIds: string[]): void => {
      setPendingBulkDelete({
        title: `Delete all ${groupIds.length} conversation${groupIds.length === 1 ? "" : "s"} in "${projectName}"?`,
        ids: groupIds,
      });
    },
    [],
  );

  const requestDeleteSelected = useCallback((): void => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    setPendingBulkDelete({
      title: `Delete ${ids.length} selected conversation${ids.length === 1 ? "" : "s"}?`,
      ids,
    });
  }, [selectedIds]);

  const openMenuForSession = useCallback(
    (s: RecentSession, x: number, y: number): void => {
      setMenuTarget({
        id: s.id,
        title: s.title,
        contextFolder: s.contextFolder ?? null,
        x,
        y,
      });
    },
    [],
  );

  const toggleProjects = (): void => {
    setProjectsOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(PROJECTS_OPEN_KEY, String(next));
      } catch {
        /* ignore persistence failures */
      }
      return next;
    });
  };

  const toggleChats = (): void => {
    setChatsOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(CHATS_OPEN_KEY, String(next));
      } catch {
        /* ignore persistence failures */
      }
      return next;
    });
  };

  const toggleProjectFolder = (path: string): void => {
    setClosedProjectFolders((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      storeClosedFolders(next);
      return next;
    });
  };

  const toggleAgentGroup = (id: string): void => {
    setExpandedAgentGroups((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // A row plus its nested subagent runs. Collapsed groups still show running
  // agents and the open one, so live work never hides behind the chip.
  const renderSessionButton = (
    s: RecentSession,
    project = false,
    visible = expanded,
    pinned = false,
  ): React.JSX.Element => {
    const agents = childrenByParent.get(s.id) ?? [];
    const groupOpen = q !== "" || expandedAgentGroups.has(s.id);
    const shown =
      q !== ""
        ? agents.filter(matchesQuery)
        : groupOpen
          ? agents
          : agents.filter(
              (a) => isRunningSubagent(a) || a.id === currentSessionId,
            );
    return (
      <Fragment key={s.id}>
        {renderRow(s, project, visible, pinned, agents, groupOpen)}
        {shown.length > 0 && (
          <div
            className="sidebar-agent-group"
            role="group"
            aria-label={`Subagents of ${s.title || t("sessions.newConversation")}`}
          >
            {shown.map((a) => renderRow(a, project, visible, false, [], false, true))}
          </div>
        )}
      </Fragment>
    );
  };

  const renderRow = (
    s: RecentSession,
    project: boolean,
    visible: boolean,
    pinned: boolean,
    agents: RecentSession[] = [],
    groupOpen = false,
    nested = false,
  ): React.JSX.Element => {
    const title = nested
      ? subagentLabel(s.title || t("sessions.newConversation"))
      : s.title || t("sessions.newConversation");
    const running = nested && isRunningSubagent(s);
    const loading = resumingSessionId === s.id || loadingSessionIds.has(s.id);
    const active = !loading && currentSessionId === s.id;
    const editing = editingId === s.id;
    const menuOpen = menuTarget?.id === s.id;

    if (editing) {
      return (
        <div
          key={s.id}
          className={`sidebar-recent-session ${
            project ? "project-child" : ""
          } editing`}
        >
          <input
            ref={renameInputRef}
            className="sidebar-recent-session-rename"
            type="text"
            value={editingTitle}
            onChange={(e) => setEditingTitle(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") {
                e.preventDefault();
                void confirmRename(s.id, editingTitle);
              } else if (e.key === "Escape") {
                e.preventDefault();
                cancelRename();
              }
            }}
            onBlur={() => void confirmRename(s.id, editingTitle)}
            tabIndex={visible ? 0 : -1}
          />
        </div>
      );
    }

    // `div role=button` (not <button>) so the trailing "options" control can be
    // a real nested button without invalid button-in-button markup.
    const checked = selectMode && selectedIds.has(s.id);
    return (
      <div
        key={s.id}
        role={selectMode ? "checkbox" : "button"}
        aria-checked={selectMode ? checked : undefined}
        tabIndex={visible ? 0 : -1}
        aria-label={
          nested && !selectMode
            ? `${running ? "Running" : "Finished"} subagent: ${title}`
            : undefined
        }
        className={`sidebar-recent-session ${project ? "project-child" : ""} ${
          nested ? "agent-row" : ""
        } ${agents.length > 0 ? "has-agents" : ""} ${
          active ? "active" : ""
        } ${menuOpen ? "menu-open" : ""} ${
          q !== "" && matchesQuery(s) ? "search-match" : ""
        } ${checked ? "selected" : ""}`}
        onClick={(e) => {
          if (selectMode) handleToggleSelect(s.id, agents.map((a) => a.id));
          else if (e.ctrlKey || e.metaKey) addToSelection(withAgents([s.id]));
          else onSelect(s.id);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            if (selectMode) handleToggleSelect(s.id, agents.map((a) => a.id));
            else onSelect(s.id);
          } else if (
            agents.length > 0 &&
            (e.key === "ArrowRight" || e.key === "ArrowLeft") &&
            groupOpen !== (e.key === "ArrowRight")
          ) {
            // Tree-style: Right opens the agent group, Left closes it.
            e.preventDefault();
            toggleAgentGroup(s.id);
          }
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          openMenuForSession(s, e.clientX, e.clientY);
        }}
        title={title}
      >
        {selectMode ? (
          <span
            aria-hidden="true"
            className={`sidebar-recent-session-check ${checked ? "is-checked" : ""}`}
          >
            {checked && <Check size={10} strokeWidth={3} />}
          </span>
        ) : loading ? (
          <>
            <Loader
              className="sidebar-recent-session-dot sidebar-recent-session-dot--loading"
              size={11}
            />
            {/* Official-style rotating light ring around the processing row. */}
            <span aria-hidden="true" className="arc-border arc-row" />
          </>
        ) : pinned ? (
          <Pin className="sidebar-recent-session-dot" size={11} />
        ) : nested ? (
          <span
            aria-hidden="true"
            className={`sidebar-agent-dot ${running ? "is-running" : ""}`}
          />
        ) : (
          <Circle
            className={`sidebar-recent-session-dot ${
              active ? "sidebar-recent-session-dot--active" : ""
            }`}
            size={7}
            fill={active ? "currentColor" : "none"}
          />
        )}
        <span className="sidebar-recent-session-title">
          {s.parentSessionId && !nested && (
            <Bot
              className="sidebar-recent-session-sub"
              size={10}
              aria-label="Subagent run"
            />
          )}
          {title}
        </span>
        {agents.length > 0 && (
          <button
            type="button"
            className={`sidebar-agent-chip ${
              agents.some(isRunningSubagent) ? "is-running" : ""
            }`}
            tabIndex={visible ? 0 : -1}
            aria-expanded={groupOpen}
            aria-label={`${agents.length} subagent${agents.length === 1 ? "" : "s"}`}
            title={`${agents.length} subagent${agents.length === 1 ? "" : "s"}`}
            onClick={(e) => {
              e.stopPropagation();
              toggleAgentGroup(s.id);
            }}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <Bot size={10} aria-hidden="true" />
            {agents.length}
            <ChevronRight className="sidebar-agent-chip-chevron" size={10} aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          className="sidebar-recent-session-options"
          tabIndex={visible ? 0 : -1}
          aria-label={t("navigation.sessionMenu.options")}
          title={t("navigation.sessionMenu.options")}
          onClick={(e) => {
            e.stopPropagation();
            const rect = e.currentTarget.getBoundingClientRect();
            openMenuForSession(s, rect.right, rect.bottom + 4);
          }}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <MoreHorizontal size={15} />
        </button>
      </div>
    );
  };

  return (
    <div
      className={`sidebar-recent-sessions-wrap ${expanded ? "expanded" : ""}`}
      aria-hidden={!expanded}
    >
      {/* The Sessions | Bots switcher now lives in Layout, above the main
          navigation, so the mode choice sits with the other navigation rather
          than scrolling with the list. The tab state is supplied as a prop. */}
      {sidebarTab === "bots" ? (
        <div className="sidebar-bots-rail">
          <div className="sidebar-bots-rail-header">
            <span className="sidebar-bots-rail-title">Bots</span>
            <div className="sidebar-bots-header-actions" ref={botNewMenuRef}>
              <button
                type="button"
                className={`sidebar-bots-icon-btn ${activityToasts ? "active" : ""}`}
                onClick={() => setActivityToasts((prev) => !prev)}
                title={
                  activityToasts
                    ? "Activity toasts on — click to silence"
                    : "Activity toasts off — click to enable"
                }
                aria-label="Toggle activity toasts"
              >
                {activityToasts ? <Bell size={13} /> : <BellOff size={13} />}
              </button>

              <button
                type="button"
                className="sidebar-bots-icon-btn"
                onClick={() => setShowBotNewMenu((prev) => !prev)}
                title="New Bot or Group Chat"
                aria-label="New Bot or Group Chat"
              >
                <Plus size={14} />
              </button>

              {showBotNewMenu && (
                <div className="sidebar-bots-dropdown-menu">
                  <button
                    type="button"
                    className="sidebar-bots-dropdown-item"
                    onClick={() => {
                      setShowBotNewMenu(false);
                      window.dispatchEvent(
                        new CustomEvent("navigation:goto", { detail: "agents" }),
                      );
                    }}
                  >
                    <Bot size={13} />
                    <span>New Bot</span>
                  </button>
                  <button
                    type="button"
                    className="sidebar-bots-dropdown-item"
                    onClick={() => {
                      setShowBotNewMenu(false);
                      setShowGroupChatModal(true);
                    }}
                  >
                    <Users size={13} />
                    <span>New Group Chat</span>
                  </button>
                </div>
              )}
            </div>
          </div>

          <div className="sidebar-bots-rail-list">
            {/* ── Group Chats Section ── */}
            {groupChats.length > 0 && (
              <div className="sidebar-group-chats-wrap">
                <div className="sidebar-group-chats-heading">
                  <Users size={12} />
                  <span>Group Chats ({groupChats.length})</span>
                </div>
                {groupChats.map((g) => {
                  const isGroupActive = currentGroupChatId === g.id;
                  return (
                    <div
                      key={g.id}
                      role="button"
                      tabIndex={0}
                      className={`sidebar-bot-row group-row ${isGroupActive ? "active" : ""}`}
                      onClick={() => {
                        onOpenGroupChat?.(g);
                      }}
                    >
                      <div className="sidebar-bot-avatar-wrap">
                        {g.avatar ? (
                                                  <img src={g.avatar} alt="" className="sidebar-group-avatar-image" />
                                                ) : (
                                                  <div className="sidebar-group-avatar">
                                                    <Users size={14} />
                                                  </div>
                                                )}
                      </div>
                      <div className="sidebar-bot-info">
                        <div className="sidebar-bot-name-row">
                          <span className="sidebar-bot-name" title={g.name}>{g.name}</span>
                          <span className="sidebar-group-count">
                            {g.memberIds.length} bots
                          </span>
                        </div>
                        <div className="sidebar-bot-model-sub">
                          <span
                            className="sidebar-bot-last-msg"
                            title={g.memberIds.map((m) => `@${m}`).join(" ")}
                          >
                            {g.memberIds.map((m) => `@${m}`).join(" ")}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* ── Direct Bots List ── */}
            <div className="sidebar-group-chats-heading">
              <Bot size={12} />
              <span>Direct Messages</span>
            </div>
            {profiles.map((p) => {
              const isCurrentActive = !currentGroupChatId && (activeBotProfile ? activeBotProfile === p.id : activeProfile === p.id);
              return (
                <div
                  key={p.id}
                  role="button"
                  tabIndex={0}
                  className={`sidebar-bot-row ${isCurrentActive ? "active" : ""}`}
                  onClick={() => handleOpenBotChat(p.id)}
                >
                  <div className="sidebar-bot-avatar-wrap">
                    <ProfileAvatar
                      name={p.id}
                      color={p.color}
                      avatar={p.avatar}
                      size={24}
                    />
                    <span
                      className={`sidebar-bot-dot ${
                        p.gatewayRunning ? "on" : "off"
                      }`}
                    />
                  </div>
                  <div className="sidebar-bot-info">
                    <div className="sidebar-bot-name-row">
                      <span className="sidebar-bot-name" title={p.name}>{p.name}</span>
                      {isCurrentActive && (
                        <span className="sidebar-bot-active-pill">Active</span>
                      )}
                    </div>
                    <div className="sidebar-bot-model-sub">
                      {p.lastMessage ? (
                        <span className="sidebar-bot-last-msg" title={p.lastMessage}>{p.lastMessage}</span>
                      ) : (
                        <span className="sidebar-bot-model" title={p.model || undefined}>{p.model ? p.model.split("/").pop() : "No model"}</span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="sidebar-recent-sessions">
        {searchOpen && (
          <div className="sidebar-recent-search">
            <Search size={13} className="sidebar-recent-search-icon" />
            <input
              ref={searchInputRef}
              className="sidebar-recent-search-input"
              type="text"
              placeholder={t("navigation.searchSessions")}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  setSearchQuery("");
                  onSearchOpenChange(false);
                }
              }}
              aria-label={t("navigation.searchSessions")}
            />
            {searchQuery ? (
              <button
                type="button"
                className="sidebar-recent-search-clear"
                onClick={() => setSearchQuery("")}
                aria-label="Clear search"
                tabIndex={expanded ? 0 : -1}
              >
                <X size={12} />
              </button>
            ) : null}
          </div>
        )}
        {noMatches && (
          <div className="sidebar-recent-empty sidebar-recent-no-matches">
            {t("navigation.noSearchMatches")}
          </div>
        )}
        {filteredPinned.length > 0 && (
          <div className="sidebar-recent-section">
            <button
              type="button"
              className="sidebar-recent-section-toggle"
              onClick={togglePinned}
              aria-expanded={pinnedOpen}
              tabIndex={expanded ? 0 : -1}
              onContextMenu={(e) => {
                if (pinnedSessions.length === 0) return;
                e.preventDefault();
                setProjectMenu({
                  path: "__pinned__",
                  x: e.clientX,
                  y: e.clientY,
                });
              }}
            >
              <span>{t("navigation.pinned")}</span>
              {pinnedOpen ? (
                <ChevronDown
                  className="sidebar-recent-disclosure-icon"
                  size={13}
                />
              ) : (
                <ChevronRight
                  className="sidebar-recent-disclosure-icon"
                  size={13}
                />
              )}
            </button>
            <div
              className={`sidebar-recent-collapse ${
                pinnedOpen ? "expanded" : ""
              }`}
            >
              <div className="sidebar-recent-collapse-inner">
                {filteredPinned.map((s) =>
                  renderSessionButton(s, false, expanded && pinnedOpen, true),
                )}
              </div>
            </div>
          </div>
        )}
        {filteredGroups.length > 0 && (
          <div className="sidebar-recent-section">
            <button
              type="button"
              className="sidebar-recent-section-toggle"
              onClick={toggleProjects}
              onContextMenu={(e) => {
                // Right-click the heading to choose the project sort order.
                e.preventDefault();
                setProjectMenu(null);
                setProjectsSectionMenu({ x: e.clientX, y: e.clientY });
              }}
              aria-expanded={effectiveProjectsOpen}
              tabIndex={expanded ? 0 : -1}
            >
              <span>{t("navigation.projects")}</span>
              {effectiveProjectsOpen ? (
                <ChevronDown
                  className="sidebar-recent-disclosure-icon"
                  size={13}
                />
              ) : (
                <ChevronRight
                  className="sidebar-recent-disclosure-icon"
                  size={13}
                />
              )}
            </button>
            <div
              className={`sidebar-recent-collapse ${
                effectiveProjectsOpen ? "expanded" : ""
              }`}
            >
              <div className="sidebar-recent-collapse-inner">
                {filteredGroups.map((group) => {
                  const projectOpen =
                    q !== ""
                      ? true
                      : !closedProjectFolders.has(group.path);
                  const visible =
                    expanded && effectiveProjectsOpen && projectOpen;
                  return (
                    <div className="sidebar-recent-project" key={group.path}>
                      {editingProjectPath === group.path ? (
                        <input
                          ref={projectRenameInputRef}
                          className="sidebar-recent-project-rename"
                          type="text"
                          value={editingProjectAlias}
                          onChange={(e) =>
                            setEditingProjectAlias(e.target.value)
                          }
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === "Enter") {
                              e.preventDefault();
                              confirmProjectRename(
                                group.path,
                                editingProjectAlias,
                              );
                            } else if (e.key === "Escape") {
                              e.preventDefault();
                              cancelProjectRename();
                            }
                          }}
                          onBlur={() =>
                            confirmProjectRename(
                              group.path,
                              editingProjectAlias,
                            )
                          }
                          tabIndex={expanded && projectsOpen ? 0 : -1}
                        />
                      ) : (
                        <button
                          type="button"
                          className="sidebar-recent-project-heading"
                          title={group.path}
                          onClick={() => toggleProjectFolder(group.path)}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            setProjectMenu({
                              path: group.path,
                              x: e.clientX,
                              y: e.clientY,
                            });
                          }}
                          aria-expanded={projectOpen}
                          tabIndex={expanded && projectsOpen ? 0 : -1}
                        >
                          <Folder size={13} />
                          <span>{group.name}</span>
                          {projectOpen ? (
                            <ChevronDown
                              className="sidebar-recent-disclosure-icon"
                              size={12}
                            />
                          ) : (
                            <ChevronRight
                              className="sidebar-recent-disclosure-icon"
                              size={12}
                            />
                          )}
                        </button>
                      )}
                      <div
                        className={`sidebar-recent-collapse ${
                          projectOpen ? "expanded" : ""
                        }`}
                      >
                        <div className="sidebar-recent-collapse-inner">
                          {group.sessions.map((s) =>
                            renderSessionButton(s, true, visible),
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
        <div className="sidebar-recent-section">
          <button
            type="button"
            className="sidebar-recent-section-toggle"
            onClick={toggleChats}
            aria-expanded={effectiveChatsOpen}
            tabIndex={expanded ? 0 : -1}
            onContextMenu={(e) => {
              if (chats.length === 0) return;
              e.preventDefault();
              setProjectMenu({
                path: "__chats__",
                x: e.clientX,
                y: e.clientY,
              });
            }}
          >
            <span>{t("navigation.chats")}</span>
            {effectiveChatsOpen ? (
              <ChevronDown
                className="sidebar-recent-disclosure-icon"
                size={13}
              />
            ) : (
              <ChevronRight
                className="sidebar-recent-disclosure-icon"
                size={13}
              />
            )}
          </button>
          <div
            className={`sidebar-recent-collapse ${
              effectiveChatsOpen ? "expanded" : ""
            }`}
          >
            <div className="sidebar-recent-collapse-inner">
              {filteredChats.length > 0 ? (
                filteredChats.map((s) =>
                  renderSessionButton(s, false, expanded && effectiveChatsOpen),
                )
              ) : q ? null : (
                <div className="sidebar-recent-empty">
                  {t("navigation.noChats")}
                </div>
              )}
            </div>
          </div>
        </div>
        {loadingMore && (
          <div className="sidebar-recent-loading" aria-live="polite">
            <Loader
              className="sidebar-recent-session-dot sidebar-recent-session-dot--loading"
              size={11}
            />
            <span>{t("common.loadingShort")}</span>
          </div>
        )}
        {selectMode && (
          <div className="sidebar-recent-selection-toolbar" role="toolbar" aria-label="Selection">
            {bulkDeleteError ? (
              <span role="alert" className="sidebar-recent-selection-error">
                {bulkDeleteError}
              </span>
            ) : (
              <span aria-live="polite">{selectedIds.size} selected</span>
            )}
            <button
              type="button"
              className="sidebar-recent-selection-action danger"
              onClick={requestDeleteSelected}
              disabled={selectedIds.size === 0}
              aria-label={`Delete ${selectedIds.size} selected`}
              title="Delete selected"
            >
              <Trash size={14} />
            </button>
            <button
              type="button"
              className="sidebar-recent-selection-action"
              onClick={exitSelection}
              aria-label="Cancel selection"
              title="Cancel"
            >
              <X size={14} />
            </button>
          </div>
        )}
        </div>
      )}

      {expanded &&
        projectMenu &&
        createPortal(
          <div
            className="sidebar-project-rename-menu"
            style={{ left: projectMenu.x, top: projectMenu.y }}
            role="menu"
            onClick={(e) => e.stopPropagation()}
          >
            {projectMenu.path !== "__chats__" && projectMenu.path !== "__pinned__" && (
              <>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const targetPath = projectMenu.path;
                    setProjectMenu(null);
                    onNewChatInProject?.(targetPath);
                  }}
                >
                  + New Chat in Project
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    startProjectRename(projectMenu.path);
                    setProjectMenu(null);
                  }}
                >
                  {t("navigation.renameProject")}
                </button>
              </>
            )}
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const targetPath = projectMenu.path;
                setProjectMenu(null);
                const targetSessions =
                  targetPath === "__chats__"
                    ? chats
                    : targetPath === "__pinned__"
                      ? pinnedSessions
                      : (projectGroups.find((g) => g.path === targetPath)?.sessions ?? []);
                enterSelectionForProject(
                  withAgents(targetSessions.map((s) => s.id)),
                );
              }}
            >
              Select all in section
            </button>
            <button
              type="button"
              role="menuitem"
              className="danger"
              style={{ color: "var(--color-danger)" }}
              onClick={() => {
                const targetPath = projectMenu.path;
                setProjectMenu(null);
                const targetSessions =
                  targetPath === "__chats__"
                    ? chats
                    : targetPath === "__pinned__"
                      ? pinnedSessions
                      : (projectGroups.find((g) => g.path === targetPath)?.sessions ?? []);
                const name =
                  targetPath === "__chats__"
                    ? "Chats"
                    : targetPath === "__pinned__"
                      ? "Pinned"
                      : (projectGroups.find((g) => g.path === targetPath)?.name ?? "Project");
                requestDeleteAllInProject(
                  name,
                  withAgents(targetSessions.map((s) => s.id)),
                );
              }}
            >
              Delete all ({
                withAgents(
                  targetPathIds(projectMenu.path, chats, pinnedSessions, projectGroups),
                ).length
              })
            </button>
          </div>,
          document.body,
        )}
      {expanded &&
        projectsSectionMenu &&
        createPortal(
          <div
            className="sidebar-project-rename-menu sidebar-project-sort-menu"
            style={{ left: projectsSectionMenu.x, top: projectsSectionMenu.y }}
            role="menu"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sidebar-project-sort-title">
              {t("navigation.sortProjects")}
            </div>
            {(
              [
                ["name", t("navigation.sortByName")],
                ["updated", t("navigation.sortByUpdated")],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                role="menuitemradio"
                aria-checked={projectSort === value}
                className={`sidebar-project-sort-item ${
                  projectSort === value ? "active" : ""
                }`}
                onClick={() => {
                  setProjectSort(value as ProjectSort);
                  setProjectsSectionMenu(null);
                }}
              >
                <span className="sidebar-project-sort-item-label">{label}</span>
                {projectSort === value && (
                  <Check size={13} aria-hidden />
                )}
              </button>
            ))}
          </div>,
          document.body,
        )}
      {expanded && menuTarget && (
        <SidebarSessionMenu
          target={menuTarget}
          isPinned={pinnedIds.has(menuTarget.id)}
          projects={projectChoices}
          scrollContainer={scrollRootRef.current}
          onClose={() => setMenuTarget(null)}
          onTogglePin={() => handleTogglePin(menuTarget.id)}
          onRename={() => {
            const s =
              sessions.find((row) => row.id === menuTarget.id) ??
              pinnedMeta.get(menuTarget.id);
            if (s) startRename(s);
          }}
          onMoveToProject={(path) =>
            void handleMoveToProject(menuTarget.id, path)
          }
          onPickNewFolder={() => void handlePickNewFolder(menuTarget.id)}
          onDelete={() => setPendingDeleteId(menuTarget.id)}
          onSelect={() => addToSelection(withAgents([menuTarget.id]))}
        />
      )}
      {pendingDeleteId &&
        createPortal(
          <div
            className="sidebar-session-delete-overlay"
            role="presentation"
            onClick={() => {
              if (!deleting) setPendingDeleteId(null);
            }}
          >
            <div
              className="sidebar-session-delete-modal"
              role="dialog"
              aria-modal="true"
              aria-labelledby="sidebar-session-delete-title"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="sidebar-session-delete-header">
                <h3 id="sidebar-session-delete-title">
                  {t("navigation.sessionMenu.deleteConfirmTitle")}
                </h3>
                <button
                  type="button"
                  className="btn-ghost sidebar-session-delete-close"
                  onClick={() => setPendingDeleteId(null)}
                  disabled={deleting}
                  aria-label={t("navigation.sessionMenu.deleteCancel")}
                >
                  <X size={16} />
                </button>
              </div>
              <p className="sidebar-session-delete-body">
                {t("navigation.sessionMenu.deleteConfirm")}
              </p>
              <div className="sidebar-session-delete-footer">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setPendingDeleteId(null)}
                  disabled={deleting}
                >
                  {t("navigation.sessionMenu.deleteCancel")}
                </button>
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={() => void confirmDelete(pendingDeleteId)}
                  disabled={deleting}
                >
                  {deleting
                    ? t("navigation.sessionMenu.deleting")
                    : t("navigation.sessionMenu.deleteConfirmAction")}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
      {pendingBulkDelete &&
        createPortal(
          <div
            className="sidebar-session-delete-overlay"
            role="presentation"
            onClick={() => {
              if (!bulkDeleting) setPendingBulkDelete(null);
            }}
          >
            <div
              className="sidebar-session-delete-modal"
              role="dialog"
              aria-modal="true"
              aria-labelledby="sidebar-bulk-delete-title"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="sidebar-session-delete-header">
                <h3 id="sidebar-bulk-delete-title">
                  {pendingBulkDelete.title}
                </h3>
                <button
                  type="button"
                  className="btn-ghost sidebar-session-delete-close"
                  onClick={() => setPendingBulkDelete(null)}
                  disabled={bulkDeleting}
                  aria-label={t("navigation.sessionMenu.deleteCancel")}
                >
                  <X size={16} />
                </button>
              </div>
              <p className="sidebar-session-delete-body">
                {t("navigation.sessionMenu.deleteConfirm")}
              </p>
              <div className="sidebar-session-delete-footer">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setPendingBulkDelete(null)}
                  disabled={bulkDeleting}
                >
                  {t("navigation.sessionMenu.deleteCancel")}
                </button>
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={() => void confirmBulkDelete(pendingBulkDelete.ids)}
                  disabled={bulkDeleting}
                >
                  {bulkDeleting
                    ? t("navigation.sessionMenu.deleting")
                    : t("navigation.sessionMenu.deleteConfirmAction")}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}

      <CreateGroupChatModal
        open={showGroupChatModal}
        onClose={() => setShowGroupChatModal(false)}
        onCreated={(groupName, memberIds) => {
          handleCreateGroupChat(groupName, memberIds);
        }}
      />
    </div>
  );
});

export default SidebarRecentSessions;