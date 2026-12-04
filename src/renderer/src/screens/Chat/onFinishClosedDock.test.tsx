// @vitest-environment jsdom
import { createRef, useCallback } from "react";
import { act, render } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import chatSource from "./Chat.tsx?raw";
import { TerminalDock, type TerminalDockHandle } from "../Command/TerminalDock";
import { useOnFinishRunner } from "./useOnFinishRunner";

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80; rows = 24;
    open(): void {} focus(): void {} write(): void {} dispose(): void {} loadAddon(): void {}
    getSelection(): string { return ""; }
    onData(): { dispose: () => void } { return { dispose: () => undefined }; }
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit(): void {} } }));

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe(): void {} unobserve(): void {} disconnect(): void {} });
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 1; });
  (window as unknown as { hermesAPI: unknown }).hermesAPI = {
    commandRun: vi.fn().mockResolvedValue({ id: "pty-1", shell: "pwsh" }),
    terminalResize: vi.fn(),
    onTerminalData: vi.fn(() => () => undefined),
    onTerminalExit: vi.fn(() => () => undefined),
  };
});

// @lat: [[chat-on-finish#Closed terminal dock]]
it("a finished turn runs On-Finish into the dock while it is closed", async () => {
  // Chat mounts the (hidden) dock as soon as the queue is armed, not on first open.
  expect(chatSource).toMatch(/if \(onFinishDockOpen \|\| onFinishArmed\) setOnFinishEverOpened\(true\)/);

  const dockRef = createRef<TerminalDockHandle>();
  const onNewSession = vi.fn();
  let runQueue!: ReturnType<typeof useOnFinishRunner>["runQueue"];
  function Harness({ open }: { open: boolean }): React.JSX.Element {
    const attach = useCallback((id: string, title: string) => dockRef.current?.attachSession(id, title), []);
    const live = useCallback(() => dockRef.current?.getLiveSessions() ?? [], []);
    runQueue = useOnFinishRunner(attach, live).runQueue;
    return <TerminalDock ref={dockRef} open={open} onNewSession={onNewSession}
      onResizeStart={() => undefined} onResizeMove={() => undefined} onResizeEnd={() => undefined} />;
  }
  const view = render(<Harness open={false} />);
  await act(() => runQueue(["build"], [{ id: "build", name: "Build", command: "npm run build" } as never]));

  expect(window.hermesAPI.commandRun).toHaveBeenCalledOnce();
  expect(dockRef.current?.getLiveSessions()).toEqual([expect.objectContaining({ id: "pty-1", title: "Build" })]);
  // Opening later shows that run instead of spawning a fresh shell.
  view.rerender(<Harness open />);
  expect(onNewSession).not.toHaveBeenCalled();
});
