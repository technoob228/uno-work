import { describe, expect, it } from "vitest";

import { findTaskGroup, groupTasks } from "../../uno2/taskApp.logic";
import type { BotMessage, BotProfile, BotTask } from "../../uno2/types";
import { botRows, endsWithoutWords, rowGap } from "./botRows.logic";

const AT = "2026-12-22T10:00:00Z";
const bot = { id: "scout", name: "Scout" } as BotProfile;
const task = (id: string, status: BotTask["status"], more: Partial<BotTask> = {}): BotTask => ({
  id,
  bot_id: "scout",
  title: `Job ${id}`,
  mode: "focused",
  status,
  role_tier: "coder",
  rules: [],
  summary: "",
  created_at: AT,
  updated_at: AT,
  ...more,
});
const tasks = [
  task("file", "done", { summary: "Saved: prices.md" }),
  task("words", "done", { summary: "Two talks today." }),
  task("fell", "failed", { error: "HTTP 502" }),
  task("daily", "done", { summary: "Morning news", schedule_id: "s1" }),
  task("on", "running"),
];
const taskById = new Map(tasks.map((item) => [item.id, item] as const));
const groups = groupTasks([bot], { scout: tasks });
const groupOf = (id: string) => findTaskGroup(groups, "scout", id);

let seq = 0;
const said = (sender: BotMessage["sender"], text: string, more: Partial<BotMessage> = {}) =>
  ({ id: `m${++seq}`, seq, sender, text, created_at: AT, ...more }) as BotMessage;
const read = (...messages: BotMessage[]) =>
  botRows(messages, groupOf, taskById).map(
    ({ kind, words, startsTurn }) => `${startsTurn ? "> " : ""}${kind}: ${words}`,
  );

describe("a press on a button", () => {
  const card = {
    id: "access-1",
    kind: "choice",
    question: "Allow?",
    options: [
      { label: "Разрешить", value: "allow_access" },
      { label: "Не сейчас", value: "deny_access" },
    ],
  };
  const asked = said("bot", "One thing", { cards: [card] } as Partial<BotMessage>);

  it("reads as the button did, not as its value", () => {
    expect(read(asked, said("user", "allow_access", { card_id: "access-1" }))[1]).toBe(
      "person: Разрешить",
    );
    expect(read(asked, said("user", "deny_access", { card_id: "access-1" }))[1]).toBe(
      "person: Не сейчас",
    );
    const [, row] = botRows(
      [asked, said("user", "allow_access", { card_id: "access-1" })],
      groupOf,
      taskById,
    );
    expect(row!.message.text).toBe("Разрешить");
  });

  it("is in plain words when its card is not in the chat", () => {
    expect(read(said("user", "allow_access", { card_id: "access-9" }))).toEqual(["person: Allow"]);
    expect(read(said("user", "deny_access", { card_id: "access-9" }))).toEqual(["person: Not now"]);
  });

  it("leaves the person's own words alone", () => {
    const own = said("user", "allow_access");
    expect(botRows([own], groupOf, taskById)[0]!.message).toBe(own);
  });
});

describe("what of a bot's chat is on screen", () => {
  it("the end of a task is not a line of the chat, the bot's words about it are", () => {
    expect(
      read(
        said("user", "Do it"),
        said("bot", "On it", { task_ids: ["file", "fell"] }),
        said("system", "", { task_ids: ["file"] }),
        said("system", "**Job fell**\nHTTP 502 at step 3", { task_ids: ["fell"] }),
        said("bot", "The prices are ready, the letter fell.", { task_ids: ["file", "fell"] }),
      ),
    ).toEqual(["person: Do it", "> bot: On it", "bot: The prices are ready, the letter fell."]);
  });

  it("an answer that came as words of a task stays, without the task's name on top", () => {
    expect(
      read(said("system", "**Job words**\nTwo talks today.\n\n- Prices", { task_ids: ["words"] })),
    ).toEqual(["> bot: Two talks today.\n\n- Prices"]);
  });

  it("a summary of finished tasks stays, whoever wrote it down", () => {
    const items = [{ task_id: "file", title: "Job file", state: "done" }];
    const summary = said("system", "One is ready.", {
      task_ids: ["file"],
      ...({ digest: { updated_at: AT, items } } as object),
    });
    expect(read(summary)).toEqual(["> bot: One is ready."]);
    expect(read(said("system", "One is ready.", { task_ids: ["file"] }))).toEqual([]);
  });

  it("a scheduled run, a card without words and small print keep their place", () => {
    const card = { kind: "report", id: "r", title: "Check", summary: "Green" } as const;
    expect(
      read(
        said("system", "[Task done] Job daily: Morning news", { task_ids: ["daily"] }),
        said("system", "", { cards: [card] }),
        said("system", "Scout was renamed"),
        said("system", "[Task cancelled] отменено Cancelled by user: x", { task_ids: ["gone"] }),
        said("system", "", { task_ids: ["gone"] }),
        said("system", " "),
      ),
    ).toEqual([
      "> bot: Morning news",
      "note: ",
      "caption: Scout was renamed",
      "> note: Task cancelled",
    ]);
  });
});

describe("tasks that ended in silence", () => {
  const since = Date.parse(AT) - 1_000;
  const ends = (...messages: BotMessage[]) =>
    endsWithoutWords(messages, groupOf, since).map(({ group }) => group.task.id);

  it("are found, until the bot says something about them", () => {
    const end = said("system", "", { task_ids: ["words"] });
    expect(ends(said("bot", "On it", { task_ids: ["words"] }), end)).toEqual(["words"]);
    expect(ends(end, said("bot", "Two talks today.", { task_ids: ["words"] }))).toEqual([]);
    // Something to look at and a failure are in Now: the line has them already.
    expect(ends(said("system", "", { task_ids: ["file", "fell"] }))).toEqual([]);
    // Read in the chat as they are.
    expect(ends(said("system", "Two talks today.", { task_ids: ["words"] }))).toEqual([]);
  });

  it("old ones are history", () => {
    const old = said("system", "", { task_ids: ["words"], created_at: "2026-12-20T10:00:00Z" });
    expect(ends(old)).toEqual([]);
  });
});

describe("the room between rows", () => {
  it("keeps an answer by its question and sets the next question apart", () => {
    const rows = botRows(
      [
        said("user", "How are the orders?"),
        said("bot", "Six today."),
        said("bot", "All of them are paid."),
        said("user", "And tomorrow?"),
        said("user", "Without the regulars"),
      ],
      groupOf,
      taskById,
    );
    expect(rows.map(({ kind }, index) => rowGap(rows[index - 1]?.kind, kind))).toEqual([
      "none",
      "answer",
      "more",
      "question",
      "answer",
    ]);
    expect(rowGap("bot", "caption")).toBe("aside");
    expect(rowGap("caption", "bot")).toBe("aside");
  });
});
