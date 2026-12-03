import { useEffect, useMemo, useState } from "react";
import { ChevronDown, Copy, FileText, FolderSearch, History, X } from "lucide-react";
import { AppModal, AppModalTitle } from "../../components/modal/AppModal";
import { useI18n } from "../../components/useI18n";
import {
  loadFileChangeHistory,
  mergeFileChangeHistory,
  resolveHistoryExplorerTarget,
} from "./fileChangeHistory";
import { FileChangesDialog } from "./FileChangesDialog";
import { useCopyFileContent, useIncidentalFiles } from "./fileChangeControls";
import { primaryFileChanges } from "./fileChangeSummary";
import { WorktreePanel } from "./WorktreePanel";
import { AgentMarkdown } from "../../components/AgentMarkdown";

import type { ChatMessage, FileChange } from "./types";

function HistorySection({ title, count, children }: { title: string; count?: string; children: React.ReactNode }): React.JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <details className="file-change-history-section" open={open}>
      <summary onClick={(event) => { event.preventDefault(); setOpen((value) => !value); }}>
        <ChevronDown size={16} aria-hidden /><span>{title}</span>
        {count && <span className="file-change-history-count">{count}</span>}
      </summary>
      {open && <div className="chat-tool-item-body">{children}</div>}
    </details>
  );
}

export function FileChangeHistoryDialog({
  sessionId,
  messages,
  onClose,
  onOpenFileChanges,
  cwd,
  onOpenExplorer,
}: {
  sessionId: string | null;
  messages: ChatMessage[];
  onClose: () => void;
  onOpenFileChanges?: (changes: FileChange[]) => void;
  cwd?: string;
  onOpenExplorer?: (path: string) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const [stored, setStored] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(!!sessionId);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [selected, setSelected] = useState<FileChange[] | null>(null);
  const [selectedPromptId, setSelectedPromptId] = useState<string | null>(null);
  const { copyContent, copying: copyingContent, status: actionStatus, setStatus: setActionStatus } = useCopyFileContent(cwd);
  const [explorer, setExplorer] = useState<ReturnType<typeof resolveHistoryExplorerTarget>>(null);
  useEffect(() => {
    let cancelled = false;
    setStored([]);
    setError(false);
    setLoading(!!sessionId);
    if (sessionId) {
      void loadFileChangeHistory(sessionId)
        .then((history) => {
          if (!cancelled) setStored(history);
        })
        .catch(() => {
          if (!cancelled) setError(true);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [sessionId, attempt]);
  const turns = useMemo(
    () => mergeFileChangeHistory(stored, messages),
    [stored, messages],
  );
  const selectedTurn = turns.find((turn) => turn.prompt.id === selectedPromptId) ?? turns[0];
  const { changes: selectedChanges, toggle } = useIncidentalFiles(selectedTurn?.changes ?? []);
  return (
    <AppModal
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      className="file-change-history-dialog"
    >
      <div className="file-change-history-header">
        <History size={18} aria-hidden />
        <AppModalTitle>{t("chat.fileChangeHistory.title")}</AppModalTitle>
        <button
          type="button"
          className="btn btn-ghost"
          onClick={onClose}
          aria-label={t("common.close")}
        >
          <X size={18} />
        </button>
      </div>
      <div className="file-change-history-body" aria-busy={loading}>
        {loading ? (
          <p role="status">{t("chat.fileChangeHistory.loading")}</p>
        ) : error ? (
          <div role="alert">
            <p>{t("chat.fileChangeHistory.error")}</p>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setAttempt((value) => value + 1)}
            >
              {t("chat.fileChangeHistory.retry")}
            </button>
          </div>
        ) : turns.length === 0 ? (
          <p>{t("chat.fileChangeHistory.empty")}</p>
        ) : (
          <div className="file-change-history-layout">
            <nav className="file-change-history-list" aria-label={t("chat.fileChangeHistory.title")}>
              {turns.map((turn) => (
                <button
                  key={turn.prompt.id}
                  type="button"
                  className={`file-change-history-turn${selectedTurn?.prompt.id === turn.prompt.id ? " is-active" : ""}`}
                  aria-pressed={selectedTurn?.prompt.id === turn.prompt.id}
                  onClick={() => setSelectedPromptId(turn.prompt.id)}
                >
                  <span className="file-change-history-prompt">{turn.prompt.content}</span>
                  <span className="file-change-history-count">
                    {t("chat.fileChangeHistory.files", { count: primaryFileChanges(turn.changes).length })}
                  </span>
                </button>
              ))}
            </nav>
            {selectedTurn && (
              <section className="file-change-history-detail" aria-label={selectedTurn.prompt.content}>
                <HistorySection key={`${selectedTurn.prompt.id}:prompt`} title={t("chat.fileChangeHistory.prompt")}>
                  <p className="file-change-history-prompt-content">{selectedTurn.prompt.content}</p>
                </HistorySection>
                <HistorySection key={`${selectedTurn.prompt.id}:answer`} title={t("chat.fileChangeHistory.answer")}>
                  {selectedTurn.answer ? <AgentMarkdown>{selectedTurn.answer}</AgentMarkdown> : (
                    <p className="file-change-history-empty-answer">{t("chat.fileChangeHistory.noAnswer")}</p>
                  )}
                </HistorySection>
                <HistorySection
                  key={`${selectedTurn.prompt.id}:files`}
                  title={t("chat.fileChangeHistory.filesSection")}
                  count={t("chat.fileChangeHistory.files", { count: primaryFileChanges(selectedTurn.changes).length })}
                >
                <div className="file-change-history-files">
                  {selectedChanges.map((change) => {
                    const target = resolveHistoryExplorerTarget(change.path, cwd);
                    const canExplore = !!target;
                    const status =
                      change.after === null && change.afterKnown !== false
                        ? "deleted"
                        : change.before === null && change.beforeKnown
                          ? "created"
                          : "edited";
                    return (
                      <div className="file-change-history-file" key={change.path}>
                        <button
                          type="button"
                          className="file-change-history-path"
                          title={change.path}
                          onClick={() => {
                            setSelected([change]);
                            onOpenFileChanges?.([change]);
                          }}
                        >
                          {change.path}
                        </button>
                        <span className={`file-change-history-status file-change-history-status--${status}`}>
                          {change.source === "workspace" ? "Workspace change" : t(`chat.fileChangeHistory.${status}`)}
                          {change.source === "workspace" && <span className="sr-only"> — changed during this prompt; may include concurrent manual edits or build output.</span>}
                        </span>
                        <button
                          type="button"
                          className="file-change-history-action"
                          aria-label={`${t("chat.fileChangeHistory.copyPath")}: ${change.path}`}
                          title={t("chat.fileChangeHistory.copyPath")}
                          onClick={() => {
                            void window.hermesAPI.copyToClipboard(change.path)
                              .then(() => setActionStatus(t("chat.fileChangeHistory.copied")))
                              .catch(() => setActionStatus(t("chat.fileChangeHistory.copyFailed")));
                          }}
                        >
                          <Copy size={16} aria-hidden />
                        </button>
                        <button
                          type="button"
                          className="file-change-history-action"
                          disabled={copyingContent}
                          aria-label={`${t("chat.fileChangeHistory.copyContent")}: ${change.path}`}
                          title={t("chat.fileChangeHistory.copyContent")}
                          onClick={() => void copyContent(change.path)}
                        >
                          <FileText size={16} aria-hidden />
                        </button>
                        <button
                          type="button"
                          className="file-change-history-action"
                          disabled={!canExplore}
                          aria-label={`${t("chat.showWorktree")}: ${change.path}`}
                          title={canExplore ? t("chat.showWorktree") : t("chat.fileChangeHistory.noCwd")}
                          onClick={() => {
                            if (target) {
                              setExplorer(target);
                              onOpenExplorer?.(target.path);
                            }
                          }}
                        >
                          <FolderSearch size={16} aria-hidden />
                        </button>
                      </div>
                    );
                  })}
                  {toggle}
                </div>
                </HistorySection>
              </section>
            )}
          </div>
        )}
      </div>
      {actionStatus && (
        <p className="file-change-history-feedback" role="status">
          {actionStatus}
        </p>
      )}
      {explorer && (
        <AppModal open onOpenChange={(open) => { if (!open) setExplorer(null); }} className="file-change-history-explorer">
          <div className="file-change-history-header">
            <AppModalTitle>{t("chat.showWorktree")}</AppModalTitle>
            <button type="button" className="btn btn-ghost" aria-label={t("common.close")} onClick={() => setExplorer(null)}><X size={18} /></button>
          </div>
          <WorktreePanel folderPaths={[explorer.folder]} selectedPath={explorer.path} embedded open />
        </AppModal>
      )}
      {selected && (
        <FileChangesDialog
          changes={selected}
          onClose={() => setSelected(null)}
        />
      )}
    </AppModal>
  );
}
