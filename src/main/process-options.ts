export const HIDDEN_SUBPROCESS_OPTIONS = { windowsHide: true } as const;

export function hiddenSubprocessOptions<T extends object>(
  options: T,
): T & typeof HIDDEN_SUBPROCESS_OPTIONS {
  return { ...options, ...HIDDEN_SUBPROCESS_OPTIONS };
}

// Windows: `detached` adds DETACHED_PROCESS, which voids CREATE_NO_WINDOW, so the daemon
// has no console and every console child it starts (uv, python, MCP servers) opens a
// visible window. Run it non-detached under a hidden console through a Python shim that
// waits on it: libuv's job allows silent breakaway, so the real process still outlives the app.
const WIN_DAEMON_SHIM =
  "import subprocess,sys;sys.exit(subprocess.call(sys.argv[1:]))";

/** Command, args and spawn flags for a hidden, app-outliving Hermes Python daemon. */
export function hiddenDaemonLaunch(
  python: string,
  args: string[],
  platform: NodeJS.Platform = process.platform,
): { command: string; args: string[]; detached: boolean; windowsHide: true } {
  if (platform !== "win32") {
    return { command: python, args, detached: true, windowsHide: true };
  }
  return {
    command: python,
    args: ["-I", "-c", WIN_DAEMON_SHIM, python, ...args],
    detached: false,
    windowsHide: true,
  };
}
