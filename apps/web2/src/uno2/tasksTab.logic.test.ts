import { describe, expect, it } from "vitest";

import {
  backToTasks,
  nextTasksStep,
  tabOnTop,
  TASKS_ON_TOP,
  type TasksTabMoment,
} from "./tasksTab.logic";

const moment = (patch: Partial<TasksTabMoment> = {}): TasksTabMoment => ({
  botId: "scout",
  paneOpen: true,
  fileIds: [],
  tab: null,
  launcher: false,
  asked: false,
  ...patch,
});

describe("tabOnTop", () => {
  it("is Tasks until a tab that is there was chosen", () => {
    expect(tabOnTop(["a", "b"], null)).toBeNull();
    expect(tabOnTop(["a", "b"], TASKS_ON_TOP)).toBeNull();
    expect(tabOnTop(["a", "b"], "gone")).toBeNull();
    expect(tabOnTop(["a", "b"], "b")).toBe("b");
  });
});

describe("nextTasksStep", () => {
  it("a panel opened with nothing in it shows Tasks, and the chat learns of it", () => {
    expect(nextTasksStep(moment({ paneOpen: false }), moment())).toBe("say_shown");
    expect(nextTasksStep(moment(), moment({ asked: true }))).toBe("none");
  });

  it("a press in the chat brings Tasks over a file", () => {
    const file = { fileIds: ["a"], tab: "a" };
    expect(nextTasksStep(moment(file), moment({ ...file, asked: true }))).toBe("show");
    // The panel was closed: it opens and is asked for in one go.
    expect(
      nextTasksStep(moment({ ...file, paneOpen: false }), moment({ ...file, asked: true })),
    ).toBe("show");
  });

  it("a press in the chat closes the plus menu that lies over Tasks", () => {
    expect(nextTasksStep(moment({ launcher: true }), moment({ launcher: true, asked: true }))).toBe(
      "show",
    );
  });

  it("a file that comes on top takes the place of Tasks", () => {
    expect(
      nextTasksStep(moment({ asked: true }), moment({ asked: true, fileIds: ["a"], tab: "a" })),
    ).toBe("say_hidden");
  });

  it("the chat's switch puts Tasks away", () => {
    const shown = moment({ asked: true, fileIds: ["a"] });
    expect(nextTasksStep(shown, moment({ fileIds: ["a"] }))).toBe("hide");
  });

  it("the plus menu isn't Tasks, and closing it shows Tasks again", () => {
    const menu = moment({ launcher: true });
    expect(nextTasksStep(moment({ asked: true }), menu)).toBe("none");
    expect(nextTasksStep(menu, moment())).toBe("say_shown");
  });

  it("closing the tab that was read leads back to Tasks, not to its neighbour", () => {
    const reading = moment({ fileIds: ["a", "b"], tab: "b" });
    expect(nextTasksStep(reading, moment({ fileIds: ["a"], tab: "a" }))).toBe("show");
    expect(nextTasksStep(moment({ fileIds: ["b"], tab: "b" }), moment())).toBe("say_shown");
    // Another tab closed: the one on top stays.
    expect(nextTasksStep(reading, moment({ fileIds: ["b"], tab: "b" }))).toBe("none");
  });

  it("closed with the panel, it is there again when the panel opens", () => {
    const shown = moment({ asked: true });
    expect(nextTasksStep(shown, moment({ asked: true, paneOpen: false }))).toBe("say_hidden");
    expect(nextTasksStep(moment({ paneOpen: false }), moment())).toBe("say_shown");
  });

  it("asked for before the chat opened the panel: it waits for it", () => {
    const closed = moment({ paneOpen: false });
    expect(nextTasksStep(closed, moment({ paneOpen: false, asked: true }))).toBe("none");
    expect(nextTasksStep(moment({ paneOpen: false, asked: true }), moment({ asked: true }))).toBe(
      "none",
    );
  });

  it("another bot's panel is its own: nothing of the first one's is put away", () => {
    const first = moment({ asked: true });
    expect(nextTasksStep(first, moment({ botId: "nova" }))).toBe("say_shown");
    expect(nextTasksStep(first, moment({ botId: "nova", fileIds: ["a"], tab: "a" }))).toBe("none");
    // Its files are not the first one's closed tabs.
    expect(
      nextTasksStep(
        moment({ fileIds: ["x"], tab: "x" }),
        moment({ botId: "nova", fileIds: ["a"], tab: "a" }),
      ),
    ).toBe("none");
  });

  it("leaving the bot's window puts them away, asking on Home waits for the window", () => {
    const home = moment({ botId: null, asked: true });
    expect(nextTasksStep(moment({ asked: true }), home)).toBe("say_hidden");
    expect(nextTasksStep(moment({ botId: null }), home)).toBe("none");
    expect(nextTasksStep(null, home)).toBe("none");
    expect(nextTasksStep(home, moment({ asked: true, paneOpen: false }))).toBe("none");
    expect(nextTasksStep(home, moment({ asked: true, fileIds: ["a"], tab: "a" }))).toBe("show");
  });

  it("settles: a step taken leads to no other", () => {
    const done: Record<string, (m: TasksTabMoment) => TasksTabMoment> = {
      show: (m) => ({ ...m, tab: null, launcher: false, asked: true }),
      say_shown: (m) => ({ ...m, asked: true }),
      say_hidden: (m) => ({ ...m, asked: false }),
      none: (m) => m,
    };
    const flags = [true, false];
    for (const asked of flags)
      for (const wasAsked of flags)
        for (const launcher of flags)
          for (const paneOpen of flags)
            for (const wasOpen of flags)
              for (const tab of [null, "a"])
                for (const wasTab of [null, "a", "b"]) {
                  const before = moment({
                    asked: wasAsked,
                    paneOpen: wasOpen,
                    tab: wasTab,
                    fileIds: ["a", "b"],
                  });
                  const now = moment({ asked, launcher, paneOpen, tab, fileIds: ["a"] });
                  const step = nextTasksStep(before, now);
                  if (step === "hide") continue;
                  expect(nextTasksStep(now, done[step]!(now))).toBe("none");
                }
  });
});

describe("backToTasks: the panel is found as it was left", () => {
  const nothing = { open: false, tab: null, tabKept: false };
  const onTasks = { open: true, tab: null };

  it("left on Tasks, closed by the rule for a chat without tabs", () => {
    expect(backToTasks({ left: onTasks, from: nothing, now: nothing })).toBe(true);
    const file = { open: true, tab: "a", tabKept: false };
    expect(backToTasks({ left: onTasks, from: file, now: nothing })).toBe(true);
  });

  it("left on Tasks, and a tab kept everywhere took its place", () => {
    const pinned = { open: true, tab: "pin", tabKept: true };
    expect(backToTasks({ left: onTasks, from: nothing, now: pinned })).toBe(true);
    // The person looks at it wherever they go: it came along.
    expect(backToTasks({ left: onTasks, from: pinned, now: pinned })).toBe(false);
  });

  it("what the bot opened meanwhile stays on top", () => {
    const news = { open: true, tab: "report", tabKept: false };
    expect(backToTasks({ left: onTasks, from: nothing, now: news })).toBe(false);
  });

  it("closed over there with a kept tab in it: closed here too", () => {
    const closed = { open: false, tab: "pin", tabKept: true };
    expect(backToTasks({ left: onTasks, from: closed, now: nothing })).toBe(false);
  });

  it("left closed, left on a file, or never seen: nothing to bring back", () => {
    for (const left of [null, { open: false, tab: null }, { open: true, tab: "a" }]) {
      expect(backToTasks({ left, from: nothing, now: nothing })).toBe(false);
    }
  });
});
