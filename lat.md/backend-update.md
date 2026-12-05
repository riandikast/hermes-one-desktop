# Backend update verification

About checks installed backend commits against fresh official repository metadata, independently of the desktop release feed and cached CLI version text.

## Official source

[[src/main/backend-update.ts#checkBackendUpdate]] reads installed HEAD without changing the checkout, discovers the default branch from NousResearch/hermes-agent, resolves its current SHA, and compares immutable commits via GitHub.

Matching SHAs alone mean current. Behind means an update is available; ahead and diverged stay distinct. Detached HEAD is checked by commit. Missing Git metadata, unknown commits, malformed responses, timeouts and API errors mean unknown, never current. A compare 404 probes installed SHA publication; an unpublished SHA walks at most 20 local first-parent ancestors to find a published base, then reports custom divergence with the base’s upstream relationship and manual official-source instructions. Genuine endpoint and network errors retain their stage and known commit details; no fetch or ancestry guess occurs; only actual local ancestry and fresh official metadata are used. A missing published base stays unknown, never current. Remote/SSH installations report unknown rather than checking the local installation. Non-default release channels require manual review; this check targets the official default branch.

[[src/renderer/src/components/settings/AboutPane.tsx]] shows the official source URL, comparison details and retry. It never infers currency from a missing update banner. Desktop releases remain on riandikast/hermes-one-desktop.

## Execution safety

[[src/main/backend-update.ts#assertOfficialBackendUpdateTarget]] guards the existing CLI update path with an official origin, verified behind state and checked-out default branch.

Custom origins, named non-default branches and diverged history require manual review rather than silently updating a fork or switching branches. A detached HEAD on a verified-behind official commit is allowed: `hermes update` itself leaves the checkout detached after each update and next time parks that commit and reattaches to the default branch. The check itself never fetches, installs or modifies backend files. No backend updater is invoked during regression tests.

## Engine update progress

Engine updates show live `hermes update` output so a long run never looks stuck, then a clear success or failure with the exit code.

[[src/main/installer.ts#runHermesUpdate]] already streams stdout and stderr over the existing `install-progress` channel as a cumulative log. [[src/renderer/src/components/settings/useSettingsData.ts#useSettingsData]] subscribes only while the update runs, keeps the last 20 000 characters, and unsubscribes when it settles; thrown IPC errors become a failure result. [[src/renderer/src/components/settings/AboutPane.tsx]] renders that tail in an auto-scrolling terminal-style `role="log"` box.

### Engine update streams its output

The hook shows streamed output while updating, bounds it to the newest 20 000 characters, removes the listener, and surfaces the exit-code error on failure.

### Engine update log is visible

The About pane renders the streamed update output in an accessible log region while an update runs.

## Update changelogs

Both update cards offer a collapsible "What's new" rendered with `AgentMarkdown`, fetched from GitHub only when opened, with an offline fallback link.

[[src/renderer/src/components/settings/UpdateChangelog.tsx]] (styled by its own `UpdateChangelog.css`: compact bulleted groups, muted mono SHAs, 300px scroll cap) loads notes lazily on first open and retries on reopen after a failure. The engine changelog is the non-merge commit log from the installed SHA to the official target SHA via [[src/main/changelog.ts#compareChangelog]], which validates both SHAs before building the URL. The desktop changelog comes from [[src/main/changelog.ts#desktopReleaseNotes]] on riandikast/hermes-one-desktop: release bodies are CI boilerplate naming each build's commit, so it diffs the fork between the installed and latest release commits; builds without a matching release show the latest release body.

### Commit changelog formatting

Compare responses become newest-first entries grouped into Features, Fixes, Performance and Other changes, with the scope as a bold label and a linked short SHA; merges are skipped, long lists are capped, malformed responses throw.

### Desktop release notes from the fork

Stable fork releases are picked by tag, the installed-to-latest commit range is compared on the fork, current installs say so, and HTTP failures propagate to the offline fallback.

### Changelogs load on demand

The About pane fetches neither changelog until its section is opened, passes the installed and target SHAs, and shows the fallback when GitHub is unreachable.

## Regression coverage

[[src/main/backend-update.test.ts]] covers current, ahead, behind, detached, diverged, official metadata URLs, custom origins, non-Git installs and check failures.

[[src/renderer/src/components/settings/AboutPane.backend.test.tsx]] verifies truthful About badges, retry and separate backend/desktop sources. [[tests/onfinish-update-structure.test.ts]] checks IPC/preload wiring and independent scroll bounds. [[src/renderer/src/screens/Chat/onFinishTerminal.test.tsx]] checks collapsed DOM popup key selection and keyboard focus, viewport placement and literal r versus Ctrl+R ordering.
