import {
  Bug,
  Calendar,
  Cpu,
  Download,
  FolderOpen,
  Loader,
  Monitor,
  RefreshCw,
  RotateCw,
  Stethoscope,
  Wrench,
} from "lucide-react";
import { useI18n } from "../useI18n";
import BrandLogo from "../common/BrandLogo";
import { useEffect, useRef, useState } from "react";
import { BACKEND_SOURCE_URL, type BackendUpdateStatus } from "../../../../shared/backend-update";
import hermesIcon from "../../assets/hermes-icon.svg";
import pythonLogo from "../../assets/logos/python.svg";
import openaiLogo from "../../assets/logos/openai.svg";
import { ConfigHealth } from "../../screens/Settings/ConfigHealth";
import { useSettings } from "./SettingsDataContext";
import DesktopReleasePicker from "./DesktopReleasePicker";
import UpdateChangelog from "./UpdateChangelog";
import SettingsHint from "./SettingsHint";

/**
 * About & Updates. Two clearly-separated cards for the two distinct update
 * channels: the **Hermes Agent** (Python engine) and **Hermes Desktop** (this
 * Electron app). They ship independently, so each owns its own update action.
 */
export default function AboutPane(): React.JSX.Element {
  const { t } = useI18n();
  const {
    hermesHome,
    connMode,
    profile,
    hermesVersion,
    appVersion,
    parsedVersion,
    doctorOutput,
    doctorRunning,
    updating,
    updateResult,
    updateResultType,
    updateLog,
    autoUpgradeEnabled,
    autoUpgradeSaved,
    dumpOutput,
    dumpRunning,
    setDumpOutput,
    setDumpRunning,
    handleUpdateHermes,
    handleDoctor,
    handleAutoUpgradeChange,
    desktopUpdateState,
    desktopUpdateVersion,
    desktopUpdatePercent,
    desktopUpdateError,
    checkDesktopUpdate,
    handleDesktopUpdate,
  } = useSettings();

  const [backendUpdate, setBackendUpdate] = useState<BackendUpdateStatus | null>(null);
  const [checkingBackend, setCheckingBackend] = useState(false);
  const backendRequest = useRef(0);
  async function checkBackend(): Promise<void> {
    const request = ++backendRequest.current;
    setCheckingBackend(true);
    setBackendUpdate(null);
    try {
      const result = await window.hermesAPI.checkBackendUpdate();
      if (request === backendRequest.current) setBackendUpdate(result);
    } catch {
      if (request === backendRequest.current) setBackendUpdate({ status: "unknown", detail: "Backend update check failed. Retry when connected." });
    } finally {
      if (request === backendRequest.current) setCheckingBackend(false);
    }
  }
  useEffect(() => {
    void checkBackend();
    return () => { backendRequest.current++; };
  }, [hermesHome, hermesVersion, updating, connMode, profile]);
  const engineHasUpdate = backendUpdate?.status === "available";
  const updateLogRef = useRef<HTMLPreElement>(null);
  useEffect(() => {
    const el = updateLogRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [updateLog]);
  const loading = hermesVersion === null;

  return (
    <div className="settings-modal-pane">
      <ConfigHealth />

      {/* ── Hermes Agent (engine) ─────────────────────────────── */}
      <section className="settings-card">
        <header className="settings-card-head">
          <span className="settings-card-icon">
            <BrandLogo provider="nous" size={20} />
          </span>
          <div className="settings-card-headtext">
            <div className="settings-card-title">
              {t("settings.sections.hermesAgent")}
            </div>
            <div className="settings-card-sub">
              {t("settings.agentSubtitle")}
            </div>
          </div>
          {backendUpdate && (
            <span
              className={`settings-card-badge ${engineHasUpdate ? "is-update" : backendUpdate.status === "current" ? "is-ok" : ""}`}
            >
              {engineHasUpdate
                ? t("settings.statusUpdateAvailable")
                : backendUpdate.status === "current" ? t("settings.statusUpToDate") : backendUpdate.status === "unknown" ? "Unknown" : backendUpdate.status === "ahead" ? "Local commits ahead" : "Diverged"}
            </span>
          )}
        </header>

        <div className="settings-card-body">
          <div className="settings-meta-grid">
            <Meta
              label={t("common.engine")}
              loading={loading}
              icon={<Cpu size={13} />}
            >
              {parsedVersion
                ? `v${parsedVersion.version}`
                : t("settings.notDetected")}
            </Meta>
            <Meta
              label={t("common.released")}
              loading={loading}
              icon={<Calendar size={13} />}
            >
              {parsedVersion?.date || "—"}
            </Meta>
            <Meta
              label="Python"
              loading={loading}
              icon={<MetaLogo src={pythonLogo} alt="Python" />}
            >
              {parsedVersion?.python || "—"}
            </Meta>
            <Meta
              label="OpenAI SDK"
              loading={loading}
              icon={<MetaLogo src={openaiLogo} alt="OpenAI" />}
            >
              {parsedVersion?.sdk || "—"}
            </Meta>
          </div>

          <div className="settings-meta-path">
            <span className="settings-meta-label">
              <FolderOpen size={13} />
              {t("common.home")}
            </span>
            {!hermesHome ? (
              <span className="skeleton skeleton-md" />
            ) : (
              <code className="settings-meta-pathvalue">{hermesHome}</code>
            )}
          </div>

          <div className="settings-meta-path">
            <span className="settings-meta-label">{t("settings.updateSource")}</span>
            <a href={BACKEND_SOURCE_URL} onClick={(event) => { event.preventDefault(); void window.hermesAPI.openExternal(BACKEND_SOURCE_URL); }}>{BACKEND_SOURCE_URL}</a>
          </div>
          {backendUpdate && (
            <div className="settings-hermes-update-badge">
              {backendUpdate.detail}
            </div>
          )}
          {engineHasUpdate && backendUpdate.installed && backendUpdate.latest && (
            <UpdateChangelog
              key={backendUpdate.latest}
              sourceUrl={`${BACKEND_SOURCE_URL}/commits`}
              load={() => window.hermesAPI.getBackendChangelog(backendUpdate.installed!, backendUpdate.latest!)}
            />
          )}

          <div className="settings-card-actions">
            {engineHasUpdate ? (
              <button
                className="btn btn-primary"
                onClick={handleUpdateHermes}
                disabled={updating}
              >
                {updating ? (
                  <Loader size={14} className="settings-spin" />
                ) : (
                  <Download size={14} />
                )}
                {updating ? t("settings.updating") : t("settings.updateEngine")}
              </button>
            ) : (
              <button className="btn btn-secondary" onClick={() => void checkBackend()} disabled={checkingBackend || updating}>
                {checkingBackend ? t("settings.checkingUpdates") : t("settings.checkForUpdates")}
              </button>
            )}
            <button
              className="btn btn-secondary"
              onClick={handleDoctor}
              disabled={doctorRunning}
            >
              <Stethoscope size={14} />
              {doctorRunning
                ? t("settings.runningDiagnosis")
                : t("settings.runDiagnosis")}
            </button>
            <button
              className="btn btn-secondary"
              onClick={async () => {
                setDumpRunning(true);
                setDumpOutput(null);
                const output = await window.hermesAPI.runHermesDump();
                setDumpOutput(output);
                setDumpRunning(false);
              }}
              disabled={dumpRunning}
            >
              <Bug size={14} />
              {dumpRunning ? t("settings.running") : t("settings.debugDump")}
            </button>
            <button
              className="btn btn-secondary"
              onClick={async () => {
                setDumpRunning(true);
                setDumpOutput(null);
                try {
                  const res = await window.hermesAPI.checkBackendCompat();
                  setDumpOutput(
                    `Backend Compatibility: ${res.compatible ? "OK" : "FAILED"}\n` +
                    `Changed Backend: ${res.applied ? "YES" : "NO (read-only)"}\n` +
                    `Details: ${res.detail}\n` +
                    (res.error ? `Error: ${res.error}\n` : "") +
                    `Compatibility policy: ${res.version}`
                  );
                } catch (err) {
                  setDumpOutput(`Failed to inspect backend: ${err instanceof Error ? err.message : String(err)}`);
                }
                setDumpRunning(false);
              }}
              disabled={dumpRunning}
            >
              <Wrench size={14} />
              Check Backend Compatibility
            </button>
          </div>

          {(updating || updateLog) && (
            <pre ref={updateLogRef} className="settings-hermes-doctor" role="log" aria-label="Engine update output">
              {updateLog || "Starting update…"}
            </pre>
          )}
          {updateResult && (
            <div
              className={`settings-hermes-result ${updateResultType || "error"}`}
            >
              {updateResult}
            </div>
          )}
          {doctorOutput && (
            <pre className="settings-hermes-doctor">{doctorOutput}</pre>
          )}
          {dumpOutput && (
            <pre className="settings-hermes-doctor">{dumpOutput}</pre>
          )}
        </div>
      </section>

      {/* ── Hermes Desktop (this app) ─────────────────────────── */}
      <section className="settings-card">
        <header className="settings-card-head">
          <span className="settings-card-icon">
            <img
              src={hermesIcon}
              width={20}
              height={20}
              className="brand-logo brand-logo--match-theme"
              alt={t("settings.desktopTitle")}
            />
          </span>
          <div className="settings-card-headtext">
            <div className="settings-card-title">
              {t("settings.desktopTitle")}
            </div>
            <div className="settings-card-sub">
              {t("settings.desktopSubtitle")}
            </div>
          </div>
          {desktopUpdateState === "ready" ? (
            <span className="settings-card-badge is-update">
              {t("settings.statusUpdateReady")}
            </span>
          ) : desktopUpdateState === "available" ? (
            <span className="settings-card-badge is-update">
              {t("settings.statusUpdateAvailable")}
            </span>
          ) : desktopUpdateState === "uptodate" ? (
            <span className="settings-card-badge is-ok">
              {t("settings.statusUpToDate")}
            </span>
          ) : null}
        </header>

        <div className="settings-card-body">
          <div className="settings-meta-grid">
            <Meta
              label={t("common.desktop")}
              loading={!appVersion}
              icon={<Monitor size={13} />}
            >
              {t("settings.version", { version: appVersion })}{" "}
              <span
                className="rian-fork-badge"
                title="This build updates from GitHub Releases on riandikast/hermes-one-desktop (custom branch), not the upstream repository."
              >
                Rian Fork
              </span>
            </Meta>
            <Meta
              label={t("settings.updateSource")}
              icon={<RefreshCw size={13} />}
            >
              riandikast/hermes-one-desktop{" "}
              <span className="rian-fork-badge">
                {t("settings.updateSourceCustom")}
              </span>
            </Meta>
          </div>

          <div className="settings-card-actions">
            <DesktopUpdateButton
              state={desktopUpdateState}
              version={desktopUpdateVersion}
              percent={desktopUpdatePercent}
              onCheck={checkDesktopUpdate}
              onAct={handleDesktopUpdate}
            />
            {desktopUpdateState === "uptodate" && (
              <span className="settings-card-actions-note">
                {t("settings.onLatestVersion")}
              </span>
            )}
          </div>

          <UpdateChangelog
            sourceUrl="https://github.com/riandikast/hermes-one-desktop/releases"
            load={() => window.hermesAPI.getDesktopReleaseNotes()}
          />

          <DesktopReleasePicker />

          {desktopUpdateError && (
            <div className="settings-hermes-result error">
              {desktopUpdateError}
            </div>
          )}

          <div className="settings-toggle-row">
            <div className="settings-toggle-text">
              <div className="settings-toggle-title">
                {t("settings.autoUpgradeDesktop")}
                {autoUpgradeSaved && (
                  <span className="settings-saved">{t("settings.saved")}</span>
                )}
              </div>
              <SettingsHint>
                {t("settings.autoUpgradeDesktopHint")}
              </SettingsHint>
            </div>
            <label className="tools-toggle">
              <input
                type="checkbox"
                aria-label={t("settings.autoUpgradeDesktop")}
                checked={autoUpgradeEnabled}
                onChange={(e) => void handleAutoUpgradeChange(e.target.checked)}
              />
              <span className="tools-toggle-track" />
            </label>
          </div>
        </div>
      </section>
    </div>
  );
}

/** A labelled version/metadata cell with a leading icon. */
function Meta({
  label,
  loading,
  icon,
  children,
}: {
  label: string;
  loading?: boolean;
  icon?: React.ReactNode;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="settings-meta">
      <span className="settings-meta-label">
        {icon}
        {label}
      </span>
      {loading ? (
        <span className="skeleton skeleton-sm" />
      ) : (
        <span className="settings-meta-value">{children}</span>
      )}
    </div>
  );
}

/** A brand logo (from assets/logos) tinted to the theme for use as a meta icon. */
function MetaLogo({
  src,
  alt,
}: {
  src: string;
  alt: string;
}): React.JSX.Element {
  return (
    <img
      src={src}
      width={13}
      height={13}
      alt={alt}
      className="brand-logo brand-logo--match-theme"
    />
  );
}

/** The desktop-app update action, driven by the live updater state machine. */
function DesktopUpdateButton({
  state,
  version,
  percent,
  onCheck,
  onAct,
}: {
  state:
    | "available"
    | "downloading"
    | "ready"
    | "error"
    | "checking"
    | "uptodate"
    | null;
  version: string | null;
  percent: number | null;
  onCheck: () => void;
  onAct: () => void;
}): React.JSX.Element {
  const { t } = useI18n();

  if (state === "downloading") {
    return (
      <button className="btn btn-primary" disabled>
        <Loader size={14} className="settings-spin" />
        {t("common.downloading", { percent: percent ?? 0 })}
      </button>
    );
  }
  if (state === "ready") {
    return (
      <button className="btn btn-primary" onClick={onAct}>
        <RotateCw size={14} />
        {t("common.restartToUpdate")}
      </button>
    );
  }
  if (state === "available") {
    return (
      <button className="btn btn-primary" onClick={onAct}>
        <Download size={14} />
        {version
          ? t("common.updateAvailable", { version })
          : t("settings.downloadUpdate")}
      </button>
    );
  }
  if (state === "checking") {
    return (
      <button className="btn btn-secondary" disabled>
        <Loader size={14} className="settings-spin" />
        {t("settings.checkingUpdates")}
      </button>
    );
  }
  // null, "uptodate", or "error" → offer a (re)check.
  return (
    <button className="btn btn-secondary" onClick={onCheck}>
      <RefreshCw size={14} />
      {state === "error" ? t("settings.retry") : t("settings.checkForUpdates")}
    </button>
  );
}
