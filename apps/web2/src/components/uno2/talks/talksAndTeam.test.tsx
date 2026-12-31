import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { demoTalkPage, demoTalks } from "../../../uno2/botTalksDemo";
import { createDemoFluidBotsStore } from "../../../uno2/fluidBotsClient";
import type { BotProfile, BotTaskOrigin } from "../../../uno2/types";
import { uno2QueryKeys } from "../../../uno2/useUno2Data";

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  Link: ({ children, className }: { children?: ReactNode; className?: string }) => (
    <a className={className}>{children}</a>
  ),
}));

const { TalksTab } = await import("./TalksTab");
const { TalksTabButton } = await import("./TalksTabButton");
const { OriginCard, OriginWords } = await import("./TaskOrigin");
const { WhoAsks } = await import("../team/TeamRules");
const { BotConnectionsSection } = await import("../BotSettingsSections");

const render = (queryClient: QueryClient, node: ReactNode) =>
  renderToStaticMarkup(<QueryClientProvider client={queryClient}>{node}</QueryClientProvider>);

async function makeClient() {
  const demo = createDemoFluidBotsStore();
  const bots = await demo.listBots();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(uno2QueryKeys.bots, bots);
  return { bots, queryClient };
}

describe("Talks & DOINC rendering", () => {
  it("renders Talks list with DOINC, Telegram, and Call channels", async () => {
    const { queryClient } = await makeClient();
    queryClient.setQueryData(uno2QueryKeys.botTalks("scout"), demoTalks("scout"));

    const html = render(
      queryClient,
      <TalksTab at={{ botId: "scout", talkId: null, seq: null }} />,
    );
    expect(html).toContain('data-testid="talks-list"');
    expect(html).toContain('data-testid="talk-row-doinc:orders-desk"');
    expect(html).toContain("#orders-desk");
    expect(html).toContain("DOINC");
    expect(html).toContain('data-testid="talk-row-tg:-1001"');
    expect(html).toContain("Telegram");
    expect(html).toContain('data-testid="talk-row-call:weekly-1"');
    expect(html).toContain("Call");
    expect(html).toContain('data-testid="talks-filter-refused"');
  });

  it("renders a single DOINC talk page with place subtitle and refusal access action", async () => {
    const { queryClient } = await makeClient();
    const page = demoTalkPage("scout", "doinc:orders-desk");
    queryClient.setQueryData([...uno2QueryKeys.botTalks("scout"), "doinc:orders-desk", 13], {
      pages: [page],
      pageParams: [null],
    });

    const html = render(
      queryClient,
      <TalksTab at={{ botId: "scout", talkId: "doinc:orders-desk", seq: 13 }} />,
    );
    expect(html).toContain('data-testid="talk-page"');
    expect(html).toContain("#orders-desk");
    expect(html).toContain("DOINC · Ines, Kim");
    expect(html).toContain('data-testid="talk-line-13"');
    expect(html).toContain('data-focused="true"');
    expect(html).toContain("Your computer is closed to others");
    expect(html).toContain("Change access");
  });

  it("hides TalksTabButton cleanly when /talks has no data (old engine 404) and shows it when supported", async () => {
    const { queryClient } = await makeClient();
    const hidden = render(
      queryClient,
      <TalksTabButton botId="scout" active={false} onPress={vi.fn()} />,
    );
    expect(hidden).toBe("");

    queryClient.setQueryData(uno2QueryKeys.botTalks("scout"), { talks: [] });
    const shown = render(
      queryClient,
      <TalksTabButton botId="scout" active={false} onPress={vi.fn()} />,
    );
    expect(shown).toContain('data-testid="panel-talks-tab"');
    expect(shown).toContain("Talks");
  });

  it("renders task origin words and card for DOINC, Telegram, and calls", () => {
    const doincOrigin: BotTaskOrigin = {
      talk_id: "doinc:orders-desk",
      seq: 11,
      who: "Ines",
      place: "doinc",
      title: "#orders-desk",
      text: "Can you check why staging checkout failed?",
      at: "2026-12-28T14:05:00.000Z",
    };
    const callOrigin: BotTaskOrigin = {
      ...doincOrigin,
      talk_id: "call:weekly-1",
      place: "call",
      title: "Weekly standup",
      who: "Nora",
    };
    const wordsHtml = renderToStaticMarkup(<OriginWords origin={doincOrigin} />);
    expect(wordsHtml).toContain("Ines in DOINC");

    const callHtml = renderToStaticMarkup(<OriginWords origin={callOrigin} />);
    expect(callHtml).toContain("Nora in a call");

    const cardHtml = renderToStaticMarkup(
      <OriginCard botId="scout" origin={doincOrigin} here />,
    );
    expect(cardHtml).toContain("Started by a message");
    expect(cardHtml).toContain("#orders-desk · DOINC");
    expect(cardHtml).toContain("Can you check why staging checkout failed?");
  });
});

describe("Team rules & Connections DOINC support", () => {
  it("falls back gracefully to owner-only permissions when team capability is absent", async () => {
    const { bots, queryClient } = await makeClient();
    const { team: _team, ...scout } = bots.find((b) => b.id === "scout")!;
    const html = render(
      queryClient,
      <WhoAsks bot={scout} team>
        <div data-testid="owner-only">Owner rules</div>
      </WhoAsks>,
    );
    expect(html).toContain('data-testid="owner-only"');
    expect(html).not.toContain('data-testid="bot-access-side"');
  });

  it("renders When the team asks with DOINC and Telegram people and service rules", async () => {
    const { bots, queryClient } = await makeClient();
    const base = bots.find((b) => b.id === "scout")!;
    const scout: BotProfile = {
      ...base,
      connectors: ["github", "mcp:linear", "google-calendar", "gmail"],
      team: {
        people: [{ id: "doinc:a1b2c3d4e5f67890abcdef1234567890", name: "Ines" }],
        projects: ["site"],
        rules: { github: "full", "mcp:linear": "read" },
      },
    };
    queryClient.setQueryData(uno2QueryKeys.botTalks("scout"), demoTalks("scout"));
    queryClient.setQueryData(uno2QueryKeys.workConnectors, [
      { provider: "gmail", name: "Gmail", connected: true, account: "owner@example.com" },
      { provider: "github", name: "GitHub", connected: true, account: "owner" },
    ]);

    const html = render(
      queryClient,
      <WhoAsks bot={scout} team>
        <div data-testid="owner-only">Owner rules</div>
      </WhoAsks>,
    );
    expect(html).toContain('data-testid="bot-access-side"');
    expect(html).toContain("When I ask");
    expect(html).toContain("When the team asks");
    expect(html).toContain('data-testid="bot-team-rules"');
    expect(html).toContain("#orders-desk · DOINC a1b2c3d4…");
    expect(html).toContain("Bakery team · Telegram 1001");
    expect(html).not.toContain("Telegram e5f67890");
    expect(html).toContain('data-testid="team-rule-github"');
    expect(html).toContain('data-testid="team-rule-mcp:linear"');
    expect(html).toContain(">Linear<");
    expect(html).toContain('data-testid="team-rule-google-calendar"');
    expect(html).toContain(">Google Calendar<");
    expect(html).toContain('data-testid="team-rule-gmail"');
  });

  it("names DOINC to a bot with no team yet only when the bot is in it", async () => {
    const { bots, queryClient } = await makeClient();
    const { team: _team, ...scout } = bots.find((b) => b.id === "scout")!;
    const demo = demoTalks("scout");
    const page = (place: string) => {
      queryClient.setQueryData(uno2QueryKeys.botTalks("scout"), {
        ...demo,
        talks: demo.talks.filter((talk) => talk.id.startsWith(place)),
        team: { ...demo.team, known: [] },
      });
      return render(queryClient, <WhoAsks bot={scout} team>{null}</WhoAsks>).replaceAll("<!-- -->", "");
    };
    expect(page("tg")).toContain("Add it to a Telegram group: whoever writes to it there");
    expect(page("doinc")).toContain("Add it to a Telegram group or a DOINC channel: whoever writes");
  });

  it("shows DOINC connection alongside Telegram when DOINC talks exist, and hides it otherwise", async () => {
    const { bots, queryClient } = await makeClient();
    const scout = bots.find((b) => b.id === "scout")!;

    const withoutDoinc = render(queryClient, <BotConnectionsSection bot={scout} />);
    expect(withoutDoinc).toContain("Telegram");
    expect(withoutDoinc).not.toContain('data-testid="bot-settings-doinc"');

    queryClient.setQueryData(uno2QueryKeys.botTalks("scout"), demoTalks("scout"));
    const withDoinc = render(queryClient, <BotConnectionsSection bot={scout} />);
    expect(withDoinc).toContain('data-testid="bot-settings-doinc"');
    expect(withDoinc).toContain("Connected to DOINC");
    expect(withDoinc).toContain("#orders-desk");
    expect(withDoinc).toContain("When the team asks");
  });
});
