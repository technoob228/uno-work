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

it("a box opened while a message is on its way shows it as such, not an empty place", async () => {
  const page = await freshPage();
  const onItsWay = () => page.useHomeTextStore.getState().onItsWay;
  page.keepHomeText("build a report");
  const done = page.homeTextGoesOut("build a report");
  expect(onItsWay()).toBe("build a report");
  expect(page.keptHomeText()).toBe("build a report");
  // The page starts over before it went out: typed again, and nothing is on its way.
  const again = await freshPage();
  expect(again.keptHomeText()).toBe("build a report");
  expect(again.useHomeTextStore.getState().onItsWay).toBeNull();
  done(true);
  expect(onItsWay()).toBeNull();
  expect(page.keptHomeText()).toBe("");
});

it("tells the open box each time a message went out, also the same words again", async () => {
  const page = await freshPage();
  const heard: string[] = [];
  page.useHomeTextStore.subscribe((now, before) => {
    if (now.wentOut && now.wentOut !== before.wentOut) heard.push(now.wentOut.text);
  });
  page.homeTextGoesOut("again")(true);
  page.homeTextGoesOut("again")(false);
  page.homeTextGoesOut("again")(true);
  expect(heard).toEqual(["again", "again"]);
});

it("keeps the text of a message that did not go out, and what was typed after it", async () => {
  const page = await freshPage();
  page.keepHomeText("first");
  page.homeTextGoesOut("first")(false);
  expect(page.keptHomeText()).toBe("first");
  expect(page.useHomeTextStore.getState().onItsWay).toBeNull();

  const done = page.homeTextGoesOut("first");
  page.keepHomeText("first, and more");
  done(true);
  expect(page.keptHomeText()).toBe("first, and more");
});

it("keeps nothing without window first", async () => {
  app.windowFirst = false;
  const page = await freshPage();
  page.keepHomeText("typed");
  page.homeTextGoesOut("typed")(false);
  expect(stored.size).toBe(0);
  expect(page.keptHomeText()).toBe("");
});
