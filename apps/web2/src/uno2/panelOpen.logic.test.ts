import { describe, expect, it } from "vitest";

import {
  GLANCE_MS,
  type PanelOpenMoment,
  panelOpenStep,
  READING_MS,
  WRITING_MS,
} from "./panelOpen.logic";

const NOW = 1_000_000_000;
const step = (patch: Partial<PanelOpenMoment> = {}) =>
  panelOpenStep({
    nowMs: NOW,
    panelOpen: true,
    onTop: "letter",
    wanted: "report",
    unsaved: false,
    writing: false,
    keyMs: null,
    touchMs: null,
    askedMs: null,
    ...patch,
  });

describe("panelOpenStep: what the bot opens by itself", () => {
  it("comes to the front when nobody is busy with what is there", () => {
    expect(step()).toBe("front");
    expect(step({ onTop: null })).toBe("front");
    expect(step({ touchMs: NOW - READING_MS })).toBe("front");
  });

  it("waits beside while the person writes, in the panel or to the bot", () => {
    expect(step({ writing: true, keyMs: NOW - 1_000 })).toBe("beside");
    expect(step({ writing: true, keyMs: NOW - WRITING_MS + 1 })).toBe("beside");
    // On the list of tasks too: the words may be about it.
    expect(step({ onTop: null, writing: true, keyMs: NOW - 1_000 })).toBe("beside");
  });

  it("words left in a box long ago don't hold the panel", () => {
    expect(step({ writing: true, keyMs: NOW - WRITING_MS })).toBe("front");
    expect(step({ writing: true })).toBe("front");
  });

  it("never over changes that aren't saved", () => {
    expect(step({ unsaved: true })).toBe("beside");
    expect(step({ unsaved: true, askedMs: NOW })).toBe("beside");
  });

  it("waits beside while the person reads", () => {
    expect(step({ touchMs: NOW - 60_000 })).toBe("beside");
    // They asked, and went on reading.
    expect(step({ touchMs: NOW - 5_000, askedMs: NOW - 20_000 })).toBe("beside");
  });

  it("the answer to what was just asked comes to the front", () => {
    expect(step({ touchMs: NOW - 20_000, askedMs: NOW - 10_000 })).toBe("front");
  });

  it("over the list of tasks it comes at once, unless a hand is on it", () => {
    expect(step({ onTop: null, touchMs: NOW - GLANCE_MS })).toBe("front");
    expect(step({ onTop: null, touchMs: NOW - 500 })).toBe("beside");
  });

  it("what is on top already stays there, whatever the person does with it", () => {
    expect(step({ onTop: "report", unsaved: true, writing: true, keyMs: NOW })).toBe("front");
  });

  it("a closed panel doesn't open under the hands of the one who writes", () => {
    expect(step({ panelOpen: false })).toBe("front");
    expect(step({ panelOpen: false, writing: true, keyMs: NOW - 1_000 })).toBe("later");
    // The words are left alone: nothing to disturb any more.
    expect(step({ panelOpen: false, writing: true, keyMs: NOW - WRITING_MS })).toBe("front");
    // What was read there isn't on the screen.
    expect(step({ panelOpen: false, touchMs: NOW - 1_000 })).toBe("front");
  });
});
