import { describe, expect, it } from "vitest";

import { fitPanelTabs, TAB_CHROME, TAB_GAP, TAB_LIST_BUTTON, TAB_MIN } from "./botPanelTabs.logic";

const NAMES = [118, 60, 190, 80, 130, 24, 150, 90];
const used = (widths: readonly number[]) =>
  widths.reduce((total, width) => total + width, 0) + TAB_GAP * Math.max(0, widths.length - 1);

describe("tabs of a bot's panel", () => {
  it("are as wide as their names while there is room", () => {
    const fit = fitPanelTabs({ available: 600, names: NAMES.slice(0, 2), activeIndex: 0 });
    expect(fit).toEqual({
      start: 0,
      end: 2,
      widths: [118 + TAB_CHROME, 60 + TAB_CHROME],
      listed: false,
    });
  });

  it.each([2, 4, 8])("%i tabs: none is cut at the edge, whichever is open", (count) => {
    const names = NAMES.slice(0, count);
    for (const available of [260, 340, 420, 640, 900]) {
      for (let activeIndex = 0; activeIndex < count; activeIndex += 1) {
        const fit = fitPanelTabs({ available, names, activeIndex });
        const room = available - (fit.listed ? TAB_LIST_BUTTON + TAB_GAP : 0);
        expect(used(fit.widths)).toBeLessThanOrEqual(room);
        expect(activeIndex).toBeGreaterThanOrEqual(fit.start);
        expect(activeIndex).toBeLessThan(fit.end);
        // The open one has its whole name whenever the row can hold it.
        const whole = names[activeIndex]! + TAB_CHROME;
        expect(fit.widths[activeIndex - fit.start]).toBe(Math.min(whole, room));
        // The others have at least a readable start of theirs.
        fit.widths.forEach((width, i) => {
          if (fit.start + i === activeIndex) return;
          expect(width).toBeGreaterThanOrEqual(
            Math.min(TAB_MIN, names[fit.start + i]! + TAB_CHROME),
          );
        });
      }
    }
  });

  it("stay where they are when another tab in the row opens", () => {
    const at = (activeIndex: number) =>
      fitPanelTabs({ available: 640, names: NAMES, activeIndex }).start;
    expect([at(0), at(1), at(2)]).toEqual([0, 0, 0]);
    expect(at(7)).toBeGreaterThan(0);
  });

  it("survive a row with no room yet", () => {
    const fit = fitPanelTabs({ available: 0, names: NAMES, activeIndex: 3 });
    expect([fit.start, fit.end, fit.widths]).toEqual([3, 4, [0]]);
    expect(fitPanelTabs({ available: 300, names: [], activeIndex: -1 }).widths).toEqual([]);
  });
});
