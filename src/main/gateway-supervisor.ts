import { readFileSync } from "fs";
import { join } from "path";
import { profileHome } from "./utils";

/**
 * Desktop-side supervisor for in-band gateway restarts.
 *
 * A gateway asked to restart (Telegram `/restart`, `hermes gateway restart`)
 * drains and exits with code 75 — "supervisor, start me again". On macOS/Linux
 * a service manager does that; the Windows launcher (`gateway-service/*.vbs`)
 * is a one-shot run with no loop, so without help the gateway simply stays
 * down (observed 2026-11-20: exit 75 at 08:19, nothing until a manual start at
 * 08:39). While the desktop is running it acts as that supervisor.
 */

export interface GatewaySupervisorSnapshot {
  apiReady: boolean;
  /** PID from gateway.pid, or null when the file is absent/unreadable. */
  pid: number | null;
  /** Whether that PID is a live process. */
  pidAlive: boolean;
  /** gateway_state.json `restart_requested` (absent file = false). */
  restartRequested: boolean;
  /** A restart/spawn is already in flight. */
  restartInFlight: boolean;
  /** Milliseconds since the last auto-respawn for this profile (Infinity when never). */
  msSinceLastRespawn: number;
}

/** Floors the auto-respawn rate so a flapping pair of processes cannot loop. */
export const GATEWAY_RESPAWN_COOLDOWN_MS = 30_000;

/**
 * Respawn only for the backend's own restart request: the API is down, no
 * live process holds the pidfile, gateway_state.json says a restart was
 * requested (an intentional stop or a crash leaves it false), nothing else is
 * already restarting it, and the cooldown has elapsed.
 */
export function shouldAutoRestartGateway(snapshot: GatewaySupervisorSnapshot): boolean {
  if (snapshot.apiReady || snapshot.restartInFlight) return false;
  // A still-running gateway only means the health probe lost a race.
  if (snapshot.pid != null && snapshot.pidAlive) return false;
  if (!snapshot.restartRequested) return false;
  return snapshot.msSinceLastRespawn >= GATEWAY_RESPAWN_COOLDOWN_MS;
}

/** gateway_state.json `restart_requested`; false when missing or malformed. */
export function readGatewayRestartRequested(
  home: string = profileHome(),
): boolean {
  try {
    const raw = readFileSync(join(home, "gateway_state.json"), "utf8");
    const parsed = JSON.parse(raw) as { restart_requested?: unknown };
    return parsed.restart_requested === true;
  } catch {
    return false;
  }
}
