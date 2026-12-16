import { describe, expect, it, vi } from "vitest";

import { createDemoFluidBotsStore } from "../fluidBotsDemo";
import { createProactiveClient } from "./proactiveClient";
import {
  type DeliverableItem,
  filterDeliverables,
  focusPresetToRequest,
  formatAwayCompactSummary,
  formatFocusRemaining,
  inferDeliverableKindFromUrl,
  isFocusModeActive,
  isTraceOrLogUrl,
} from "./proactiveContract";

const SAMPLE_ITEMS: readonly DeliverableItem[] = [
  {
    id: "d1",
    kind: "doc",
    bot_id: "cooper",
    bot_name: "Cooper",
    title: "Q1 Product Spec",
    summary: "Detailed roadmap doc",
    doc_id: "doc-1",
    source: "bot_doc",
    created_at: "2026-12-16T08:00:00Z",
    updated_at: "2026-12-16T09:00:00Z",
    reviewed: false,
  },
  {
    id: "d2",
    kind: "site",
    bot_id: "uno",
    bot_name: "Uno",
    title: "Landing preview",
    summary: "Published on uno4.me",
    url: "https://demo.uno4.me",
    source: "task_artifact",
    created_at: "2026-12-16T10:00:00Z",
    reviewed: true,
  },
  {
    id: "d3",
    kind: "code",
    bot_id: "cooper",
    bot_name: "Cooper",
    title: "Wave 2 PR",
    summary: "Added onboarding tests",
    url: "https://github.com/uno/uno-work-app/pull/42",
    source: "task_artifact",
    created_at: "2026-12-16T11:00:00Z",
    reviewed: false,
  },
];

describe("Proactivity contract & client", () => {
  it("computes Focus mode active state, remaining labels, and preset payloads", () => {
    const now = Date.parse("2026-12-16T10:00:00Z");
    expect(isFocusModeActive("2026-12-16T10:45:00Z", now)).toBe(true);
    expect(isFocusModeActive("2026-12-16T09:59:00Z", now)).toBe(false);
    expect(formatFocusRemaining("2026-12-16T10:45:00Z", now)).toBe("45 мин");
    expect(formatFocusRemaining("2026-12-16T12:00:00Z", now)).toBe("2 ч");
    expect(formatFocusRemaining("2026-12-17T10:00:00Z", now)).toBe("до выключения");

    expect(focusPresetToRequest("1h")).toEqual({ enabled: true, minutes: 60 });
    expect(focusPresetToRequest("2h")).toEqual({ enabled: true, minutes: 120 });
    expect(focusPresetToRequest("off")).toEqual({ enabled: false });
  });

  it("filters deliverables by kind, reviewed state, bot, and query newest-first", () => {
    const all = filterDeliverables(SAMPLE_ITEMS);
    expect(all.items.map((i) => i.id)).toEqual(["d3", "d2", "d1"]);
    expect(all.unreviewed_count).toBe(2);

    const onlyCode = filterDeliverables(SAMPLE_ITEMS, { kind: "code" });
    expect(onlyCode.items.map((i) => i.id)).toEqual(["d3"]);

    const onlyUnreviewed = filterDeliverables(SAMPLE_ITEMS, { reviewed: false });
    expect(onlyUnreviewed.items.map((i) => i.id)).toEqual(["d3", "d1"]);

    const searched = filterDeliverables(SAMPLE_ITEMS, { q: "roadmap" });
    expect(searched.items.map((i) => i.id)).toEqual(["d1"]);
  });

  it("infers deliverable kinds from URLs and formats compact Away summary", () => {
    expect(inferDeliverableKindFromUrl("https://github.com/org/repo/pull/1")).toBe("code");
    expect(inferDeliverableKindFromUrl("https://cdn.example.com/screen/demo.webm")).toBe("media");
    expect(inferDeliverableKindFromUrl("https://site.uno4.me")).toBe("site");
    expect(inferDeliverableKindFromUrl("https://files.uno4.me/report.pdf")).toBe("doc");
    expect(isTraceOrLogUrl("/v1/bots/x/traces/t1.json")).toBe(true);
    expect(isTraceOrLogUrl("https://site.uno4.me")).toBe(false);

    expect(
      formatAwayCompactSummary({
        done_count: 0,
        waiting_review_count: 0,
        new_deliverables_count: 0,
      }),
    ).toBeNull();
    expect(
      formatAwayCompactSummary({
        done_count: 2,
        waiting_review_count: 1,
        new_deliverables_count: 3,
      }),
    ).toBe("2 готово · 1 ждёт приёмки · 3 на полке «Готовое»");
  });

  it("talks to live uno-proactive endpoints when configured", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/v1/proactive/focus")) {
        return new Response(
          JSON.stringify({
            settings: {
              enabled: true,
              primary_bot_id: "cooper",
              timezone: "UTC",
              morning_brief_hour: 9,
              morning_brief_minute: 0,
              quiet_hours: { start: "22:30", end: "08:30" },
              focus_mode_until: "2026-12-16T11:00:00Z",
              max_interrupts_per_day: 4,
              background_model: "uno/fast",
              telegram_brief_enabled: false,
              updated_at: "2026-12-16T10:00:00Z",
            },
            focus_mode: { active: true, until: "2026-12-16T11:00:00Z" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/v1/deliverables")) {
        return new Response(
          JSON.stringify({
            items: SAMPLE_ITEMS,
            total: 3,
            unreviewed_count: 2,
            by_kind: { doc: 1, site: 1, report: 0, media: 0, code: 1 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    }) as unknown as typeof fetch;

    const client = createProactiveClient({
      baseUrl: "https://proactive.uno4.me",
      fetchImpl,
    });

    const focus = await client.setFocusMode({ enabled: true, minutes: 60 });
    expect(focus.source).toBe("live");
    expect(focus.focus_mode.active).toBe(true);

    const shelf = await client.listDeliverables();
    expect(shelf.source).toBe("live");
    expect(shelf.items).toHaveLength(3);
  });

  it("degrades silently to fallback when uno-proactive returns 404 or is offline", async () => {
    const failingFetch = vi.fn(
      async () => new Response("Not Found", { status: 404 }),
    ) as unknown as typeof fetch;
    const demoBots = createDemoFluidBotsStore();
    const bots = await demoBots.listBots();
    await demoBots.createDoc(bots[0]!.id, {
      title: "Architecture Brief",
      kind: "markdown",
      content: "Summary content",
    });

    const nowMs = Date.parse("2026-12-16T10:00:00Z");
    const client = createProactiveClient({
      baseUrl: "https://offline.uno4.me",
      fetchImpl: failingFetch,
      botsClient: demoBots,
      now: () => nowMs,
    });

    // Focus toggle works silently in fallback mode
    const focus = await client.setFocusMode({ enabled: true, minutes: 120 });
    expect(focus.source).toBe("fallback");
    expect(focus.focus_mode.active).toBe(true);
    expect(focus.focus_mode.until).toBe("2026-12-16T12:00:00.000Z");

    // Away summary silently returns null on 404 without throwing
    expect(await client.getAwaySummary("2026-12-16T08:00:00Z")).toBeNull();

    // Deliverables shelf aggregates from Fluid Bots cleanly
    const shelf = await client.listDeliverables();
    expect(shelf.source).toBe("fallback");
    expect(shelf.items.some((i) => i.title === "Architecture Brief")).toBe(true);
  });
});
