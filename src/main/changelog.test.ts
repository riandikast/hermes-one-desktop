import { beforeEach, expect, it, vi } from "vitest";
import { compareChangelog, desktopReleaseNotes, formatCommitChangelog, pickDesktopReleases } from "./changelog";

const sha = (c: string) => c.repeat(40);
const commit = (c: string, message: string, parents = 1) => ({ sha: sha(c), commit: { message }, parents: Array(parents).fill({}) });
const body = (c: string) => `Automated Windows build.\n\n- Commit: ${sha(c)}\n`;
const fetchMock = vi.fn();
const respond = (value: unknown) => ({ ok: true, json: async () => value });
beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });

// @lat: [[backend-update#Update changelogs#Commit changelog formatting]]
it("groups non-merge commits newest first by conventional type, linked and bounded", () => {
  const md = formatCommitChangelog({ commits: [commit("a", "fix(chat): old fix\n\nbody"), commit("b", "Merge branch x", 2), commit("c", "feat: new feat"), commit("d", "update readme")] }, "https://github.com/o/r");
  expect(md).toBe([
    "#### Features", "", `- new feat [\`ccccccc\`](https://github.com/o/r/commit/${sha("c")})`, "",
    "#### Fixes", "", `- **chat** old fix [\`aaaaaaa\`](https://github.com/o/r/commit/${sha("a")})`, "",
    "#### Other changes", "", `- update readme [\`ddddddd\`](https://github.com/o/r/commit/${sha("d")})`,
  ].join("\n"));
  expect(formatCommitChangelog({ commits: [commit("a", "1"), commit("b", "2"), commit("c", "3")] }, "u", 2)).toMatch(/…and 1 more commits\._$/);
  expect(formatCommitChangelog({ commits: [] }, "u")).toBe("_No changes listed._");
  expect(() => formatCommitChangelog({ message: "Not Found" }, "u")).toThrow();
});

it("rejects non-SHA ranges before any request", async () => {
  await expect(compareChangelog("o/r", "main", sha("b"))).rejects.toThrow("Invalid commit range.");
  expect(fetchMock).not.toHaveBeenCalled();
});

// @lat: [[backend-update#Update changelogs#Desktop release notes from the fork]]
it("diffs the fork between the installed and latest release commits", async () => {
  const releases = [
    { tag_name: "custom-v0.8.0", body: "pre", prerelease: true },
    { tag_name: "custom-v0.7.78", body: body("c") },
    { tag_name: "custom-v0.7.77", body: body("a") },
  ];
  expect(pickDesktopReleases(releases, "0.7.77")).toEqual({ latest: releases[1], current: releases[2] });
  fetchMock.mockResolvedValueOnce(respond(releases)).mockResolvedValueOnce(respond({ commits: [commit("b", "feat: thing")] }));
  const md = await desktopReleaseNotes("riandikast/hermes-one-desktop", "0.7.77");
  expect(md).toContain("**0.7.77 → 0.7.78**");
  expect(md).toContain("#### Features\n\n- thing");
  expect(fetchMock.mock.calls[1][0]).toBe(`https://api.github.com/repos/riandikast/hermes-one-desktop/compare/${sha("a")}...${sha("c")}`);

  fetchMock.mockResolvedValueOnce(respond(releases));
  expect(await desktopReleaseNotes("o/r", "0.7.78")).toBe("You're on the latest release (0.7.78).");
  fetchMock.mockResolvedValueOnce(respond(releases));
  expect(await desktopReleaseNotes("o/r", "0.0.1-dev")).toContain("**0.7.78**\n\nAutomated Windows build.");
  fetchMock.mockResolvedValueOnce({ ok: false, status: 403 });
  await expect(desktopReleaseNotes("o/r", "0.7.77")).rejects.toThrow("HTTP 403");
});
