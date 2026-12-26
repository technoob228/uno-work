import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type {
  LiveChat,
  LiveReason,
  PickupBot,
  PickupPlan,
} from "../../../uno2/onboarding/pickup/pickupPlan";
import { EMPTY_DRAFT, type KeysDraft, putOff } from "../../../projectKeys/keysDraft";
import { PickupView, type PickupViewProps } from "./PickupView";

const chat = (threadId: string, reason: LiveReason): LiveChat => ({
  key: `env:${threadId}`,
  environmentId: "env",
  computerId: "computer:7",
  boxId: 7,
  computerName: "Cloud",
  threadId,
  title: `Chat ${threadId}`,
  project: "/home/demo/shop",
  projectTitle: "Shop",
  reason,
  createdAt: "2026-12-24T09:00:00Z",
  lastActiveAt: "2026-12-24T10:00:00Z",
});

const bot = (key: PickupBot["key"], more: Partial<PickupBot> = {}): PickupBot => ({
  key,
  botId: null,
  isMain: key === "main",
  name: key === "main" ? "Uno" : "Shop",
  emoji: "",
  projects: [],
  chats: [],
  ...more,
});

const plan = (bots: readonly PickupBot[], plansWaiting = 0): PickupPlan => ({
  bots,
  projects: [],
  plansWaiting,
});

const keys = (names: readonly string[] | null, draft: KeysDraft = EMPTY_DRAFT) => ({
  projects: [
    {
      key: "shop",
      title: "Shop",
      look: names && { keys: names.map((name) => ({ name, choice: "new" as const })), stay: [] },
    },
  ],
  draft,
  onChange: vi.fn(),
});

const show = (more: Partial<PickupViewProps> = {}) => {
  const html = renderToStaticMarkup(
    <PickupView
      desktop={false}
      plan={plan([bot("project:shop", { chats: [chat("a", "allow"), chat("b", "working")] })])}
      kept={new Set()}
      onKeepChat={vi.fn()}
      projects={[{ key: "shop", title: "Shop", on: true }]}
      onToggleProject={vi.fn()}
      keys={keys(["STRIPE_KEY", "MAIL_KEY"])}
      later={[]}
      outdated={[]}
      apps={[]}
      ai="ready"
      going={false}
      given={new Set()}
      problem={null}
      onPress={vi.fn()}
      onConnectAi={vi.fn()}
      onLater={vi.fn()}
      {...more}
    />,
  );
  return { html, words: html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ") };
};

const press = (html: string) =>
  /<button[^>]*data-testid="(pickup-(?:press|connect-ai|problem-action))"[^>]*>/.exec(html);

describe("the entry on one screen", () => {
  const states: Readonly<Record<string, Partial<PickupViewProps>>> = {
    "pickup-reading": { plan: null, projects: [] },
    "pickup-chats": {},
    "pickup-bots": { plan: plan([bot("project:shop"), bot("main")]) },
    "pickup-meet": { plan: plan([bot("main")]), projects: [] },
    "pickup-nothing": { plan: plan([bot("main", { botId: "uno" })]), projects: [] },
  };

  for (const [testId, props] of Object.entries(states)) {
    it(`${testId}: one main button, plain words`, () => {
      const { html, words } = show(props);
      expect(html).toContain(`data-testid="${testId}"`);
      expect(html.match(/data-testid="pickup-(?:press|connect-ai|problem-action)"/g)).toHaveLength(1);
      expect(words).not.toMatch(/thread|executor|timeout|HTTP|undefined|null|NaN|[–—]/i);
    });
  }

  it("says what leaves for the cloud, keys included, before the press", () => {
    const { words } = show();
    expect(words).toContain("Hand over 2 chats");
    expect(words).toContain("One project goes to your private Uno cloud.");
    expect(words).toContain("Keys: 2 of 2 · Choose");
    expect(words).toContain("without asking");
    expect(words).toContain("Choose projects");
    expect(words).toContain("1 needs you");
    const none = show({ projects: [{ key: "shop", title: "Shop", on: false }] }).words;
    expect(none).toContain("Your projects stay on their computers.");
    expect(none).not.toContain("Keys:");
  });

  it("the old assistant's memory and times are one line before the press, also when there are no chats", () => {
    const carry = { moves: 3, stays: 2, memory: true };
    const line =
      "Your assistant’s memory and 3 schedules move too. 2 more automations keep working as before.";
    expect(show({ carry }).words).toContain(line);
    expect(show({ ...states["pickup-nothing"], carry }).words).toContain(line);
    expect(show().html).not.toContain("pickup-assistant");
  });

  it("no keys, no line; put off, it says so; a computer that can't list them, says what happens", () => {
    expect(show({ keys: keys([]) }).words).not.toMatch(/keys/i);
    const later = show({ keys: keys(["STRIPE_KEY"], putOff(EMPTY_DRAFT)) }).words;
    expect(later).toContain("Keys: later");
    expect(later).not.toContain("without asking");
    expect(show({ keys: keys(null) }).words).toContain("An older Uno Work sends all of them.");
    // Not known yet what would go: the press waits for it.
    const reading = { ...keys([]), projects: [{ key: "shop", title: "Shop", look: undefined }] };
    expect(press(show({ keys: reading }).html)![0]).toContain("disabled");
  });

  it("a chat the person keeps is out of the count and says so", () => {
    const { words } = show({ kept: new Set(["env:a"]) });
    expect(words).toContain("Hand over 1 chat");
    expect(words).toContain("Stays with you");
    expect(words).not.toContain("1 needs you");
  });

  it("can't be pressed while it reads or hands over; Later is gone once it has begun", () => {
    expect(press(show({ plan: null }).html)![0]).toContain("disabled");
    const going = show({ going: true });
    expect(press(going.html)![0]).toContain("disabled");
    expect(going.html).not.toContain('data-testid="canon-later"');
    // It takes too long: the way out works, and no box is left that would change nothing.
    const slow = show({
      going: true,
      problem: { text: "Your bots aren’t answering", label: "Open Uno Work", onPress: () => undefined, wayOut: true },
    });
    expect(/<button[^>]*pickup-problem-action[^>]*>/.exec(slow.html)![0]).not.toContain("disabled=");
    expect(slow.html).not.toContain("pickup-choose-projects");
    expect(show().html).toContain('data-testid="canon-later"');
  });

  it("without an AI the one button connects it", () => {
    expect(press(show({ ai: "none" }).html)![1]).toBe("pickup-connect-ai");
  });

  it("a problem takes the button's place and says the way on", () => {
    const problem = { text: "The connection dropped.", label: "Try again", onPress: vi.fn() };
    const { html, words } = show({ problem });
    expect(press(html)![1]).toBe("pickup-problem-action");
    expect(words).toContain("The connection dropped.");
  });

  it("beside the bots the person has, says which ones the press makes", () => {
    const chats = [chat("a", "working")];
    const shop = bot("bot:1", { botId: "1", chats });
    const course = bot("project:course", { name: "Course", chats });
    const words = (bots: readonly PickupBot[]) => show({ plan: plan(bots) }).words;
    expect(words([shop, course, bot("main", { botId: "uno" })])).toContain("Course New bot");
    expect(words([shop, course, bot("main", { botId: "uno" })])).not.toContain("Shop New bot");
    // The first team is all new: nothing to tell apart.
    expect(words([course, bot("main")])).not.toContain("New bot");
  });

  it("names what isn't handed over and why", () => {
    const some = plan([bot("project:shop", { chats: [chat("a", "allow")] })], 2);
    const { words } = show({ plan: some, later: ["Studio"], outdated: ["Old box"] });
    expect(words).toContain("Studio isn’t answering. Nothing of it is handed over: Uno shows you its chats and projects when it’s back.");
    expect(words).toContain("Old box needs an Uno Work update first.");
    expect(words).toContain("2 chats wait for you to approve their plans.");
  });

  it("lists what a chat has started under it, with nothing to tick there", () => {
    const lead: LiveChat = {
      ...chat("lead", "working"),
      started: [
        {
          threadId: "w",
          environmentId: "mac",
          computerName: "Laptop",
          title: "Photos",
          reason: "allow",
        },
      ],
    };
    const { html, words } = show({ plan: plan([bot("project:shop", { chats: [lead] })]) });
    expect(words).toContain("1 chat");
    expect(words).toMatch(/Chat lead .*Working .*Photos · Laptop .*Needs your OK/);
    expect(html).toContain('data-testid="pickup-started-lead"');
    expect(html.match(/role="checkbox"/g)).toHaveLength(1);
    const kept = show({
      plan: plan([bot("project:shop", { chats: [lead] })]),
      kept: new Set([lead.key]),
    });
    expect(kept.words).toContain("Stays with you");
    expect(kept.words).not.toContain("Needs your OK");
  });
});
