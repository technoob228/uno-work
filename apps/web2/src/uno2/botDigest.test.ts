import { describe, expect, it } from "vitest";

import { digestAtAGlance, digestView, messageDigest } from "./botDigest";
import type { BotMessage } from "./types";

const message = (digest: unknown) => ({ id: "m", digest }) as unknown as BotMessage;
const item = (title: string, state: string, line?: string) => ({
  task_id: `t-${title}`,
  title,
  state,
  ...(line ? { line } : {}),
});
/** A row as one line: `failed Letter, Banner: no network`. */
const read = ({ rows }: ReturnType<typeof digestView>) =>
  rows.map(
    ({ state, items, line, linked }) =>
      `${state} ${items.map(({ title }) => title).join(", ")}: ${linked ?? line}`,
  );

describe("a summary as the bot service writes it", () => {
  const items = [
    item("Вход", "needs_you", "Разреши выполнять команды на «demo-work»"),
    item("Оплата", "needs_you", "Разреши выполнять команды на «demo-work»"),
    item("Скидки", "needs_you", "С какого числа?"),
    item("Страница цен", "done", "Собрана, три тарифа. Pricing page"),
    item("Сверка счетов", "done", "Всё сошлось"),
    item("Письмо клиентам", "failed", "Сервер проверок не отвечает"),
    item("Баннер", "failed", "Сервер проверок не отвечает"),
    item("Карта сайта", "failed", "Нет доступа к папке public"),
    item("Обзор цен", "working"),
    item("Тесты оплаты", "working"),
  ];
  const gist = "Нужен твой ответ по 3 из 10, готово 2, не вышло 3, в работе 2.";
  const list = [
    "- Ждёт твоего нажатия (Разреши выполнять команды на «demo-work»): **Вход, Оплата**",
    "- Ждёт твоего ответа: **Скидки**",
    "- **Страница цен**: собрана, три тарифа. [Pricing page](https://example.com/pull/12)",
    "- **Сверка счетов**: Всё сошлось",
    "- Не вышло: **Письмо клиентам, Баннер** - сервер проверок не отвечает",
    "- Не вышло: **Карта сайта** - нет доступа к папке public",
    "- В работе: **Обзор цен, Тесты оплаты**",
  ].join("\n");

  it("says a reason once for all who share it, and keeps the link of a result", () => {
    const view = digestView(message({ items }), `${gist}\n\n${list}`, "");
    expect(view.words).toBe(gist);
    expect(read(view)).toEqual([
      "needs_you Вход, Оплата: Разреши выполнять команды на «demo-work»",
      "needs_you Скидки: С какого числа?",
      "done Страница цен: собрана, три тарифа. [Pricing page](https://example.com/pull/12)",
      "done Сверка счетов: Всё сошлось",
      "failed Письмо клиентам, Баннер: Сервер проверок не отвечает",
      "failed Карта сайта: Нет доступа к папке public",
      "working Обзор цен, Тесты оплаты: ",
    ]);
  });

  it("leaves the bot's own words whole, a list in them too", () => {
    const own =
      "Две страницы готовы. Решить тебе:\n- **Страница цен**: публикуем?\n- Баннер: рисуем заново?";
    const view = digestView(message({ items }), `${gist}\n\n${own}\n\n${list}`, own);
    expect(view.words).toBe(`${gist}\n\n${own}`);
    expect(view.rows).toHaveLength(7);
  });

  it("leaves a line that names a task the rows don't have", () => {
    const more = "- Не вышло: **Баннер, Отзывы** - сервер проверок не отвечает";
    const view = digestView(message({ items }), `${gist}\n\n${list}\n${more}`, "");
    expect(view.words).toBe(`${gist}\n\n${more}`);
  });
});

describe("a summary of any other shape", () => {
  const items = [
    item("Price page", "done", "12 loaves"),
    item("Letter", "failed"),
    item("Opening day", "needs_you", "Friday or now?"),
  ];

  it("reads tasks and leaves out what it can't", () => {
    const odd = [null, { title: "no id" }, { task_id: "d", title: "New", state: "dreaming" }];
    const digest = { updated_at: "x", items: [...items, ...odd] };
    expect(
      messageDigest(message(digest)).map(({ title, state, line }) => [title, state, line]),
    ).toEqual([
      ["Price page", "done", "12 loaves"],
      ["Letter", "failed", ""],
      ["Opening day", "needs_you", "Friday or now?"],
      ["New", null, ""],
    ]);
    for (const none of [undefined, null, "text", { items: "x" }, []]) {
      expect(messageDigest(message(none))).toEqual([]);
      expect(digestView(message(none), "- Letter", null)).toEqual({ words: "- Letter", rows: [] });
    }
  });

  it("does not say twice what the rows say, and loses nothing else", () => {
    const text = [
      "Two things are ready.",
      "",
      "- **Done:** Price page. 12 loaves",
      "- **Didn't work out:** «Letter»",
      "- Opening day: Friday or now?",
      "- One more thing about the oven",
      "- Should I publish the price page today?",
      "- Letters to regulars go out on Monday",
      "",
      "Shall I go on with the Letter tomorrow?",
    ].join("\n");
    expect(digestView(message({ items }), text, null).words).toBe(
      [
        "Two things are ready.",
        "",
        "- One more thing about the oven",
        "- Should I publish the price page today?",
        "- Letters to regulars go out on Monday",
        "",
        "Shall I go on with the Letter tomorrow?",
      ].join("\n"),
    );
  });

  it("may be of any length: a long one is folded, what needs the person never is", () => {
    const many = (count: number, states: Record<number, string> = {}) =>
      digestView(
        message({
          items: Array.from({ length: count }, (_, index) =>
            item(`Check ${index}`, states[index] ?? "done", `${index} loaves`),
          ),
        }),
        "",
        null,
      ).rows;
    expect(many(1000)).toHaveLength(1000);
    expect(digestAtAGlance(many(14))).toHaveLength(14);
    expect(digestAtAGlance(many(1000))).toHaveLength(12);
    const late = digestAtAGlance(many(100, { 70: "needs_you", 90: "failed", 95: "working" }));
    expect(late.slice(12).map((row) => row.items[0]!.title)).toEqual(["Check 70", "Check 90"]);
  });
});
