// @lat: [[backend-update#Update changelogs]]
const SHA = /^[a-f0-9]{40}$/;
const RELEASE_COMMIT = /Commit:\s*([a-f0-9]{40})/;
const DESKTOP_TAG = /^custom-v(\d+\.\d+\.\d+)$/;

const CONVENTIONAL = /^(\w+)(?:\(([^)]*)\))?!?:\s*(.+)$/;
const GROUPS: [string, string[]][] = [["Features", ["feat"]], ["Fixes", ["fix"]], ["Performance", ["perf"]]];

/** Non-merge commits from a GitHub compare response, newest first, grouped by conventional-commit type. */
export function formatCommitChangelog(comparison: unknown, repoUrl: string, limit = 50): string {
  const commits = (comparison as { commits?: unknown })?.commits;
  if (!Array.isArray(commits)) throw new Error("Invalid GitHub compare response.");
  const entries: { type: string; line: string }[] = [];
  for (const c of [...commits].reverse()) {
    const { sha, commit, parents } = c as { sha?: unknown; commit?: { message?: unknown }; parents?: unknown[] };
    if (typeof sha !== "string" || !SHA.test(sha) || typeof commit?.message !== "string") continue;
    if (Array.isArray(parents) && parents.length > 1) continue;
    const subject = commit.message.split(/\r?\n/)[0].trim();
    if (!subject) continue;
    const [, type = "", scope, text = subject] = CONVENTIONAL.exec(subject) ?? [];
    entries.push({ type: type.toLowerCase(), line: `- ${scope ? `**${scope}** ` : ""}${text} [\`${sha.slice(0, 7)}\`](${repoUrl}/commit/${sha})` });
  }
  if (!entries.length) return "_No changes listed._";
  const shown = entries.slice(0, limit);
  const known = GROUPS.flatMap(([, types]) => types);
  const sections = [...GROUPS, ["Other changes", []] as [string, string[]]]
    .map(([title, types]) => [title, shown.filter((e) => (types.length ? types.includes(e.type) : !known.includes(e.type)))] as const)
    .filter(([, items]) => items.length)
    .map(([title, items]) => `#### ${title}\n\n${items.map((e) => e.line).join("\n")}`);
  const extra = entries.length - shown.length;
  return sections.join("\n\n") + (extra > 0 ? `\n\n_…and ${extra} more commits._` : "");
}

async function github(url: string): Promise<unknown> {
  const response = await fetch(url, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "Hermes-One-Desktop" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`GitHub request failed (HTTP ${response.status}).`);
  return response.json();
}

/** Commit log between two published SHAs of `owner/name` on GitHub. */
export async function compareChangelog(repo: string, base: string, head: string): Promise<string> {
  if (!SHA.test(base) || !SHA.test(head)) throw new Error("Invalid commit range.");
  const comparison = await github(`https://api.github.com/repos/${repo}/compare/${base}...${head}`);
  return formatCommitChangelog(comparison, `https://github.com/${repo}`);
}

interface ReleaseLike { tag_name?: unknown; body?: unknown; draft?: unknown; prerelease?: unknown }

/** Pick the installed and newest stable fork releases; the CI body names each build's commit. */
export function pickDesktopReleases(values: unknown, installed: string): { latest?: ReleaseLike; current?: ReleaseLike } {
  const releases = (Array.isArray(values) ? values : []) as ReleaseLike[];
  const stable = releases.filter((r) => typeof r.tag_name === "string" && DESKTOP_TAG.test(r.tag_name) && !r.draft && !r.prerelease);
  return { latest: stable[0], current: stable.find((r) => r.tag_name === `custom-v${installed}`) };
}

const releaseCommit = (r?: ReleaseLike) => (typeof r?.body === "string" ? RELEASE_COMMIT.exec(r.body)?.[1] : undefined);

/** "What's new" for the desktop app: fork commits from the installed release to the latest one. */
export async function desktopReleaseNotes(repo: string, installed: string): Promise<string> {
  const { latest, current } = pickDesktopReleases(await github(`https://api.github.com/repos/${repo}/releases?per_page=30`), installed);
  if (!latest) return "_No releases published yet._";
  const latestVersion = DESKTOP_TAG.exec(latest.tag_name as string)![1];
  const from = releaseCommit(current), to = releaseCommit(latest);
  if (latest === current) return `You're on the latest release (${latestVersion}).`;
  if (from && to) return `**${installed} → ${latestVersion}**\n\n${await compareChangelog(repo, from, to)}`;
  // shortcut: an installed build with no matching release (dev builds) only shows the latest body.
  return `**${latestVersion}**\n\n${typeof latest.body === "string" && latest.body.trim() ? latest.body : "_No release notes._"}`;
}
