import { describe, expect, it } from "vitest";

import { useBotReviewPanelStore } from "../../../uno2/botReviewPanelStore";
import { demoTalkPage, demoTalks } from "../../../uno2/botTalksDemo";
import { refusedWords, talkTime } from "./talks.logic";

describe("words of the talks", () => {
  it("names what was closed as the person knows it", () => {
    expect(refusedWords("gmail:work")).toBe("Gmail is closed to others");
    expect(refusedWords("mcp:linear")).toBe("Linear is closed to others");
    expect(refusedWords("computer:mac_1")).toBe("Your computer is closed to others");
    expect(refusedWords("project:site")).toBe("The project site is closed to others");
    expect(refusedWords(undefined)).toBe("This is closed to others");
  });
  it("tells the day only when it isn't today", () => {
    const now = new Date(2026, 11, 28, 15, 0);
    expect(talkTime(new Date(2026, 11, 28, 14, 5).toISOString(), false, now)).not.toContain(",");
    expect(talkTime(new Date(2026, 11, 27, 23, 5).toISOString(), true, now)).toBe("Yesterday");
    expect(talkTime(new Date(2026, 11, 21, 9, 5).toISOString(), true, now)).toBe("21 Dec");
    expect(talkTime(new Date(2025, 11, 21, 9, 5).toISOString(), true, now)).toBe("21 Dec 2025");
    expect(talkTime("x")).toBe("");
  });
});

describe("talks in the place of the tasks", () => {
  const panel = () => useBotReviewPanelStore.getState();
  const talk = { botId: "a", talkId: "tg:1", seq: 3 };
  it("a task that is opened from anywhere takes its place back", () => {
    for (const open of [
      () => panel().openTask({ botId: "a", taskId: "t" }),
      () => panel().showTask({ botId: "a", taskId: "t" }),
      () => panel().openReview(),
      () => panel().closeReview(),
    ]) {
      panel().showTalks(talk);
      open();
      expect(panel().talks).toBeNull();
    }
  });
  it("the panel saying that it is on screen doesn't close them", () => {
    panel().showTalks(talk);
    panel().openReview({ keepTalks: true });
    expect(panel()).toMatchObject({ open: true, talks: talk, task: null });
  });
});

describe("the demo", () => {
  it("every refusal leads to a line of its talk", () => {
    const { talks, refused } = demoTalks("scout");
    expect(talks.reduce((sum, t) => sum + t.refused, 0)).toBe(refused?.length);
    for (const item of refused ?? [])
      expect(demoTalkPage("scout", item.talk_id).lines.map(({ seq }) => seq)).toContain(item.ask_seq);
    expect(demoTalks("nobody").talks).toEqual([]);
  });
});
