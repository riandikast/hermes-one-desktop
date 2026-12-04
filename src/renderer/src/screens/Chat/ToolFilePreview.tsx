import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { ToolMascot, useActivePet, type MascotMood, type PetSheet } from "./ToolMascot";
import { basicSetup } from "codemirror";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags } from "@lezer/highlight";

import { languages } from "@codemirror/language-data";
import {
  FILE_PREVIEW_LIMIT,
  filePreviewText,
  latestOtherTool,
  previewFiles,
  type FileToolPreview,
  type ToolActivity,
  previewEditRange,
} from "./toolFilePreviewModel";
import type { ChatMessage } from "./types";
import type { PreviewAgent } from "./useFilePreviewAgents";
const EMPTY_AGENTS: readonly PreviewAgent[] = [];

const chatSyntax = HighlightStyle.define([
  {
    tag: [
      tags.keyword,
      tags.modifier,
      tags.controlKeyword,
      tags.moduleKeyword,
      tags.operatorKeyword,
      tags.definitionKeyword,
      tags.self,
    ],
    color: "var(--accent-text)",
    fontWeight: "600",
  },
  {
    tag: [
      tags.string,
      tags.special(tags.string),
      tags.regexp,
      tags.escape,
      tags.character,
    ],
    color: "var(--success)",
  },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: "var(--warning)" },
  {
    tag: [
      tags.comment,
      tags.lineComment,
      tags.blockComment,
      tags.docComment,
    ],
    color: "var(--text-secondary)",
    fontStyle: "italic",
  },
  {
    tag: [
      tags.function(tags.variableName),
      tags.function(tags.propertyName),
      tags.macroName,
      tags.labelName,
    ],
    color: "var(--accent-text)",
  },
  {
    tag: [
      tags.typeName,
      tags.className,
      tags.namespace,
      tags.tagName,
      tags.standard(tags.tagName),
    ],
    color: "var(--accent-text)",
  },
  {
    tag: [tags.propertyName, tags.attributeName, tags.variableName, tags.name],
    color: "var(--text-primary)",
  },
  {
    tag: [tags.operator, tags.punctuation, tags.bracket, tags.separator],
    color: "var(--text-secondary)",
  },
  {
    tag: [tags.meta, tags.processingInstruction, tags.documentMeta],
    color: "var(--text-muted)",
  },
  { tag: tags.invalid, color: "var(--error)" },
  { tag: tags.heading, color: "var(--accent-text)", fontWeight: "700" },
  {
    tag: [tags.link, tags.url],
    color: "var(--accent-text)",
    textDecoration: "underline",
  },
]);

/** Read-only transactions animate the observed replacement, never save it. */
export function AnimatedFileCode({
  path,
  before,
  after,
  reading = false,
}: {
  path: string;
  before: string;
  after: string;
  reading?: boolean;
}): React.JSX.Element {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const language = useMemo(() => new Compartment(), []);
  const started = useRef(false);
  const initialBefore = useRef(before);
  useEffect(() => {
    if (!host.current) return;
    const view = new EditorView({
      parent: host.current,
      state: EditorState.create({
        extensions: [
          basicSetup,
          syntaxHighlighting(chatSyntax),
          EditorView.theme({
            "&": {
              backgroundColor: "transparent",
              color: "var(--text-primary)",
            },
            ".cm-content": { caretColor: "var(--accent-text)" },
            ".cm-activeLine, .cm-activeLineGutter": {
              backgroundColor: "var(--bg-hover)",
            },
          }),
          EditorView.lineWrapping,
          language.of([]),
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
          EditorView.contentAttributes.of({
            "aria-label": "Live file preview code",
            "aria-readonly": "true",
            tabindex: "0",
          }),
        ],
      }),
    });
    editor.current = view;
    return () => {
      editor.current = null;
      view.destroy();
    };
  }, [language]);
  useEffect(() => {
    let cancelled = false;
    const extension = path.split(".").at(-1)?.toLowerCase();
    const description = languages.find((entry) =>
      entry.extensions.includes(extension ?? ""),
    );
    if (description)
      void description
        .load()
        .then((support) => {
          if (!cancelled)
            editor.current?.dispatch({
              effects: language.reconfigure(support),
            });
        })
        .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [path, language]);
  useEffect(() => {
    const view = editor.current;
    if (!view) return;
    // Use CodeMirror's newline normalization before computing UTF-16 offsets.
    const target = view.state
      .toText(after.slice(0, FILE_PREVIEW_LIMIT))
      .toString();
    // Late snapshots must not reset an in-flight replay to its final contents.
    const old = reading
      ? target
      : started.current
        ? view.state.doc.toString()
        : view.state
            .toText(initialBefore.current.slice(0, FILE_PREVIEW_LIMIT))
            .toString();
    started.current = true;
    const edit = previewEditRange(old, target);
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: old },
      selection: { anchor: reading ? 0 : edit.from },
      // Position once; subsequent frames only scroll when the cursor leaves view.
      effects: EditorView.scrollIntoView(reading ? 0 : edit.from, { y: "center" }),
    });
    // Insert-only replay starts immediately, without an empty deletion phase.
    const deletionTime = edit.to > edit.from ? 0.4 : 0;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    let timer: ReturnType<typeof setTimeout> | undefined;
    let step = 0;
    // Character-sized steps for small edits; bounded batches for large files.
    const frames = reading
      ? 60
      : Math.min(
          180,
          Math.max(
            30,
            Math.ceil((edit.to - edit.from + edit.insert.length) / 3),
          ),
        );
    const settle = (): void => {
      host.current?.setAttribute("data-animating", "false");
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: target },
        selection: { anchor: 0, head: reading ? target.length : 0 },
      });
    };
    const tick = (): void => {
      step++;
      const progress = Math.min(1, step / frames);
      if (reading) {
        const end = Math.min(
          target.length,
          Math.ceil(target.length * progress),
        );
        view.dispatch({
          selection: { anchor: 0, head: end },
          effects: EditorView.scrollIntoView(end, { y: "nearest" }),
        });
        host.current?.setAttribute("data-animating", "true");
        if (step < frames) timer = setTimeout(tick, 24);
        else settle();
        return;
      }
      const deleting = progress < deletionTime;
      let end = deleting
        ? edit.to - Math.ceil(((edit.to - edit.from) * progress) / deletionTime)
        : edit.from;
      let count = deleting
        ? 0
        : Math.ceil(
            edit.insert.length *
              Math.max(0, (progress - deletionTime) / (1 - deletionTime)),
          );
      if (end > edit.from && /[\uD800-\uDBFF]/.test(old[end - 1])) end--;
      if (count && /[\uD800-\uDBFF]/.test(edit.insert[count - 1])) count++;
      const text =
        old.slice(0, end) + edit.insert.slice(0, count) + old.slice(edit.to);
      const change = previewEditRange(view.state.doc.toString(), text);
      const cursor = Math.min(text.length, end + count);
      view.dispatch({
        changes: change,
        selection: { anchor: cursor },
        effects: EditorView.scrollIntoView(cursor, { y: "nearest" }),
      });
      host.current?.setAttribute("data-animating", String(step < frames));
      if (step < frames) timer = setTimeout(tick, 30);
      else settle();
    };
    const finishReduced = (): void => {
      if (reduce?.matches) {
        clearTimeout(timer);
        settle();
      }
    };
    if (reduce?.matches || (!reading && old === target) || (reading && !target))
      settle();
    else timer = setTimeout(tick, 24);
    reduce?.addEventListener("change", finishReduced);
    return () => {
      clearTimeout(timer);
      reduce?.removeEventListener("change", finishReduced);
    };
  }, [after, reading]);
  useEffect(() => {
    host.current?.setAttribute("data-reading", String(reading));
  }, [reading]);

  return (
    <div className="file-viewer-cm-host tool-file-preview-code" ref={host} />
  );
}

const VERBS: Record<FileToolPreview["operation"], [running: string, done: string]> = {
  Read: ["Reading", "Read"],
  Write: ["Writing", "Wrote"],
  Patch: ["Patching", "Patched"],
};

function previewVerb(file: FileToolPreview): string {
  if (file.status === "failed") return "Tool failed";
  return VERBS[file.operation][file.status === "running" ? 0 : 1];
}

function mascotMood(file: FileToolPreview): MascotMood {
  if (file.status === "failed") return "failed";
  if (file.status === "completed") return "done";
  return file.operation === "Read" ? "read" : "write";
}

const READ_LIKE_TOOL = /search|read|view|fetch|list|get|find|grep|browse|vision|look/i;

/** Stage for a non-file tool: the mascot acts it out beside the tool and its command. */
function ToolStage({ tool, pet }: { tool: ToolActivity; pet: PetSheet | null }): React.JSX.Element {
  const mood: MascotMood =
    tool.status === "failed" ? "failed" : tool.status === "completed" ? "done" : READ_LIKE_TOOL.test(tool.name) ? "read" : "write";
  const verb = tool.status === "failed" ? "Tool failed" : tool.status === "running" ? "Running" : "Ran";
  return (
    <>
      <header className="tool-file-preview-stage" data-status={tool.status}>
        <ToolMascot mood={mood} pet={pet} />
        <div className="tool-file-preview-stage-text">
          <span className="tool-file-preview-verb" role="status">{verb}</span>
          <span className="tool-file-preview-file">{tool.name}</span>
        </div>
        {tool.status === "running" && <span className="tool-file-preview-progress" aria-hidden="true" />}
      </header>
      {tool.detail ? <pre className="tool-file-preview-command">{tool.detail}</pre> : null}
    </>
  );
}

const PreviewBody = memo(function PreviewBody({
  file,
  local,
  pet,
}: {
  file: FileToolPreview;
  local: boolean;
  pet: PetSheet | null;
}): React.JSX.Element | null {
  const [snapshot, setSnapshot] = useState<{
    id: string;
    before?: string;
    after?: string;
    note?: string;
  }>({ id: "" });
  const id = file ? `${file.id}\0${file.path}` : undefined;
  const path = file?.path;
  const status = file?.status;
  useEffect(() => {
    if (!id || !path || !local) return;
    let disposed = false;
    void window.hermesAPI
      .readFile(path, FILE_PREVIEW_LIMIT)
      .then((result) => {
        if (disposed) return;
        if (!result) throw new Error("unavailable");
        if (
          [...result.content].some((char) => {
            const code = char.charCodeAt(0);
            return code < 9 || (code > 13 && code < 32) || code === 0xfffd;
          })
        )
          throw new Error("binary");
        const content = result.content.slice(0, FILE_PREVIEW_LIMIT);
        setSnapshot((previous) => ({
          id,
          ...(previous.id === id ? previous : {}),
          ...(status === "running" ? { before: content } : { after: content }),
          note:
            result.truncated || result.content.length > FILE_PREVIEW_LIMIT
              ? "Preview limited to 64 KB"
              : undefined,
        }));
      })
      .catch(() => {
        if (!disposed)
          setSnapshot((previous) => ({
            ...(previous.id === id ? previous : { id }),
            note: "File unavailable — showing tool payload only",
          }));
      });
    return () => {
      disposed = true;
    };
  }, [id, path, status, local]);
  if (!file) return null;
  const current = local && snapshot.id === id ? snapshot : undefined;
  const text = filePreviewText(file, current?.before, current?.after);
  const limited =
    text.before.length > FILE_PREVIEW_LIMIT ||
    text.after.length > FILE_PREVIEW_LIMIT;
  const name = file.path.split(/[\\/]/).at(-1) ?? file.path;
  return (
    <>
      <header className="tool-file-preview-stage" data-status={file.status}>
        <ToolMascot mood={mascotMood(file)} pet={pet} />
        <div className="tool-file-preview-stage-text">
          <span className="tool-file-preview-verb" role="status">
            {previewVerb(file)}
            {text.excerpt ? " · patch excerpt" : ""}
          </span>
          <span className="tool-file-preview-file" title={file.path}>{name}</span>
          <span className="tool-file-preview-path" title={file.path}>
            {file.path.slice(0, file.path.length - name.length).replace(/[\\/]$/, "")}
          </span>
        </div>
        {file.status === "running" && <span className="tool-file-preview-progress" aria-hidden="true" />}
      </header>
      <AnimatedFileCode
        key={file.id}
        path={file.path}
        before={text.before}
        after={text.after}
        reading={file.operation === "Read"}
      />
      {(!local || current?.note || limited) && (
        <div className="tool-file-preview-note">
          {!local
            ? "Remote file — tool payload only"
            : (current?.note ?? "Preview limited to 64 KB")}
        </div>
      )}
    </>
  );
});

type PreviewEntry = {
  key: string;
  agent: string;
  name: string;
  title: string;
  status: FileToolPreview["status"];
  file?: FileToolPreview;
  tool?: ToolActivity;
};

function PreviewTabs({
  messages,
  agents,
  baseDir,
  local,
  profile,
  onShowVisualization,
  onClose,
}: {
  messages: readonly ChatMessage[];
  agents: readonly PreviewAgent[];
  baseDir?: string;
  local: boolean;
  profile?: string;
  onShowVisualization?: () => void;
  /** Dismiss the pane (it otherwise stays on the last request after the turn). */
  onClose?: () => void;
}): React.JSX.Element | null {
  const pet = useActivePet(profile);
  const candidates = useMemo(
    () =>
      [{ id: "main", label: "Main", messages }, ...agents].flatMap((agent) => {
        const files = previewFiles(
          agent.messages,
          agent.id === "main" ? baseDir : undefined,
        );
        const entries: PreviewEntry[] = files.map((file) => ({
          key: `${agent.id}\0${file.path}`,
          agent: agent.label,
          name: file.path.split(/[\\/]/).at(-1) ?? file.path,
          title: file.path,
          status: file.status,
          file,
        }));
        // The newest call is a shell/search/etc. tool: it plays as the latest tab.
        const tool = latestOtherTool(agent.messages);
        if (tool)
          entries.push({ key: `${agent.id}\0\0tool`, agent: agent.label, name: tool.name, title: tool.detail || tool.name, status: tool.status, tool });
        return entries;
      }),
    [messages, agents, baseDir],
  );
  const panelId = useId();
  const [selected, setSelected] = useState<string | null>(null);
  const current =
    candidates.find((entry) => entry.key === selected) ?? candidates.at(-1);
  // The strip can overflow horizontally once several files were touched. While
  // the user is on the latest file, keep the active tab visible as new ones
  // arrive; when they selected an older tab to read history, leave the strip
  // where they put it until a new file makes "latest" change again.
  const tabsRef = useRef<HTMLDivElement | null>(null);
  const followingLatest = current?.key === candidates.at(-1)?.key;
  useEffect(() => {
    if (!followingLatest) return;
    const strip = tabsRef.current;
    const active = strip?.querySelector<HTMLButtonElement>('[aria-selected="true"]');
    if (!strip || !active || typeof active.scrollIntoView !== "function") return;
    active.scrollIntoView({
      inline: "end",
      block: "nearest",
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    });
  }, [followingLatest, candidates.length, current?.key]);
  if (!current && !agents.length) return null;
  return (
    <aside className="tool-file-preview" aria-label="Live file preview">
      <div
        ref={tabsRef}
        className="tool-file-preview-tabs"
        role="tablist"
        aria-label="Agent files"
      >
        {candidates.map((entry) => (
          <button
            type="button"
            role="tab"
            key={entry.key}
            aria-selected={current?.key === entry.key}
            aria-controls={panelId}
            title={`${entry.agent} · ${entry.title} · ${entry.status}`}
            onKeyDown={(event) => {
              if (
                !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)
              )
                return;
              event.preventDefault();
              const index = candidates.indexOf(entry);
              const next =
                event.key === "Home"
                  ? 0
                  : event.key === "End"
                    ? candidates.length - 1
                    : (index +
                        (event.key === "ArrowRight" ? 1 : -1) +
                        candidates.length) %
                      candidates.length;
              setSelected(candidates[next].key);
              const buttons =
                event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
                  "button[role=tab]",
                );
              buttons?.[next]?.focus();
            }}
            onClick={() => setSelected(entry.key)}
          >
            <span className="tool-file-preview-tab-dot" data-status={entry.status} aria-hidden="true" />
            {entry.agent} · {entry.name}
            <span className="sr-only"> · {entry.status}</span>
          </button>
        ))}
        {agents
          .filter(
            (agent) =>
              !candidates.some((entry) =>
                entry.key.startsWith(`${agent.id}\0`),
              ),
          )
          .map((agent) => (
            <span className="tool-file-preview-waiting" key={agent.id}>
              {agent.label} · {agent.status ?? "Waiting for file…"}
            </span>
          ))}
        {onShowVisualization ? (
          <button
            type="button"
            className="tool-file-preview-switch"
            onClick={onShowVisualization}
          >
            Visualization
          </button>
        ) : null}
        {onClose ? (
          <button
            type="button"
            className="tool-file-preview-close"
            aria-label="Close tool preview"
            title="Close tool preview"
            onClick={onClose}
          >
            <X size={14} aria-hidden />
          </button>
        ) : null}
      </div>
      <div
        role="tabpanel"
        id={panelId}
        className="tool-file-preview-panel"
        aria-label={
          current
            ? `${current.agent} · ${current.title}`
            : "Waiting for files"
        }
      >
        {current?.tool ? (
          <ToolStage key={current.tool.id} tool={current.tool} pet={pet} />
        ) : current?.file ? (
          <PreviewBody
            key={current.key}
            file={current.file}
            pet={pet}
            local={local && /^(?:[A-Za-z]:[\\/]|\/)/.test(current.file.path)}
          />
        ) : (
          <div className="tool-file-preview-note">
            Waiting for file activity…
          </div>
        )}
      </div>
    </aside>
  );
}

/** No history playback, background reads, editor timers or hidden-tab work. */
export function ToolFilePreview({
  messages,
  enabled,
  running,
  active,
  local,
  baseDir,
  profile,
  agents = EMPTY_AGENTS,
  onShowVisualization,
  onClose,
}: {
  messages: readonly ChatMessage[];
  agents?: readonly PreviewAgent[];
  enabled: boolean;
  running: boolean;
  active: boolean;
  local: boolean;
  baseDir?: string;
  /** Profile whose selected pet (display.pet) plays the mascot. */
  profile?: string;
  onShowVisualization?: () => void;
  /** Dismiss the pane (it otherwise stays on the last request after the turn). */
  onClose?: () => void;
}): React.JSX.Element | null {
  return enabled && running && active ? (
    <PreviewTabs
      messages={messages}
      agents={agents}
      baseDir={baseDir}
      local={local}
      profile={profile}
      onShowVisualization={onShowVisualization}
      onClose={onClose}
    />
  ) : null;
}
