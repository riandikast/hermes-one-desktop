import { useEffect, useMemo, useRef, useState } from "react";
import { FileText, X } from "lucide-react";
import { AppModal, AppModalTitle } from "../../components/modal/AppModal";
import { EditorView } from "@codemirror/view";
import { EditorState } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { diffLines, type DiffLine } from "./fileChanges";
import type { ChatMessage, FileChange } from "./types";
import { fileSummaryFooters } from "./fileChangeSummary";
import { useCopyFileContent, useCurrentFileFallback, useIncidentalFiles } from "./fileChangeControls";
import { useI18n } from "../../components/useI18n";

function diffStats(change: FileChange): React.JSX.Element {
  if (change.before === null && change.after !== null && change.beforeKnown) {
    return <span>Created</span>;
  }
  if (change.afterKnown === false) return <span>Changed — snapshot unavailable</span>;
  if (change.before !== null && change.after === null) {
    return <span>Deleted</span>;
  }
  if (change.removed || change.added) {
    return (
      <span>
        <span className="file-changes-stat-del">
          -{change.removed?.length ?? 0}
        </span>{" "}
        <span className="file-changes-stat-add">
          +{change.added?.length ?? 0}
        </span>
      </span>
    );
  }
  if (change.before !== null && change.after !== null) {
    // before === after with no hunk means the async snapshot lost the race with
    // the tool's write. The LCS would produce an all-"same" diff, which reads
    // as "no changes" — misleading. Report the real reason instead.
    if (change.before === change.after && !change.removed && !change.added) {
      return <span>Edited — full diff unavailable</span>;
    }
    const computed = diffLines(change.before, change.after);
    if (computed) {
      const del = computed.filter((l) => l.type === "del").length;
      const add = computed.filter((l) => l.type === "add").length;
      return (
        <span>
          <span className="file-changes-stat-del">-{del}</span>{" "}
          <span className="file-changes-stat-add">+{add}</span>
        </span>
      );
    }
    // Budget-exceeded LCS on a very large file — the contents are known, only
    // the line diff was skipped, so say that rather than "unavailable".
    return <span>Changed — file too large to diff</span>;
  }
  // No baseline at all: the path was learned after the edit landed.
  return <span>Changed — no previous version</span>;
}

function ReadOnlyCode({ content }: { content: string }): React.JSX.Element {
  const hostRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: content,
        extensions: [oneDark, EditorView.editable.of(false)],
      }),
    });
    return () => view.destroy();
  }, [content]);
  return <div ref={hostRef} className="file-changes-code" />;
}

/** Build the git-style diff lines for a change: exact hunk when the tool
 *  provided old/new strings, else a computed LCS diff over full contents,
 *  else null (after-only view). */
function diffFor(change: FileChange): DiffLine[] | null {
  if (change.removed || change.added) {
    const lines: DiffLine[] = [];
    for (const r of change.removed ?? []) lines.push({ type: "del", text: r });
    for (const a of change.added ?? []) lines.push({ type: "add", text: a });
    return lines;
  }
  if (change.before !== null && change.after !== null) {
    return diffLines(change.before, change.after);
  }
  return null;
}

function DiffView({ lines }: { lines: DiffLine[] }): React.JSX.Element {
  return (
    <div className="file-changes-diff-body">
      {lines.map((line, i) => (
        <div
          key={i}
          className={`file-changes-diff-line file-changes-diff-${line.type}`}
        >
          <span className="file-changes-diff-marker">
            {line.type === "add" ? "+" : line.type === "del" ? "-" : " "}
          </span>
          <span className="file-changes-diff-text">{line.text}</span>
        </div>
      ))}
    </div>
  );
}

export function FileChangesDialog({
  changes: initialChanges,
  summaryId,
  messages,
  onClose,
  cwd,
}: {
  changes: FileChange[];
  summaryId?: string;
  messages?: ChatMessage[];
  onClose: () => void;
  /** Resolves relative paths for Copy content. */
  cwd?: string;
}): React.JSX.Element {
  const { t } = useI18n();
  const allChanges = useMemo(() => {
    if (!summaryId || !messages) return initialChanges;
    const summary = fileSummaryFooters(messages, false).find((row) => row.id === summaryId && row.kind === "file_changes");
    return summary?.kind === "file_changes" ? summary.changes : initialChanges;
  }, [initialChanges, summaryId, messages]);
  const { changes, toggle } = useIncidentalFiles(allChanges);
  const { copyContent, copying, status } = useCopyFileContent(cwd);
  const [selectedPath, setSelectedPath] = useState<string>(
    changes[0]?.path ?? "",
  );
  const selected = changes.find((c) => c.path === selectedPath) ?? changes[0];

  const fileName = useMemo(
    () => selected?.path.split(/[\\/]/).pop() || selected?.path || "",
    [selected?.path],
  );

  const diff = useMemo(() => (selected ? diffFor(selected) : null), [selected]);
  const current = useCurrentFileFallback(selected, cwd);

  return (
    <AppModal
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      className="file-changes-dialog"
    >
      <div className="file-changes-header">
        <AppModalTitle className="file-changes-title">
          File changes
        </AppModalTitle>
        <button
          type="button"
          className="btn-ghost file-changes-close"
          onMouseDown={(e) => {
            e.stopPropagation();
            onClose();
          }}
          onClick={(e) => {
            e.stopPropagation();
            onClose();
          }}
          aria-label="Close"
        >
          <X size={16} />
        </button>
      </div>
      <div className="file-changes-body">
        <div className="file-changes-list">
          {changes.map((c) => (
            <div key={c.path} className={`file-changes-item-row ${c.path === selectedPath ? "active" : ""}`}>
              <button
                type="button"
                className="file-changes-item"
                onClick={() => setSelectedPath(c.path)}
                title={c.path}
              >
                <span className="file-changes-item-name">
                  {c.path.split(/[\\/]/).pop() || c.path}
                </span>
                <span className="file-changes-item-stats">{c.source === "workspace" && "Workspace change · "}{diffStats(c)}</span>
              </button>
              <button
                type="button"
                className="file-changes-item-copy"
                disabled={copying}
                aria-label={`${t("chat.fileChangeHistory.copyContent")}: ${c.path}`}
                title={t("chat.fileChangeHistory.copyContent")}
                onClick={() => void copyContent(c.path)}
              >
                <FileText size={14} aria-hidden />
              </button>
            </div>
          ))}
          {toggle}
          {status && <p className="file-changes-copy-status" role="status">{status}</p>}
        </div>
        {selected && (
          <div className="file-changes-diff">
            <div className="file-changes-diff-header">
              <span className="file-changes-diff-file">{fileName}</span>
              <span className="file-changes-diff-stats" title={selected.source === "workspace" ? "Changed during this prompt; may include concurrent manual edits or build output." : undefined}>
                {selected.source === "workspace" && "Workspace change · "}{diffStats(selected)}
              </span>
            </div>
            {diff ? (
              <DiffView lines={diff} />
            ) : (
              <div className="file-changes-after-only">
                <div className="file-changes-pane-title">
                  {current ? t("chat.fileChangeHistory.currentFile") : "After"}
                </div>
                {current && !current.loading && current.content === null ? (
                  <p className="file-changes-current-unavailable">{t("chat.fileChangeHistory.currentUnavailable")}</p>
                ) : (
                  <ReadOnlyCode content={current ? current.content ?? "" : selected.after ?? ""} />
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </AppModal>
  );
}
