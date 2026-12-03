import { useEffect, useMemo, useState } from "react";
import { Check, Loader2 } from "lucide-react";
import SettingsHint from "./SettingsHint";
import { notifyPetChanged } from "../../screens/Chat/ToolMascot";

type Gallery = Awaited<ReturnType<typeof window.hermesAPI.getPetGallery>>;
type Pet = Gallery["pets"][number];

/** The petdex catalog runs to thousands; rank and cap what renders. */
const RENDER_CAP = 60;
const thumbs = new Map<string, Promise<string | null>>();

function rankPets(pets: readonly Pet[], active: string, query: string): Pet[] {
  const q = query.trim().toLowerCase();
  const rank = (pet: Pet): number => (pet.slug === active ? 0 : pet.installed ? 1 : pet.curated ? 2 : 3);
  return pets
    .filter((pet) => !q || pet.slug.toLowerCase().includes(q) || pet.displayName.toLowerCase().includes(q))
    .sort((a, b) => rank(a) - rank(b) || a.displayName.localeCompare(b.displayName));
}

function PetThumb({ pet, profile }: { pet: Pet; profile?: string }): React.JSX.Element {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    const key = `${profile ?? ""}\u0000${pet.slug}`;
    let pending = thumbs.get(key);
    if (!pending) {
      pending = window.hermesAPI.getPetThumb(pet.slug, pet.spritesheetUrl, profile).catch(() => null);
      thumbs.set(key, pending);
    }
    let cancelled = false;
    void pending.then((value) => { if (!cancelled) setSrc(value); });
    return () => { cancelled = true; };
  }, [pet.slug, pet.spritesheetUrl, profile]);
  return src ? <img className="pet-card-thumb" src={src} alt="" /> : <span className="pet-card-thumb pet-card-thumb-empty" />;
}

/**
 * Appearance → Pet, mirroring the official desktop: turn the petdex mascot on
 * or off and adopt one from the gallery. Everything goes through the agent's
 * `pet.*` RPCs, which write `display.pet.*` in config.yaml; the tool-call
 * animation mascot follows the selection live.
 */
export default function PetSettings({ profile }: { profile?: string }): React.JSX.Element {
  const [gallery, setGallery] = useState<Gallery | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  const bridgeReady = typeof window.hermesAPI.getPetGallery === "function";
  useEffect(() => {
    let cancelled = false;
    setLoadError(false);
    if (!bridgeReady) return; // Older preload: say "rebuild" instead of blaming Hermes.
    window.hermesAPI
      .getPetGallery(profile)
      .then((next) => { if (!cancelled) setGallery(next); })
      .catch(() => { if (!cancelled) setLoadError(true); });
    return () => { cancelled = true; };
  }, [profile, bridgeReady]);

  const shown = useMemo(
    () => (gallery ? rankPets(gallery.pets, gallery.active, query).slice(0, RENDER_CAP) : []),
    [gallery, query],
  );

  const adopt = async (slug: string): Promise<void> => {
    setBusy(slug);
    setError("");
    try {
      await window.hermesAPI.selectPet(slug, profile);
      setGallery((prev) => prev && {
        ...prev,
        enabled: true,
        active: slug,
        pets: prev.pets.map((pet) => (pet.slug === slug ? { ...pet, installed: true } : pet)),
      });
      notifyPetChanged();
    } catch (error) {
      setError(error instanceof Error && error.message ? error.message : `Could not adopt ${slug}.`);
    } finally {
      setBusy(null);
    }
  };

  const toggle = async (on: boolean): Promise<void> => {
    if (!gallery) return;
    if (on) {
      const slug = gallery.pets.find((pet) => pet.slug === gallery.active && pet.installed)?.slug
        ?? gallery.pets.find((pet) => pet.installed)?.slug;
      if (!slug) {
        setError("Pick a pet below to turn it on.");
        return;
      }
      await adopt(slug);
      return;
    }
    setBusy("");
    setError("");
    try {
      await window.hermesAPI.disablePet(profile);
      setGallery((prev) => prev && { ...prev, enabled: false });
      notifyPetChanged();
    } catch (error) {
      setError(error instanceof Error && error.message ? error.message : "Could not turn the pet off.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="settings-group">
      <div className="settings-row">
        <div className="settings-row-text">
          <div className="settings-row-label">Pet</div>
          <SettingsHint>Plays your Hermes pet in the tool calls animation</SettingsHint>
        </div>
        <label className="tools-toggle" onClick={(e) => e.stopPropagation()}>
          <input
            type="checkbox"
            aria-label="Pet"
            checked={gallery?.enabled ?? false}
            disabled={!gallery || busy !== null}
            onChange={(e) => void toggle(e.target.checked)}
          />
          <span className="tools-toggle-track" />
        </label>
      </div>
      <div className="settings-row settings-row--stacked">
        <input
          className="input pet-search"
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search pets"
          aria-label="Search pets"
          spellCheck={false}
        />
        <div className="pet-gallery" role="list" aria-busy={!gallery && !loadError}>
          {(loadError || !bridgeReady) ? (
            <p className="pet-gallery-note">
              {bridgeReady
                ? "Pets are unavailable until Hermes is running."
                : "Pets need a Hermes rebuild and restart to appear here."}
            </p>
          ) : !gallery ? (
            <p className="pet-gallery-note"><Loader2 size={14} className="animate-spin" aria-hidden /> Loading pets…</p>
          ) : shown.length === 0 ? (
            <p className="pet-gallery-note">No pets match.</p>
          ) : (
            shown.map((pet) => {
              const active = gallery.enabled && pet.slug === gallery.active;
              return (
                <button
                  key={pet.slug}
                  type="button"
                  role="listitem"
                  className={`pet-card${active ? " active" : ""}`}
                  aria-pressed={active}
                  disabled={busy !== null}
                  title={pet.installed ? pet.displayName : `Install and adopt ${pet.displayName}`}
                  onClick={() => void adopt(pet.slug)}
                >
                  <PetThumb pet={pet} profile={profile} />
                  <span className="pet-card-name">{pet.displayName}</span>
                  {busy === pet.slug ? (
                    <Loader2 size={14} className="animate-spin" aria-label="Adopting" />
                  ) : active ? (
                    <Check size={14} aria-label="Active" />
                  ) : pet.installed ? (
                    <span className="pet-card-badge">Installed</span>
                  ) : null}
                </button>
              );
            })
          )}
        </div>
        {gallery?.degraded && (
          <p className="pet-gallery-note">
            Showing installed pets — the pet gallery is unreachable ({gallery.degraded}).
          </p>
        )}
        {error && <p className="pet-gallery-error" role="alert">{error}</p>}
      </div>
    </div>
  );
}
