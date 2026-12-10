import { describe, expect, it } from "vitest";
import type { NetworkExit, NetworkState } from "@t3tools/contracts";

import {
  describeNetworkExit,
  findAddedProxyExitId,
  formatExitOptionLabel,
  normalizeNetworkExitSelection,
  partitionNetworkExits,
} from "./ConnectionNetworkExitSelect";

const US_PROXY: NetworkExit = {
  id: "proxy",
  kind: "proxy",
  label: "US Corp Proxy",
  country: "US",
  city: null,
  address: "203.0.113.10",
  latencyMs: 25,
  online: true,
  addressType: "clean",
  protocols: [],
};

const DE_TUNNEL: NetworkExit = {
  id: "config:wg-de",
  kind: "config",
  label: "Frankfurt WG",
  country: "DE",
  city: "Frankfurt",
  address: "198.51.100.4",
  latencyMs: 18,
  online: true,
  addressType: "unknown",
  protocols: ["wireguard"],
};

const BASE_NETWORK: NetworkState = {
  available: true,
  tunnel: true,
  enabled: true,
  status: "on",
  exitId: "config:wg-de",
  exits: [US_PROXY, DE_TUNNEL],
  protocol: "auto",
  activeProtocol: "wireguard",
  computers: [],
  permission: "granted",
  otherVpn: null,
  since: null,
  proxy: null,
};

describe("ConnectionNetworkExitSelect helpers", () => {
  it("normalizes empty and inherit values", () => {
    expect(normalizeNetworkExitSelection(undefined)).toBe("inherit");
    expect(normalizeNetworkExitSelection("")).toBe("inherit");
    expect(normalizeNetworkExitSelection("inherit")).toBe("inherit");
    expect(normalizeNetworkExitSelection("direct")).toBe("direct");
    expect(normalizeNetworkExitSelection("  proxy  ")).toBe("proxy");
  });

  it("formats exit options with country flags and kind labels", () => {
    expect(formatExitOptionLabel(US_PROXY)).toBe("🇺🇸 US Corp Proxy · Proxy");
    expect(formatExitOptionLabel(DE_TUNNEL)).toBe("🇩🇪 Frankfurt WG · Tunnel");
  });

  it("describes inherit, direct, pinned, and missing fail-closed exits", () => {
    expect(describeNetworkExit(undefined, BASE_NETWORK)).toEqual({
      label: "Computer (Frankfurt WG)",
      status: "inherit",
    });
    expect(describeNetworkExit(undefined, { ...BASE_NETWORK, enabled: false })).toEqual({
      label: "Same as computer",
      status: "inherit",
    });
    expect(describeNetworkExit("direct", BASE_NETWORK)).toEqual({
      label: "Direct",
      status: "direct",
    });
    expect(describeNetworkExit("proxy", BASE_NETWORK)).toEqual({
      label: "🇺🇸 US Corp Proxy",
      status: "pinned",
    });
    expect(describeNetworkExit("deleted-exit", BASE_NETWORK)).toEqual({
      label: "Missing exit (deleted-exit)",
      status: "missing",
    });
  });

  it("partitions exits clearly into Uno account addresses, imported tunnels, and custom proxies", () => {
    const unoDe: NetworkExit = {
      id: "uno-de",
      kind: "uno",
      label: "Germany",
      country: "DE",
      city: "Frankfurt",
      address: "198.51.100.1",
      latencyMs: 22,
      online: true,
      addressType: "clean",
      protocols: ["wireguard"],
    };
    const cloudBox: NetworkExit = {
      id: "box-395",
      kind: "computer",
      label: "uno-work",
      country: "NL",
      city: "Amsterdam",
      address: "203.0.113.5",
      latencyMs: 30,
      online: true,
      addressType: "datacenter",
      protocols: ["wireguard"],
    };
    const extraProxy: NetworkExit = {
      ...US_PROXY,
      id: "proxy-abcd1234",
      label: "Work US Proxy",
      removable: true,
    };

    const grouped = partitionNetworkExits([US_PROXY, DE_TUNNEL, unoDe, cloudBox, extraProxy]);
    expect(grouped.accountAddresses.map((e) => e.id)).toEqual(["uno-de", "box-395"]);
    expect(grouped.tunnels.map((e) => e.id)).toEqual(["config:wg-de"]);
    expect(grouped.proxies.map((e) => e.id)).toEqual(["proxy", "proxy-abcd1234"]);

    expect(findAddedProxyExitId([US_PROXY, unoDe], [US_PROXY, unoDe, extraProxy])).toBe(
      "proxy-abcd1234",
    );
    expect(findAddedProxyExitId([US_PROXY], [US_PROXY])).toBeNull();
  });
});
