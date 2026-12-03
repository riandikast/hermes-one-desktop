import { memo } from "react";

export type MascotMood = "read" | "write" | "done" | "failed";

/**
 * Hermes, the courier: a small round messenger with a winged cap. Purely
 * decorative (the caller owns the status text); every motion is CSS so
 * reduced-motion users get a still pose.
 */
export const ToolMascot = memo(function ToolMascot({ mood }: { mood: MascotMood }): React.JSX.Element {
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
