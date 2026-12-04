export interface NestableSession {
  id: string;
  parentSessionId?: string | null;
  /** From state.db `ended_at`: null = still running, undefined = unknown (old cache). */
  endedAt?: number | null;
}

/**
 * Split loaded sidebar rows into top-level rows and subagent runs nested under
 * their parent. A child nests under its top-most loaded ancestor, so a
 * grandchild never needs a second indent level. A child whose parent is not
 * loaded (an orphan, or a parent on a later page) stays top-level.
 *
 * @param sessions      rows to place, newest first
 * @param knownParentIds extra ids that count as loaded parents (pinned rows,
 *                       which render outside `sessions`)
 */
export function nestSubagents<T extends NestableSession>(
  sessions: T[],
  knownParentIds: Iterable<string> = [],
): { topLevel: T[]; childrenByParent: Map<string, T[]> } {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const known = new Set(knownParentIds);
  const rootOf = (s: T): string | null => {
    let parent = s.parentSessionId ?? null;
    let root: string | null = null;
    const seen = new Set([s.id]);
    while (parent) {
      // A parent cycle has no real root; keep the row top-level so it can't vanish.
      if (seen.has(parent)) return null;
      seen.add(parent);
      const row = byId.get(parent);
      if (row) root = parent;
      else if (known.has(parent)) return parent;
      else break;
      parent = row.parentSessionId ?? null;
    }
    return root;
  };

  const topLevel: T[] = [];
  const childrenByParent = new Map<string, T[]>();
  for (const s of sessions) {
    const root = rootOf(s);
    if (!root) {
      topLevel.push(s);
      continue;
    }
    const list = childrenByParent.get(root);
    if (list) list.push(s);
    else childrenByParent.set(root, [s]);
  }
  return { topLevel, childrenByParent };
}

/** A subagent run is running until state.db records an `ended_at`. */
export function isRunningSubagent(s: NestableSession): boolean {
  return Boolean(s.parentSessionId) && s.endedAt === null;
}

/** The agent titles every delegated session "Subagent: <task>"; the group already says that. */
export function subagentLabel(title: string): string {
  return title.replace(/^Subagent:\s*/i, "");
}

/**
 * Take the first `limit` top-level rows of a recency-ordered list plus every
 * subagent run nested under them. Children sort by their own (older) activity,
 * so a plain slice would cut a parent off from its agents.
 *
 * `consumed` is how far into `list` the page reaches (just past the last kept
 * top-level row) — the raw offset the next cache page must start from, so no
 * top-level row between here and the pulled-forward children is skipped.
 */
export function pageTopLevel<T extends NestableSession>(
  list: T[],
  limit: number,
): { rows: T[]; consumed: number } {
  const { topLevel, childrenByParent } = nestSubagents(list);
  const page = topLevel.slice(0, limit);
  const last = page.at(-1);
  const consumed =
    topLevel.length > limit && last ? list.indexOf(last) + 1 : list.length;
  return {
    rows: page.flatMap((p) => [p, ...(childrenByParent.get(p.id) ?? [])]),
    consumed,
  };
}
