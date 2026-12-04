import { useState } from "react";
import { AgentMarkdown } from "../AgentMarkdown";
import "./UpdateChangelog.css";

/** Collapsible "What's new"; notes load from GitHub on first open, with an offline fallback. */
export default function UpdateChangelog({
  load,
  sourceUrl,
}: {
  load: () => Promise<string>;
  sourceUrl: string;
}): React.JSX.Element {
  const [notes, setNotes] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  return (
    <details
      className="update-changelog"
      onToggle={(e) => {
        if (!e.currentTarget.open || notes !== null) return;
        setFailed(false);
        load()
          .then(setNotes)
          .catch(() => setFailed(true));
      }}
    >
      <summary>What&apos;s new</summary>
      {notes !== null ? (
        <div className="update-changelog-body">
          <AgentMarkdown>{notes}</AgentMarkdown>
        </div>
      ) : failed ? (
        <p role="status">
          Changelog unavailable (offline or GitHub rate limit). See{" "}
          <a
            href={sourceUrl}
            onClick={(event) => {
              event.preventDefault();
              void window.hermesAPI.openExternal(sourceUrl);
            }}
          >
            {sourceUrl}
          </a>
          .
        </p>
      ) : (
        <p role="status">Loading…</p>
      )}
    </details>
  );
}
