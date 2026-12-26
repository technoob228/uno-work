import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { LiveChat, PickupPlan } from "../../../uno2/onboarding/pickup/pickupPlan";
import { HandOverList } from "./PickupView";

const chat = (threadId: string, more: Partial<LiveChat> = {}): LiveChat => ({
  key: `env:${threadId}`,
  environmentId: "env",
  computerId: "computer:7",
  boxId: 7,
  computerName: "Cloud",
  threadId,
  title: `Chat ${threadId}`,
  project: "/home/demo/shop",
  projectTitle: "Shop",
  reason: "working",
  createdAt: "2026-12-24T09:00:00Z",
  lastActiveAt: "2026-12-24T10:00:00Z",
  ...more,
});

const words = (chats: readonly LiveChat[], kept: readonly string[] = []) => {
  const bot = { key: "shop", botId: null, isMain: false, name: "Shop", emoji: "", projects: [] };
  const plan: PickupPlan = { bots: [{ ...bot, chats }], projects: [], plansWaiting: 0 };
  const html = renderToStaticMarkup(
    <HandOverList
      plan={plan}
      kept={new Set(kept)}
      onKeepChat={() => undefined}
      apps={[]}
      going={false}
      given={new Set()}
      open
      titleOf={(id) => (id === "root" ? "Spring sale" : null)}
    />,
  );
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
};

describe("the list of what is handed over", () => {
  it("a chat with all it has started is one line that says how many and who needs the person", () => {
    const under = (threadId: string, reason: "working" | "allow") => ({
      threadId,
      environmentId: "env",
      computerName: "Cloud",
      title: `Under ${threadId}`,
      reason,
    });
    const said = words([chat("lead", { started: [under("1", "working"), under("2", "allow")] })]);
    expect(said).toContain("Chat lead");
    expect(said).toContain("2 more chats");
    expect(said).toContain("1 needs you");
  });

  it("chats begun by one on a computer nobody read are one line with its name", () => {
    const startedBy = { threadId: "root", computerName: "Laptop" };
    const said = words([chat("a", { startedBy }), chat("b", { startedBy }), chat("c")]);
    expect(said).toContain("Spring sale");
    expect(said.match(/Spring sale/g)).toHaveLength(1);
    expect(said).toContain("Chat c");
  });

  it("chats that never went on are one line at the end", () => {
    const tried = chat("hi", { reason: "stopped", barely: true });
    const said = words([chat("a"), tried], [tried.key]);
    expect(said).toContain("One chat stopped early and never went on");
  });
});
