import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type {
  LiveChat,
  LiveReason,
  PickupBot,
  PickupPlan,
} from "../../../uno2/onboarding/pickup/pickupPlan";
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

const show = (more: Partial<PickupViewProps> = {}) => {
  const html = renderToStaticMarkup(
    <PickupView
      desktop={false}
      plan={plan([bot("project:shop", { chats: [chat("a", "allow"), chat("b", "working")] })])}
      kept={new Set()}
      onKeepChat={vi.fn()}
      projects={[{ key: "shop", title: "Shop", on: true }]}
      onToggleProject={vi.fn()}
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
    expect(words).toContain("private Uno cloud with the keys from its .env files");
    expect(words).toContain("without asking");
    expect(words).toContain("Choose projects");
    expect(words).toContain("1 needs you");
    const none = show({ projects: [{ key: "shop", title: "Shop", on: false }] }).words;
    expect(none).toContain("Your projects stay on their computers.");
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
    expect(words).toContain("Studio isn’t answering. Its chats join when it’s back, its projects are asked about separately.");
    expect(words).toContain("Old box needs an Uno Work update first.");
    expect(words).toContain("2 chats wait for you to approve their plans.");
  });
});
