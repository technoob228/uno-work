import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { BotMessage } from "../../uno2/types";

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("../chat/MessageCopyButton", () => ({
  MessageCopyButton: (props: { text: string }) => <i data-copy={props.text} />,
}));

const { MessageItem } = await import("./BotMessageItem");

const later = async () => undefined;
const actions = {
  onChoose: later,
  onSendPrompt: later,
  onOpenDoc: () => undefined,
  onOpenTask: () => undefined,
};

function draw(text: string, more: object = {}, props: object = {}): string {
  const message = {
    seq: 1,
    id: "m1",
    sender: "bot",
    text,
    created_at: "2026-12-22T10:00:00Z",
    ...more,
  } as BotMessage;
  return renderToStaticMarkup(
    <MessageItem
      message={message}
      kind="bot"
      words={text}
      actions={actions}
      taskById={new Map()}
      openDocId={null}
      botId="b"
      {...props}
    />,
  );
}

const count = (html: string, what: string) => html.split(what).length - 1;
/** What is read, without what Copy holds. */
const seen = (html: string) => html.replace(/<i data-copy="[^"]*">/g, "");
const WHY =
  "чтобы работать на «demo-work», мне нужно твоё разрешение выполнять там команды. Попроси меня об этой работе в чате";

describe("an answer the service has added its lines to", () => {
  const own = "Картинки готовы. Остальное встало.";
  const text = `${own}\n\nЕщё в работе: Плакат.\nСделано не всё: Проверить оплату - ${WHY}.\nНе вышло: Цены в меню - ${WHY}.\nНе вышло: Адреса - ${WHY}.`;

  it.each([
    ["said to be so", { own }],
    ["of an older service", {}],
  ])("is a list with the reason said once: %s", (_what, more) => {
    const html = seen(draw(text, more));
    expect(html).toContain("bot-work-notes");
    expect(count(html, "мне нужно твоё разрешение")).toBe(1);
    for (const name of ["Плакат", "Проверить оплату", "Цены в меню", "Адреса"]) {
      expect(html).toContain(`>${name}</span>`);
    }
    expect(count(html, ">Не вышло</dt>")).toBe(1);
  });

  it("has two tasks of one name as two", () => {
    const twice = `${own}\n\nНе вышло: Письмо - ${WHY}.\nНе вышло: Письмо - ${WHY}.`;
    expect(count(seen(draw(twice, { own })), '>Письмо</span>')).toBe(2);
  });

  it("is copied as it came", () => {
    const copied = /data-copy="([^"]*)"/.exec(draw(text, { own }))?.[1];
    expect(copied).toBe(text);
  });
});

describe("a summary of tasks in one message", () => {
  const digest = {
    items: [
      { task_id: "a", title: "Price page", state: "done", line: "12 loaves" },
      { task_id: "b", title: "Letter", state: "failed", line: "The list did not open" },
    ],
  };
  const text =
    "One is ready.\n\n- **Done:** Price page. 12 loaves\n- **Failed:** Letter\n\nTry again?";

  it("is rows that open their tasks, and the words round them stay", () => {
    const taskById = new Map([["a", { id: "a" }]]);
    const html = seen(draw(text, { digest }, { taskById }));
    expect(html).toContain('data-testid="bot-digest-a"');
    // A task the panel does not have is only read.
    expect(html).not.toContain('data-testid="bot-digest-b"');
    for (const words of ["One is ready.", "Try again?", "Price page", "The list did not open"]) {
      expect(count(html, words)).toBe(1);
    }
  });

  it("says a reason once for all the tasks that share it, and each name opens its own", () => {
    const why = "The test server does not answer";
    const names = ["Letter", "Banner", "Review"];
    const items = names.map((title) => ({ task_id: title, title, state: "failed", line: why }));
    const said = `3 of 3 didn't work out.\n\n- It didn't work out: **${names.join(", ")}** - the test server does not answer`;
    const taskById = new Map(names.map((id) => [id, { id }]));
    const html = seen(draw(said, { own: "", digest: { items } }, { taskById }));
    expect(count(html, "<li ")).toBe(1);
    expect(count(html.toLowerCase(), why.toLowerCase())).toBe(1);
    for (const name of names) expect(html).toContain(`data-testid="bot-digest-${name}"`);
  });

  it("keeps a link of the service's list, which its line has no room for", () => {
    const items = [
      { task_id: "a", title: "Price page", state: "done", line: "Three plans. Pricing" },
      { task_id: "b", title: "Letter", state: "done", line: "Sent" },
    ];
    const list =
      "- **Price page**: three plans. [Pricing](https://example.com/p)\n- **Letter**: sent";
    const html = seen(draw(`All 2 are ready.\n\n${list}`, { own: "", digest: { items } }));
    expect(html).toContain('href="https://example.com/p"');
    expect(count(html, "three plans")).toBe(1);
    expect(html).not.toContain("Three plans. Pricing");
  });

  it("of a hundred tasks says how many are folded", () => {
    const items = Array.from({ length: 100 }, (_, index) => ({
      task_id: `t${index}`,
      title: `Check ${index}`,
      state: index === 60 ? "needs_you" : "done",
      line: `${index} loaves`,
    }));
    const html = seen(draw("Most of them are fine.", { digest: { items } }));
    expect(count(html, "<li ")).toBe(13);
    expect(html).toContain("Check 60");
    expect(html).toContain("Show 87 more");
    // All of them at work are one row of names.
    const working = items.map((item) => ({ ...item, state: "working", line: undefined }));
    const one = seen(draw("Working.", { digest: { items: working } }));
    expect(count(one, "<li ")).toBe(1);
    expect(one.replace(/<[^>]*>/g, "")).toContain("Check 4, Check 5 and 94 more");
  });

  it("long names of one row stand each on its own line, without commas between them", () => {
    const names = ["Rename the photos of the winter catalogue", "Letter"];
    const items = names.map((title) => ({ task_id: title, title, state: "working" }));
    const html = seen(draw("Working.", { digest: { items } }));
    expect(count(html, "<li ")).toBe(1);
    expect(html).toContain(">Letter<");
    expect(html).not.toContain(", ");
  });

  it("without them it is the text as it came", () => {
    const html = seen(draw(text));
    expect(html).not.toContain("bot-digest");
    expect(count(html, "<li>")).toBe(2);
  });
});

describe("the bot's own words", () => {
  it("keep their line breaks", () => {
    expect(count(draw("Сегодня:\nшесть заказов\nвсе оплачены"), "<br/>")).toBe(2);
    expect(count(draw("```\na\nb\n```"), "<br/>")).toBe(0);
  });
});

describe("the bot's face beside an answer", () => {
  const speaker = { name: "Scout", face: { kind: "avatar", avatar: "tide" } };

  it("stands where the bot begins to speak, with its name for who can't see it", () => {
    const html = draw("Six orders today.", {}, { speaker });
    expect(html).toContain('data-testid="bot-face"');
    expect(html).toContain('data-state="rest"');
    expect(html).toContain(">Scout</span>");
    expect(draw("All of them are paid.")).not.toContain("bot-face");
  });

  it("is there before the words are, and an answer on its way has no time and no Copy yet", () => {
    const coming = draw("", {}, { speaker, live: "thinking" });
    expect(coming).toContain('data-state="thinking"');
    expect(coming).toContain('title="Thinking"');
    const writing = draw("Six ord", {}, { speaker, live: "writing" });
    expect(writing).toContain('data-state="writing"');
    expect(writing).not.toContain("data-copy");
    expect(writing).not.toContain("bot-message-route");
  });
});
