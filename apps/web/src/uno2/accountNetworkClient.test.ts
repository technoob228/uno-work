import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => [] as Array<[string, string, unknown]>);
const answers = vi.hoisted(() => ({
  next: null as null | ((method: string, path: string) => Promise<unknown>),
}));

vi.mock("../account/unoAccount", () => {
  class AccountHttpError extends Error {
    readonly status: number;
    constructor(status: number, message: string) {
      super(message);
      this.status = status;
    }
  }
  class AccountSignInRequiredError extends Error {}
  class AccountUnavailableError extends Error {}
  return {
    AccountHttpError,
    AccountSignInRequiredError,
    AccountUnavailableError,
    accountRequest: vi.fn(async (method: string, path: string, body?: unknown) => {
      if (answers.next) return answers.next(method, path);
      calls.push([method, path, body]);
      return { proxy: { id: 9, kind: "socks5", host: "h", port: 1080, check_ok: true } };
    }),
  };
});

const client = await import("./accountNetworkClient");
const unoAccount = (await import("../account/unoAccount")) as unknown as {
  AccountHttpError: new (status: number, message: string) => Error;
  AccountSignInRequiredError: new (message: string) => Error;
};

beforeEach(() => {
  calls.length = 0;
});

describe("the account's network in the console (stage 1b)", () => {
  it("reads the console, and a refusal of its allowlist (403) is just 'not open'", async () => {
    expect(client.ACCOUNT_NETWORK_ROUTES_OPEN).toBe(true);
    answers.next = async (_m, path) => {
      if (path === "/api/v1/exit-ip") {
        return {
          computers: [
            { id: 2, name: "b", current_exit: "custom" },
            { id: 1, current_exit: "clean", address_id: 7 },
          ],
        };
      }
      if (path === "/api/v1/boxes/2/egress-proxy") return { proxy: { id: 3 } };
      return { proxies: [{ id: 3, kind: "socks5" }] };
    };
    const snapshot = await client.loadAccountNetwork();
    expect(snapshot?.exitIp?.computers.map((c) => [c.id, c.proxyId])).toEqual([
      [2, 3],
      [1, null],
    ]);
    expect(snapshot?.proxies.map((p) => p.id)).toEqual([3]);
    expect(snapshot?.proxiesFailed).toBeUndefined();

    // The proxies alone refused: the addresses still come, the proxies are "not known".
    answers.next = async (_m, path) => {
      if (path === "/api/v1/exit-ip") return { computers: [] };
      throw new unoAccount.AccountHttpError(403, "NOT_ALLOWED");
    };
    const partial = await client.loadAccountNetwork();
    expect(partial?.proxies).toEqual([]);
    expect(partial?.proxiesFailed).toBe(true);

    answers.next = async () => {
      throw new unoAccount.AccountHttpError(403, "NOT_ALLOWED");
    };
    await expect(client.loadAccountNetwork()).resolves.toBeNull();
    answers.next = async () => {
      throw new unoAccount.AccountSignInRequiredError("sign in");
    };
    await expect(client.loadAccountNetwork()).resolves.toBeNull();
    answers.next = async () => {
      throw new unoAccount.AccountHttpError(500, "boom");
    };
    await expect(client.loadAccountNetwork()).rejects.toThrow("boom");
    answers.next = null;
  });

  it("reads /exit-ip leniently", () => {
    const parsed = client.parseAccountExitIp({
      enabled: true,
      available: true,
      model: "account",
      fail_mode: "offline",
      included: 2,
      held: 1,
      addresses: [
        {
          id: 7,
          country: "de",
          country_name: "Germany",
          city: "Frankfurt",
          exit_ip: "185.0.0.12",
          network: "AS3320 Telekom",
          state: "on",
          computers: [{ id: 1, name: "a" }, { id: 0 }],
          change_allowed: false,
          next_change_at: "2027-01-12T00:00:00Z",
          extra_field: true,
        },
        { id: 0 },
      ],
      computers: [{ id: 1, name: "a", address_id: 7, current_exit: "uno", exit_ip: "185.0.0.12" }],
      countries: [{ code: "fr", name: "France", available: true }],
    });
    expect(parsed.addresses).toHaveLength(1);
    expect(parsed.addresses[0]).toMatchObject({
      id: 7,
      country: "DE",
      ip: "185.0.0.12",
      computers: [{ id: 1, name: "a" }],
      nextChangeAt: "2027-01-12T00:00:00Z",
      pendingCountry: "",
    });
    expect(parsed.computers[0]).toMatchObject({ id: 1, addressId: 7, ip: "185.0.0.12" });
    expect(parsed.countries).toEqual([{ code: "FR", name: "France", available: true }]);
    expect(client.parseAccountExitIp(null).addresses).toEqual([]);
  });

  it("reads /proxies without ever a login", () => {
    const [proxy] = client.parseAccountProxies({
      proxies: [
        {
          id: 3,
          name: "Shop",
          kind: "http",
          host: "h",
          port: 8080,
          exit_ip: "1.2.3.4",
          check_ok: false,
          check_error: "timeout",
        },
      ],
    });
    expect(proxy).toEqual({
      id: 3,
      name: "Shop",
      kind: "http",
      host: "h",
      port: 8080,
      country: "",
      exitIp: "1.2.3.4",
      checkOk: false,
      checkError: "timeout",
      checkedAt: null,
    });
  });

  it("sends the console's own shapes", async () => {
    await client.setComputerAddress(12, "DE");
    await client.setComputerAddress(12, null);
    await client.setComputerProxy(12, 3);
    await client.replaceAddress(7, "FR");
    await client.removeAccountProxy(3);
    const added = await client.addAccountProxy({
      name: "x",
      kind: "socks5",
      host: "h",
      port: 1080,
    });
    expect(added?.id).toBe(9);
    expect(calls).toEqual([
      ["PUT", "/api/v1/boxes/12/exit-ip", { enabled: true, country: "DE" }],
      ["PUT", "/api/v1/boxes/12/exit-ip", { enabled: false }],
      ["PUT", "/api/v1/boxes/12/egress-proxy", { proxy_id: 3 }],
      ["POST", "/api/v1/exit-ip/addresses/7/replace", { country: "FR" }],
      ["DELETE", "/api/v1/proxies/3", undefined],
      ["POST", "/api/v1/proxies", { name: "x", kind: "socks5", host: "h", port: 1080 }],
    ]);
  });
});
