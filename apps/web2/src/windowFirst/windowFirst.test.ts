import type { DesktopHandsState } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  __resetServerAuthBootstrapForTests,
  readPrimaryEnvironmentDescriptor,
  resetPrimaryEnvironmentDescriptorForTests,
} from "../environments/primary";
import { __resetHandsForTests, countedFrom, handsReady, whenHandsReady } from "./hands";
import {
  __resetPrimaryComputerForTests,
  isComputerConfirmed,
  openPrimaryComputer,
  whenComputerConfirmed,
} from "./primaryComputer";
import { installServerFetch } from "./serverFetch";

const MEMORY = "uno:window-first:computer";
const computer = (environmentId: string, label = "MacBook") => ({
  environmentId,
  label,
  platform: { os: "darwin", arch: "arm64" },
  serverVersion: "0.0.0-test",
  capabilities: { repositoryIdentity: true },
});
const state = (
  status: DesktopHandsState["status"],
  reason: string | null = null,
): DesktopHandsState => ({ status, since: Date.now(), attempt: 0, reason });

let tellHands: (next: DesktopHandsState) => void;
let stored: Map<string, string>;
let reload: ReturnType<typeof vi.fn>;
/** The page asked the shell to look whether the server hangs. */
let check: ReturnType<typeof vi.fn>;
/** The server's side: what it is and whether this window is signed in. */
let server: { environmentId: string; label?: string; authenticated: boolean };
let send: ReturnType<typeof vi.fn<typeof fetch>>;
/** What the shell gives the page to sign in with. */
let credential: string | null;

function openPage(hands: DesktopHandsState | null): void {
  let current = hands;
  const listeners = new Set<(next: DesktopHandsState) => void>();
  tellHands = (next) => {
    current = next;
    for (const listener of listeners) listener(next);
  };
  stored = new Map();
  reload = vi.fn();
  check = vi.fn(async () => undefined);
  const location = Object.assign(new URL("http://127.0.0.1:3773/"), { reload });
  send = vi.fn<typeof fetch>(async (input) => {
    const { pathname } = new URL(String(input), location.href);
    const body =
      pathname === "/.well-known/t3/environment"
        ? computer(server.environmentId, server.label)
        : { authenticated: server.authenticated, auth: {} };
    return Response.json(body);
  });
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  });
  vi.stubGlobal("window", {
    location,
    history: { replaceState: vi.fn() },
    desktopBridge: hands
      ? {
          getLocalEnvironmentBootstrap: () => credential && { bootstrapToken: credential },
          hands: {
            check,
            getState: () => current,
            onState: (listener: (next: DesktopHandsState) => void) => {
              listeners.add(listener);
              return () => listeners.delete(listener);
            },
          },
        }
      : undefined,
    fetch: send,
  });
  vi.stubGlobal("fetch", ((input, init) => window.fetch(input, init)) as typeof fetch);
}

const settled = async (promise: Promise<unknown>) => {
  let done = false;
  void promise.then(
    () => (done = true),
    () => (done = true),
  );
  await vi.advanceTimersByTimeAsync(0);
  return done;
};

beforeEach(() => {
  vi.useFakeTimers();
  server = { environmentId: "mac", authenticated: true };
  credential = null;
});

afterEach(() => {
  __resetHandsForTests();
  __resetPrimaryComputerForTests();
  __resetServerAuthBootstrapForTests();
  resetPrimaryEnvironmentDescriptorForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("without the bridge (browser, cloud, switch off)", () => {
  it("waits for nothing, remembers nothing, leaves fetch alone", async () => {
    openPage(null);
    const before = window.fetch;
    installServerFetch();
    expect(window.fetch).toBe(before);
    expect(handsReady()).toBe(true);
    expect(isComputerConfirmed()).toBe(true);
    await expect(openPrimaryComputer()).resolves.toMatchObject({
      descriptor: { environmentId: "mac" },
      authGateState: { status: "authenticated" },
    });
    expect(stored.size).toBe(0);
  });
});

describe("opening the computer", () => {
  it("the first time waits for the server, then remembers it", async () => {
    openPage(state("starting"));
    const opening = openPrimaryComputer();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await settled(opening)).toBe(false);
    expect(send).not.toHaveBeenCalled();

    tellHands(state("ready"));
    await expect(opening).resolves.toMatchObject({ descriptor: { environmentId: "mac" } });
    expect(isComputerConfirmed()).toBe(true);
    expect(JSON.parse(stored.get(MEMORY)!)).toMatchObject({ environmentId: "mac" });
  });

  it("the next time opens at once and takes the server's word when it comes", async () => {
    openPage(state("starting"));
    stored.set(MEMORY, JSON.stringify(computer("mac", "Old name")));
    server.label = "New name";
    await expect(openPrimaryComputer()).resolves.toMatchObject({
      descriptor: { label: "Old name" },
      authGateState: { status: "authenticated" },
    });
    expect(isComputerConfirmed()).toBe(false);
    expect(send).not.toHaveBeenCalled();
    const confirmed = whenComputerConfirmed();
    expect(await settled(confirmed)).toBe(false);

    tellHands(state("ready"));
    await confirmed;
    expect(readPrimaryEnvironmentDescriptor()?.label).toBe("New name");
    expect(reload).not.toHaveBeenCalled();
  });

  it.each([
    ["another computer answers", { environmentId: "other", authenticated: true }],
    ["the session is over", { environmentId: "mac", authenticated: false }],
  ])("starts over when %s, and forgets", async (_name, answer) => {
    openPage(state("starting"));
    stored.set(MEMORY, JSON.stringify(computer("mac")));
    await openPrimaryComputer();
    server = answer;
    tellHands(state("ready"));
    await vi.advanceTimersByTimeAsync(0);
    expect(reload).toHaveBeenCalledOnce();
    expect(stored.has(MEMORY)).toBe(false);
    // Nothing was sent to it as if it were the one from before.
    expect(isComputerConfirmed()).toBe(false);
    expect(readPrimaryEnvironmentDescriptor()?.environmentId).toBe("mac");
  });

  it("keeps asking when the server goes away in the middle", async () => {
    openPage(state("starting"));
    stored.set(MEMORY, JSON.stringify(computer("mac")));
    await openPrimaryComputer();
    send.mockRejectedValue(new TypeError("Failed to fetch"));
    tellHands(state("ready"));
    await vi.advanceTimersByTimeAsync(40_000);
    expect(isComputerConfirmed()).toBe(false);
    send.mockImplementation(async (input) =>
      Response.json(
        String(input).includes("environment") ? computer("mac") : { authenticated: true, auth: {} },
      ),
    );
    await vi.advanceTimersByTimeAsync(5_000);
    expect(isComputerConfirmed()).toBe(true);
  });

  it.each(["restarting", "down"] as const)(
    "going to another screen asks nothing again while the server is %s",
    async (status) => {
      openPage(state("starting"));
      const opening = openPrimaryComputer();
      tellHands(state("ready"));
      await opening;
      send.mockClear();
      tellHands(state(status));
      const again = openPrimaryComputer();
      expect(await settled(again)).toBe(true);
      await expect(again).resolves.toMatchObject({ descriptor: { environmentId: "mac" } });
      expect(send).not.toHaveBeenCalled();
    },
  );

  it("someone not signed in is asked about again", async () => {
    openPage(state("ready"));
    server.authenticated = false;
    await expect(openPrimaryComputer()).resolves.toMatchObject({
      authGateState: { status: "requires-auth" },
    });
    server.authenticated = true;
    await expect(openPrimaryComputer()).resolves.toMatchObject({
      authGateState: { status: "authenticated" },
    });
  });

  it("a sign-in the network cut off is not a lost sign-in", async () => {
    openPage(state("starting"));
    credential = "from-the-shell";
    stored.set(MEMORY, JSON.stringify(computer("mac")));
    await openPrimaryComputer();
    let reachable = false;
    send.mockImplementation(async (input) => {
      const { pathname } = new URL(String(input), window.location.href);
      if (pathname === "/.well-known/t3/environment") return Response.json(computer("mac"));
      if (pathname === "/api/auth/session")
        return Response.json({ authenticated: server.authenticated, auth: {} });
      if (!reachable) throw new TypeError("Failed to fetch");
      server.authenticated = true;
      return Response.json({});
    });
    server.authenticated = false;
    tellHands(state("ready"));
    await vi.advanceTimersByTimeAsync(40_000);
    expect(reload).not.toHaveBeenCalled();
    expect(isComputerConfirmed()).toBe(false);
    reachable = true;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(isComputerConfirmed()).toBe(true);
    expect(reload).not.toHaveBeenCalled();
  });

  // The Quick Bar opened just before the server hung kept "Something went wrong" for good.
  it.each([
    ["does not answer", async () => Promise.reject(new DOMException("", "TimeoutError"))],
    ["is cut off", async () => Promise.reject(new TypeError("Failed to fetch"))],
    ["is not there yet", async () => new Response("", { status: 503 })],
  ])("the first time, a server that %s is waited for", async (_name, answer) => {
    openPage(state("ready"));
    const working = send.getMockImplementation()!;
    send.mockImplementation(answer);
    const opening = openPrimaryComputer();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await settled(opening)).toBe(false);
    // Nobody else would: the shell looks only after sleep or when a page asks.
    expect(check).toHaveBeenCalled();
    expect(check.mock.calls.length).toBeLessThanOrEqual(4);
    tellHands(state("restarting"));
    send.mockImplementation(working);
    tellHands(state("ready"));
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(opening).resolves.toMatchObject({ descriptor: { environmentId: "mac" } });
  });

  it("the first time, a sign-in that got no answer is not a refusal", async () => {
    openPage(state("ready"));
    credential = "from-the-shell";
    server.authenticated = false;
    const working = send.getMockImplementation()!;
    send.mockImplementation(async (input, init) => {
      if (String(input).includes("/api/auth/bootstrap")) throw new TypeError("Failed to fetch");
      return working(input, init);
    });
    const opening = openPrimaryComputer();
    await vi.advanceTimersByTimeAsync(40_000);
    expect(await settled(opening)).toBe(false);
    server.authenticated = true;
    await vi.advanceTimersByTimeAsync(20_000);
    await expect(opening).resolves.toMatchObject({ authGateState: { status: "authenticated" } });
  });

  it("the first time, a server that is broken says so", async () => {
    openPage(state("ready"));
    send.mockImplementation(async () => new Response("", { status: 500 }));
    await expect(openPrimaryComputer()).rejects.toThrow("500");
  });

  it("a memory that can't be read is no memory", async () => {
    openPage(state("starting"));
    stored.set(MEMORY, '{"environmentId":');
    const opening = openPrimaryComputer();
    expect(await settled(opening)).toBe(false);
    tellHands(state("ready"));
    await opening;
  });
});

describe("requests to the server while it is away", () => {
  const starting = () => new Response("", { status: 503, headers: { "x-uno-work-starting": "1" } });

  async function openedPage(hands: DesktopHandsState): Promise<void> {
    openPage(state("ready"));
    installServerFetch();
    await openPrimaryComputer();
    send.mockClear();
    if (hands.status !== "ready") tellHands(hands);
  }

  it("wait in the page and go once, everything else is not held", async () => {
    await openedPage(state("restarting"));
    const asked = window.fetch("/api/apps");
    void window.fetch("/assets2/chunk.js");
    void window.fetch("https://console.example/api/v1/boxes");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(send.mock.calls.map(([input]) => input)).toEqual([
      "/assets2/chunk.js",
      "https://console.example/api/v1/boxes",
    ]);
    tellHands(state("ready"));
    await asked;
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("give up when their caller does", async () => {
    await openedPage(state("restarting"));
    const caller = new AbortController();
    const asked = window.fetch("/api/apps", { signal: caller.signal });
    const failed = expect(asked).rejects.toThrow("enough");
    caller.abort(new Error("enough"));
    await failed;
    tellHands(state("ready"));
    await vi.advanceTimersByTimeAsync(0);
    expect(send).not.toHaveBeenCalled();
  });

  it("fail at once when it is not coming", async () => {
    await openedPage(state("down", "It stopped."));
    await expect(window.fetch("/api/apps")).rejects.toThrow(TypeError);
    expect(send).not.toHaveBeenCalled();
  });

  it("go again after a refusal that did nothing, but not after any other answer", async () => {
    await openedPage(state("ready"));
    send.mockResolvedValueOnce(starting()).mockResolvedValueOnce(new Response("ok"));
    const saved = window.fetch("/api/apps", { method: "POST", body: "{}" });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await (await saved).text()).toBe("ok");
    expect(send).toHaveBeenCalledTimes(2);

    send.mockClear();
    send.mockResolvedValueOnce(new Response("", { status: 503 }));
    expect((await window.fetch("/api/apps", { method: "POST" })).status).toBe(503);
    expect(send).toHaveBeenCalledOnce();
  });

  it("don't reach a computer that isn't confirmed yet, except to confirm it", async () => {
    openPage(state("starting"));
    installServerFetch();
    stored.set(MEMORY, JSON.stringify(computer("mac")));
    await openPrimaryComputer();
    let answer: (response: Response) => void = () => {};
    send.mockImplementation((input) =>
      String(input).includes("/api/auth/session")
        ? new Promise((resolve) => (answer = resolve))
        : Promise.resolve(Response.json(computer("mac"))),
    );
    const asked = window.fetch("/api/apps");
    tellHands(state("ready"));
    await vi.advanceTimersByTimeAsync(0);
    const paths = () =>
      send.mock.calls.map(([input]) => new URL(String(input), window.location.href).pathname);
    expect(paths()).not.toContain("/api/apps");
    answer(Response.json({ authenticated: true, auth: {} }));
    await asked;
    expect(paths()).toContain("/api/apps");
  });
});

it("a wait with a limit counts from the server being up", () => {
  openPage(null);
  const pressed = Date.now();
  vi.advanceTimersByTime(60_000);
  expect(countedFrom(pressed)).toBe(pressed);

  openPage(state("starting"));
  expect(countedFrom(pressed)).toBe(Date.now());
  tellHands(state("ready"));
  const up = Date.now();
  vi.advanceTimersByTime(10_000);
  expect(countedFrom(pressed)).toBe(up);
  expect(countedFrom(up + 5_000)).toBe(up + 5_000);
});

it("whenHandsReady survives a stop for good and a retry", async () => {
  openPage(state("starting"));
  const ready = whenHandsReady();
  tellHands(state("down", "It stopped."));
  expect(await settled(ready)).toBe(false);
  tellHands(state("starting"));
  tellHands(state("ready"));
  await ready;
});
