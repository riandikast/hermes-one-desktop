import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  GATEWAY_RESPAWN_COOLDOWN_MS,
  readGatewayRestartRequested,
  shouldAutoRestartGateway,
  type GatewaySupervisorSnapshot,
} from "./gateway-supervisor";

function snapshot(overrides: Partial<GatewaySupervisorSnapshot> = {}): GatewaySupervisorSnapshot {
  return {
    apiReady: false,
    pid: 41760,
    pidAlive: false,
    restartRequested: true,
    restartInFlight: false,
    msSinceLastRespawn: Infinity,
    ...overrides,
  };
}

describe("shouldAutoRestartGateway", () => {
  it("respawns a dead gateway that exited for a restart request", () => {
    expect(shouldAutoRestartGateway(snapshot())).toBe(true);
    // The in-band restart may leave no pidfile at all.
    expect(shouldAutoRestartGateway(snapshot({ pid: null }))).toBe(true);
  });

  it("never respawns while the api answers or a restart is already running", () => {
    expect(shouldAutoRestartGateway(snapshot({ apiReady: true }))).toBe(false);
    expect(shouldAutoRestartGateway(snapshot({ restartInFlight: true }))).toBe(false);
  });

  it("leaves a still-running gateway alone (probe lost the race)", () => {
    expect(shouldAutoRestartGateway(snapshot({ pidAlive: true }))).toBe(false);
  });

  it("ignores deaths without a restart request (stop, crash)", () => {
    expect(shouldAutoRestartGateway(snapshot({ restartRequested: false }))).toBe(false);
  });

  it("rate-limits repeated respawns", () => {
    const justRespawned = snapshot({ msSinceLastRespawn: GATEWAY_RESPAWN_COOLDOWN_MS - 1 });
    expect(shouldAutoRestartGateway(justRespawned)).toBe(false);
    expect(shouldAutoRestartGateway(snapshot({ msSinceLastRespawn: GATEWAY_RESPAWN_COOLDOWN_MS }))).toBe(true);
  });
});

describe("readGatewayRestartRequested", () => {
  let dir: string;
  const realHermesHome = process.env.HERMES_HOME;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "gateway-supervisor-"));
    process.env.HERMES_HOME = dir;
  });
  afterEach(() => {
    if (realHermesHome === undefined) delete process.env.HERMES_HOME;
    else process.env.HERMES_HOME = realHermesHome;
    rmSync(dir, { recursive: true, force: true });
  });

  function writeState(value: unknown): void {
    writeFileSync(join(dir, "gateway_state.json"), JSON.stringify(value), "utf8");
  }

  it("reads restart_requested=true", () => {
    writeState({ gateway_state: "running", restart_requested: true });
    expect(readGatewayRestartRequested(dir)).toBe(true);
  });

  it("is false for a running gateway, a missing file and malformed JSON", () => {
    writeState({ gateway_state: "running", restart_requested: false });
    expect(readGatewayRestartRequested(dir)).toBe(false);
    rmSync(join(dir, "gateway_state.json"));
    expect(readGatewayRestartRequested(dir)).toBe(false);
    writeFileSync(join(dir, "gateway_state.json"), "{not json", "utf8");
    expect(readGatewayRestartRequested(dir)).toBe(false);
  });
});
