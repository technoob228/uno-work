import { beforeEach, expect, it, vi } from "vitest";

const app = vi.hoisted(() => ({ windowFirst: true }));
vi.mock("./hands", () => ({ isWindowFirst: () => app.windowFirst }));

/** The module as a page that has just loaded sees it; the window's storage stays. */
const freshPage = async () => {
  vi.resetModules();
  return import("./homeText");
};

let stored: Map<string, string>;
beforeEach(() => {
  app.windowFirst = true;
  stored = new Map();
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  });
});

it("brings the typed text back after another screen and after the page starts over", async () => {
  const page = await freshPage();
  page.keepHomeText("half a thought");
  expect(page.keptHomeText()).toBe("half a thought");
  expect((await freshPage()).keptHomeText()).toBe("half a thought");
  page.keepHomeText("");
  expect(page.keptHomeText()).toBe("");
});

it("does not offer a message on its way to be sent again", async () => {
  const page = await freshPage();
  page.keepHomeText("build a report");
  const done = page.homeTextGoesOut("build a report");
  expect(page.keptHomeText()).toBe("");
  // Home opened again while it waits: an empty box.
  page.keepHomeText("");
  // The page starts over before it went out: the text is not lost.
  expect((await freshPage()).keptHomeText()).toBe("build a report");
  done(true);
  expect((await freshPage()).keptHomeText()).toBe("");
});

it("keeps the text of a message that did not go out, and what was typed after it", async () => {
  const page = await freshPage();
  page.keepHomeText("first");
  page.homeTextGoesOut("first")(false);
  expect(page.keptHomeText()).toBe("first");

  const done = page.homeTextGoesOut("first");
  page.keepHomeText("second");
  done(true);
  expect(page.keptHomeText()).toBe("second");
});

it("keeps nothing without window first", async () => {
  app.windowFirst = false;
  const page = await freshPage();
  page.keepHomeText("typed");
  page.homeTextGoesOut("typed")(false);
  expect(stored.size).toBe(0);
  expect(page.keptHomeText()).toBe("");
});
