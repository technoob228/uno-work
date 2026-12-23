import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

const app = vi.hoisted(() => ({ pending: true, status: null as string | null }));
vi.mock("../lib/firstSnapshot", () => ({ useFirstSnapshotPending: () => app.pending }));
vi.mock("./hands", () => ({
  isWindowFirst: () => app.status !== null,
  useHands: () => app.status && { status: app.status },
}));

import { EmptyOnceKnown } from "./EmptyOnceKnown";

const WORDS = "No chats yet.";
const shown = () => renderToStaticMarkup(<EmptyOnceKnown>{WORDS}</EmptyOnceKnown>);

beforeEach(() => Object.assign(app, { pending: true, status: null }));

it("says the list is empty only once the list is here", () => {
  app.status = "starting";
  expect(shown()).not.toContain(WORDS);
  expect(shown()).toContain("Loading");
  app.status = "down";
  expect(shown()).not.toContain(WORDS);
  expect(shown()).toContain("once Uno Work is running");
  Object.assign(app, { status: "ready", pending: false });
  expect(shown()).toBe(WORDS);
});

it("changes nothing without window first", () => {
  expect(shown()).toBe(WORDS);
});
