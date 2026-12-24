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

function draw(text: string, more: object = {}): string {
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
      expect(html).toContain(`<span class="block">${name}</span>`);
    }
    expect(count(html, ">Не вышло</dt>")).toBe(1);
  });

  it("is copied as it came", () => {
    const copied = /data-copy="([^"]*)"/.exec(draw(text, { own }))?.[1];
    expect(copied).toBe(text);
  });
});

describe("the bot's own words", () => {
  it("keep their line breaks", () => {
    expect(count(draw("Сегодня:\nшесть заказов\nвсе оплачены"), "<br/>")).toBe(2);
    expect(count(draw("```\na\nb\n```"), "<br/>")).toBe(0);
  });
});
