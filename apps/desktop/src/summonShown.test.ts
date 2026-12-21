import { describe, expect, it } from "vitest";

import {
  broadcastQuickBarShown,
  hotkeyTrigger,
  quickBarShownEvent,
  SUMMON_SHOWN_CHANNEL,
  type ShownEventTarget,
} from "./summonShown.ts";

function fakeWindow(options: { destroyed?: boolean; throws?: boolean } = {}) {
  const sent: Array<{ channel: string; payload: unknown }> = [];
  const window: ShownEventTarget = {
    isDestroyed: () => options.destroyed ?? false,
    webContents: {
      send: (channel, payload) => {
        if (options.throws) throw new Error("gone");
        sent.push({ channel, payload });
      },
    },
  };
  return { window, sent };
}

describe("quick bar shown event", () => {
  it("says hotkey with the shortcut kind, else other", () => {
    expect(quickBarShownEvent(hotkeyTrigger("toggle"), 5)).toEqual({
      reason: "hotkey",
      shortcut: "toggle",
      ts: 5,
    });
    expect(quickBarShownEvent(hotkeyTrigger("bot"), 6)).toMatchObject({ shortcut: "bot" });
    expect(quickBarShownEvent(hotkeyTrigger(null), 7)).toEqual({ reason: "other", ts: 7 });
    expect(quickBarShownEvent(undefined, 8)).toEqual({ reason: "other", ts: 8 });
  });

  it("goes to every live Uno Work window, never to the bar itself", () => {
    const main = fakeWindow();
    const second = fakeWindow();
    const bar = fakeWindow();
    const closed = fakeWindow({ destroyed: true });
    const closing = fakeWindow({ throws: true });
    const event = quickBarShownEvent(hotkeyTrigger("toggle"), 1);
    const sent = broadcastQuickBarShown(
      [main.window, bar.window, closed.window, closing.window, second.window],
      (window) => window === bar.window,
      event,
    );
    expect(sent).toBe(2);
    expect(main.sent).toEqual([{ channel: SUMMON_SHOWN_CHANNEL, payload: event }]);
    expect(second.sent).toHaveLength(1);
    expect(bar.sent).toEqual([]);
    expect(closed.sent).toEqual([]);
  });
});
