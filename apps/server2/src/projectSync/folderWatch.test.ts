import { expect, it } from "vitest";

import { changeMatters } from "./folderWatch.ts";

it("a recording that grows in the project doesn't start a sync every few seconds", () => {
  expect(changeMatters(".uno/media/2026-12/screen.webm")).toBe(false);
  expect(changeMatters(".uno\\media\\2026-12\\screen.webm")).toBe(false);
  expect(changeMatters(".uno/project.json")).toBe(true);
  expect(changeMatters("media/logo.png")).toBe(true);
});
