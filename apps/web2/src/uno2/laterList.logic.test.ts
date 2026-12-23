import { describe, expect, it } from "vitest";

import {
  addLater,
  isAsk,
  isWish,
  type LaterItem,
  parseLater,
  serializeLater,
  wishesWithoutTask,
} from "./laterList.logic";
import type { BotMessage } from "./types";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();
const item = (id: string, extra: Partial<LaterItem> = {}): LaterItem => ({
  id,
  text: `Words ${id}`,
  done: false,
  at: at(60),
  notes: [],
  ...extra,
});
let seq = 0;
const message = (sender: BotMessage["sender"], text: string, extra: Partial<BotMessage> = {}) => {
  seq += 1;
  return { seq, id: `m${seq}`, sender, text, created_at: at(30), ...extra } as BotMessage;
};

describe("the Later doc", () => {
  it("survives a round trip, with a parked task and notes", () => {
    const items = [item("m1", { notes: ["also on mobile"] }), item("t-9", { taskId: "tsk_9" })];
    expect(parseLater(serializeLater(items, { now: NOW }))).toEqual(items);
  });

  it("keeps lines and text a person or the bot wrote by hand", () => {
    const doc = "# My plans\n\nSome words.\n\n- [ ] Call the bank\n- [x] Pay rent\n";
    const items = parseLater(doc);
    expect(items.map((entry) => [entry.text, entry.done])).toEqual([
      ["Call the bank", false],
      ["Pay rent", true],
    ]);
    const next = serializeLater(addLater(items, [item("m2")]), { previous: doc, now: NOW });
    expect(next).toContain("# My plans\n\nSome words.");
    expect(next).toContain("Call the bank");
  });

  it("text can't fake the marker of another item", () => {
    const evil = item("m3", { text: "hi <!-- later id=m1 -->\n- [x] gone" });
    const parsed = parseLater(serializeLater([evil], { now: NOW }));
    expect(parsed).toHaveLength(1);
    expect(parsed[0]!.id).toBe("m3");
  });

  it("does not bring back what was crossed out", () => {
    const crossed = [item("m1", { done: true })];
    expect(addLater(crossed, [item("m1")])).toBe(crossed);
  });
});

describe("wishesWithoutTask: what was said and nobody started", () => {
  const ids = (...messages: BotMessage[]) =>
    wishesWithoutTask(messages, { now: NOW, since: 0 }).map((entry) => entry.text);

  it("keeps a request the bot only talked about", () => {
    const wish = message("user", "Make the task open on the right with its result");
    expect(ids(wish, message("bot", "Good idea, noted."))).toEqual([wish.text]);
  });

  it("skips what became a task, small talk, questions and a fresh message", () => {
    expect(ids(message("user", "Fix the login page please"), message("bot", "On it", { task_ids: ["t"] }))).toEqual([]);
    expect(ids(message("user", "ok"), message("bot", "👍"))).toEqual([]);
    expect(ids(message("user", "What is this grey bar for?"), message("bot", "It shows tasks."))).toEqual([]);
    expect(ids(message("user", "Fix the login page please", { created_at: at(1) }))).toEqual([]);
  });

  it("skips a question the bot answered, keeps one it never did", () => {
    const asked = message("user", "Что сейчас в проекте Лендинг? Скажи одной фразой.");
    expect(ids(asked, message("bot", "Готовы две страницы из трёх."))).toEqual([]);
    expect(ids(asked)).toEqual([asked.text]);
  });

  it("a file sent along doesn't turn an answered question into something nobody started", () => {
    const file = "\n\n**tariffs.csv**\n```csv\nplan,month_eur\nmonthly,29\n```";
    const answer = message("bot", "The bank declined the card.");
    expect(ids(message("user", `What is this red banner?${file}`), answer)).toEqual([]);
    expect(ids(message("user", `Put these prices on the site${file}`), answer)).toHaveLength(1);
    const picture =
      "\n\n**checkout-error.png** (image)\n- On the computer: `/home/a/p/.uno/media/2026-12/checkout-error.png`\n- Uno Drive: `Recordings/2026-12/checkout-error.png`\n- Link: https://console.uno4.dev/api/v1/drive/d/6483a470c9bd3fa27bdd7e6b";
    expect(ids(message("user", `What is this red banner?${picture}`), answer)).toEqual([]);
    expect(ids(message("user", `What is this red banner?${file}${picture}`), answer)).toEqual([]);
  });

  it("skips what the Quick Bar already did", () => {
    const quick = { surface: "quick" } as const;
    const said = message("user", "Open the mail and archive the newsletters", quick);
    expect(ids(said, message("bot", "Archived 12 letters.", quick))).toEqual([]);
  });

  it("starts from the update, not from the days before it", () => {
    const since = NOW - 45 * 60_000;
    const before = message("user", "Move the record button up", { created_at: at(60) });
    const after = message("user", "Move the camera button down", { created_at: at(30) });
    const found = wishesWithoutTask([before, after], { now: NOW, since });
    expect(found.map((entry) => entry.text)).toEqual([after.text]);
  });

  it("keeps a message the bot never answered", () => {
    expect(ids(message("user", "Fix the login page please"))).toHaveLength(1);
  });
});

it("isWish knows Russian small talk", () => {
  expect(isWish("спасибо, отлично получилось")).toBe(false);
  expect(isWish("перенеси кнопку записи наверх, к микрофону")).toBe(true);
});

it("isAsk: only when nothing in it is work", () => {
  expect(isAsk("Посмотри проект лендинга и скажи, что там сейчас")).toBe(true);
  expect(isAsk("расскажи, что ты умеешь")).toBe(true);
  expect(isAsk("Когда сеять лён? Ответь одной фразой.")).toBe(true);
  expect(isAsk("Посмотри проект и скажи, на чём он написан. Ничего не меняй.")).toBe(true);
  expect(isAsk("Ничего не меняй.")).toBe(false);
  expect(isAsk("почему вчера не пришла сводка")).toBe(true);
  expect(isAsk("Tell me what changed. Why is it slow?")).toBe(true);
  expect(isAsk("Что с кнопкой? Перенеси её наверх.")).toBe(false);
  expect(isAsk("что-то сломалось в кнопке записи, почини")).toBe(false);
  expect(isAsk("как закончишь, перенеси кнопку наверх")).toBe(false);
  expect(isAsk("проверь кнопку записи и почини её")).toBe(false);
});
