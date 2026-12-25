import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { BotActionShown, BotChoiceCard } from "../../uno2/types";
import { BotCards } from "./BotCards";

const LETTER = "Анна, добрый день!\n\nВ понедельник в 12:00 удобно.";
const shows: BotActionShown = {
  ask: "Отправить письмо?",
  kind: "mail",
  lang: "ru",
  rows: [
    ["Кому", "anna@kim.example"],
    ["Тема", "Созвон <в понедельник>"],
    ["Вложения", "banner.png"],
  ],
  texts: [["Текст письма", LETTER]],
};
const card = (patch: Partial<BotChoiceCard> = {}): BotChoiceCard => ({
  kind: "choice",
  id: "letter",
  question: "Отправить письмо?\nКому: anna@kim.example",
  options: [
    {
      label: "Разрешить один раз",
      description: "Действует 30 минут",
      value: "approve_connector_action",
      recommended: true,
    },
    { label: "Отклонить", value: "deny_connector_action" },
  ],
  meta: { kind: "connector_approval", shows },
  ...patch,
});
const draw = (one: BotChoiceCard, personal = false) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <BotCards cards={[one]} personal={personal} onChoose={async () => {}} />
    </QueryClientProvider>,
  );

describe("the card of what a service will do", () => {
  it("has the fields, the whole text and the person's own buttons", () => {
    const html = draw(card());
    for (const part of ["Отправить письмо?", "Кому", "banner.png", LETTER, "Разрешить один раз"])
      expect(html).toContain(part);
    expect(html).toContain("Созвон &lt;в понедельник&gt;");
    expect(html).not.toContain("Recommended");
    expect(html.match(/anna@kim\.example/g)).toHaveLength(1);
  });

  it("keeps every letter of a long text and says that it is folded", () => {
    const long = `${"Строка письма.\n".repeat(60)}Последняя строка.`;
    const html = draw(
      card({ meta: { shows: { ...shows, texts: [["Текст письма", long]] } } }),
    );
    expect(html).toContain(long);
    expect(html).toContain("Показать целиком");
    expect(draw(card())).not.toContain("Показать целиком");
  });

  it("is the same when the question is shown once more", () => {
    const { meta: _meta, ...again } = card({ shows });
    expect(draw(again)).toContain('data-testid="action-shown"');
  });

  it("is one line with whom it went to when answered", () => {
    const html = draw(card({ selected: "approve_connector_action" }));
    expect(html).toContain("Отправить письмо? Кому: anna@kim.example");
    expect(html).toContain("Подробнее");
  });

  it("is read in words without the parts, and on a personal message", () => {
    const plain = draw(card({ meta: { kind: "connector_approval" } }));
    expect(plain).not.toContain('data-testid="action-shown"');
    expect(plain).toContain("Кому: anna@kim.example");
    expect(draw(card(), true)).not.toContain('data-testid="action-shown"');
  });
});
