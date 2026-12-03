import { useEffect, useMemo, useState } from "react";
import { useI18n } from "../../components/useI18n";
import { resolveHistoryExplorerTarget } from "./fileChangeHistory";
import { primaryFileChanges } from "./fileChangeSummary";
import type { FileChange } from "./types";

/**
 * The file's CURRENT full content from disk, or the i18n key explaining why
 * it is unavailable. Partial, binary and remote reads are refused rather than
 * shown or copied as if complete. Rejects only on an unexpected read failure.
 */
export async function readCurrentFile(path: string, cwd?: string): Promise<{ content: string } | { reason: string }> {
  const target = resolveHistoryExplorerTarget(path, cwd);
  if (!target) return { reason: "noCwd" };
  // readFile is local-only; never read a coincidentally matching local path
  // for a remote/SSH session. No remote whole-file API exists yet.
  if (await window.hermesAPI.isRemoteMode()) return { reason: "remoteContentUnavailable" };
  const result = await window.hermesAPI.readFile(target.path, Number.MAX_SAFE_INTEGER);
  if (result === null) return { reason: "contentUnavailable" };
  if (result.truncated !== false) return { reason: "contentTruncated" };
  // Intentional control-character scan: binary data is never presented as text.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000e-\u001f\ufffd]/.test(result.content)) return { reason: "contentBinary" };
  return { content: result.content.replace(/^\uFEFF+/, "") };
}

/**
 * A change recorded by path only (recovered from tool rows, or the snapshot
 * read failed) has neither before nor after. Show what is on disk now so the
 * dialog is not blank; null when the change already carries content.
 */
export function useCurrentFileFallback(change: FileChange | undefined, cwd?: string): { content: string | null; loading: boolean } | null {
  const needed = !!change && change.before === null && change.after === null && change.afterKnown !== false;
  const path = needed ? change.path : null;
  const [state, setState] = useState<{ path: string; content: string | null } | null>(null);
  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    void readCurrentFile(path, cwd)
      .then((result) => { if (!cancelled) setState({ path, content: "content" in result ? result.content : null }); })
      .catch(() => { if (!cancelled) setState({ path, content: null }); });
    return () => { cancelled = true; };
  }, [path, cwd]);
  if (!path) return null;
  return state?.path === path ? { content: state.content, loading: false } : { content: null, loading: true };
}

/** Copy the file's current full content (see readCurrentFile) to the clipboard. */
export function useCopyFileContent(cwd?: string): {
  copyContent: (path: string) => Promise<void>;
  copying: boolean;
  status: string;
  setStatus: (status: string) => void;
} {
  const { t } = useI18n();
  const [copying, setCopying] = useState(false);
  const [status, setStatus] = useState("");
  const copyContent = async (path: string): Promise<void> => {
    setCopying(true);
    setStatus(t("chat.fileChangeHistory.copyingContent"));
    try {
      const result = await readCurrentFile(path, cwd);
      if ("reason" in result) {
        setStatus(t(`chat.fileChangeHistory.${result.reason}`));
        return;
      }
      await window.hermesAPI.copyToClipboard(result.content);
      setStatus(t("chat.fileChangeHistory.contentCopied"));
    } catch {
      setStatus(t("chat.fileChangeHistory.copyContentFailed"));
    } finally {
      setCopying(false);
    }
  };
  return { copyContent, copying, status, setStatus };
}

/** Incidental helper scripts hidden by default, with the toggle that reveals them. */
export function useIncidentalFiles(changes: readonly FileChange[]): {
  changes: readonly FileChange[];
  toggle: React.JSX.Element | null;
} {
  const { t } = useI18n();
  const [showAll, setShowAll] = useState(false);
  const primary = useMemo(() => primaryFileChanges(changes), [changes]);
  const hidden = changes.length - primary.length;
  return {
    changes: showAll ? changes : primary,
    toggle: hidden > 0 ? (
      <button
        type="button"
        className="file-changes-show-all"
        aria-pressed={showAll}
        onClick={() => setShowAll((value) => !value)}
      >
        {showAll
          ? t("chat.fileChangeHistory.hideHelpers")
          : t("chat.fileChangeHistory.showAll", { count: hidden })}
      </button>
    ) : null,
  };
}
