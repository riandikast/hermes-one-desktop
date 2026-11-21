import { useCallback, useEffect, useMemo, useState } from "react";
import { Refresh, Search } from "../../assets/icons";
import { Star } from "lucide-react";
import type {
  DashboardPlugin,
  PluginCatalogEntry,
  PluginCatalogList,
} from "../../../../shared/plugins";

/**
 * Catalog browser for Capabilities → Plugins — the official desktop's
 * Capabilities → Plugins card catalog, on the fork's own design tokens: the
 * curated feed (`plugins.json`), tier/category filter chips, search, sorting,
 * a detail dialog, and install through the backend's `plugins.manage install
 * {catalog_name}` (the same RPC the official install dialog posts).
 */

const TIER_ORDER = ["official", "verified", "community"] as const;
const TIER_LABEL: Record<string, string> = {
  official: "Official",
  verified: "Verified",
  community: "Community",
};
type SortKey = "featured" | "updated" | "stars" | "name";

function formatStars(value: number | null): string {
  if (value == null) return "";
  return value >= 1000 ? `${(value / 1000).toFixed(value >= 10000 ? 0 : 1)}k` : String(value);
}

function formatUpdated(value: string): string {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return "";
  const days = Math.floor((Date.now() - time) / 86_400_000);
  if (days <= 0) return "updated today";
  if (days === 1) return "updated yesterday";
  if (days < 30) return `updated ${days}d ago`;
  if (days < 365) return `updated ${Math.floor(days / 30)}mo ago`;
  return `updated ${Math.floor(days / 365)}y ago`;
}

interface PluginCatalogProps {
  profile?: string;
  installed: DashboardPlugin[];
  busy: string | null;
  onInstall: (
    entry: PluginCatalogEntry,
    options: { enable: boolean; force: boolean },
  ) => Promise<void>;
}

export function PluginCatalog({
  profile,
  installed,
  busy,
  onInstall,
}: PluginCatalogProps): React.JSX.Element {
  const [list, setList] = useState<PluginCatalogList | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [tiers, setTiers] = useState<string[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [installedOnly, setInstalledOnly] = useState(false);
  const [updatesOnly, setUpdatesOnly] = useState(false);
  const [sort, setSort] = useState<SortKey>("featured");
  const [detail, setDetail] = useState<PluginCatalogEntry | null>(null);

  const load = useCallback(
    async (force = false): Promise<void> => {
      setLoading(true);
      setError("");
      try {
        setList(await window.hermesAPI.getPluginCatalog(profile, force));
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [profile],
  );

  useEffect(() => {
    if (!list && !loading && !error) void load();
  }, [list, loading, error, load]);

  const installedByName = useMemo(() => {
    const map = new Map<string, DashboardPlugin>();
    for (const plugin of installed) {
      map.set(plugin.name.toLowerCase(), plugin);
      if (plugin.catalogName) map.set(plugin.catalogName.toLowerCase(), plugin);
    }
    return map;
  }, [installed]);

  const entries = list?.entries ?? [];
  const categoryFacets = useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of entries) {
      if (!entry.category) continue;
      counts.set(entry.category, (counts.get(entry.category) ?? 0) + 1);
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([name, count]) => ({ name, count }));
  }, [entries]); // eslint-disable-line react-hooks/exhaustive-deps

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const rows = entries.filter((entry) => {
      if (tiers.length > 0 && !tiers.includes(entry.tier)) return false;
      if (categories.length > 0 && !categories.includes(entry.category)) return false;
      if (installedOnly && !installedByName.has(entry.name.toLowerCase())) return false;
      if (updatesOnly) {
        const match = installedByName.get(entry.name.toLowerCase());
        if (!match?.updateAvailable) return false;
      }
      if (!q) return true;
      return (
        entry.name.toLowerCase().includes(q) ||
        entry.description.toLowerCase().includes(q) ||
        entry.maintainer.toLowerCase().includes(q) ||
        entry.category.toLowerCase().includes(q)
      );
    });
    const sorted = [...rows];
    if (sort === "name") sorted.sort((a, b) => a.name.localeCompare(b.name));
    else if (sort === "stars")
      sorted.sort((a, b) => (b.stars ?? -1) - (a.stars ?? -1));
    else if (sort === "updated")
      sorted.sort(
        (a, b) => Date.parse(b.updatedAt || "") - Date.parse(a.updatedAt || ""),
      );
    return sorted;
  }, [entries, search, tiers, categories, installedOnly, updatesOnly, installedByName, sort]);

  const toggle = (list: string[], value: string, set: (next: string[]) => void): void => {
    set(list.includes(value) ? list.filter((v) => v !== value) : [...list, value]);
  };

  return (
    <div className="cap-catalog">
      <div className="cap-catalog-bar">
        <div className="cap-catalog-search">
          <Search size={14} />
          <input
            type="text"
            value={search}
            placeholder="Search the plugin catalog"
            aria-label="Search the plugin catalog"
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="cap-catalog-chips" role="group" aria-label="Trust tier">
          {TIER_ORDER.map((tier) => (
            <button
              key={tier}
              type="button"
              aria-pressed={tiers.includes(tier)}
              className={`cap-chip ${tiers.includes(tier) ? "cap-chip--on" : ""}`}
              onClick={() => toggle(tiers, tier, setTiers)}
            >
              {TIER_LABEL[tier]}
            </button>
          ))}
          <span className="cap-chip-sep" aria-hidden="true">
            /
          </span>
          {categoryFacets.slice(0, 4).map(({ name, count }) => (
            <button
              key={name}
              type="button"
              aria-pressed={categories.includes(name)}
              className={`cap-chip ${categories.includes(name) ? "cap-chip--on" : ""}`}
              onClick={() => toggle(categories, name, setCategories)}
            >
              {name} ({count})
            </button>
          ))}
          {categoryFacets.length > 4 && (
            <select
              className="cap-chip cap-chip--select"
              aria-label="More categories"
              value=""
              onChange={(e) => {
                if (e.target.value) toggle(categories, e.target.value, setCategories);
                e.currentTarget.selectedIndex = 0;
              }}
            >
              <option value="">+{categoryFacets.length - 4}</option>
              {categoryFacets.slice(4).map(({ name, count }) => (
                <option key={name} value={name}>
                  {name} ({count})
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="cap-catalog-bar-right">
          <button
            type="button"
            aria-pressed={installedOnly}
            className={`cap-chip ${installedOnly ? "cap-chip--on" : ""}`}
            onClick={() => setInstalledOnly((v) => !v)}
          >
            Installed
          </button>
          {updatesOnly || installed.some((p) => p.updateAvailable) ? (
            <button
              type="button"
              aria-pressed={updatesOnly}
              className={`cap-chip ${updatesOnly ? "cap-chip--on" : ""}`}
              onClick={() => setUpdatesOnly((v) => !v)}
            >
              Updates (
              {installed.filter((p) => p.updateAvailable).length})
            </button>
          ) : null}
          <select
            className="cap-chip cap-chip--select"
            aria-label="Sort"
            value={sort}
            onChange={(e) => setSort(e.target.value as SortKey)}
          >
            <option value="featured">Featured</option>
            <option value="updated">Recently updated</option>
            <option value="stars">Stars</option>
            <option value="name">Name</option>
          </select>
          <button
            type="button"
            className="cap-chip"
            disabled={loading}
            onClick={() => void load(true)}
            aria-label="Refresh catalog"
          >
            <Refresh size={13} />
          </button>
        </div>
      </div>

      <div className="cap-catalog-meta">
        <span>
          {list?.stale
            ? "Showing a cached catalog (the live feed is unreachable)."
            : ""}
        </span>
        <span>{loading ? "Loading…" : `${filtered.length} of ${entries.length} plugins`}</span>
      </div>

      {error && <div className="cap-error">{error}</div>}

      {loading && entries.length === 0 ? (
        <div className="cap-state">Loading the plugin catalog…</div>
      ) : filtered.length === 0 ? (
        <div className="cap-empty">No plugins match these filters.</div>
      ) : (
        <div className="cap-catalog-grid">
          {filtered.slice(0, 240).map((entry, index) => (
            <CatalogCardView
              key={entry.name}
              entry={entry}
              accentIndex={index}
              installed={installedByName.get(entry.name.toLowerCase())}
              busy={busy === entry.name}
              onOpen={() => setDetail(entry)}
              onInstall={onInstall}
            />
          ))}
        </div>
      )}
      {filtered.length > 240 && (
        <div className="cap-catalog-meta">
          <span>Showing the first 240 results — narrow the search to see more.</span>
        </div>
      )}

      {detail && (
        <CatalogDetail
          entry={detail}
          installed={installedByName.get(detail.name.toLowerCase())}
          busy={busy === detail.name}
          onClose={() => setDetail(null)}
          onInstall={onInstall}
        />
      )}
    </div>
  );
}

function tierBadgeClass(tier: string): string {
  if (tier === "official") return "cap-tier cap-tier--official";
  if (tier === "verified") return "cap-tier cap-tier--verified";
  return "cap-tier";
}

function CatalogCardView({
  entry,
  accentIndex,
  installed,
  busy,
  onOpen,
  onInstall,
}: {
  entry: PluginCatalogEntry;
  accentIndex: number;
  installed: DashboardPlugin | undefined;
  busy: boolean;
  onOpen: () => void;
  onInstall: PluginCatalogProps["onInstall"];
}): React.JSX.Element {
  const [imageFailed, setImageFailed] = useState(false);
  return (
    <article className={`cap-card cap-card--a${accentIndex % 5}`}>
      {entry.image && !imageFailed && (
        <img
          alt=""
          className="cap-card-image"
          decoding="async"
          loading="lazy"
          referrerPolicy="no-referrer"
          src={entry.image}
          onError={() => setImageFailed(true)}
        />
      )}
      <div className="cap-card-body">
        <div className="cap-card-titleline">
          <button
            type="button"
            className="cap-card-title"
            onClick={onOpen}
            aria-haspopup="dialog"
          >
            {entry.name}
          </button>
          <span className={tierBadgeClass(entry.tier)}>
            {TIER_LABEL[entry.tier] ?? entry.tier}
          </span>
        </div>
        <div className="cap-card-byline">
          <span className="cap-card-author">{entry.maintainer}</span>
          {entry.stars != null && (
            <span className="cap-card-stars">
              <Star size={11} /> {formatStars(entry.stars)}
            </span>
          )}
          {entry.version && <span className="cap-card-version">v{entry.version}</span>}
        </div>
        <p className="cap-card-desc">{entry.summary || entry.description}</p>
      </div>
      <div className="cap-card-foot">
        <span className="cap-card-updated">{formatUpdated(entry.updatedAt)}</span>
        {installed ? (
          <span className={installed.updateAvailable ? "cap-pill cap-pill--warn" : "cap-pill cap-pill--ok"}>
            {installed.updateAvailable ? "Update available" : "Installed"}
          </span>
        ) : (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={busy}
            onClick={() => void onInstall(entry, { enable: true, force: false })}
          >
            {busy ? "Installing…" : "Install"}
          </button>
        )}
      </div>
    </article>
  );
}

function CatalogDetail({
  entry,
  installed,
  busy,
  onClose,
  onInstall,
}: {
  entry: PluginCatalogEntry;
  installed: DashboardPlugin | undefined;
  busy: boolean;
  onClose: () => void;
  onInstall: PluginCatalogProps["onInstall"];
}): React.JSX.Element {
  const [enable, setEnable] = useState(true);
  const [force, setForce] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="cap-detail"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="cap-detail-inner" role="dialog" aria-modal="true" aria-label={entry.name}>
        <div className="cap-detail-title">
          {entry.name}
          <span className={tierBadgeClass(entry.tier)}>
            {TIER_LABEL[entry.tier] ?? entry.tier}
          </span>
        </div>
        <div className="cap-detail-meta">
          {entry.maintainer && <span>{entry.maintainer}</span>}
          {entry.version && <span>v{entry.version}</span>}
          {entry.category && <span>{entry.category}</span>}
          {entry.stars != null && (
            <span>
              <Star size={11} /> {entry.stars.toLocaleString()}
            </span>
          )}
          {entry.updatedAt && <span>{formatUpdated(entry.updatedAt)}</span>}
        </div>
        <p className="cap-detail-desc">{entry.description || entry.summary}</p>
        <div className="cap-detail-actions">
          {installed ? (
            <>
              <span className="cap-pill cap-pill--ok">Installed</span>
              <label className="cap-catalog-check">
                <input
                  type="checkbox"
                  checked={force}
                  onChange={(e) => setForce(e.target.checked)}
                />
                Force reinstall
              </label>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={busy}
                onClick={() => void onInstall(entry, { enable, force })}
              >
                {busy ? "Reinstalling…" : "Reinstall"}
              </button>
            </>
          ) : (
            <>
              <label className="cap-catalog-check">
                <input
                  type="checkbox"
                  checked={enable}
                  onChange={(e) => setEnable(e.target.checked)}
                />
                Enable after install
              </label>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={busy}
                onClick={() => void onInstall(entry, { enable, force: false })}
              >
                {busy ? "Installing…" : "Install"}
              </button>
            </>
          )}
          {entry.docsUrl && (
            <a
              className="cap-catalog-link"
              href={entry.docsUrl}
              target="_blank"
              rel="noreferrer"
            >
              Documentation
            </a>
          )}
        </div>
        <button type="button" className="btn-ghost btn-sm cap-detail-close" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  );
}
