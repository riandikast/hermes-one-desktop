import { memo, useEffect, useState } from "react";

export type MascotMood = "read" | "write" | "done" | "failed";
type ActivePet = { slug: string; name: string; spritesheet: string };
/** A selected pet with its spritesheet grid and drawn frames per row. */
export type PetSheet = ActivePet & { cols: number; rows: number; frames: number[] };

/** Petdex geometry, matching agent/pet/constants.py. */
const FRAME_W = 192;
const FRAME_H = 208;
const CODEX_ROWS = ["idle", "running-right", "running-left", "waving", "jumping", "failed", "waiting", "running", "review"];
const LEGACY_ROWS = ["idle", "wave", "run", "failed", "review", "jump", "extra1", "extra2"];
/** Tool moods borrow the official pet states (review = thinking/reading). */
const MOOD_STATES: Record<MascotMood, string[]> = {
  read: ["review"],
  write: ["running", "run"],
  done: ["waving", "wave"],
  failed: ["failed"],
};
const PET_HEIGHT = 56;
/** Frames stepped per state; petdex rows are left-packed, so a row ends at its first blank cell. */
const FRAMES_PER_STATE = 6;
const LOOP_MS = 1100;

function drawnFrames(image: HTMLImageElement, cols: number, rows: number): number[] {
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return Array(rows).fill(FRAMES_PER_STATE);
  context.drawImage(image, 0, 0);
  const filled = (col: number, row: number): boolean => {
    const { data } = context.getImageData(col * FRAME_W, row * FRAME_H, FRAME_W, FRAME_H);
    for (let i = 3; i < data.length; i += 16) if (data[i] > 8) return true;
    return false;
  };
  return Array.from({ length: rows }, (_, row) => {
    let count = 0;
    while (count < Math.min(FRAMES_PER_STATE, cols) && filled(count, row)) count++;
    return Math.max(1, count);
  });
}

// One sheet read per profile until the selection changes (notifyPetChanged).
const PET_CHANGED = "hermes-pet-changed";
const petCache = new Map<string, Promise<PetSheet | null>>();

function loadPet(profile: string): Promise<PetSheet | null> {
  let pending = petCache.get(profile);
  if (!pending) {
    pending = (window.hermesAPI.getActivePet?.(profile || undefined) ?? Promise.resolve(null))
      .then((pet) => pet && new Promise<PetSheet | null>((resolve) => {
        const image = new Image();
        image.onload = () => {
          const cols = Math.round(image.naturalWidth / FRAME_W);
          const rows = Math.round(image.naturalHeight / FRAME_H);
          resolve(cols >= 6 && rows >= 6 ? { ...pet, cols, rows, frames: drawnFrames(image, cols, rows) } : null);
        };
        image.onerror = () => resolve(null);
        image.src = pet.spritesheet;
      }))
      .catch(() => null);
    petCache.set(profile, pending);
  }
  return pending;
}

/** The profile's selected pet with its sheet grid, or null (courier fallback). */
export function useActivePet(profile?: string): PetSheet | null {
  const key = profile ?? "";
  const [state, setState] = useState<{ key: string; value: PetSheet | null } | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const bump = (): void => setRevision((value) => value + 1);
    window.addEventListener(PET_CHANGED, bump);
    return () => window.removeEventListener(PET_CHANGED, bump);
  }, []);
  useEffect(() => {
    let cancelled = false;
    void loadPet(key).then((value) => {
      if (!cancelled) setState({ key, value });
    });
    return () => { cancelled = true; };
  }, [key, revision]);
  return state?.key === key ? state.value : null;
}

/** The pet selection changed (Appearance → Pet): reload sheets everywhere. */
export function notifyPetChanged(): void {
  petCache.clear();
  window.dispatchEvent(new Event(PET_CHANGED));
}

function PetSprite({ pet, mood }: { pet: PetSheet; mood: MascotMood }): React.JSX.Element {
  const names = pet.rows >= CODEX_ROWS.length ? CODEX_ROWS : LEGACY_ROWS;
  const row = Math.max(0, MOOD_STATES[mood].map((name) => names.indexOf(name)).find((index) => index >= 0) ?? 0);
  const frames = pet.frames[row] ?? 1;
  const width = FRAME_W * (PET_HEIGHT / FRAME_H);
  // Petdex timing: one full loop per LOOP_MS; done/failed add a one-shot hop/wobble.
  const extra = mood === "done" ? ", tool-mascot-hop 0.6s cubic-bezier(.3, 1.6, .5, 1) 1" : mood === "failed" ? ", tool-mascot-wobble 0.5s ease-in-out 2" : "";
  return (
    <span
      className="tool-mascot tool-mascot-pet"
      data-mood={mood}
      data-pet={pet.slug}
      title={pet.name}
      aria-hidden="true"
      style={{
        width,
        height: PET_HEIGHT,
        backgroundImage: `url("${pet.spritesheet}")`,
        backgroundSize: `${pet.cols * width}px ${pet.rows * PET_HEIGHT}px`,
        backgroundPositionY: `${-row * PET_HEIGHT}px`,
        ["--pet-strip" as string]: `${-frames * width}px`,
        animation: frames > 1 ? `tool-pet-frames ${LOOP_MS}ms steps(${frames}) infinite${extra}` : extra.slice(2) || undefined,
      }}
    />
  );
}

/**
 * Hermes, the courier: a small round messenger with a winged cap. Purely
 * decorative (the caller owns the status text); every motion is CSS so
 * reduced-motion users get a still pose.
 */
export const ToolMascot = memo(function ToolMascot({
  mood,
  pet,
}: {
  mood: MascotMood;
  /** The selected petdex pet; the built-in courier plays when absent. */
  pet?: PetSheet | null;
}): React.JSX.Element {
  if (pet) return <PetSprite pet={pet} mood={mood} />;
  return (
    <svg
      className="tool-mascot"
      data-mood={mood}
      viewBox="0 0 64 64"
      width="52"
      height="52"
      aria-hidden="true"
      focusable="false"
    >
      <ellipse className="tool-mascot-shadow" cx="32" cy="58" rx="13" ry="2.6" />
      <g className="tool-mascot-figure">
        {/* winged cap */}
        <path className="tool-mascot-wing tool-mascot-wing-left" d="M16 25 C12 18 6 16 1.5 18 C4.5 19 5.5 20 5.5 21 C2.5 21 1.5 23 1.5 24.5 C4.5 23.5 6.5 24 7.5 25 C5.5 26 4.5 27.5 4.5 28.5 C9 26.5 13 26.5 16 27.5 Z" />
        <path className="tool-mascot-wing tool-mascot-wing-right" d="M 48 25 C 52 18 58 16 62.5 18 C 59.5 19 58.5 20 58.5 21 C 61.5 21 62.5 23 62.5 24.5 C 59.5 23.5 57.5 24 56.5 25 C 58.5 26 59.5 27.5 59.5 28.5 C 55 26.5 51 26.5 48 27.5 Z" />
        <circle className="tool-mascot-body" cx="32" cy="34" r="18" />
        <ellipse className="tool-mascot-shine" cx="20.5" cy="37" rx="2" ry="4" />
        <path className="tool-mascot-cap" d="M15.5 27a17 17 0 0 1 33 0c-5-2-10.5-3-16.5-3s-11.5 1-16.5 3z" />
        {/* face */}
        <g className="tool-mascot-eyes">
          <ellipse className="tool-mascot-eye" cx="25.5" cy="34" rx="2.4" ry="3" />
          <ellipse className="tool-mascot-eye" cx="38.5" cy="34" rx="2.4" ry="3" />
        </g>
        <path className="tool-mascot-x" d="M23 31.5l5 5m0-5l-5 5M36 31.5l5 5m0-5l-5 5" />
        <path className="tool-mascot-mouth" d="M28.5 41.5q3.5 3 7 0" />
        <circle className="tool-mascot-cheek" cx="21" cy="39.5" r="2.2" />
        <circle className="tool-mascot-cheek" cx="43" cy="39.5" r="2.2" />
        {/* props: lens while reading, quill while writing, spark when done */}
        <g className="tool-mascot-lens">
          <circle cx="47" cy="44" r="5.5" />
          <path d="M51 48l4.5 4.5" />
        </g>
        <g className="tool-mascot-quill">
          <path d="M44 50c4-9 9-14 14-16-2 5-7 10-14 16z" />
          <path d="M44 50l-2.5 3" />
        </g>
        <path className="tool-mascot-spark" d="M52 12l1.6 3.4L57 17l-3.4 1.6L52 22l-1.6-3.4L47 17l3.4-1.6z" />
      </g>
    </svg>
  );
});
