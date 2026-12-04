import { spawnSync } from "child_process";
import { describe, expect, it } from "vitest";

import {
  hiddenDaemonLaunch,
  hiddenSubprocessOptions,
} from "../src/main/process-options";

const python = spawnSync("python", ["-c", "1"]).status === 0 ? "python" : null;

describe("hiddenSubprocessOptions", () => {
  it("forces child process console windows to stay hidden", () => {
    const options = hiddenSubprocessOptions({
      cwd: "C:\\work",
      timeout: 1000,
      windowsHide: false,
    });

    expect(options).toEqual({
      cwd: "C:\\work",
      timeout: 1000,
      windowsHide: true,
    });
  });

  it("does not mutate the caller's options object", () => {
    const original = { stdio: "ignore" as const };

    const options = hiddenSubprocessOptions(original);

    expect(original).toEqual({ stdio: "ignore" });
    expect(options).toEqual({ stdio: "ignore", windowsHide: true });
  });
});

// @lat: [[main-process#Main Process#Gateway restart supervision#Gateway launches keep descendants windowless]]
describe("hiddenDaemonLaunch", () => {
  it("keeps POSIX daemons detached and spawned directly", () => {
    expect(hiddenDaemonLaunch("py", ["gateway"], "linux")).toEqual({
      command: "py",
      args: ["gateway"],
      detached: true,
      windowsHide: true,
    });
  });

  it("never sets DETACHED_PROCESS on Windows, wrapping the daemon in a waiting shim", () => {
    const launch = hiddenDaemonLaunch("py.exe", ["hermes", "gateway"], "win32");
    expect(launch.detached).toBe(false);
    expect(launch.windowsHide).toBe(true);
    expect(launch.command).toBe("py.exe");
    expect(launch.args.slice(-3)).toEqual(["py.exe", "hermes", "gateway"]);
  });

  it.skipIf(!python)("the shim runs the daemon and returns its exit code", () => {
    const launch = hiddenDaemonLaunch(
      python!,
      ["-c", "import sys; sys.exit(7)"],
      "win32",
    );
    expect(spawnSync(launch.command, launch.args).status).toBe(7);
  });
});
