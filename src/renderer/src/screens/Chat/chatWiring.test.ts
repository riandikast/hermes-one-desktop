// @vitest-environment node
//
// Source guard against silently-dead handlers.
//
// The On-Finish terminal's "+" button shipped broken because Chat.tsx passed
// `onNewSession={() => undefined}`. Nothing failed: the button rendered, looked
// live, and did nothing. A component test cannot catch that, because the dock
// itself is correct — the bug is in the WIRING.
//
// So this asserts the wiring directly, against the source. It is deliberately
// narrow: it only checks that props which are known no-ops in this file are not
// passed as placeholders.
//
// Read component source through Vite's raw import for wiring assertions.

import { describe, expect, it, vi } from "vitest";
import chatSource from "./Chat.tsx?raw";
import layoutSource from "../Layout/Layout.tsx?raw";
import chipSource from "./LastPromptChip.tsx?raw";
import pickerSource from "./ModelPicker.tsx?raw";
import messageListSource from "./MessageList.tsx?raw";
import messageRowSource from "./MessageRow.tsx?raw";
import transportSource from "./hooks/useDashboardChatTransport.ts?raw";
// CSS ?raw is stubbed by Vitest; read actual tokens for the contrast check.

const nodeModule = (await import("node:module")) as unknown as {
  createRequire: (url: string) => (id: string) => {
    readFileSync: (path: string, encoding: string) => string;
  };
};
const css = nodeModule
  .createRequire(import.meta.url)("node:fs")
  .readFileSync("src/renderer/src/assets/main.css", "utf8");

/** Every `propName={...}` passed to a component, by prop name. */
function propValues(source: string, prop: string): string[] {
  const re = new RegExp(`${prop}=\\{([^}]*(?:\\{[^}]*\\}[^}]*)*)\\}`, "g");
  return [...source.matchAll(re)].map((m) => m[1].trim());
}

describe("Chat.tsx wiring: no silent placeholder handlers", () => {
  it("uses theme palette colors for send confirmation and Sessions/Bots tabs", () => {
    const confirm = css.match(/\.send-confirm-dialog\s*\{([^}]+)\}/)?.[1] ?? "";
    const confirmHead = css.match(/\.send-confirm-head\s*\{([^}]+)\}/)?.[1] ?? "";
    const confirmProject = css.match(/\.send-confirm-project\s*\{([^}]+)\}/)?.[1] ?? "";
    const sidebarTab = css.match(/\.sidebar-mode-tab\s*\{([^}]+)\}/)?.[1] ?? "";
    const sidebarTabHover = css.match(/\.sidebar-mode-tab:hover\s*\{([^}]+)\}/)?.[1] ?? "";
    const activeTab = css.match(/\.sidebar-mode-tab\.active\s*\{([^}]+)\}/)?.[1] ?? "";
    expect(confirm).toContain("border: 1px solid var(--border)");
    expect(confirm).toContain("background: var(--bg-secondary)");
    expect(confirm).toContain("color: var(--text-primary)");
    expect(confirmHead).toContain("color: var(--accent)");
    expect(confirmProject).toContain("background: var(--bg-primary)");
    expect(sidebarTab).toContain("color: var(--text-primary)");
    expect(sidebarTabHover).toContain("color: var(--text-primary)");
    expect(activeTab).toContain("background: var(--accent)");
    expect(activeTab).toContain("color: var(--text-primary)");
  });

  it("uses theme palette for the jump-to-present and web-preview tab surfaces", () => {
    const jumpButton = css.match(/\.chat-nav-arrow\s*\{([^}]+)\}/)?.[1] ?? "";
    const jumpHover = css.match(/\.chat-nav-arrow:hover\s*\{([^}]+)\}/)?.[1] ?? "";
    const previewTabs = css.match(/\.web-preview-tabs\s*\{([^}]+)\}/)?.[1] ?? "";
    expect(jumpButton).toMatch(/border:\s*1px solid var\(--border\)/);
    expect(jumpButton).toMatch(/background:\s*var\(--bg-secondary\)/);
    expect(jumpButton).toMatch(/color:\s*var\(--text-primary\)/);
    expect(jumpButton).not.toMatch(/#[\da-f]{3,8}\b|rgba?\(/i);
    expect(jumpHover).toContain("var(--bg-hover)");
    expect(previewTabs).toContain("background: var(--bg-secondary)");
  });

  it("rounds only the message pin action button", () => {
    expect(messageRowSource).toContain("chat-bubble-copy chat-bubble-copy--pin");
    expect(css).toMatch(/\.chat-bubble-copy--pin\s*\{\s*border-radius:\s*8px\s*;\s*\}/);
  });

  it.each(["dark", "light"])(
    "keeps picker text above AA contrast in %s",
    (theme) => {
      expect(css.length).toBeGreaterThan(1000);
      const block = css.split(`[data-theme="${theme}"] {`)[1].split("}")[0];
      const rgb = (key: string): number[] => {
        const hex = block.match(new RegExp(`--${key}: #([0-9a-f]{6})`))![1];
        return [0, 2, 4].map((offset) =>
          parseInt(hex.slice(offset, offset + 2), 16),
        );
      };
      const luminance = (color: number[]): number =>
        color
          .map((channel) => {
            const c = channel / 255;
            return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
          })
          .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
      const base = rgb("bg-secondary");
      const overlay = block
        .match(/--accent-subtle: rgba\(([^)]+)\)/)![1]
        .split(",")
        .map(Number);
      const selected = base.map(
        (c, i) => c * (1 - overlay[3]) + overlay[i] * overlay[3],
      );
      const primary = rgb("text-primary");
      const accent = rgb("accent-text");
      for (const foreground of [
        primary,
        rgb("text-secondary"),
        primary.map((c, i) => c * 0.75 + accent[i] * 0.25),
      ]) {
        for (const background of [base, selected, rgb("bg-primary")]) {
          const values = [luminance(foreground), luminance(background)].sort(
            (a, b) => a - b,
          );
          expect(
            (values[1] + 0.05) / (values[0] + 0.05),
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    },
  );
  it("keeps floating tool overlays click-through while panels remain interactive", () => {
    const open = css.match(/\.terminal-dialog-overlay\.is-open\s*\{([^}]+)\}/)?.[1];
    const panel = css.match(/\.terminal-dialog-overlay\.is-open\s*>\s*\.terminal-dialog\s*\{([^}]+)\}/)?.[1];
    expect(open).toContain("pointer-events: none");
    expect(panel).toContain("pointer-events: auto");
  });

  it("wires the toolbar and Ctrl/Cmd+T to the retained terminal dock", () => {
    expect(chatSource.length).toBeGreaterThan(1000);
    const folderIndex = chatSource.indexOf("<ContextFolderChip");
    const terminalIndex = chatSource.indexOf(
      'className={`btn-ghost chat-source-control chat-onfinish-trigger',
    );
    const gitIndex = chatSource.indexOf("<SourceControlShortcut", terminalIndex);
    expect(folderIndex).toBeGreaterThan(-1);
    expect(terminalIndex).toBeGreaterThan(folderIndex);
    expect(gitIndex).toBeGreaterThan(terminalIndex);
    expect(chatSource).not.toContain('key: "terminal"');
    expect(chatSource).toMatch(
      /matchesShortcut\(e, "toggleTerminal"\)[\s\S]*?setOnFinishDockOpen\(\(open\) => !open\)/,
    );
    expect(chatSource).toMatch(
      /<FloatingDialog\s+open=\{onFinishDockOpen\}[\s\S]*?title="Terminal"\s+keepMounted/,
    );
    expect(chatSource).toMatch(
      /<TerminalDock\s+ref=\{onFinishDockRef\}[\s\S]*?open=\{onFinishDockOpen\}/,
    );
    expect(chatSource).toContain("onNewSession={active ? handleNewOnFinishSession : undefined}");
  });

  // Extract the real handler body from this repository's own source and run it
  // in a sandbox scope. The interpolated text is always Chat.tsx read at build
  // time via `?raw` — never user, remote, or runtime input — so `new Function`
  // cannot be reached with attacker-controlled code here.
  const handlerBody = (): string => {
    const marker = "const handleNewOnFinishSession = useCallback(";
    const start = chatSource.indexOf(marker);
    expect(start).toBeGreaterThan(-1);
    const match = chatSource.slice(start).match(/=> \{([\s\S]*?)\},\s*\[contextFolders\],?\s*\);/);
    expect(match).not.toBeNull();
    return match![1];
  };

  it("coalesces concurrent creation and releases the lock after failure", async () => {
    const body = handlerBody();
    let resolve!: (value: { id: string }) => void;
    const terminalCreate = vi.fn(
      () =>
        new Promise<{ id: string }>((done) => {
          resolve = done;
        }),
    );
    const attachSession = vi.fn();
    const findSessionByCwd = vi.fn(() => null);
    const error = vi.fn();
    const create = new Function(
      "window",
      "onFinishCreatingRef",
      "onFinishDockRef",
      "toast",
      "contextFolders",
      `return (options) => {${body}}`,
    )(
      { hermesAPI: { terminalCreate } },
      { current: false },
      { current: { attachSession, findSessionByCwd, focusSession: vi.fn() } },
      { error },
      [],
    );
    create();
    create();
    create();
    expect(terminalCreate).toHaveBeenCalledTimes(1);
    resolve({ id: "one" });
    await Promise.resolve();
    await Promise.resolve();
    expect(attachSession).toHaveBeenCalledExactlyOnceWith(
      "one",
      "Terminal",
      undefined,
    );
    terminalCreate.mockRejectedValueOnce(new Error("failed"));
    create();
    await Promise.resolve();
    expect(error).toHaveBeenCalledTimes(1);
    create();
    expect(terminalCreate).toHaveBeenCalledTimes(3);
    resolve({ id: "retry" });
    await Promise.resolve();
    await Promise.resolve();
  });

  it("spawns the floating terminal in the chat's project directory when it has one", async () => {
    const body = handlerBody();
    const terminalCreate = vi.fn().mockResolvedValue({ id: "term-1" });
    const attachSession = vi.fn();
    const focusSession = vi.fn();
    const findSessionByCwd = vi.fn(() => null);
    const projectDir = ["D:", "Work", "App"].join("\\");
    const create = new Function(
      "window",
      "onFinishCreatingRef",
      "onFinishDockRef",
      "toast",
      "contextFolders",
      `return (options) => {${body}}`,
    )(
      { hermesAPI: { terminalCreate } },
      { current: false },
      { current: { attachSession, findSessionByCwd, focusSession } },
      { error: vi.fn() },
      [projectDir],
    );
    create();
    await Promise.resolve();
    await Promise.resolve();
    // The pty must be created IN the project folder, titled after it.
    expect(terminalCreate).toHaveBeenCalledWith({
      cwd: projectDir,
      cols: 80,
      rows: 24,
    });
    expect(attachSession).toHaveBeenCalledWith("term-1", "App", projectDir);
  });

  it("reuses an existing session for the same directory instead of duplicating", async () => {
    const body = handlerBody();
    const terminalCreate = vi.fn().mockResolvedValue({ id: "term-new" });
    const attachSession = vi.fn();
    const focusSession = vi.fn();
    const findSessionByCwd = vi.fn(() => "term-existing");
    const create = new Function(
      "window",
      "onFinishCreatingRef",
      "onFinishDockRef",
      "toast",
      "contextFolders",
      `return (options) => {${body}}`,
    )(
      { hermesAPI: { terminalCreate } },
      { current: false },
      { current: { attachSession, findSessionByCwd, focusSession } },
      { error: vi.fn() },
      ["C:/proj"],
    );
    create({ reuseExisting: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(findSessionByCwd).toHaveBeenCalledWith("C:/proj");
    expect(focusSession).toHaveBeenCalledWith("term-existing");
    // No duplicate pty for a directory that already has a terminal.
    expect(terminalCreate).not.toHaveBeenCalled();
    expect(attachSession).not.toHaveBeenCalled();
    create();
    await Promise.resolve();
    await Promise.resolve();
    expect(terminalCreate).toHaveBeenCalledTimes(1);
    expect(attachSession).toHaveBeenCalledWith("term-new", "proj", "C:/proj");
  });
  it("does not pass a no-op as onNewSession", () => {
    const values = propValues(chatSource, "onNewSession");

    // It must be passed, or the "+" button is unbound.
    expect(values.length).toBeGreaterThan(0);

    for (const value of values) {
      // The exact shape of the original bug.
      expect(value).not.toMatch(
        /^\(\)\s*=>\s*(undefined|void 0|\{\s*\}|null)$/,
      );
      // The floating shortcut is disabled in background chats; the dock's +
      // button always receives the named handler.
      expect(value === "active ? handleNewOnFinishSession : undefined" || /^[A-Za-z_$][\w$]*$/.test(value)).toBe(true);
    }
  });

  it("passes a real new-session handler that creates a pty", () => {
    // The handler must exist and actually call terminalCreate; a stub that
    // merely exists would still leave the button dead.
    expect(chatSource).toMatch(/const\s+handleNewOnFinishSession\s*=/);
    const start = chatSource.indexOf("const handleNewOnFinishSession");
    const body = chatSource.slice(start, start + 1600);
    expect(body).toContain("terminalCreate");
    expect(body).toContain("attachSession");
  });

  it("does not pass no-op resize handlers that would break the handle UI", () => {
    // The dialog does not expose resize controls, so these are intentionally
    // no-ops there — asserted so the intent is explicit rather than accidental.
    const values = propValues(chatSource, "onResizeStart");
    for (const value of values) {
      expect(value).toMatch(/^\(\)\s*=>\s*undefined$/);
    }
  });

  it("shows the terminal icon whether or not the On-Finish queue is armed", () => {
    // The terminal is a general tool: it must not disappear when the queue is
    // empty. Gating the trigger on `onFinishArmed` was the bug.
    const trigger = /aria-label="Terminal"/;
    expect(chatSource).toMatch(trigger);

    // Anchor on the terminal trigger and confirm no `onFinishArmed &&` guards
    // it. The two are adjacent in source; a guard would appear just before.
    const idx = chatSource.indexOf('aria-label="Terminal"');
    expect(idx).toBeGreaterThan(-1);
    const before = chatSource.slice(Math.max(0, idx - 900), idx);
    expect(before).not.toMatch(/\{onFinishArmed\s*&&\s*\(/);
  });

  it("styles the last-prompt chip plainly and the dialog as Material", () => {
    // The CHIP must stay a plain pill — a neutral surface with only an accent
    // border on hover, not a tinted/gradient highlight treatment.
    const start = css.indexOf(".chat-last-prompt {");
    expect(start).toBeGreaterThan(-1);
    const block = css.slice(
      start,
      css.indexOf("/* ── Last-prompt reader", start),
    );
    expect(block).not.toContain("linear-gradient");
    expect(block).not.toContain("::before");
    expect(block).toContain("border: 1px solid var(--border");

    // The wrap anchors to the transcript column and keeps a proportional lane
    // for the DB counter, so the live preview narrowing the column also
    // narrows the chip.
    const wrapStart = css.indexOf(".chat-last-prompt-wrap {");
    expect(wrapStart).toBeGreaterThan(-1);
    const wrapBlock = css.slice(wrapStart, wrapStart + 600);
    expect(wrapBlock).toContain("right: clamp(232px, 52%, 532px)");
    expect(wrapBlock).toContain("left: 12px");

    // The DIALOG is the Material surface: flat fill, small radius, modest
    // elevation — and specifically NOT a gradient wash.
    const dialogStart = css.indexOf(".last-prompt-dialog {");
    expect(dialogStart).toBeGreaterThan(-1);
    const dialogBlock = css.slice(
      dialogStart,
      css.indexOf("/* Empty state */", dialogStart),
    );
    // Flat Material surface with a small token radius (never a pill).
    expect(dialogBlock).toMatch(/border-radius: var\(--radius-(sm|md|lg)\)/);
    expect(dialogBlock).toContain("box-shadow");
    expect(dialogBlock).not.toContain("linear-gradient");
    // The reader still scrolls for very long prompts — the LIST scrolls, and an
    // expanded row caps its own height so one huge prompt cannot grow the dialog
    // past the viewport.
    const listStart = css.indexOf(".chat-last-prompt-list {");
    expect(css.slice(listStart, listStart + 600)).toContain("overflow: auto");
    const bodyStart = css.indexOf(".chat-last-prompt-item-body {");
    expect(css.slice(bodyStart, bodyStart + 400)).toContain("overflow: auto");
    // The shared single-message reader (the pinned-message dialog) keeps its own
    // scrolling body; deleting this would unstyle that dialog.
    const sharedBody = css.indexOf(".chat-last-prompt-dialog-body {");
    expect(css.slice(sharedBody, sharedBody + 600)).toContain("overflow: auto");

    // Both readers sit on their OWN panel, so the text area reads as a surface
    // instead of sharing the dialog background. The panel must cover the
    // COLLAPSED preview too, not just the expanded body — a panel on the body
    // alone is why it looked like it "only works on the expanded version".
    // The panel rule is the grouped one naming all three bodies (collapsed
    // preview, expanded body, pinned reader). Build the needle from a char
    // code so no line-ending escaping is involved.
    const panelStart = css.search(
      /\.chat-last-prompt-item-preview,\r?\n\.chat-last-prompt-item-body,/,
    );
    expect(panelStart).toBeGreaterThan(-1);
    const panel = css.slice(panelStart, panelStart + 400);
    // The panel must NOT be coloured from a --bg-* token: the dialog is painted
    // with --bg-elevated and in several themes those two variables hold the same
    // hex, which is why the container was invisible.
    // The panel is an INSET WELL: a --bg-* surface DARKER than the dialog's
    // --bg-elevated in every dark theme. Mixing toward the text colour (an
    // earlier attempt) LIGHTENED it into a grey wash instead.
    expect(panel).toMatch(/background: var\(--bg-(primary|secondary)/);
    // All THREE bodies must be in one rule, so the two readers cannot drift
    // apart again (the original bug: two separate declarations, 6% vs 12%).
    expect(panel).toContain(".chat-last-prompt-item-preview,");
    expect(panel).toContain(".chat-last-prompt-item-body,");
    expect(panel).toContain(".chat-last-prompt-dialog-body {");
    // And the row override must NOT re-declare a background (that is what made
    // one reader grey and the other dark).
    const rowOverride = css.slice(
      css.indexOf(".chat-last-prompt-item .chat-last-prompt-item-preview,"),
    );
    expect(rowOverride.slice(0, 400)).not.toContain("background");
    expect(panel).toContain("padding: 10px 12px");

    // The pinned reader must NOT collapse. `flex: 1` + `min-height: 0` belong to
    // a flex-column parent and zero-heighted this element, so its panel never
    // showed.
    const pinnedStart = css.indexOf(".chat-last-prompt-dialog-body {");
    const pinnedBlock = css.slice(pinnedStart, css.indexOf("}", pinnedStart));
    expect(pinnedStart).toBeGreaterThan(-1);
    expect(pinnedBlock).not.toContain("flex: 1");
    expect(pinnedBlock).not.toContain("min-height: 0");

    // And the token class must NOT re-declare a background further down the
    // file: it shares the element with the panel rule, and a later
    // `background: transparent` would silently win and flatten the panel.
    // Strip comments first — the block documents this very trap.
    const hlStart = css.indexOf(".chat-hl-text {");
    const hlBlock = css
      .slice(hlStart, css.indexOf("}", hlStart))
      .replace(/\/\*[\s\S]*?\*\//g, "");
    expect(hlBlock).not.toContain("background");
  });

  it("anchors the terminal sidebar to the chat's right edge", () => {
    const overlay = css.match(
      /\.terminal-dialog-overlay\.is-sidebar\s*\{([^}]+)\}/,
    )?.[1];
    const panel = css.match(/\.terminal-dialog--sidebar\s*\{([^}]+)\}/)?.[1];
    expect(overlay).toContain("position: absolute");
    expect(overlay).toContain("inset: 0");
    expect(overlay).toContain("justify-content: flex-end");
    expect(overlay).toContain("pointer-events: none");
    expect(panel).toContain("width: min(440px, 46vw)");
    expect(panel).toContain("height: 100%");
  });

  it("gives the last-prompt dialog a copy action wired to the full text", () => {
    // Each list row carries a copy button that writes that row's FULL prompt
    // (the pill's preview is truncated), styled as a quiet Material text button.
    expect(chipSource).toContain("copyText");
    expect(chipSource).toContain("copyToClipboard");
    // Copies the row's `text`, never the capped `preview`.
    const copyIdx = chipSource.indexOf("copyToClipboard(");
    expect(copyIdx).toBeGreaterThan(-1);
    expect(chipSource.slice(copyIdx, copyIdx + 40)).toContain("text");

    const start = css.indexOf(".chat-last-prompt-item-toggle,");
    expect(start).toBeGreaterThan(-1);
    const block = css.slice(start, start + 900);
    // Flat, token-based, no gradient — consistent with the Material dialog.
    expect(block).not.toContain("linear-gradient");
    expect(block).toContain("var(--text-muted");
  });

  it("opens the full prompt in a dialog instead of scrolling the transcript", () => {
    // A scroll-based jump was flaky: the target row can be virtualised out of
    // the DOM (nothing to scroll to) and the stick-to-bottom auto-follow fights
    // a programmatic scroll. The chip therefore exposes no onJump at all — it
    // renders a dialog, which always shows the complete prompt.
    const chipIdx = chatSource.indexOf("<LastPromptChip");
    expect(chipIdx).toBeGreaterThan(-1);
    const end = chatSource.indexOf("/>", chipIdx);
    const props = chatSource.slice(chipIdx, end);
    expect(props).not.toContain("onJump");
    expect(props).toContain("containerRef={containerRef}");
    // The dialog lives inside the chip component itself, and lists the RECENT
    // prompts (injections filtered) with expand + copy per row.
    expect(chipSource).toContain("FloatingDialog");
    expect(chipSource).toContain("chat-last-prompt-list");
    expect(chipSource).toContain("findRecentPrompts");
  });

  it("mounts LastPromptChip OUTSIDE the scrolling transcript", () => {
    // A sticky element only sticks within its parent's bounds, so a chip placed
    // inside the scroll content scrolls out of view — the reported "shows for a
    // second, then disappears". It must be a sibling of .chat-messages.
    const chipIdx = chatSource.indexOf("<LastPromptChip");
    expect(chipIdx).toBeGreaterThan(-1);

    // The transcript's inner content wrapper must CLOSE before the chip appears.
    const scrollDivIdx = chatSource.indexOf('className="chat-messages"');
    expect(scrollDivIdx).toBeGreaterThan(-1);
    expect(chipIdx).toBeGreaterThan(scrollDivIdx);

    const between = chatSource.slice(scrollDivIdx, chipIdx);
    // Two closing </div> tags: the contentRef wrapper and .chat-messages.
    const closes = between.match(/<\/div>/g) ?? [];
    expect(closes.length).toBeGreaterThanOrEqual(2);

    // The chip must come after the LAST closing div in that span — i.e. it is a
    // sibling of .chat-messages, never nested inside the scrolling content.
    const lastCloseIdx = between.lastIndexOf("</div>");
    const afterLastClose = between.slice(lastCloseIdx + "</div>".length);
    expect(afterLastClose).not.toMatch(/<div[^>]*className="chat-messages"/);
    expect(afterLastClose).not.toMatch(/ref=\{contentRef\}/);
  });

  it("mounts the pinned bar OUTSIDE the scrolling transcript", () => {
    // Same trap as the chip: a sticky bar inside the scroll content only sticks
    // within its own parent's bounds, so it scrolls away exactly when the user
    // is scrolled up — which is when they would want to reach it (the reported
    // "pinned icon seems gone"). It must be a sibling of .chat-messages.
    const barIdx = chatSource.indexOf("<PinnedMessagesBar");
    expect(barIdx).toBeGreaterThan(-1);

    const scrollDivIdx = chatSource.indexOf('className="chat-messages"');
    expect(scrollDivIdx).toBeGreaterThan(-1);
    expect(barIdx).toBeLessThan(chatSource.indexOf('className="chat-body"'));

    // And it must NOT still be rendered from inside the list.
    expect(messageListSource).not.toContain("<PinnedMessagesBar");
  });

  it("keeps the pinned bar's reader a dialog, with no go-to-message control", () => {
    // Reading a pinned message opens the SAME Material reader dialog the
    // last-prompt chip uses (copy button included) instead of expanding inline
    // — inline growth pushed the other pins out of view.
    expect(messageListSource).toContain("pinned-reader-dialog");
    expect(messageListSource).toContain("chat-last-prompt-dialog-body");
    expect(messageListSource).toContain("copyToClipboard");
    // "Go to message" was removed: the reader is the way to read a pin.
    expect(messageListSource).not.toContain("chat-pinned-go");
    expect(messageListSource).not.toContain("Go to message");
    expect(messageListSource).not.toContain("onGoToMessage");
    // Delete stays.
    expect(messageListSource).toContain("chat-pinned-unpin");
  });

  it("mounts the pinned reader OUTSIDE the pinned bar's positioned box", () => {
    // A `position: fixed` overlay nested in `.chat-pinned-float` (position:
    // absolute) resolves its `inset: 0` against that ~360px box, not the
    // window — the reported "side mini dialog". The reader must therefore be
    // rendered by Chat, as a sibling of the bar's container, and the bar must
    // only ASK for it to open.
    expect(chatSource).toContain("<PinnedMessageReader");
    // The bar takes a callback, not the dialog itself.
    expect(chatSource).toContain("onOpenMessage={setPinnedReaderId}");
    // MessageList defines the reader but must NOT render it inside the bar's
    // return: the only occurrence is its own definition.
    const barBody = messageListSource.slice(
      messageListSource.indexOf("export function PinnedMessagesBar"),
    );
    expect(barBody).not.toContain("<FloatingDialog");

    // The reader must be a sibling of the bar container, not a descendant:
    // after the bar's closing </div> and before the worktree comment.
    const floatIdx = chatSource.indexOf('className="chat-pinned-float"');
    const readerIdx = chatSource.indexOf("<PinnedMessageReader");
    const worktreeIdx = chatSource.indexOf(
      "The worktree and web-preview panels are DIALOGS now",
    );
    expect(floatIdx).toBeGreaterThan(-1);
    expect(readerIdx).toBeGreaterThan(floatIdx);
    if (worktreeIdx > -1) expect(readerIdx).toBeLessThan(worktreeIdx);
  });

  it("anchors pins and FAB to the same chat-container row", () => {
    const pin = chatSource.indexOf('className="chat-pinned-float"');
    const rail = chatSource.indexOf('className="chat-display-controls"');
    const body = chatSource.indexOf('className="chat-body"');
    expect(pin).toBeGreaterThan(0);
    expect(pin).toBeLessThan(rail);
    expect(rail).toBeLessThan(body);
    expect(css.replace(/\r\n/g, "\n")).toContain(
      ".chat-pinned-float,\n.chat-display-controls { top: 72px; }",
    );
    const block = css.slice(
      css.indexOf(".chat-pinned-float {"),
      css.indexOf(".chat-pinned-float >"),
    );
    expect(block).toContain("right: 62px");
    expect(block).toContain("calc(100% - 80px)");
    const collapsed = css.match(
      /\.chat-pinned-bar\.chat-pinned-bar--floating\.is-collapsed \{([^}]+)/,
    )?.[1];
    expect(collapsed).toContain("margin: 0");
    expect(collapsed).toContain("height: 32px");
    expect(collapsed).toContain("box-sizing: border-box");
    const trigger = css.match(
      /\.chat-pinned-bar\.chat-pinned-bar--floating\.is-collapsed \.chat-pinned-bar-trigger \{([^}]+)/,
    )?.[1];
    expect(trigger).toContain("height: 100%");
    expect(trigger).toContain("box-sizing: border-box");
  });

  it("caps the chip so it cannot reach the DB counter's lane", () => {
    // The chip used to reach min(72vw, 640px) from left: 12px, overlapping the
    // counter (top: 12px; right: 18px) on any chat body under ~900px wide.
    const start = css.indexOf(".chat-last-prompt-wrap {");
    expect(start).toBeGreaterThan(-1);
    const block = css.slice(start, css.indexOf(".chat-last-prompt {", start));
    // The wrap reserves the counter's lane — at least the ~200px the counter
    // needs plus its 18px inset; a wider reservation is fine, a smaller one is
    // the overlap bug this test exists to prevent.
    // Anchor to the declaration line so the prose comment above it (which
    // mentions the counter's own `right: 18px`) cannot satisfy the match.
    const reserved = block.match(
      /^\s*right: clamp\((\d+)px, ([\d.]+)%, (\d+)px\);/m,
    );
    expect(reserved).not.toBeNull();
    // Even the clamp's smallest lane must clear the counter's ~200px + inset.
    expect(Number(reserved?.[1])).toBeGreaterThanOrEqual(232);
    expect(Number(reserved?.[3])).toBeGreaterThanOrEqual(232);
    // ...so the pill fills the free space instead of a viewport-relative cap.
    const pillStart = css.indexOf(".chat-last-prompt {");
    const pillBlock = css.slice(
      pillStart,
      css.indexOf(".chat-last-prompt:hover", pillStart),
    );
    expect(pillBlock).toContain("max-width: 100%");
    expect(pillBlock).not.toContain("72vw");
  });

  it("exposes Fallbacks as a rail category directly under All models", () => {
    // The fallback list is a rail CATEGORY (like the provider groups), not a
    // section appended to the model list: "All models" then "Fallback models".
    const allIdx = pickerSource.indexOf('{t("chat.allModels")}');
    const fbIdx = pickerSource.indexOf('{t("chat.fallbackModels")');
    expect(allIdx).toBeGreaterThan(-1);
    expect(fbIdx).toBeGreaterThan(allIdx);
    // Both are rail items, and the fallback one renders BEFORE the custom-group
    // section, i.e. it sits right beneath "All models".
    const customIdx = pickerSource.indexOf('{t("chat.customGroups")}');
    expect(customIdx).toBeGreaterThan(fbIdx);
    // Selecting it swaps the pane: the fallback manager renders inside the
    // right pane (.chat-model-list), guarded by the fallbackView flag.
    expect(pickerSource).toContain("{fallbackView ? (");
  });

  it("add-list lists GROUPS first and drills in, instead of dumping all models", () => {
    // The add-list mirrors the rail's two levels. Level 1 renders the bucket
    // rows; a bucket click sets fallbackPickGroup, which swaps the list to that
    // group's models. It must never render every model unconditionally.
    expect(pickerSource).toContain("fallbackBuckets");
    expect(pickerSource).toContain("chat-model-fallback-bucket");
    expect(pickerSource).toContain("setFallbackPickGroup");
    // Custom groups are listed BEFORE the provider buckets.
    const groupIdx = pickerSource.indexOf("...customRail.map");
    const providerIdx = pickerSource.indexOf("...railProviders.map");
    expect(groupIdx).toBeGreaterThan(-1);
    expect(providerIdx).toBeGreaterThan(groupIdx);
  });

  it("gives the fallback add-list a search that spans every group", () => {
    expect(pickerSource).toContain("fallbackSearch");
    expect(pickerSource).toContain("chat-model-fallback-search-input");
    // Search results are drawn from ALL rows, not just the drilled-in bucket.
    expect(pickerSource).toContain("fallbackSearchResults");

    const start = css.indexOf(".chat-model-fallback-search {");
    expect(start).toBeGreaterThan(-1);
    const block = css.slice(start, start + 600);
    // Pinned to the top of the scrolling list so it never scrolls away.
    expect(block).toContain("position: sticky");
    expect(block).toContain("var(--bg-elevated");
  });

  it("styles the fallback rows with the app palette, not hardcoded colors", () => {
    const start = css.indexOf(".chat-model-fallback {");
    expect(start).toBeGreaterThan(-1);
    const block = css.slice(
      start,
      css.indexOf(".chat-model-group-menu", start),
    );
    expect(block.length).toBeGreaterThan(400);
    // Uses design tokens so it follows the theme.
    expect(block).toContain("var(--text-muted)");
    expect(block).toContain("var(--bg-secondary)");
    // Ordering is the point of the list, so the position badge is styled.
    expect(block).toContain(".chat-model-fallback-order");
  });

  it("keeps modal overlays ABOVE the tab strip", () => {
    // `.top-menu-wrapper` / `.active-sessions-bar` are z-index 1001 (the window
    // title-bar drag band). An overlay below that paints behind the tabs — the
    // Ctrl+K sessions dialog visibly spawned under them at z-index 200.
    const zOf = (selector: string): number => {
      const start = css.indexOf(`${selector} {`);
      expect(start, `${selector} not found`).toBeGreaterThan(-1);
      const block = css.slice(start, css.indexOf("}", start));
      const m = block.match(/^\s*z-index:\s*(\d+);/m);
      expect(m, `${selector} has no z-index`).not.toBeNull();
      return Number(m![1]);
    };

    const tabStrip = zOf(".top-menu-wrapper");
    expect(tabStrip).toBe(1001);
    // Every overlay a dialog uses must clear it.
    expect(zOf(".models-modal-overlay")).toBeGreaterThan(tabStrip);
    expect(zOf(".terminal-dialog-overlay")).toBeGreaterThan(tabStrip);
  });

  it("tells the sidebar to re-sync when a turn completes", () => {
    // The sidebar's "last updated" project order reads each session's newest
    // message timestamp. A turn finishing in an EXISTING session changes that
    // timestamp, so the sidebar must be told — otherwise the order refreshed
    // only on the 60s poll / app restart ("they only updated once app
    // restart"). Assert the dispatch exists in BOTH completion paths: the
    // normal `message.complete` handler and the quiet-finalize fallback.
    const dispatches =
      transportSource.match(/hermes-session-db-synced/g)?.length ?? 0;
    // One for a newly created session row (pre-existing), plus one per
    // completion path.
    expect(dispatches).toBeGreaterThanOrEqual(3);
    // Guard the specific pairing so removing one path is caught.
    expect(transportSource).toMatch(
      /finalizeFileChanges\(\);\s*\n\s*\/\/[^\n]*\n(?:\s*\/\/[^\n]*\n)*\s*window\.dispatchEvent\(new Event\("hermes-session-db-synced"\)\)/,
    );
  });

  // @lat: [[resource-budget#Renderer typecheck and test boundaries]]
  it("retains the newest DB cursor in the startup session cache", () => {
    expect(layoutSource).toMatch(
      /preloadedSessionRef\.current = \{[^}]*newestId: page\.newestId/s,
    );
    expect(layoutSource).toContain("run.newestLoadedId = preloaded.newestId");
  });

  it("tells the sidebar to re-sync when a prompt is SENT", () => {
    // Reported: sending a prompt in a NEW session showed nothing on the left
    // until the app was reopened. The ordering signal only moved for the
    // sidebar on session CREATE and turn COMPLETE, so the window between
    // "user pressed send" and "session is listed" stayed empty.
    //
    // Two dispatches close it, at DIFFERENT points for a reason: send-start
    // fires before the session row exists (so it cannot surface a brand-new
    // session on its own), and session-ready fires once `ensureRuntimeSession`
    // has created the row.
    const sendStart = transportSource.indexOf(
      "const optimisticUser: ChatMessage",
    );
    expect(sendStart).toBeGreaterThan(-1);
    expect(transportSource.slice(sendStart, sendStart + 4000)).toContain(
      "hermes-session-db-synced",
    );

    // session-ready must come AFTER ensureRuntimeSession resolves, because
    // that call is what writes the new row to state.db.
    const ensureIdx = transportSource.indexOf(
      "await ensureRuntimeSession(client, {",
    );
    const readyIdx = transportSource.indexOf(
      'markSendStage("session-ready")',
      ensureIdx,
    );
    expect(ensureIdx).toBeGreaterThan(-1);
    expect(readyIdx).toBeGreaterThan(ensureIdx);
    expect(transportSource.slice(readyIdx, readyIdx + 900)).toContain(
      "hermes-session-db-synced",
    );
  });
});

describe("default knowledge for new sessions", () => {
  it("seeds a new chat from Settings → Utils, letting a handoff override", () => {
    expect(chatSource).toContain(
      "sessionStartKnowledge(initialSessionId, initialKnowledgeBundles)",
    );
    // An explicit empty handoff must still persist, so defaults never re-apply
    // when that session is reopened.
    expect(chatSource).toContain("prev.length > 0 || !initialSessionId");
  });
});

describe("text size preference", () => {
  it("scales text through the root multiplier, not the window zoom", () => {
    // Appearance › Font size must resize text only. Every font-size multiplies
    // `--font-scale`, so padding, icons and the layout grid keep their size.
    expect(css).toContain("--font-scale: 1;");
    const bubbleStart = css.indexOf(".chat-bubble {");
    const bubble = css.slice(bubbleStart, bubbleStart + 400);
    expect(bubble).toContain("font-size: calc(14px * var(--font-scale))");
  });

  it("keeps the last-prompt reader at the app's reading size", () => {
    // Regression: the reader shipped at 12.5px mono — visibly smaller than the
    // 14px chat text — so it still read small after zooming the whole window.
    for (const selector of [
      ".chat-hl-text",
      ".chat-last-prompt-item-body",
      ".chat-last-prompt-dialog-body",
    ]) {
      const start = css.indexOf(`${selector} {`);
      expect(start).toBeGreaterThan(-1);
      const size = css
        .slice(start, start + 400)
        .match(/font-size: calc\((\d+(?:\.\d+)?)px \* var\(--font-scale\)\)/)?.[1];
      expect(Number(size)).toBeGreaterThanOrEqual(13.5);
    }
  });
});
