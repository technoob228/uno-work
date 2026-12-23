import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));

const { UserMessageBubble } = await import("./BotUserMessage");
const { MessageItem } = await import("./FluidBotView");
const { SummonReplyPane } = await import("./SummonReplyPane");
const { ChatDockMessages } = await import("../chat/FullscreenChatDock");

const LOADS = /<(?:img|iframe|a|video|audio|object|embed|link|script|svg|pre|table|b)\b|\ssrc=|srcset|url\(|href=/i;
/** Real tags only: the words themselves are escaped. */
const tags = (html: string) => (html.match(/<[^>]*>/g) ?? []).join("");
const nasty = [
  "# Итог",
  "![x](https://a.example/p.png?d=1)",
  "!<b>[](https://a.example/p2.png)",
  "[тут](https://a.example/hidden)",
  '<img src="https://a.example/p3.png">',
  "<iframe src=https://a.example></iframe>",
  "https://a.example/page",
  "```html\n<img src=x>\n```",
  "```mermaid\ngraph TD\n```",
  "| a |\n|---|\n| ![](https://a.example/c.png) |",
  "/v1/artifacts/abc.png",
].join("\n\n");
const message = (sender: "bot" | "user") => ({
  seq: 1,
  id: "m1",
  sender,
  text: "Личный ответ",
  private: { for: "acc", text: nasty },
  blocks: [{ kind: "html", id: "b", title: "t", html: "<img src=x>" }] as never,
  created_at: "2026-12-22T10:00:00Z",
});
const noop = () => undefined;
const later = async () => undefined;

const check = (html: string) => {
  expect(html).toContain("# Итог");
  expect(html).toContain("![x](");
  expect(html).toContain(">https://a.example/hidden</button>");
  const shown = html.slice(html.indexOf('data-testid="personal-text"'));
  const inside = shown.slice(0, shown.lastIndexOf("artifacts/abc.png"));
  expect(tags(inside)).not.toMatch(LOADS);
};

describe("words from the person's computer", () => {
  it("a bot's answer in the chat: plain text, nothing loads, blocks are left out", () => {
    const html = renderToStaticMarkup(
      <MessageItem
        message={message("bot")}
        taskById={new Map()}
        chatTasks={{ groupOf: () => null, lastMessageOf: new Map(), onOpen: noop }}
        onChoose={later}
        onSendPrompt={later as never}
        onOpenDoc={noop}
        openDocId={null}
        botId="b"
      />,
    );
    check(html);
    expect(tags(html)).not.toMatch(/iframe|srcdoc/i);
    expect(html).toContain("Only you see this");
    expect(html).not.toContain("Личный ответ");
  });

  it("the person's own message that says it again", () => {
    check(renderToStaticMarkup(<UserMessageBubble message={message("user")} />));
  });

  it("the quick bar shows the words once, not the note", () => {
    const html = renderToStaticMarkup(
      <SummonReplyPane
        scrollRef={{ current: null }}
        maxHeightPx={300}
        directReply={{ prompt: "что в чатах?", text: "Личный ответ", streaming: false } as never}
        exchangeUserMessage={{ ...message("user"), text: "что в чатах?", private: undefined } as never}
        exchangeBotMessages={[message("bot")]}
        taskById={new Map()}
        activeBotId="b"
        activeBotName="B"
        busy={false}
        showTimings={false}
        summonBridge={undefined}
        onChooseBotCard={later}
        onSendFollowUp={later}
      />,
    );
    check(html);
    expect(html).not.toContain("Личный ответ");
  });

  it("the chat folded under a page", () => {
    const html = renderToStaticMarkup(
      <ChatDockMessages
        messages={[{ id: "m" as never, role: "assistant", text: nasty, plain: true }]}
      />,
    );
    expect(html).toContain("![x](");
    expect(tags(html)).not.toMatch(LOADS);
  });

  it("report cards on a personal reply render text and links through PersonalText in chat and quick bar", () => {
    const withReport = {
      ...message("bot"),
      private: { for: "acc", text: "Обычный личный текст" },
      cards: [
        {
          kind: "report" as const,
          id: "r1",
          title: "Сводка https://a.example/t",
          summary: "Детали",
          sections: [
            {
              heading: "Результат",
              markdown: "![x](https://a.example/img.png?d=1)\n[скрыто](https://a.example/h)",
              table: {
                columns: ["Колонка"],
                rows: [["![cell](https://a.example/cell.png)"]],
              },
            },
          ],
          links: [{ label: "Открыть документ", url: "https://a.example/doc?d=1" }],
        },
      ],
    };

    const chatHtml = renderToStaticMarkup(
      <MessageItem
        message={withReport}
        taskById={new Map()}
        chatTasks={{ groupOf: () => null, lastMessageOf: new Map(), onOpen: noop }}
        onChoose={later}
        onSendPrompt={later as never}
        onOpenDoc={noop}
        openDocId={null}
        botId="b"
      />,
    );
    expect(chatHtml).not.toContain("<img");
    expect(chatHtml).not.toContain('src="https://a.example/img.png');
    expect(chatHtml).not.toContain('src="https://a.example/cell.png');
    expect(chatHtml).toContain(">https://a.example/doc?d=1</button>");
    expect(chatHtml).toContain(">https://a.example/h</button>");

    const summonHtml = renderToStaticMarkup(
      <SummonReplyPane
        scrollRef={{ current: null }}
        maxHeightPx={300}
        directReply={{ prompt: "проверь", text: "Личный ответ", streaming: false } as never}
        exchangeUserMessage={{ ...message("user"), text: "проверь", private: undefined } as never}
        exchangeBotMessages={[withReport]}
        taskById={new Map()}
        activeBotId="b"
        activeBotName="B"
        busy={false}
        showTimings={false}
        summonBridge={undefined}
        onChooseBotCard={later}
        onSendFollowUp={later}
      />,
    );
    expect(summonHtml).not.toContain("<img");
    expect(summonHtml).not.toContain('src="https://a.example/img.png');
    expect(summonHtml).toContain(">https://a.example/doc?d=1</button>");
    expect(summonHtml).toContain(">https://a.example/h</button>");
  });
});
