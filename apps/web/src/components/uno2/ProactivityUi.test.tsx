import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { AwaySummary, DeliverableItem } from "../../uno2/proactive/proactiveContract";
import type { AccountSharedBoard, BotProfile } from "../../uno2/types";
import { Menu } from "../ui/menu";
import { SharedBoardViewBody } from "./BotSharedBoardPanel";
import {
  decodeDeliverableText,
  DeliverableReaderView,
  DeliverablesShelfViewBody,
} from "./DeliverablesShelfPanel";
import { FocusModeMenuItems, FocusModeToggleView } from "./FocusModeToggle";
import {
  PROACTIVE_REASSURANCE_TEXT,
  ProactivitySettingsSection,
} from "./ProactivitySettingsSection";
import { WhileYouWereAwayStripView } from "./WhileYouWereAwayStrip";

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
}));

const SIDE_STRIPE_RE = /border-l-[2-9]|border-s-[2-9]|border-r-[2-9]|shadow-\[inset/;

const BOTS: readonly BotProfile[] = [
  {
    id: "uno-main",
    name: "Uno",
    emoji: "🧭",
    role: "Main coordinator",
    projects: ["uno-project"],
    allowed_computers: ["ephemeral"],
    model_roles: { voice: "voice", worker: "coder", distill: "distill" },
    engine: "fluid",
    created_at: "2026-12-16T08:00:00Z",
    updated_at: "2026-12-16T08:00:00Z",
  },
];

const DELIVERABLES: readonly DeliverableItem[] = [
  {
    id: "dlv-1",
    kind: "doc",
    bot_id: "uno-main",
    bot_name: "Uno",
    title: "План релиза Wave 2",
    summary: "Структура задач и проверка",
    doc_id: "doc-1",
    source: "bot_doc",
    created_at: "2026-12-16T09:00:00Z",
    reviewed: false,
  },
  {
    id: "dlv-2",
    kind: "site",
    bot_id: "uno-main",
    bot_name: "Uno",
    title: "Демо-страница",
    summary: "Опубликована на uno4.me",
    url: "https://wave2.uno4.me",
    source: "task_artifact",
    created_at: "2026-12-16T09:30:00Z",
    reviewed: true,
  },
];

function renderWithQuery(node: ReactNode): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderToStaticMarkup(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

describe("Wave 2 Proactivity & Deliverables UI", () => {
  it("renders FocusModeToggle quietly when off and with remaining time when active", () => {
    const offHtml = renderToStaticMarkup(
      <FocusModeToggleView active={false} remainingLabel={null} onSelect={() => undefined} />,
    );
    expect(offHtml).toContain('data-testid="focus-mode-toggle"');
    expect(offHtml).toContain("Фокус");
    expect(offHtml).not.toContain('data-testid="focus-mode-remaining"');
    expect(offHtml).not.toMatch(SIDE_STRIPE_RE);

    const onHtml = renderToStaticMarkup(
      <FocusModeToggleView active remainingLabel="58 мин" onSelect={() => undefined} />,
    );
    expect(onHtml).toContain('aria-pressed="true"');
    expect(onHtml).toContain("58 мин");
    expect(onHtml).not.toMatch(SIDE_STRIPE_RE);

    // Base UI error #31 regression: MenuGroupLabel MUST be wrapped in MenuGroup when rendered.
    const menuHtml = renderToStaticMarkup(
      <Menu defaultOpen>
        <FocusModeMenuItems active onSelect={() => undefined} />
      </Menu>,
    );
    expect(menuHtml).toContain('data-slot="menu-group"');
    expect(menuHtml).toContain('data-slot="menu-label"');
    expect(menuHtml).toContain("На 1 час");
    expect(menuHtml).toContain("Выключить Фокус");
  });

  it("decodes HTML entities in deliverables and renders inline report reader when doc_id/url are absent", () => {
    expect(decodeDeliverableText("Gemini &amp; Git &lt;v2&gt; &quot;OK&quot; &#39;ok&#x27;")).toBe(
      `Gemini & Git <v2> "OK" 'ok'`,
    );

    const reportItem: DeliverableItem = {
      id: "dlv-report",
      kind: "report",
      bot_id: "uno-main",
      bot_name: "Uno",
      title: "Отчёт: Gemini &amp; Git",
      summary: "Ключевые изменения &amp; итоги недели &quot;Wave 2&quot;",
      source: "task_artifact",
      created_at: "2026-12-16T10:00:00Z",
      reviewed: false,
    };

    const shelfHtml = renderWithQuery(
      <DeliverablesShelfViewBody
        items={[reportItem]}
        bots={BOTS}
        activeKind="all"
        onlyUnreviewed={false}
        onChangeKind={() => undefined}
        onToggleOnlyUnreviewed={() => undefined}
        onOpenItem={() => undefined}
        onOpenBotChat={() => undefined}
        onToggleReviewed={() => undefined}
      />,
    );
    // React escapes `&` to `&amp;` once in HTML; double-encoded `&amp;amp;` would indicate raw entity text.
    expect(shelfHtml).not.toContain("&amp;amp;");
    expect(shelfHtml).not.toContain("&amp;quot;");
    expect(shelfHtml).toContain("Отчёт: Gemini &amp; Git");

    const readerHtml = renderWithQuery(
      <DeliverableReaderView
        item={reportItem}
        botName="Uno"
        monogramBot={{ id: "uno-main", emoji: "🧭" }}
        ago="5 мин назад"
        busy={false}
        onBack={() => undefined}
        onOpenBotChat={() => undefined}
        onToggleReviewed={() => undefined}
      />,
    );
    expect(readerHtml).toContain('data-testid="deliverable-reader-dlv-report"');
    expect(readerHtml).toContain('data-testid="deliverable-reader-back"');
    expect(readerHtml).toContain("Открыть чат с Uno");
    expect(readerHtml).not.toContain("&amp;amp;");
    expect(readerHtml).not.toMatch(SIDE_STRIPE_RE);
  });

  it("renders DeliverablesShelfViewBody with kind filters and applies kind filtering cleanly", () => {
    const allHtml = renderWithQuery(
      <DeliverablesShelfViewBody
        items={DELIVERABLES}
        bots={BOTS}
        activeKind="all"
        onlyUnreviewed={false}
        onChangeKind={() => undefined}
        onToggleOnlyUnreviewed={() => undefined}
        onOpenItem={() => undefined}
        onOpenBotChat={() => undefined}
        onToggleReviewed={() => undefined}
      />,
    );
    expect(allHtml).toContain("Все");
    expect(allHtml).toContain("Доки");
    expect(allHtml).toContain("Сайты");
    expect(allHtml).toContain("Отчёты");
    expect(allHtml).toContain("Медиа");
    expect(allHtml).toContain("Код");
    expect(allHtml).toContain("План релиза Wave 2");
    expect(allHtml).toContain("Демо-страница");
    expect(allHtml).not.toMatch(SIDE_STRIPE_RE);

    const sitesOnlyHtml = renderWithQuery(
      <DeliverablesShelfViewBody
        items={DELIVERABLES}
        bots={BOTS}
        activeKind="site"
        onlyUnreviewed={false}
        onChangeKind={() => undefined}
        onToggleOnlyUnreviewed={() => undefined}
        onOpenItem={() => undefined}
        onOpenBotChat={() => undefined}
        onToggleReviewed={() => undefined}
      />,
    );
    expect(sitesOnlyHtml).toContain("Демо-страница");
    expect(sitesOnlyHtml).not.toContain("План релиза Wave 2");
  });

  it("mounts Готовое tab right alongside Приёмка in SharedBoardViewBody", () => {
    const emptyBoard: AccountSharedBoard = {
      updated_at: "2026-12-16T10:00:00Z",
      bots_count: 1,
      active_count: 0,
      waiting_review_count: 0,
      tasks: [],
      bursts: [],
    };
    const html = renderWithQuery(
      <SharedBoardViewBody
        board={emptyBoard}
        bots={BOTS}
        activeTab="deliverables"
        deliverablesCount={2}
        onChangeTab={() => undefined}
        deliverablesNode={<div data-testid="deliverables-slot">Полка Готовое</div>}
        onReturnToFocus={() => undefined}
        onOpenChat={() => undefined}
        onOpenArtifact={() => undefined}
      />,
    );
    expect(html).toContain('data-testid="right-panel-tab-review"');
    expect(html).toContain('data-testid="right-panel-tab-deliverables"');
    expect(html).toContain("Готовое");
    expect(html).toContain('data-testid="deliverables-slot"');
    expect(html).not.toMatch(SIDE_STRIPE_RE);
  });

  it("renders WhileYouWereAwayStrip only when there are updates and links to Приёмка & Готовое", () => {
    const emptyHtml = renderToStaticMarkup(
      <WhileYouWereAwayStripView
        summary={null}
        onOpenReview={() => undefined}
        onOpenDeliverables={() => undefined}
        onDismiss={() => undefined}
      />,
    );
    expect(emptyHtml).toBe("");

    const summary: AwaySummary = {
      since: "2026-12-16T07:00:00Z",
      generated_at: "2026-12-16T10:00:00Z",
      done_count: 2,
      waiting_review_count: 1,
      running_count: 0,
      new_deliverables_count: 3,
      has_updates: true,
      headline: "Пока тебя не было",
      highlights: [],
    };
    const activeHtml = renderToStaticMarkup(
      <WhileYouWereAwayStripView
        summary={summary}
        onOpenReview={() => undefined}
        onOpenDeliverables={() => undefined}
        onDismiss={() => undefined}
      />,
    );
    expect(activeHtml).toContain('data-testid="while-you-were-away-strip"');
    expect(activeHtml).toContain("Пока тебя не было:");
    expect(activeHtml).toContain('data-testid="away-open-review"');
    expect(activeHtml).toContain('data-testid="away-open-deliverables"');
    expect(activeHtml).toContain('data-testid="away-dismiss"');
    expect(activeHtml).not.toMatch(SIDE_STRIPE_RE);
  });

  it("renders ProactivitySettingsSection with controls and clear Uno AI quota reassurance badge", () => {
    const html = renderWithQuery(<ProactivitySettingsSection />);
    expect(html).toContain('data-testid="settings-proactivity-section"');
    expect(html).toContain('data-testid="proactivity-brief-hour"');
    expect(html).toContain('data-testid="proactivity-quiet-hours"');
    expect(html).toContain('data-testid="proactivity-telegram-digest"');
    expect(html).toContain('data-testid="proactivity-reassurance-badge"');
    expect(html).toContain(PROACTIVE_REASSURANCE_TEXT);
    expect(html).not.toMatch(SIDE_STRIPE_RE);
  });
});
