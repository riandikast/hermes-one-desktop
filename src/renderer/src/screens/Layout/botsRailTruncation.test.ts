import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const rule = (css: string, selector: string): string => {
  const start = css.indexOf(`\n${selector} {`);
  return start < 0 ? "" : css.slice(start, css.indexOf("}", start));
};

// @lat: [[sidebar-navigation#Sidebar recent sessions#Bots rail rows]]
it("lets long bot names and previews ellipsize instead of widening the rail", () => {
  const css = readFileSync("src/renderer/src/assets/main.css", "utf8");
  // The rail is a grid item; min-width:auto would size the track to the longest nowrap text.
  expect(rule(css, ".sidebar-bots-rail")).toMatch(/min-width:\s*0/);
  expect(rule(css, ".sidebar-bot-info")).toMatch(/min-width:\s*0/);
  expect(rule(css, ".sidebar-bot-name")).toMatch(/text-overflow:\s*ellipsis/);
  expect(css).toMatch(/\.sidebar-bot-last-msg,\s*\.sidebar-bot-model\s*\{[^}]*text-overflow:\s*ellipsis/);

  const tsx = readFileSync("src/renderer/src/screens/Layout/SidebarRecentSessions.tsx", "utf8");
  expect(tsx).toContain('className="sidebar-bot-name" title={p.name}');
  expect(tsx).toContain('className="sidebar-bot-last-msg" title={p.lastMessage}');
  expect(tsx).toContain('className="sidebar-bot-model"');
});
