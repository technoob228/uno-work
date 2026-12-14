/**
 * Settings → Network (spec 14.12): one list of exits, one Add exit, Who uses
 * what folded, the Home line only when an exit stopped — and none of the
 * words that scare people on the first level.
 */
import type { NetworkState } from "@t3tools/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { AccountNetworkSnapshot } from "../../uno2/accountNetworkClient";

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("../../environments/primary", () => ({ usePrimaryEnvironmentId: () => "env-1" }));

const { NetworkSettingsView } = await import("./NetworkSettings");
const { NetworkDownLine } = await import("./NetworkDownLine");
const { BotExitRows } = await import("./NetworkConnectionRows");
const { addExitVerdict } = await import("./NetworkAddExitDialog");
const { buildNetworkModel, recognizeExit } = await import("../../uno2/networkExits.logic");

const BASE: NetworkState = {
  available: true,
  tunnel: true,
  enabled: false,
  status: "off",
  exitId: null,
  exits: [
    {
      id: "uno-7",
      kind: "uno",
      label: "Germany",
      country: "DE",
      city: "Frankfurt",
      address: "185.0.0.12",
      latencyMs: null,
      online: false,
      addressType: "clean",
      protocols: [],
      note: "Coming soon",
    },
    {
      id: "config-1",
      kind: "config",
      label: "Office VPN",
      country: null,
      city: null,
      address: null,
      latencyMs: null,
      online: true,
      addressType: "unknown",
      protocols: ["wireguard"],
      removable: true,
    },
  ],
  protocol: "auto",
  activeProtocol: null,
  computers: [{ id: "env-1", name: "uno-work", current: true, kind: "cloud", status: "off" }],
  permission: "granted",
  otherVpn: null,
  since: null,
  proxy: null,
  canImport: true,
};

const DOWN: NetworkState = {
  ...BASE,
  enabled: true,
  status: "down",
  exitId: "config-1",
  computers: [{ id: "env-1", name: "uno-work", current: true, kind: "cloud", status: "down" }],
};

const noop = () => {};

const EMPTY_ACCOUNT: AccountNetworkSnapshot = {
  exitIp: {
    enabled: true,
    available: false,
    model: "account",
    failMode: "offline",
    included: 0,
    held: 0,
    addresses: [],
    computers: [],
    countries: [],
  },
  proxies: [],
};

function view(
  state: NetworkState,
  assignmentsOpen = false,
  account: AccountNetworkSnapshot | null = null,
) {
  return renderToStaticMarkup(
    <NetworkSettingsView
      model={buildNetworkModel({ daemon: state, account })}
      onRetry={noop}
      loading={false}
      busy={false}
      onAdd={noop}
      onOpenExit={noop}
      onAssign={noop}
      assignmentsOpen={assignmentsOpen}
    />,
  );
}

const withQuery = (node: ReactNode, client: QueryClient) =>
  renderToStaticMarkup(<QueryClientProvider client={client}>{node}</QueryClientProvider>);

describe("Settings → Network", () => {
  it("shows one sentence, the exits as one list and Add exit — nothing scary, no 'soon'", () => {
    const html = view(BASE);
    expect(html).toContain("Your computers, bots and AI go online through Germany.");
    expect(html).toContain('data-testid="network-exit-uno-7"');
    expect(html).toContain('data-testid="network-exit-config-1"');
    expect(html).toContain(">Clean<");
    expect(html).toContain(">Not checked<");
    expect(html).toContain("On uno-work");
    expect(html).toContain("Add exit");
    expect(html).not.toMatch(/soon|egress|gateway|peer|protocol|proxy/i);
    expect(html).not.toMatch(/border-l-\d|inset 2px 0 0/);
    // No inputs on the first level.
    expect(html).not.toMatch(/<input|<textarea/);
    // Who uses what is folded and says Automatic.
    expect(html).toContain("Who goes out where");
    expect(html).not.toContain('data-testid="network-assignment-env-1"');
  });

  it("opens Who uses what with this computer on Automatic", () => {
    const html = view(BASE, true);
    expect(html).toContain('data-testid="network-assignment-env-1"');
    expect(html).toContain("Automatic");
    // A browser has no "this computer": the computer is named, nothing more.
    expect(html).not.toContain("· this computer");
    expect(html).toContain("uno-work");
  });

  it("lists AI connections with their own exit, counted as a change", async () => {
    const { AiConnectionExitRows } = await import("./NetworkConnectionRows");
    const { connectionExitOptions } = await import("../../uno2/connectionExits.logic");
    const exits = {
      reachable: true,
      rows: [
        {
          instanceId: "claudeAgent",
          driver: "claudeAgent",
          name: "Claude",
          value: "config-1",
          valueLabel: "Office VPN",
          state: "pinned",
        },
      ],
      options: connectionExitOptions(BASE),
      network: BASE,
      canChange: true,
      pending: false,
      setExit: async () => {},
    } as never;
    const html = renderToStaticMarkup(
      <NetworkSettingsView
        model={buildNetworkModel({ daemon: BASE, account: null })}
        loading={false}
        busy={false}
        onAdd={noop}
        onOpenExit={noop}
        onAssign={noop}
        assignmentsOpen
        connections={<AiConnectionExitRows exits={exits} computerName="uno-work" />}
        connectionOverrides={1}
      />,
    );
    expect(html).toContain('data-testid="network-ai-claudeAgent"');
    expect(html).toContain("Office VPN");
    expect(html).toContain("AI on uno-work");
    expect(html).toContain("1 change");
    expect(html).not.toMatch(/egress|gateway|harness|token vm/i);
  });

  it("says when an exit stopped, in the headline and on the row", () => {
    const html = view(DOWN);
    expect(html).toContain(
      "Office VPN isn&#x27;t answering. uno-work is offline until it&#x27;s back.",
    );
    // One "Not answering" per row (QA 14.12): on the badge; the status says who is offline.
    expect(html.match(/>Not answering</g)).toHaveLength(1);
    expect(html).toContain("1 computer offline");
    expect(html).not.toContain("Working");
    expect(html).toContain('data-state="down"');
  });

  it("with no Uno addresses: the data center, used by everything, and one line about clean ones", () => {
    const html = view({ ...BASE, exits: [] }, false, EMPTY_ACCOUNT);
    expect(html).toContain("Uno data center");
    expect(html).toContain(">Datacenter<");
    expect(html).toContain("Used by everything");
    expect(html).not.toContain("Not used");
    expect(html).toContain("Clean addresses come with paid plans.");
  });

  it("the account's addresses didn't load: a calm retry line, never an offer to buy", () => {
    const html = view({ ...BASE, exits: [] });
    expect(html).toContain("Couldn&#x27;t load your Uno addresses.");
    expect(html).toContain('data-testid="network-load-retry"');
    expect(html).not.toContain("paid plans");
    expect(html).not.toContain("See plans");
  });
});

describe("Home → Resources' network line", () => {
  it("is there only while an exit with computers on it is down", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(["uno-network", "env-1"], BASE);
    expect(withQuery(<NetworkDownLine />, client)).toBe("");
    client.setQueryData(["uno-network", "env-1"], DOWN);
    const html = withQuery(<NetworkDownLine />, client);
    expect(html).toContain("Office VPN exit is down · uno-work offline");
    expect(html).not.toMatch(/border-l-\d|inset 2px 0 0/);
  });
});

describe("Add exit's verdict", () => {
  const context = {
    canAddProxy: true,
    canAddConfig: true,
    thisComputer: "uno-work",
    savedProxy: null,
    accountOpen: false,
  };

  it("a proxy: what it is and where it works; replacing the saved one is said", () => {
    const pasted = recognizeExit("socks5://a:b@1.2.3.4:1080");
    expect(addExitVerdict(pasted, context)).toEqual({
      lines: ["SOCKS5 · 1.2.3.4:1080 · with login", "Works on uno-work only."],
      tone: "muted",
      ok: true,
    });
    expect(addExitVerdict(pasted, { ...context, savedProxy: "old:1" }).lines).toContain(
      "Replaces your proxy old:1.",
    );
  });

  it("1b: a SOCKS5 / HTTP proxy goes to the account; HTTPS stays on this computer", () => {
    const open = { ...context, accountOpen: true, savedProxy: "old:1" };
    expect(addExitVerdict(recognizeExit("socks5://1.2.3.4:1080"), open).lines).toEqual([
      "SOCKS5 · 1.2.3.4:1080",
      "Any computer of your account can use it.",
    ]);
    expect(addExitVerdict(recognizeExit("https://1.2.3.4:8443"), open).lines).toContain(
      "Works on uno-work only.",
    );
  });

  it("a share link: what it is and where it lives, or an update when Uno Work there can't run it", () => {
    const vless = recognizeExit(
      "vless://11111111-2222-4333-8444-555555555555@203.0.113.10:443?security=reality&pbk=FAKE#x",
    );
    expect(addExitVerdict(vless, { ...context, canAddLinks: true })).toEqual({
      lines: ["VLESS link", "Works on uno-work only. Its keys stay there."],
      tone: "muted",
      ok: true,
    });
    expect(addExitVerdict(vless, context)).toEqual({
      lines: ["Uno Work on uno-work can't use VLESS links yet. Update it. Nothing was saved."],
      tone: "error",
      ok: false,
    });
    const names: Array<[string, string]> = [
      ["hysteria2://fake@203.0.113.11:443", "Hysteria2 link"],
      ["hy2://fake@203.0.113.11:443", "Hysteria2 link"],
      ["ss://ZmFrZTpmYWtl@203.0.113.12:8388", "Shadowsocks link"],
      ["trojan://fake@203.0.113.13:443", "Trojan link"],
    ];
    for (const [link, line] of names) {
      expect(addExitVerdict(recognizeExit(link), { ...context, canAddLinks: true }).lines[0]).toBe(
        line,
      );
    }
  });

  it("says 'coming soon' calmly, and refuses configs this computer can't run", () => {
    expect(addExitVerdict(recognizeExit("vmess://eyJ2IjoiMiJ9"), context)).toEqual({
      lines: ["VMess is coming soon. Nothing was saved."],
      tone: "error",
      ok: false,
    });
    const wg = recognizeExit("[Interface]\nPrivateKey = k\n[Peer]\nPublicKey = p");
    expect(addExitVerdict(wg, { ...context, canAddConfig: false })).toMatchObject({
      ok: false,
      lines: [
        "Uno Work on uno-work can't use WireGuard configs yet. Update it. Nothing was saved.",
      ],
    });
  });
});

describe("bots in Who goes out where (honest: the bot's AI pick isn't used yet)", () => {
  const bot = (id: string, hand: string | undefined) =>
    ({ id, name: id, emoji: "", default_hand: hand, routing_rules: [] }) as never;
  const office = { id: "office", name: "office", boxId: null } as never;

  it("a bot on a computer goes out the way that computer does; in Uno cloud, through Uno", () => {
    const html = renderToStaticMarkup(
      <BotExitRows
        bots={[bot("cooper", "computer:office"), bot("uno", undefined)]}
        computers={[office]}
      />,
    );
    const cooper = html.slice(html.indexOf('data-testid="network-bot-cooper"'));
    expect(cooper).toContain("Works on office");
    expect(cooper).toContain("Same as office");
    const uno = html.slice(html.indexOf('data-testid="network-bot-uno"'));
    expect(uno).toContain("Works in Uno cloud");
    expect(uno).toContain("Through Uno");
    // No picker and no "through its AI plan" while the bridge ignores it.
    expect(html).not.toContain("network-bot-pick-");
    expect(html).not.toMatch(/changes it there too|AI plan/i);
  });
});
