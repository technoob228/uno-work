import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { parseBotInline, parseBotMarkdown, safeImageSrc } from "../../uno2/botMarkdown";
import type { BotBlock, BotReportCard } from "../../uno2/types";
import { BotCards } from "./BotCards";
import { BotComposer } from "./BotComposer";
import {
  artifactMetaLine,
  BotDynamicBlocks,
  clampHtmlBlockHeight,
  formatFormSubmission,
  HTML_BLOCK_MAX_HEIGHT,
  HTML_BLOCK_MIN_HEIGHT,
} from "./BotDynamicBlocks";
import { BotMessageContent } from "./BotMessageContent";
import { getSharedFluidBotsClient } from "../../uno2/fluidBotsClient";
import { uno2QueryKeys } from "../../uno2/useUno2Data";
import { resetWorkspaceUiStoreForTests, useWorkspaceUiStore } from "../../uno2/workspaceUiStore";

// The sandboxed page reads the app's theme colors from the live DOM.
vi.mock("../../hooks/useHtmlRenderTheme", async () => {
  const { HTML_RENDER_DEFAULT_FONTS, htmlRenderTheme } = await import("@t3tools/shared/htmlRender");
  const { UNO_LIGHT_THEME_COLORS } = await import("@t3tools/shared/themePalettes");
  return {
    useHtmlRenderTheme: () =>
      htmlRenderTheme(UNO_LIGHT_THEME_COLORS, "light", HTML_RENDER_DEFAULT_FONTS),
  };
});

const html = (node: ReactNode, client: QueryClient = new QueryClient()) =>
  renderToStaticMarkup(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
const SIDE_STRIPE = /border-l-[2-9]|border-s-[2-9]|shadow-\[inset/;

describe("bot Markdown: tables and images", () => {
  it("parses a GFM table with alignment", () => {
    const blocks = parseBotMarkdown("| Day | Replies |\n|:--|--:|\n| Mon | 12 |\n| Tue | 30 |");
    expect(blocks).toEqual([
      {
        kind: "table",
        headers: ["Day", "Replies"],
        alignments: ["left", "right"],
        rows: [
          ["Mon", "12"],
          ["Tue", "30"],
        ],
      },
    ]);
  });

  it("keeps safe images and drops unsafe ones to their alt text", () => {
    expect(parseBotInline("![Chart](https://x.dev/c.png)")).toEqual([
      { kind: "image", src: "https://x.dev/c.png", alt: "Chart" },
    ]);
    expect(safeImageSrc("javascript:alert(1)")).toBeNull();
    expect(safeImageSrc("mailto:me@x.dev")).toBeNull();
    const unsafe = parseBotInline("![Oops](javascript:alert(1))");
    expect(unsafe.some((node) => node.kind === "image")).toBe(false);
  });

  it("renders tables, images, highlighted code and diagrams in a message", () => {
    const out = html(
      <BotMessageContent
        text={[
          "| A | B |",
          "|---|---|",
          "| 1 | 2 |",
          "",
          "![Chart](https://x.dev/c.png)",
          "",
          "```ts",
          "const a = 1;",
          "```",
          "",
          "```mermaid",
          "graph TD; A-->B",
          "```",
          "",
          "See [the shop](https://shop.uno4.me).",
        ].join("\n")}
      />,
    );
    expect(out).toContain('data-testid="bot-markdown-table"');
    expect(out).toContain('data-testid="bot-inline-image"');
    expect(out).toContain('src="https://x.dev/c.png"');
    // Code renders via v1 ChatMarkdown with language class and Copy button.
    expect(out).toContain("const a = 1;");
    expect(out).toContain("language-ts");
    expect(out).toContain("Copy");
    expect(out).toContain('data-testid="bot-code-mermaid"');
    expect(out).toContain('data-testid="bot-open-in-panel"');
    expect(out).not.toContain("<script");
    expect(out).not.toMatch(SIDE_STRIPE);
  });
});

describe("BotDynamicBlocks", () => {
  const blocks: readonly BotBlock[] = [
    {
      kind: "html",
      id: "h1",
      title: "Status",
      html: "<p>Ready</p>",
      height: 9000,
      open_in_panel_doc_id: "doc_status_widget",
    },
    {
      kind: "form",
      id: "f1",
      title: "Rollout window",
      fields: [
        { name: "day", label: "Day", kind: "select", options: ["Mon", "Tue"] },
        { name: "notify", label: "Notify the team", kind: "checkbox", default_value: true },
      ],
    },
    {
      kind: "board",
      id: "b1",
      title: "Launch",
      columns: [
        { id: "ready", title: "Ready", items: [{ id: "i1", title: "Backups" }] },
        { id: "next", title: "Next", items: [{ id: "i2", title: "DNS", tag: "Waits for you" }] },
      ],
    },
    {
      kind: "gallery",
      id: "g1",
      title: "Screens",
      images: [
        { url: "https://x.dev/1.png", alt: "One" },
        { url: "/v1/artifacts/gen_img.png", alt: "Generated" },
        { url: "javascript:alert(1)", alt: "Bad" },
      ],
    },
    {
      kind: "artifact",
      id: "a1",
      doc_id: "doc_launch_plan",
      title: "Launch Plan.md",
      doc_kind: "markdown",
      version: 2,
      action: "updated",
      excerpt: "Checklist and phases.",
    },
  ];

  it("renders every kind of block calmly, with no protocol words or stripes", () => {
    const out = html(<BotDynamicBlocks blocks={blocks} onOpenDoc={() => {}} openDocId={null} />);
    for (const testId of [
      "bot-blocks",
      "bot-block-html-h1",
      "bot-block-form-f1",
      "bot-block-board-b1",
      "bot-block-gallery-g1",
      "bot-block-artifact-a1",
    ]) {
      expect(out).toContain(`data-testid="${testId}"`);
    }
    expect(out).toContain('aria-label="Expand"');
    expect(out).toContain("Open<span class=\"max-sm:hidden\"> in panel</span>");
    expect(out).toContain('data-testid="bot-artifact-open"');
    expect(out).toContain("Document · v2 · Updated");
    expect(out).toContain("Waits for you");
    expect(out).toContain('src="https://x.dev/1.png"');
    expect(out).toContain('aria-label="Open image: Generated"');
    expect(out).not.toContain("javascript:");
    expect(out).not.toMatch(/bot_doc|remote_cow|computer:395|doc_launch_plan</);
    expect(out).not.toMatch(SIDE_STRIPE);
  });

  it("says the doc is already open on the right", () => {
    const out = html(
      <BotDynamicBlocks blocks={blocks} onOpenDoc={() => {}} openDocId="doc_launch_plan" />,
    );
    expect(out).toContain('data-testid="bot-artifact-open-on-right"');
    expect(out).not.toContain('data-testid="bot-artifact-open"');
  });

  it("pins the artifact's doc for the person, and shows when it is pinned", async () => {
    resetWorkspaceUiStoreForTests();
    const initialUi = useWorkspaceUiStore.getInitialState().ui;
    // Server rendering reads the store's initial state: mirror the live one into it.
    const sync = () =>
      Object.assign(useWorkspaceUiStore.getInitialState(), {
        ui: useWorkspaceUiStore.getState().ui,
      });
    const client = getSharedFluidBotsClient();
    const patch = vi
      .spyOn(client, "patchWorkspaceUI")
      .mockImplementation(async () => useWorkspaceUiStore.getState().ui);
    const artifact = blocks.filter((block) => block.kind === "artifact");
    const render = () =>
      html(<BotDynamicBlocks blocks={artifact} botId="cooper" openDocId={null} />);

    expect(html(<BotDynamicBlocks blocks={artifact} openDocId={null} />)).not.toContain(
      'data-testid="bot-artifact-pin"',
    );
    let out = render();
    expect(out).toContain('data-testid="bot-artifact-pin"');
    expect(out).toContain('aria-pressed="false"');
    expect(out).toContain('aria-label="Pin Launch Plan.md"');

    useWorkspaceUiStore.getState().pinItem({
      kind: "doc",
      bot_id: "cooper",
      doc_id: "doc_launch_plan",
      label: "Launch Plan.md",
    });
    const pin = useWorkspaceUiStore.getState().ui.pinned_items?.[0];
    expect(pin).toMatchObject({ kind: "doc", bot_id: "cooper", doc_id: "doc_launch_plan" });
    sync();
    out = render();
    expect(out).toContain('aria-pressed="true"');
    expect(out).toContain('aria-label="Unpin Launch Plan.md"');
    expect(out).toContain("fill-current");
    // Another bot's doc with the same id is a different pin.
    expect(html(<BotDynamicBlocks blocks={artifact} botId="lena" openDocId={null} />)).toContain(
      'aria-pressed="false"',
    );

    useWorkspaceUiStore.getState().unpinItem(pin!.id);
    sync();
    expect(render()).toContain('aria-pressed="false"');
    await useWorkspaceUiStore
      .getState()
      .refreshWorkspaceUI()
      .catch(() => undefined);
    expect(patch).toHaveBeenCalled();
    patch.mockRestore();
    Object.assign(useWorkspaceUiStore.getInitialState(), { ui: initialUi });
    resetWorkspaceUiStoreForTests();
  });

  it("shows a submitted form as a quiet summary", () => {
    const out = html(
      <BotDynamicBlocks
        blocks={[
          {
            kind: "form",
            id: "f2",
            title: "Window",
            fields: [{ name: "day", label: "Day", kind: "text" }],
            submitted: { day: "Tue" },
          },
        ]}
      />,
    );
    expect(out).toContain('data-testid="bot-form-submitted"');
    expect(out).toContain("Tue");
  });

  it("formats a form answer as the person's message", () => {
    const form = blocks[1] as Extract<BotBlock, { kind: "form" }>;
    expect(formatFormSubmission(form, { day: "Tue", notify: false })).toBe(
      "**Rollout window**\n- Day: Tue\n- Notify the team: No",
    );
  });

  it("keeps html blocks between a sane min and max height", () => {
    expect(clampHtmlBlockHeight(undefined)).toBeGreaterThanOrEqual(HTML_BLOCK_MIN_HEIGHT);
    expect(clampHtmlBlockHeight(10)).toBe(HTML_BLOCK_MIN_HEIGHT);
    expect(clampHtmlBlockHeight(9000)).toBe(HTML_BLOCK_MAX_HEIGHT);
    expect(artifactMetaLine({ doc_kind: "csv", version: 1, action: "created" })).toBe(
      "Table · v1 · Created",
    );
  });
});

describe("Report cards", () => {
  it("render sections with tables and follow-up actions", () => {
    const card: BotReportCard = {
      kind: "report",
      id: "r1",
      title: "Overnight",
      summary: "All good.",
      sections: [
        {
          heading: "Backups",
          markdown: "Taken on time.",
          table: { columns: ["Backup", "Size"], rows: [["Database", "2.4 GB"]] },
        },
      ],
      actions: [
        { label: "Restore drill", prompt: "Run a restore drill.", recommended: true },
        { label: "Later" },
      ],
    };
    const out = html(<BotCards cards={[card]} onChoose={async () => {}} onSendPrompt={() => {}} />);
    expect(out).toContain("Backups");
    expect(out).toContain('data-testid="bot-markdown-table"');
    expect(out).toContain("2.4 GB");
    expect(out).toContain('data-testid="bot-report-actions"');
    expect(out).toContain("Restore drill");
    expect(out).not.toMatch(SIDE_STRIPE);
  });
});

describe("Composer: what's open on the right", () => {
  it("shows Working on with a detach button, and nothing when detached", () => {
    const base = {
      botName: "Cooper",
      draft: "",
      onDraftChange: () => {},
      busy: false,
      onSend: async () => true,
    };
    const attached = html(
      <BotComposer {...base} activePanel={{ title: "Launch Plan.md", onDetach: () => {} }} />,
    );
    expect(attached).toContain('data-testid="bot-panel-context"');
    expect(attached).toContain("Working on:");
    expect(attached).toContain("Launch Plan.md");
    expect(attached).toContain('data-testid="bot-panel-context-detach"');
    expect(attached).not.toContain('data-testid="bot-project-picker"');
    const detached = html(<BotComposer {...base} activePanel={null} />);
    expect(detached).not.toContain("Working on:");
    // Busy with empty draft shows spinner; busy with follow-up draft keeps Send enabled.
    const sending = html(<BotComposer {...base} busy />);
    expect(sending).toContain('data-testid="bot-send-spinner"');
    const queuedFollowUp = html(<BotComposer {...base} draft="One more thing" busy />);
    expect(queuedFollowUp).not.toContain('data-testid="bot-send-spinner"');
    expect(queuedFollowUp).not.toMatch(
      /disabled=""[^>]*data-testid="bot-message-send"|data-testid="bot-message-send"[^>]*disabled=""/,
    );
  });
});

describe("workspace_change block", () => {
  const change: BotBlock = {
    kind: "workspace_change",
    id: "wc1",
    summary: "Made your sidebar tinted",
    version: 4,
    changes: ["Sidebar: tinted", "Rows: compact"],
  };

  it("says what changed and offers Undo, calm and without a side stripe", () => {
    const out = html(<BotDynamicBlocks blocks={[change]} onUndoWorkspaceChange={() => {}} />);
    expect(out).toContain('data-testid="bot-block-workspace-change-wc1"');
    expect(out).toContain("Made your sidebar tinted");
    expect(out).toContain("Rows: compact");
    expect(out).toContain('data-testid="bot-workspace-change-undo"');
    expect(out).not.toMatch(SIDE_STRIPE);
  });

  it("an undone change shows Undone instead of the button", () => {
    const out = html(<BotDynamicBlocks blocks={[{ ...change, undone: true }]} />);
    expect(out).toContain('data-testid="bot-workspace-change-undone"');
    expect(out).not.toContain('data-testid="bot-workspace-change-undo"');
  });
});

describe("earlier versions of a card", () => {
  it("folds a card a later version replaces into one quiet line", () => {
    const scheme = (id: string, version: number): BotBlock =>
      ({ kind: "html", id, title: "Booking scheme", html: "<p>v</p>", card_key: "scheme", card_version: version }) as BotBlock;
    const client = new QueryClient();
    client.setQueryData(uno2QueryKeys.botStream("b1"), {
      messages: [
        { seq: 1, id: "m1", sender: "bot", text: "", created_at: "", blocks: [scheme("s1", 1)] },
        { seq: 2, id: "m2", sender: "bot", text: "", created_at: "", blocks: [scheme("s2", 2)] },
      ],
      active_tasks: [],
    });
    const earlier = html(
      <BotDynamicBlocks blocks={[scheme("s1", 1)]} botId="b1" messageId="m1" />,
      client,
    );
    expect(earlier).toContain('data-testid="bot-card-earlier-version"');
    expect(earlier).toContain("earlier version");
    expect(earlier).toContain('aria-expanded="false"');
    expect(earlier).not.toContain("<iframe");
    const current = html(
      <BotDynamicBlocks blocks={[scheme("s2", 2)]} botId="b1" messageId="m2" />,
      client,
    );
    expect(current).not.toContain("earlier version");
  });
});
