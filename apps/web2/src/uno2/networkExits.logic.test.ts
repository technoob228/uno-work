import type { NetworkExit, NetworkState } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import type { AccountNetworkSnapshot } from "./accountNetworkClient";
import {
  addressBadgeCaption,
  addressBadgeWords,
  exitDisplayName,
  AUTOMATIC,
  automaticHeadline,
  buildNetworkModel,
  badgeSaysDown,
  daemonChangeFor,
  daemonCheckExitId,
  daemonRemoveChange,
  exitRowStatusWords,
  exitStatusWords,
  isLocalDaemonExit,
  planAssignment,
  recognizeExit,
  restoreAfterImport,
  usageWords,
} from "./networkExits.logic";

const OFF: NetworkState = {
  available: true,
  tunnel: true,
  enabled: false,
  status: "off",
  exitId: null,
  exits: [],
  protocol: "auto",
  activeProtocol: null,
  computers: [{ id: "env-1", name: "uno-work", current: true, kind: "cloud", status: "off" }],
  permission: "granted",
  otherVpn: null,
  since: null,
  proxy: null,
  canImport: true,
};

function exit(partial: Partial<NetworkExit> & Pick<NetworkExit, "id" | "kind">): NetworkExit {
  return {
    label: partial.id,
    country: null,
    city: null,
    address: null,
    latencyMs: null,
    online: true,
    addressType: "unknown",
    protocols: [],
    ...partial,
  };
}

const GERMANY = exit({
  id: "uno-7",
  kind: "uno",
  label: "Germany",
  country: "DE",
  city: "Frankfurt",
  address: "185.0.0.12",
  addressType: "clean",
  online: false,
  note: "Coming soon",
});
const FRANCE = exit({
  id: "uno-8",
  kind: "uno",
  label: "France",
  country: "FR",
  address: "91.0.0.40",
  addressType: "clean",
  online: false,
  note: "Coming soon",
});
const PROXY = exit({ id: "proxy", kind: "proxy", label: "proxy.example.com" });
const OFFICE = exit({
  id: "config-ab12",
  kind: "config",
  label: "Office VPN",
  protocols: ["amneziawg"],
  removable: true,
});
const NOT_SET_UP_BOX = exit({
  id: "box-12",
  kind: "computer",
  label: "build-box",
  online: true,
  note: "Uno sets it up when you pick it",
});

const PROXY_INFO = {
  scheme: "socks5" as const,
  host: "proxy.example.com",
  port: 1080,
  username: "me",
  hasPassword: true,
  skip: [],
  alwaysDirect: [],
  check: null,
};

describe("one list of the account's exits", () => {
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

  it("with nothing at all: the Uno data center, used by everything, and the clean-address offer", () => {
    const model = buildNetworkModel({ daemon: OFF, account: EMPTY_ACCOUNT });
    expect(model.exits.map((e) => e.id)).toEqual(["dc"]);
    expect(model.headline).toBe(
      "Your computers, bots and AI go online through the Uno data center.",
    );
    expect(usageWords(model.exits[0]!)).toBe("Used by everything");
    expect(model.offerClean).toBe(true);
    expect(model.loadIssue).toBeNull();
    expect(model.alert).toBeNull();
  });

  it("the account didn't answer (403, 5xx, network): no offer to buy, a retry line instead", () => {
    const model = buildNetworkModel({ daemon: OFF, account: null });
    expect(model.offerClean).toBe(false);
    expect(model.loadIssue).toBe("addresses");
    expect(model.headline).not.toContain("Uno data center");
    expect(usageWords(model.exits[0]!)).toBe("");
    // Still asking: nothing said yet either way.
    const loading = buildNetworkModel({ daemon: OFF, account: null, accountLoad: "loading" });
    expect(loading.offerClean).toBe(false);
    expect(loading.loadIssue).toBeNull();
  });

  it("the plan includes addresses, none yet: no offer to buy", () => {
    const model = buildNetworkModel({
      daemon: OFF,
      account: { ...EMPTY_ACCOUNT, exitIp: { ...EMPTY_ACCOUNT.exitIp!, included: 1 } },
    });
    expect(model.offerClean).toBe(false);
  });

  it("the proxies didn't load: said, never read as 'no proxies'", () => {
    const model = buildNetworkModel({
      daemon: OFF,
      account: { ...EMPTY_ACCOUNT, proxiesFailed: true },
    });
    expect(model.loadIssue).toBe("proxies");
    expect(usageWords(model.exits[0]!)).not.toBe("Used by everything");
  });

  it("one Uno address: shown as ready (never 'soon'), the sentence names it", () => {
    const model = buildNetworkModel({ daemon: { ...OFF, exits: [GERMANY] }, account: null });
    expect(model.exits.map((e) => [e.id, e.kind, e.state])).toEqual([
      ["uno-7", "uno_clean", "ready"],
    ]);
    expect(model.exits[0]!.note).toBeNull();
    expect(model.exits[0]!.usedBy).toBeNull();
    expect(model.headline).toBe("Your computers, bots and AI go online through Germany.");
    expect(model.offerClean).toBe(false);
  });

  it("one unused Uno address while datacenter carries computers: headline stays honest", () => {
    const headline = automaticHeadline(
      [
        {
          id: "uno-7",
          kind: "uno_clean",
          label: "Germany",
          country: "DE",
          city: null,
          ip: "188.208.124.17",
          network: null,
          addressType: "clean",
          state: "ready",
          onlyOn: null,
          usedBy: [],
          offline: [],
          type: null,
          latencyMs: null,
          check: null,
          note: null,
          change: null,
          ref: { source: "account-address", addressId: 7, country: "DE" },
        },
        {
          id: "uno-datacenter",
          kind: "uno_datacenter",
          label: "Uno data center",
          country: null,
          city: null,
          ip: null,
          network: null,
          addressType: "datacenter",
          state: "ready",
          onlyOn: null,
          usedBy: [{ id: "box-1", name: "uno-work" }],
          offline: [],
          type: null,
          latencyMs: null,
          check: null,
          note: null,
          change: null,
          ref: { source: "datacenter" },
        },
      ],
      0,
    );
    expect(headline).toBe(
      "Your computers, bots and AI go online through the Uno data center.",
    );
  });

  it("several addresses: the general sentence", () => {
    const model = buildNetworkModel({
      daemon: { ...OFF, exits: [GERMANY, FRANCE] },
      account: null,
    });
    expect(model.headline).toBe("Your computers, bots and AI go online through Uno addresses.");
  });

  it("hides cloud computers that aren't set up as exits", () => {
    const model = buildNetworkModel({
      daemon: { ...OFF, exits: [GERMANY, NOT_SET_UP_BOX] },
      account: null,
    });
    expect(model.exits.some((e) => e.id === "box-12")).toBe(false);
    const ready = buildNetworkModel({
      daemon: { ...OFF, exits: [GERMANY, { ...NOT_SET_UP_BOX, address: "5.6.7.8", note: null }] },
      account: null,
    });
    expect(ready.exits.find((e) => e.id === "box-12")?.kind).toBe("computer");
  });

  it("own proxy and config live on this computer only; a proxy that failed its check is down but takes nobody offline", () => {
    const model = buildNetworkModel({
      daemon: {
        ...OFF,
        exits: [GERMANY, OFFICE, PROXY],
        proxy: { ...PROXY_INFO, check: { status: "failed", reason: "No answer", at: "x" } },
      },
      account: null,
    });
    const proxy = model.exits.find((e) => e.id === "proxy")!;
    const office = model.exits.find((e) => e.id === "config-ab12")!;
    expect(proxy).toMatchObject({
      kind: "own_proxy",
      onlyOn: "uno-work",
      type: "socks5",
      state: "down",
    });
    expect(office).toMatchObject({ kind: "own_tunnel", onlyOn: "uno-work", type: "amneziawg" });
    expect(usageWords(office)).toBe("Not used");
    expect(exitStatusWords(proxy)).toBe("Not answering");
    expect(model.alert).toBeNull();
    expect(model.savedProxy).toBe("proxy.example.com:1080");
    // Order: Uno first, then own tunnels, then proxies.
    expect(model.exits.map((e) => e.id)).toEqual(["uno-7", "config-ab12", "proxy"]);
  });

  it("additional saved proxies are local, keep their own type and check, and check/remove by their own exitId", () => {
    expect(isLocalDaemonExit("proxy")).toBe(true);
    expect(isLocalDaemonExit("proxy-us01")).toBe(true);
    expect(isLocalDaemonExit("config-ab12")).toBe(true);
    expect(isLocalDaemonExit("uno-7")).toBe(false);
    expect(isLocalDaemonExit("box-12")).toBe(false);

    const extraHttp = exit({
      id: "proxy-us01",
      kind: "proxy",
      label: "Work US HTTP",
      proxyScheme: "http",
      address: "198.51.100.42",
      country: "US",
      latencyMs: 65,
      online: true,
      removable: true,
    });
    const extraDownHttps = exit({
      id: "proxy-eu02",
      kind: "proxy",
      label: "Backup EU HTTPS",
      proxyScheme: "https",
      address: null,
      country: null,
      latencyMs: null,
      online: false,
      removable: true,
    });
    const extraNoScheme = exit({
      id: "proxy-legacy",
      kind: "proxy",
      label: "Legacy extra",
      address: null,
      country: null,
      latencyMs: null,
      online: true,
      removable: true,
    });

    const daemon: NetworkState = {
      ...OFF,
      enabled: true,
      status: "on",
      exitId: "proxy-us01",
      exits: [GERMANY, PROXY, extraHttp, extraDownHttps, extraNoScheme],
      proxy: {
        ...PROXY_INFO,
        scheme: "socks5",
        check: { status: "failed", reason: "Primary proxy failed", at: "2026-12-18T10:00:00Z" },
      },
    };
    const model = buildNetworkModel({ daemon, account: null });

    const primary = model.exits.find((e) => e.id === "proxy")!;
    const us = model.exits.find((e) => e.id === "proxy-us01")!;
    const eu = model.exits.find((e) => e.id === "proxy-eu02")!;
    const legacy = model.exits.find((e) => e.id === "proxy-legacy")!;

    expect(primary).toMatchObject({
      kind: "own_proxy",
      type: "socks5",
      state: "down",
      ref: { source: "daemon", daemonExitId: "proxy", local: true },
      check: { ok: false, reason: "Primary proxy failed" },
    });
    expect(us).toMatchObject({
      kind: "own_proxy",
      type: "http",
      state: "ready",
      onlyOn: "uno-work",
      ref: { source: "daemon", daemonExitId: "proxy-us01", local: true },
      check: { ok: true, ip: "198.51.100.42", country: "US", latencyMs: 65 },
    });
    expect(usageWords(us)).toBe("uno-work");
    expect(model.overrides).toBe(1);

    expect(eu).toMatchObject({
      kind: "own_proxy",
      type: "https",
      state: "down",
      ref: { source: "daemon", daemonExitId: "proxy-eu02", local: true },
      check: { ok: false, ip: null },
    });
    expect(legacy).toMatchObject({
      kind: "own_proxy",
      type: null,
      state: "ready",
      ref: { source: "daemon", daemonExitId: "proxy-legacy", local: true },
      check: null,
    });

    // Check passes each proxy's own exitId; remove uses { proxy: null } only for primary.
    expect(daemonCheckExitId(primary)).toBe("proxy");
    expect(daemonCheckExitId(us)).toBe("proxy-us01");
    expect(daemonCheckExitId(eu)).toBe("proxy-eu02");
    expect(daemonRemoveChange(primary)).toEqual({ proxy: null });
    expect(daemonRemoveChange(us)).toEqual({ removeExitId: "proxy-us01" });
    expect(daemonRemoveChange(eu)).toEqual({ removeExitId: "proxy-eu02" });

    // Switching / restoring after import treats proxy-us01 as a local daemon exit.
    expect(daemonChangeFor(OFF, "proxy-us01")).toEqual({ exitId: "proxy-us01" });
    expect(daemonChangeFor(daemon, AUTOMATIC)).toEqual({ enabled: false });
    expect(restoreAfterImport(daemon, { ...daemon, exitId: "config-new" })).toEqual({
      exitId: "proxy-us01",
    });
  });

  it("this computer on its own config that stopped: alert, headline, the Home line", () => {
    const model = buildNetworkModel({
      daemon: {
        ...OFF,
        enabled: true,
        status: "down",
        exitId: "config-ab12",
        exits: [GERMANY, OFFICE],
        computers: [
          { id: "env-1", name: "uno-work", current: true, kind: "cloud", status: "down" },
        ],
      },
      account: null,
    });
    const office = model.exits.find((e) => e.id === "config-ab12")!;
    expect(office.state).toBe("down");
    expect(exitStatusWords(office)).toBe("Not answering · 1 computer offline");
    expect(model.alert?.headline).toBe(
      "Office VPN isn't answering. uno-work is offline until it's back.",
    );
    expect(model.alert?.widgetLine).toBe("Office VPN exit is down · uno-work offline");
    expect(model.headline).toBe(model.alert?.headline);
  });

  it("counts what doesn't use Automatic", () => {
    const model = buildNetworkModel({
      daemon: {
        ...OFF,
        enabled: true,
        status: "on",
        exitId: "proxy",
        exits: [GERMANY, PROXY],
        proxy: PROXY_INFO,
      },
      account: null,
    });
    expect(model.overrides).toBe(1);
    expect(model.headline).toBe(
      "Your computers, bots and AI go online through Germany. 1 thing uses another exit.",
    );
    expect(usageWords(model.exits.find((e) => e.id === "proxy")!)).toBe("uno-work");
  });

  it("a share-link exit: its kind, a check of its own whether used or not", () => {
    const LINK = exit({
      id: "config-cd34",
      kind: "config",
      label: "Frankfurt home",
      protocols: [],
      linkProtocol: "vless",
      address: "203.0.113.10",
      country: "DE",
      latencyMs: 80,
      removable: true,
    });
    const DEAD = exit({
      id: "config-ef56",
      kind: "config",
      label: "Tokyo",
      protocols: [],
      linkProtocol: "hysteria2",
      online: false,
      removable: true,
    });
    const model = buildNetworkModel({
      daemon: { ...OFF, exits: [LINK, DEAD], linkProtocols: ["vless", "hysteria2"] },
      account: null,
    });
    expect(model.canAddLinks).toBe(true);
    const link = model.exits.find((e) => e.id === "config-cd34")!;
    expect(link).toMatchObject({
      kind: "own_tunnel",
      type: "vless",
      state: "ready",
      checkable: true,
      check: { ok: true, ip: "203.0.113.10", country: "DE", latencyMs: 80 },
    });
    expect(usageWords(link)).toBe("Not used");
    const dead = model.exits.find((e) => e.id === "config-ef56")!;
    expect(dead).toMatchObject({ type: "hysteria2", state: "down", check: { ok: false } });
    // Down but nobody on it: no alert.
    expect(model.alert).toBeNull();
    // An older daemon: no links, no check by exit.
    const old = buildNetworkModel({ daemon: { ...OFF, exits: [OFFICE] }, account: null });
    expect(old.canAddLinks).toBe(false);
    expect(old.exits.find((e) => e.id === "config-ab12")?.checkable).toBe(false);
  });

  it("a daemon without Network: nothing to add, the data center only", () => {
    const model = buildNetworkModel({ daemon: { ...OFF, available: false }, account: null });
    expect(model.available).toBe(false);
    expect(model.canAddProxy).toBe(false);
    expect(model.canAddConfig).toBe(false);
    expect(model.canAddLinks).toBe(false);
    expect(model.assignments).toEqual([]);
  });

  it("1b: the console's addresses replace the daemon's, with who is on them", () => {
    const account: AccountNetworkSnapshot = {
      exitIp: {
        enabled: true,
        available: true,
        model: "account",
        failMode: "offline",
        included: 2,
        held: 2,
        addresses: [
          {
            id: 7,
            country: "DE",
            countryName: "Germany",
            city: "Frankfurt",
            ip: "185.0.0.12",
            network: "AS3320 Telekom",
            state: "on",
            changeAllowed: false,
            nextChangeAt: "2027-01-12T00:00:00Z",
            pendingCountry: "",
            computers: [
              { id: 1, name: "a" },
              { id: 2, name: "b" },
              { id: 3, name: "c" },
            ],
          },
          {
            id: 8,
            country: "FR",
            countryName: "France",
            city: "",
            ip: "91.0.0.40",
            network: "",
            state: "down",
            changeAllowed: true,
            nextChangeAt: null,
            pendingCountry: "",
            computers: [{ id: 4, name: "d" }],
          },
        ],
        computers: [
          {
            id: 1,
            name: "a",
            addressId: 7,
            currentExit: "clean",
            country: "DE",
            ip: "185.0.0.12",
            proxyId: null,
          },
          {
            id: 5,
            name: "e",
            addressId: 0,
            currentExit: "datacenter",
            country: "",
            ip: "",
            proxyId: null,
          },
          {
            id: 6,
            name: "f",
            addressId: 0,
            currentExit: "custom",
            country: "",
            ip: "",
            proxyId: 3,
          },
        ],
        countries: [],
      },
      proxies: [
        {
          id: 3,
          name: "Shop",
          kind: "socks5",
          host: "h",
          port: 1,
          country: "US",
          exitIp: "1.2.3.4",
          checkOk: true,
          checkError: "",
          checkedAt: null,
        },
      ],
    };
    const model = buildNetworkModel({ daemon: { ...OFF, exits: [GERMANY, FRANCE] }, account });
    expect(model.exits.map((e) => e.id)).toEqual(["uno-7", "uno-8", "dc", "proxy:3"]);
    expect(usageWords(model.exits[0]!)).toBe("3 computers");
    expect(model.exits[0]!.change).toEqual({ allowed: false, nextAt: "2027-01-12T00:00:00Z" });
    expect(model.exits.find((e) => e.id === "dc")!.usedBy).toEqual([{ id: "box-5", name: "e" }]);
    // A SOCKS5 proxy whose check passed: "Working · United States", not "Not checked".
    expect(addressBadgeWords(model.exits.find((e) => e.id === "proxy:3")!)).toBe(
      "Working · United States",
    );
    expect(addressBadgeWords(model.exits.find((e) => e.id === "dc")!)).toBe("Datacenter");
    expect(model.exits.find((e) => e.id === "proxy:3")!.usedBy).toEqual([
      { id: "box-6", name: "f" },
    ]);
    expect(model.accountOpen).toBe(true);
    // Cloud computers can be switched: addresses, the data center, the account's proxies.
    const f = model.assignments.find((a) => a.boxId === 6)!;
    expect(f).toMatchObject({ value: "proxy:3", valueLabel: "Shop" });
    expect(f.options?.map((o) => o.value)).toEqual(["uno-7", "uno-8", "dc", "proxy:3"]);
    expect(model.overrides).toBe(1);
    expect(model.alert?.headline).toBe(
      "France isn't answering. d is offline until it's back. You can move them to Germany.",
    );

    // The same proxy once it stops answering (QA 14.12, a06a): one "Not answering"
    // — on the badge — the country beside it, the status column only says who is offline.
    const shop = model.exits.find((e) => e.id === "proxy:3")!;
    expect(badgeSaysDown(shop)).toBe(false);
    expect(addressBadgeCaption(shop)).toBe("");
    expect(exitRowStatusWords(shop)).toBe(exitStatusWords(shop));
    const down = { ...shop, state: "down" as const, offline: [{ id: "box-6", name: "f" }] };
    expect(badgeSaysDown(down)).toBe(true);
    expect(addressBadgeWords(down)).toBe("Not answering");
    expect(addressBadgeCaption(down)).toBe("United States");
    expect(exitRowStatusWords(down)).toBe("1 computer offline");
    expect(exitStatusWords(down)).toBe("Not answering · 1 computer offline");
    expect(exitRowStatusWords({ ...down, offline: [] })).toBe("");
    // A classified address keeps its kind on the badge; the status says it is down.
    const dc = { ...model.exits.find((e) => e.id === "dc")!, state: "down" as const };
    expect(addressBadgeWords(dc)).toBe("Datacenter");
    expect(exitRowStatusWords(dc)).toBe(exitStatusWords(dc));
  });
});

describe("who uses what", () => {
  it("this computer: Automatic plus its own exits; the others are shown, not picked", () => {
    const model = buildNetworkModel({
      daemon: {
        ...OFF,
        exits: [GERMANY, OFFICE, PROXY],
        proxy: PROXY_INFO,
        computers: [
          ...OFF.computers,
          { id: "dev-mac", name: "MacBook", current: false, kind: "desktop", status: "asleep" },
        ],
      },
      account: null,
    });
    const [self, mac] = model.assignments;
    expect(self).toMatchObject({ current: true, value: AUTOMATIC, valueLabel: "Automatic" });
    expect(self!.options?.map((o) => o.value)).toEqual([AUTOMATIC, "config-ab12", "proxy"]);
    expect(mac).toMatchObject({ current: false, options: null, note: "Asleep" });
  });

  it("only this computer's own exit is switched off; the account's is left alone", () => {
    const onProxy = {
      ...OFF,
      enabled: true,
      status: "on" as const,
      exitId: "proxy",
      proxy: PROXY_INFO,
    };
    expect(daemonChangeFor(onProxy, AUTOMATIC)).toEqual({ enabled: false });
    expect(daemonChangeFor(onProxy, "config-ab12")).toEqual({ exitId: "config-ab12" });
    expect(daemonChangeFor(onProxy, "proxy")).toBeNull();
    const onAccount = { ...OFF, enabled: true, status: "on" as const, exitId: "box-12" };
    expect(daemonChangeFor(onAccount, AUTOMATIC)).toBeNull();
    expect(daemonChangeFor(onAccount, "uno-7")).toBeNull();
  });

  it("an import doesn't move this computer: back to what it was on", () => {
    // A daemon that took `activate: false` stayed put: nothing to undo.
    const onProxy = { ...OFF, enabled: true, exitId: "proxy" };
    expect(restoreAfterImport(OFF, OFF)).toBeNull();
    expect(restoreAfterImport(onProxy, onProxy)).toBeNull();
    // An older one switched to the new config: back.
    expect(restoreAfterImport(onProxy, { ...onProxy, exitId: "config-new" })).toEqual({
      exitId: "proxy",
    });
    expect(restoreAfterImport(OFF, { ...OFF, enabled: true, exitId: "config-new" })).toEqual({
      enabled: false,
    });
    expect(restoreAfterImport(OFF)).toEqual({ enabled: false });
    expect(restoreAfterImport({ ...OFF, enabled: true, exitId: "proxy" })).toEqual({
      exitId: "proxy",
    });
    expect(restoreAfterImport({ ...OFF, enabled: true, exitId: "box-12" })).toEqual({
      enabled: false,
    });
  });
});

describe("Add exit recognises what was pasted", () => {
  it("proxies in every usual shape", () => {
    expect(recognizeExit("socks5://me:p%40ss@203.0.113.9:1080")).toEqual({
      kind: "proxy",
      guessed: false,
      proxy: {
        scheme: "socks5",
        host: "203.0.113.9",
        port: 1080,
        username: "me",
        password: "p@ss",
      },
    });
    expect(recognizeExit("socks5h://proxy.example.com:9050")).toMatchObject({
      kind: "proxy",
      proxy: { scheme: "socks5", host: "proxy.example.com", port: 9050 },
    });
    expect(recognizeExit("http://proxy.example.com")).toMatchObject({
      proxy: { scheme: "http", port: 80 },
    });
    expect(recognizeExit("https://proxy.example.com:8443/")).toMatchObject({
      proxy: { scheme: "https", port: 8443 },
    });
    expect(recognizeExit("1.2.3.4:8000:user:secret")).toEqual({
      kind: "proxy",
      guessed: true,
      proxy: { scheme: "http", host: "1.2.3.4", port: 8000, username: "user", password: "secret" },
    });
    expect(recognizeExit("  proxy.example.com:3128 ")).toMatchObject({
      kind: "proxy",
      guessed: true,
      proxy: { host: "proxy.example.com", port: 3128 },
    });
    expect(recognizeExit("user:pw@10.0.0.1:3128")).toMatchObject({
      proxy: { host: "10.0.0.1", username: "user", password: "pw" },
    });
    expect(recognizeExit("socks5://[2001:db8::1]:1080")).toMatchObject({
      proxy: { host: "2001:db8::1", port: 1080 },
    });
  });

  it("refuses broken proxies and lists", () => {
    expect(recognizeExit("socks5://host:70000")).toMatchObject({ kind: "invalid" });
    expect(recognizeExit("1.2.3.4:80\n5.6.7.8:80")).toMatchObject({
      kind: "invalid",
      message: expect.stringContaining("one proxy at a time"),
    });
  });

  it("WireGuard and AmneziaWG configs", () => {
    const wg =
      "[Interface]\nPrivateKey = abc\nAddress = 10.0.0.2/32\n\n[Peer]\nPublicKey = x\nEndpoint = vpn.example.com:51820";
    expect(recognizeExit(wg, "office.conf")).toEqual({
      kind: "config",
      type: "wireguard",
      conf: wg,
      label: "office",
    });
    expect(recognizeExit(`${wg}\n`.replace("Address", "Jc = 4\nJmin = 40\nAddress"))).toMatchObject(
      {
        kind: "config",
        type: "amneziawg",
        label: null,
      },
    );
    expect(recognizeExit("[Interface]\nPrivateKey = abc")).toMatchObject({
      kind: "invalid",
      message: expect.stringContaining("[Peer]"),
    });
  });

  it("says calmly what's coming soon, and saves nothing", () => {
    const cases: Array<[string, string, string?]> = [
      ["vmess://eyJ2IjoiMiJ9", "VMess"],
      ["tuic://uuid:pw@host:443", "TUIC"],
      ["vpn://AAAA", "An Amnezia link"],
      ["client\ndev tun\nremote vpn.example.com 1194\n<ca>\n</ca>", "OpenVPN"],
      ["anything", "OpenVPN", "work.ovpn"],
      ['{"outbounds":[{"type":"vless"}]}', "A sing-box or Xray config"],
      ["proxies:\n  - name: a", "A Clash config"],
      ["https://provider.example.com/sub/abc123", "A subscription link"],
    ];
    for (const [text, what, file] of cases) {
      expect(recognizeExit(text, file)).toEqual({
        kind: "unsupported",
        message: `${what} is coming soon. Nothing was saved.`,
      });
    }
  });

  // Made-up keys and hosts (documentation ranges): nothing here is a real exit.
  const VLESS_REALITY =
    "vless://11111111-2222-4333-8444-555555555555@203.0.113.10:443?type=tcp&security=reality&pbk=FAKEpublicKEYfakeKEYfakeKEYfakeKEYfake000&sid=0a1b2c&sni=www.example.com&fp=chrome&flow=xtls-rprx-vision#Frankfurt%20home";
  const HY2 = "hysteria2://not-a-real-password@203.0.113.11:8443?sni=example.com&insecure=0#Tokyo";
  const HY2_SHORT = "hy2://fakepass@[2001:db8::7]:443";
  const SS = "ss://Y2hhY2hhMjAtaWV0Zi1wb2x5MTMwNTpmYWtlLXBhc3M@203.0.113.12:8388#Office%20SS";
  const TROJAN = "trojan://fake-trojan-pass@vpn.example.com:443?security=tls&sni=vpn.example.com";

  it("VLESS (Reality too), Hysteria2, Shadowsocks and Trojan links are exits", () => {
    expect(recognizeExit(VLESS_REALITY)).toEqual({
      kind: "config",
      type: "vless",
      conf: VLESS_REALITY,
      label: "Frankfurt home",
    });
    expect(recognizeExit(`  ${HY2}\n`)).toEqual({
      kind: "config",
      type: "hysteria2",
      conf: HY2,
      label: "Tokyo",
    });
    expect(recognizeExit(HY2_SHORT)).toEqual({
      kind: "config",
      type: "hysteria2",
      conf: HY2_SHORT,
      label: null,
    });
    expect(recognizeExit(SS)).toEqual({
      kind: "config",
      type: "shadowsocks",
      conf: SS,
      label: "Office SS",
    });
    expect(recognizeExit(TROJAN)).toEqual({
      kind: "config",
      type: "trojan",
      conf: TROJAN,
      label: null,
    });
    // The scheme in any case.
    expect(recognizeExit(TROJAN.replace("trojan", "TROJAN"))).toMatchObject({ type: "trojan" });
  });

  it("one link at a time: a list saves nothing", () => {
    expect(recognizeExit(`${VLESS_REALITY}\n${TROJAN}`)).toEqual({
      kind: "invalid",
      message: "Paste one link at a time. Nothing was saved.",
    });
  });

  it("nothing, or something unknown", () => {
    expect(recognizeExit("   ")).toEqual({ kind: "empty" });
    expect(recognizeExit("hello world")).toMatchObject({
      kind: "invalid",
      message: expect.stringContaining("doesn't recognise"),
    });
  });
});

describe("switching a cloud computer (1b)", () => {
  const account: AccountNetworkSnapshot = {
    exitIp: {
      enabled: true,
      available: true,
      model: "account",
      failMode: "offline",
      included: 2,
      held: 2,
      addresses: [
        {
          id: 7,
          country: "DE",
          countryName: "Germany",
          city: "",
          ip: "1.1.1.1",
          network: "",
          state: "on",
          computers: [{ id: 1, name: "uno-work" }],
          changeAllowed: true,
          nextChangeAt: null,
          pendingCountry: "",
        },
        {
          id: 8,
          country: "FR",
          countryName: "France",
          city: "",
          ip: "2.2.2.2",
          network: "",
          state: "on",
          computers: [],
          changeAllowed: true,
          nextChangeAt: null,
          pendingCountry: "",
        },
      ],
      computers: [
        {
          id: 1,
          name: "uno-work",
          addressId: 7,
          currentExit: "clean",
          country: "DE",
          ip: "1.1.1.1",
          proxyId: null,
        },
        {
          id: 2,
          name: "build",
          addressId: 0,
          currentExit: "custom",
          country: "",
          ip: "",
          proxyId: 3,
        },
      ],
      countries: [
        { code: "FR", name: "France", available: true },
        { code: "JP", name: "Japan", available: false },
      ],
    },
    proxies: [
      {
        id: 3,
        name: "Shop",
        kind: "socks5",
        host: "h",
        port: 1,
        country: "",
        exitIp: "",
        checkOk: true,
        checkError: "",
        checkedAt: null,
      },
    ],
  };
  const daemon: NetworkState = { ...OFF, exits: [OFFICE] };
  const model = buildNetworkModel({ daemon, account });
  const self = model.assignments.find((a) => a.current)!;
  const build = model.assignments.find((a) => a.boxId === 2)!;
  const context = { daemon, exits: model.exits };

  it("this cloud computer gets the console's exits and its own", () => {
    expect(model.assignments).toHaveLength(2);
    expect(self).toMatchObject({ boxId: 1, value: "uno-7", valueLabel: "Germany" });
    expect(self.options?.map((o) => o.value)).toEqual([
      "uno-7",
      "uno-8",
      "dc",
      "proxy:3",
      "config-ab12",
    ]);
    expect(model.countries).toEqual([{ code: "FR", name: "France" }]);
  });

  it("plans the steps in the console's order", () => {
    expect(planAssignment(self, "uno-8", context)).toEqual([
      { kind: "box-address", boxId: 1, country: "FR" },
    ]);
    expect(planAssignment(self, "proxy:3", context)).toEqual([
      { kind: "box-address", boxId: 1, country: null },
      { kind: "box-proxy", boxId: 1, proxyId: 3 },
    ]);
    expect(planAssignment(build, "uno-7", context)).toEqual([
      { kind: "box-proxy", boxId: 2, proxyId: null },
      { kind: "box-address", boxId: 2, country: "DE" },
    ]);
    expect(planAssignment(build, "dc", context)).toEqual([
      { kind: "box-proxy", boxId: 2, proxyId: null },
      { kind: "box-address", boxId: 2, country: null },
    ]);
    expect(planAssignment(self, "config-ab12", context)).toEqual([
      { kind: "daemon", change: { exitId: "config-ab12" } },
    ]);
    expect(planAssignment(build, "config-ab12", context)).toEqual([]);
  });

  it("this computer on its own config: turned off first, then the console", () => {
    const onConfig = { ...daemon, enabled: true, status: "on" as const, exitId: "config-ab12" };
    const m = buildNetworkModel({ daemon: onConfig, account });
    const me = m.assignments.find((a) => a.current)!;
    expect(me.value).toBe("config-ab12");
    expect(planAssignment(me, "uno-8", { daemon: onConfig, exits: m.exits })).toEqual([
      { kind: "daemon", change: { enabled: false } },
      { kind: "box-address", boxId: 1, country: "FR" },
    ]);
  });
});

describe("exitDisplayName", () => {
  it("drops the provider's ISP numbering", () => {
    expect(exitDisplayName("Germany (ISP #6)")).toBe("Germany");
    expect(exitDisplayName("US Virginia ISP #5")).toBe("US Virginia");
    expect(exitDisplayName("Office proxy")).toBe("Office proxy");
  });
});
