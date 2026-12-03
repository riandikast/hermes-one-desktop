import { useEffect, useMemo, useState } from "react";
import { Check, Pencil, Plus } from "lucide-react";
import { useTheme } from "../ThemeProvider";
import { useFont, buildFontStack } from "../FontProvider";
import { THEMES, FONT_OPTIONS, SYSTEM_FONT_PREFIX } from "../../constants";
import { useI18n } from "../useI18n";
import {
  isBuiltinTheme,
  listThemes,
  seedCustomFrom,
  themeIdFromName,
} from "../../theme/themeEditor";
import type { GpuPreferenceMode, GpuStatus } from "../../../../shared/gpu";
import ThemeEditor from "./ThemeEditor";
import { useWindowTerminalStyle } from "./windowTerminalStyle";
import { FONT_SIZE_STEPS, useFontSize } from "./fontSize";
import { useToolCallsAnimation } from "./toolCallsAnimation";
import { useInlineVisualizations } from "./inlineVisualizations";
import SettingsHint from "./SettingsHint";
import PetSettings from "./PetSettings";

const GPU_MODES: GpuPreferenceMode[] = ["auto", "on", "off"];

/**
 * Windows shell for the built-in terminal and the Commands page. Some managed
 * machines refuse to run .ps1, so Command Prompt has to be selectable; labels
 * stay literal (not i18n keys) because they are product names.
 */
const TERMINAL_SHELLS: ReadonlyArray<{
  value: "powershell" | "cmd";
  label: string;
}> = [
  { value: "powershell", label: "PowerShell" },
  { value: "cmd", label: "Command Prompt" },
];
// Show two rows of the 4-col grid up front (7 themes + a "more" tile); the
// rest stay one click away so the pane opens tidy.
const THEME_PREVIEW_COUNT = 7;

/** Theme, rounded corners, interface font, and hardware acceleration. */
export default function AppearancePane({ profile }: { profile?: string } = {}): React.JSX.Element {
  const { t } = useI18n();
  const {
    theme,
    setTheme,
    rounded,
    setRounded,
    customThemes,
    saveCustomTheme,
  } = useTheme();
  const { font, setFont } = useFont();
  const [fontSize, setFontSize] = useFontSize();
  const [showAllThemes, setShowAllThemes] = useState(false);
  const [terminalShell, setTerminalShell] = useState<
    "powershell" | "cmd" | null
  >(null);
  const [terminalSaveError, setTerminalSaveError] = useState(false);
  const [windowTerminalStyle, setWindowTerminalStyle] =
    useWindowTerminalStyle();
  const [windowTerminalStyleSaveError, setWindowTerminalStyleSaveError] =
    useState(false);
  useEffect(() => {
    window.hermesAPI
      .getTerminalPreference?.()
      .then(setTerminalShell)
      .catch(() => {});
  }, []);
  // Theme editor: id of the theme being edited (null = closed).
  const [editingThemeId, setEditingThemeId] = useState<string | null>(null);
  // Hardware acceleration is fixed pre-ready, so a changed preference only
  // applies after a relaunch; `savedPref` tracks what's on disk, `bootPref`
  // what this process actually launched with (to decide the restart prompt).
  const [gpuStatus, setGpuStatus] = useState<GpuStatus | null>(null);
  const [savedPref, setSavedPref] = useState<GpuPreferenceMode | null>(null);
  const [gpuSaveError, setGpuSaveError] = useState(false);
  const [autoExpandReasoning, setAutoExpandReasoning] = useState(() => {
    try {
      return localStorage.getItem("hermes.autoExpandReasoning") === "true";
    } catch {
      return false;
    }
  });
  const [autoExpandToolCalls, setAutoExpandToolCalls] = useState(() => {
    try {
      return localStorage.getItem("hermes.autoExpandToolCalls") === "true";
    } catch {
      return false;
    }
  });
  const [toolCallsAnimation, setToolCallsAnimation] = useToolCallsAnimation();
  const [toolCallsAnimationSaveError, setToolCallsAnimationSaveError] =
    useState(false);
  const [inlineVisualizations, setInlineVisualizations] =
    useInlineVisualizations();
  const [inlineVisualizationsSaveError, setInlineVisualizationsSaveError] =
    useState(false);
  // Installed font families, listed from the main process (the renderer cannot
  // enumerate system fonts). Empty until loaded; also empty on a platform we
  // could not enumerate, in which case only the built-in presets render.
  const [systemFonts, setSystemFonts] = useState<string[]>([]);
  const [fontQuery, setFontQuery] = useState("");

  useEffect(() => {
    let cancelled = false;
    window.hermesAPI
      ?.listSystemFonts?.()
      .then((fonts) => {
        if (!cancelled && Array.isArray(fonts)) setSystemFonts(fonts);
      })
      .catch(() => {
        // Older main process without the handler: presets only.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const filteredSystemFonts = useMemo(() => {
    const q = fontQuery.trim().toLowerCase();
    if (!q) return systemFonts;
    return systemFonts.filter((f) => f.toLowerCase().includes(q));
  }, [fontQuery, systemFonts]);

  useEffect(() => {
    window.hermesAPI
      .getGpuStatus()
      .then((status) => {
        setGpuStatus(status);
        setSavedPref(status.preference);
      })
      .catch(() => {
        // Older main processes without the handler: hide the field.
      });
  }, []);

  const selectGpuMode = (mode: GpuPreferenceMode): void => {
    setGpuSaveError(false);
    setSavedPref(mode);
    window.hermesAPI
      .setGpuPreference(mode)
      .then((ok) => {
        if (!ok) setGpuSaveError(true);
      })
      .catch(() => setGpuSaveError(true));
  };

  const gpuEnvForced = gpuStatus?.reason === "env";
  const gpuRestartNeeded =
    gpuStatus !== null &&
    savedPref !== null &&
    savedPref !== gpuStatus.bootPreference;

  const hiddenThemeCount = THEMES.length - THEME_PREVIEW_COUNT;
  const visibleThemes = showAllThemes
    ? THEMES
    : THEMES.slice(0, THEME_PREVIEW_COUNT);

  // All selectable themes, built-ins plus user-created ones from the editor.
  const allThemes = useMemo(() => listThemes(customThemes), [customThemes]);
  const customOnly = allThemes.filter((th) => !th.builtin);

  return (
    <div className="settings-modal-pane">
      <div className="settings-field">
        <label className="settings-field-label">
          {t("settings.theme.label")}
        </label>
        <div className="settings-theme-grid">
          {visibleThemes.map((th) => {
            const active = theme === th.id;
            return (
              <button
                key={th.id}
                type="button"
                className={`settings-theme-card ${active ? "active" : ""}`}
                onClick={() => setTheme(th.id)}
              >
                <div className="settings-theme-preview" data-theme={th.id}>
                  <div className="settings-theme-preview-sidebar" />
                  <div className="settings-theme-preview-main">
                    <div className="settings-theme-preview-bar accent" />
                    <div className="settings-theme-preview-bar text" />
                    <div className="settings-theme-preview-bar" />
                  </div>
                </div>
                <div className="settings-theme-card-row">
                  <span className="settings-theme-card-name">{th.name}</span>
                  <span className="settings-theme-card-actions">
                    {active && (
                      <span className="settings-theme-card-check">
                        <Check size={14} />
                      </span>
                    )}
                    <span
                      role="button"
                      tabIndex={0}
                      className="settings-theme-edit-btn"
                      title="Edit theme variables"
                      aria-label={`Edit theme ${th.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setEditingThemeId(th.id);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          e.stopPropagation();
                          setEditingThemeId(th.id);
                        }
                      }}
                    >
                      <Pencil size={12} />
                    </span>
                  </span>
                </div>
              </button>
            );
          })}
          {/* User-created themes */}
          {customOnly.map((th) => {
            const active = theme === th.id;
            return (
              <button
                key={th.id}
                type="button"
                className={`settings-theme-card ${active ? "active" : ""}`}
                onClick={() => setTheme(th.id)}
              >
                <div className="settings-theme-preview" data-theme={th.id}>
                  <div className="settings-theme-preview-sidebar" />
                  <div className="settings-theme-preview-main">
                    <div className="settings-theme-preview-bar accent" />
                    <div className="settings-theme-preview-bar text" />
                    <div className="settings-theme-preview-bar" />
                  </div>
                </div>
                <div className="settings-theme-card-row">
                  <span className="settings-theme-card-name">{th.name}</span>
                  <span className="settings-theme-card-actions">
                    {active && (
                      <span className="settings-theme-card-check">
                        <Check size={14} />
                      </span>
                    )}
                    <span
                      role="button"
                      tabIndex={0}
                      className="settings-theme-edit-btn"
                      title="Edit theme variables"
                      aria-label={`Edit theme ${th.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setEditingThemeId(th.id);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          e.stopPropagation();
                          setEditingThemeId(th.id);
                        }
                      }}
                    >
                      <Pencil size={12} />
                    </span>
                  </span>
                </div>
              </button>
            );
          })}
          {!showAllThemes && hiddenThemeCount > 0 && (
            <button
              type="button"
              className="settings-theme-card settings-theme-more"
              onClick={() => setShowAllThemes(true)}
            >
              {t("settings.theme.more", { count: hiddenThemeCount })}
            </button>
          )}
          {/* Create a new theme seeded from the current palette */}
          <button
            type="button"
            className="settings-theme-card settings-theme-more settings-theme-new"
            title="Create a new theme from the current palette"
            onClick={() => {
              const activeId = theme === "system" ? "dark" : theme;
              const sourceName = listThemes(customThemes).find(
                (th) => th.id === activeId,
              )?.name;
              const name = `${sourceName ?? "Theme"} Copy`;
              let id = themeIdFromName(name);
              let n = 2;
              while (id in customThemes || isBuiltinTheme(id)) {
                id = themeIdFromName(`${name} ${n++}`);
              }
              saveCustomTheme(
                id,
                seedCustomFrom(activeId, id, name, customThemes),
              );
              setTheme(id);
              setEditingThemeId(id);
            }}
          >
            <Plus size={16} />
            <span>New theme</span>
          </button>
        </div>
      </div>

      {editingThemeId && (
        <ThemeEditor
          editingId={editingThemeId}
          onEdit={setEditingThemeId}
          onClose={() => setEditingThemeId(null)}
        />
      )}

      {/* Grouped preferences — one card, row dividers, control on the right. */}
      <div className="settings-group">
        {terminalShell !== null && (
          <div className="settings-row">
            <div className="settings-row-text">
              <div className="settings-row-label">
                {t("settings.terminalShell.label")}
              </div>
              {terminalSaveError ? (
                <div className="settings-row-hint">{t("settings.terminalShell.error")}</div>
              ) : (
                <SettingsHint>{t("settings.terminalShell.hint")}</SettingsHint>
              )}
            </div>
            <div className="settings-seg">
              {TERMINAL_SHELLS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={`settings-seg-btn ${terminalShell === opt.value ? "active" : ""}`}
                  aria-pressed={terminalShell === opt.value}
                  onClick={async () => {
                    if (terminalShell === opt.value) return;
                    setTerminalSaveError(false);
                    try {
                      if (
                        await window.hermesAPI.setTerminalPreference(opt.value)
                      ) {
                        setTerminalShell(opt.value);
                      } else {
                        setTerminalSaveError(true);
                      }
                    } catch {
                      setTerminalSaveError(true);
                    }
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="settings-row">
          <div className="settings-row-text">
            <div className="settings-row-label">
              {t("settings.terminalStyle.label")}
            </div>
            {windowTerminalStyleSaveError ? (
              <div className="settings-row-hint">{t("settings.terminalStyle.error")}</div>
            ) : (
              <SettingsHint>{t("settings.terminalStyle.hint")}</SettingsHint>
            )}
          </div>
          <div className="settings-seg">
            {(["dialog", "sidebar"] as const).map((style) => (
              <button
                key={style}
                type="button"
                className={`settings-seg-btn ${windowTerminalStyle === style ? "active" : ""}`}
                aria-pressed={windowTerminalStyle === style}
                onClick={() => {
                  if (windowTerminalStyle === style) return;
                  setWindowTerminalStyleSaveError(
                    !setWindowTerminalStyle(style),
                  );
                }}
              >
                {t(`settings.terminalStyle.${style}`)}
              </button>
            ))}
          </div>
        </div>

        <div className="settings-row">
          <div className="settings-row-text">
            <div className="settings-row-label">
              {t("settings.roundedCorners.label")}
            </div>
            <SettingsHint>
              {t("settings.roundedCorners.hint")}
            </SettingsHint>
          </div>
          <label className="tools-toggle" onClick={(e) => e.stopPropagation()}>
            <input
              type="checkbox"
              checked={rounded}
              onChange={() => setRounded(!rounded)}
            />
            <span className="tools-toggle-track" />
          </label>
        </div>

        <div className="settings-row">
          <div className="settings-row-text">
            <div className="settings-row-label">Auto-expand reasoning</div>
            <SettingsHint>
              Show thinking blocks expanded and type out live reasoning during
              response
            </SettingsHint>
          </div>
          <label className="tools-toggle" onClick={(e) => e.stopPropagation()}>
            <input
              type="checkbox"
              checked={autoExpandReasoning}
              onChange={(e) => {
                const next = e.target.checked;
                setAutoExpandReasoning(next);
                try {
                  localStorage.setItem(
                    "hermes.autoExpandReasoning",
                    String(next),
                  );
                } catch {
                  /* ignore */
                }
                // Broadcast so already-mounted ReasoningRows re-read the setting.
                window.dispatchEvent(
                  new Event("hermes-auto-expand-reasoning-changed"),
                );
              }}
            />
            <span className="tools-toggle-track" />
          </label>
        </div>

        <div className="settings-row">
          <div className="settings-row-text">
            <div className="settings-row-label">Auto-expand tool calls</div>
            <SettingsHint>
              Show tool call blocks expanded, revealing their arguments and
              results without clicking
            </SettingsHint>
          </div>
          <label className="tools-toggle" onClick={(e) => e.stopPropagation()}>
            <input
              type="checkbox"
              checked={autoExpandToolCalls}
              onChange={(e) => {
                const next = e.target.checked;
                setAutoExpandToolCalls(next);
                try {
                  localStorage.setItem(
                    "hermes.autoExpandToolCalls",
                    String(next),
                  );
                } catch {
                  /* ignore */
                }
                // Broadcast so already-mounted ToolActivityItems re-read it.
                window.dispatchEvent(
                  new Event("hermes-auto-expand-tool-calls-changed"),
                );
              }}
            />
            <span className="tools-toggle-track" />
          </label>
        </div>

        <div className="settings-row">
          <div className="settings-row-text">
            <div className="settings-row-label">Tool calls animation</div>
            {toolCallsAnimationSaveError ? (
              <div className="settings-row-hint">Could not save tool calls animation preference.</div>
            ) : (
              <SettingsHint>Show a read-only animated file tool preview during generation</SettingsHint>
            )}
          </div>
          <label className="tools-toggle" onClick={(e) => e.stopPropagation()}>
            <input
              type="checkbox"
              aria-label="Tool calls animation"
              checked={toolCallsAnimation}
              onChange={(e) => {
                setToolCallsAnimationSaveError(
                  !setToolCallsAnimation(e.target.checked),
                );
              }}
            />
            <span className="tools-toggle-track" />
          </label>
        </div>

        <div className="settings-row">
          <div className="settings-row-text">
            <div className="settings-row-label">Inline visualizations</div>
            {inlineVisualizationsSaveError ? (
              <div className="settings-row-hint">Could not save inline visualization preference.</div>
            ) : (
              <SettingsHint>Preview an HTML visualization the assistant emits in a sandboxed right-side panel</SettingsHint>
            )}
          </div>
          <label className="tools-toggle" onClick={(e) => e.stopPropagation()}>
            <input
              type="checkbox"
              aria-label="Inline visualizations"
              checked={inlineVisualizations}
              onChange={(e) => {
                setInlineVisualizationsSaveError(
                  !setInlineVisualizations(e.target.checked),
                );
              }}
            />
            <span className="tools-toggle-track" />
          </label>
        </div>

        <div className="settings-row">
          <div className="settings-row-text">
            <div className="settings-row-label">
              {t("settings.fontSize.label")}
            </div>
            <SettingsHint>
              {t("settings.fontSize.hint")}
            </SettingsHint>
          </div>
          <div className="settings-seg">
            {FONT_SIZE_STEPS.map((option) => (
              <button
                key={option.value}
                type="button"
                className={`settings-seg-btn ${fontSize === option.value ? "active" : ""}`}
                aria-pressed={fontSize === option.value}
                onClick={() => setFontSize(option.value)}
              >
                {t(`settings.fontSize.${option.value}`)}
              </button>
            ))}
          </div>
        </div>

        <div className="settings-row">
          <div className="settings-row-text">
            <div className="settings-row-label">{t("settings.font.label")}</div>
            <SettingsHint>{t("settings.font.hint")}</SettingsHint>
          </div>
          <div className="settings-seg">
            {FONT_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                className={`settings-seg-btn ${font === opt.value ? "active" : ""}`}
                style={{ fontFamily: opt.stack }}
                onClick={() => setFont(opt.value)}
              >
                {t(opt.label)}
              </button>
            ))}
          </div>
        </div>

        {systemFonts.length > 0 && (
          <div className="settings-row settings-row--stacked">
            <div className="settings-row-text">
              <div className="settings-row-label">
                {t("settings.font.systemLabel")}
              </div>
              <SettingsHint>
                {t("settings.font.systemHint")}
              </SettingsHint>
            </div>
            <div className="settings-font-picker">
              <input
                className="settings-font-search"
                type="search"
                value={fontQuery}
                placeholder={t("settings.font.searchPlaceholder")}
                aria-label={t("settings.font.systemLabel")}
                onChange={(event) => setFontQuery(event.target.value)}
              />
              <div className="settings-font-list" role="listbox">
                {filteredSystemFonts.length === 0 ? (
                  <div className="settings-font-empty">
                    {t("settings.font.noMatches")}
                  </div>
                ) : (
                  filteredSystemFonts.map((family) => {
                    const value = SYSTEM_FONT_PREFIX + family;
                    const active = font === value;
                    return (
                      <button
                        key={family}
                        type="button"
                        role="option"
                        aria-selected={active}
                        className={`settings-font-item ${active ? "active" : ""}`}
                        onClick={() => setFont(value)}
                      >
                        <span
                          className="settings-font-preview"
                          style={{ fontFamily: buildFontStack(family) }}
                        >
                          {family}
                        </span>
                        {active && <Check size={14} />}
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        )}

        {gpuStatus !== null && savedPref !== null && (
          <div className="settings-row">
            <div className="settings-row-text">
              <div className="settings-row-label">
                {t("settings.hardwareAcceleration.label")}
              </div>
              {gpuEnvForced ? (
                <div className="settings-row-hint">{t("settings.hardwareAcceleration.envOverride")}</div>
              ) : (
                <SettingsHint>{t("settings.hardwareAcceleration.hint")}</SettingsHint>
              )}
            </div>
            <div className="settings-seg">
              {GPU_MODES.map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className={`settings-seg-btn ${savedPref === mode ? "active" : ""}`}
                  onClick={() => selectGpuMode(mode)}
                >
                  {t(`settings.hardwareAcceleration.${mode}`)}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      <PetSettings profile={profile} />

      {gpuSaveError && (
        <div className="settings-field-hint" style={{ color: "#ef4444" }}>
          {t("settings.hardwareAcceleration.saveFailed")}
        </div>
      )}
      {gpuRestartNeeded && !gpuSaveError && (
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span className="settings-field-hint" style={{ margin: 0 }}>
            {t("settings.hardwareAcceleration.restartToApply")}
          </span>
          <button
            type="button"
            className="settings-seg-btn"
            onClick={() => void window.hermesAPI.relaunchApp()}
          >
            {t("settings.hardwareAcceleration.restartNow")}
          </button>
        </div>
      )}
    </div>
  );
}
