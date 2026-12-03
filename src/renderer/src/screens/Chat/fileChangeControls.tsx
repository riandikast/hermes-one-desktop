import { useMemo, useState } from "react";
import { useI18n } from "../../components/useI18n";
import { resolveHistoryExplorerTarget } from "./fileChangeHistory";
import { primaryFileChanges } from "./fileChangeSummary";
import type { FileChange } from "./types";

/**
 * Copy the file's CURRENT full content from disk (not the diff, not the
 * recorded snapshot). Refuses partial, binary and remote reads instead of
 * copying something misleading.
 */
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
      const target = resolveHistoryExplorerTarget(path, cwd);
      if (!target) {
        setStatus(t("chat.fileChangeHistory.noCwd"));
        return;
      }
      // readFile is local-only; never read a coincidentally matching local path
      // for a remote/SSH session. No remote whole-file API exists yet.
      if (await window.hermesAPI.isRemoteMode()) {
        setStatus(t("chat.fileChangeHistory.remoteContentUnavailable"));
        return;
      }
      const result = await window.hermesAPI.readFile(target.path, Number.MAX_SAFE_INTEGER);
      if (result === null) {
        setStatus(t("chat.fileChangeHistory.contentUnavailable"));
      } else if (result.truncated !== false) {
        setStatus(t("chat.fileChangeHistory.contentTruncated"));
      // Intentional control-character scan: clipboard copy must reject binary data.
      // eslint-disable-next-line no-control-regex
      } else if (/[\u0000-\u0008\u000e-\u001f\ufffd]/.test(result.content)) {
        setStatus(t("chat.fileChangeHistory.contentBinary"));
      } else {
        await window.hermesAPI.copyToClipboard(result.content.replace(/^\uFEFF+/, ""));
        setStatus(t("chat.fileChangeHistory.contentCopied"));
      }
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
