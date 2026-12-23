/**
 * The console's `/api/v1/work/asks` in memory, answering as the contract
 * says: a repeated `request_id` is the same request, another text under it is
 * 409, only a pending request changes, decisions come by revision and a
 * computer's own `settle` doesn't come back. The person's Allow is taken once:
 * after that no answer to the computer says "allowed" any more.
 */
import type { FetchLike } from "../manager/workConsole.ts";
import type { AskFinalStatus, AskStatus, AskTelegram, CreateAskBody } from "./consoleClient.ts";

export interface FakeAsk {
  readonly id: string;
  readonly token: string;
  readonly body: CreateAskBody;
  status: AskStatus;
  telegram: AskTelegram;
  decidedRev: number | null;
  /** "computer" — its own `settle`. */
  decidedBy: AskDecider | null;
  /** Who took the person's Allow (`received_by`). */
  takenBy: string | null;
}

export type AskDecider = "console" | "telegram" | "computer" | "system";

export interface FakeConsole {
  readonly fetch: FetchLike;
  readonly asks: FakeAsk[];
  readonly calls: string[];
  /** The account has the feature. */
  enabled: boolean;
  online: boolean;
  tooMany: boolean;
  /** Files the request but the answer never arrives. */
  loseAnswers: boolean;
  /** An older console doesn't know `take` and answers with this status. */
  noTake: number | null;
  /** So many answers to `take` get lost on the way back. */
  loseTakes: number;
  /** Answers say who decided (an older console doesn't). */
  saysWho: boolean;
  telegram: AskTelegram;
  readonly pending: () => ReadonlyArray<FakeAsk>;
  /** The person's Allow / Decline on another device (or the console's own expiry). */
  readonly decide: (id: string, status: AskFinalStatus, by?: AskDecider) => void;
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

export function makeFakeConsole(options?: { readonly pollMs?: number }): FakeConsole {
  let rev = 100;
  let waiters: Array<() => void> = [];
  const wake = () => {
    const current = waiters;
    waiters = [];
    for (const resolve of current) resolve();
  };

  const fake: FakeConsole = {
    asks: [],
    calls: [],
    enabled: true,
    online: true,
    tooMany: false,
    loseAnswers: false,
    noTake: null,
    loseTakes: 0,
    saysWho: true,
    telegram: "sent",
    pending: () => fake.asks.filter((ask) => ask.status === "pending"),
    decide: (id, status, by = "telegram") => {
      const ask = fake.asks.find((one) => one.id === id);
      if (ask === undefined || ask.status !== "pending") throw new Error(`not pending: ${id}`);
      rev += 1;
      ask.status = status;
      ask.decidedBy = by;
      ask.decidedRev = rev;
      wake();
    },
    fetch: async (input, init) => {
      const url = new URL(input);
      const method = init?.method ?? "GET";
      const token = new Headers(init?.headers).get("authorization")?.replace("Bearer ", "") ?? "";
      fake.calls.push(`${method} ${url.pathname}`);
      if (!fake.online) throw new TypeError("fetch failed");
      if (!fake.enabled) return json(404, { error: "PERSON_ASKS_DISABLED" });

      if (method === "POST" && url.pathname === "/api/v1/work/asks") {
        const body = JSON.parse(String(init?.body)) as CreateAskBody;
        const known = fake.asks.find(
          (ask) => ask.token === token && ask.body.request_id === body.request_id,
        );
        if (known !== undefined) {
          const same =
            known.body.kind === body.kind &&
            known.body.title === body.title &&
            known.body.detail === body.detail;
          if (!same) return json(409, { error: "REQUEST_ID_REUSED" });
          if (known.telegram === "failed") known.telegram = fake.telegram;
          return json(200, { ...view(known), ...who(known) });
        }
        if (fake.tooMany) return json(429, { error: "TOO_MANY_OPEN_ASKS" });
        const ask: FakeAsk = {
          id: `ask-${fake.asks.length + 1}`,
          token,
          body,
          status: "pending",
          telegram: body.sent_by_own_bot ? "own_bot" : fake.telegram,
          decidedRev: null,
          decidedBy: null,
          takenBy: null,
        };
        fake.asks.push(ask);
        if (fake.loseAnswers) throw new TypeError("socket closed");
        return json(200, { ...view(ask), ...who(ask) });
      }

      const settle = /^\/api\/v1\/work\/asks\/([^/]+)\/settle$/.exec(url.pathname);
      if (method === "POST" && settle !== null) {
        const ask = fake.asks.find((one) => one.id === settle[1] && one.token === token);
        if (ask === undefined) return json(404, { error: "ASK_NOT_FOUND" });
        const { status } = JSON.parse(String(init?.body)) as { readonly status: AskFinalStatus };
        if (ask.status !== "pending") {
          if (ask.status === "allowed" && ask.decidedBy !== "computer" && status !== "expired") {
            ask.takenBy ??= "settled";
          }
          return ask.status === status
            ? json(200, { id: ask.id, status })
            : json(409, { error: "ASK_ALREADY_DECIDED", ...outcome(ask), ...who(ask) });
        }
        ask.status = status;
        ask.decidedBy = "computer";
        return json(200, { id: ask.id, status });
      }

      const take = /^\/api\/v1\/work\/asks\/([^/]+)\/take$/.exec(url.pathname);
      if (method === "POST" && take !== null) {
        if (fake.noTake !== null) return new Response("<html>", { status: fake.noTake });
        const ask = fake.asks.find((one) => one.id === take[1] && one.token === token);
        if (ask === undefined) return json(404, { error: "ASK_NOT_FOUND" });
        const { taker } = JSON.parse(String(init?.body)) as { readonly taker: string };
        if (ask.status !== "allowed" || ask.decidedBy === "computer") {
          return json(409, { error: "ASK_NOT_ALLOWED" });
        }
        ask.takenBy ??= taker;
        if (fake.loseTakes > 0) {
          fake.loseTakes -= 1;
          throw new TypeError("socket closed");
        }
        return ask.takenBy === taker
          ? json(200, { id: ask.id, status: ask.status })
          : json(409, { error: "ASK_ALREADY_TAKEN" });
      }

      if (method === "GET" && url.pathname === "/api/v1/work/asks/decisions") {
        const after = Number(url.searchParams.get("after"));
        const news = () =>
          fake.asks.filter(
            (ask) =>
              ask.token === token &&
              ask.takenBy === null &&
              ask.decidedRev !== null &&
              ask.decidedRev > after,
          );
        if (news().length === 0) {
          await new Promise<void>((resolve) => {
            waiters.push(resolve);
            setTimeout(resolve, options?.pollMs ?? 50);
            init?.signal?.addEventListener("abort", () => resolve());
          });
        }
        const found = news();
        return json(200, {
          decisions: found.map((ask) => ({
            rev: ask.decidedRev,
            id: ask.id,
            request_id: ask.body.request_id,
            status: ask.status,
            ...who(ask),
          })),
          rev: Math.max(after, ...found.map((ask) => ask.decidedRev ?? 0)),
        });
      }

      if (method === "GET" && url.pathname === "/api/v1/work/asks") {
        return json(200, { asks: fake.pending().map(view), count: fake.pending().length });
      }
      return json(404, { error: "NOT_FOUND" });
    },
  };
  const who = (ask: FakeAsk) =>
    fake.saysWho
      ? {
          decided_by: ask.decidedBy,
          decided_at: ask.decidedBy === null ? null : "2026-01-01T00:00:00Z",
        }
      : {};
  return fake;
}

/** What a computer hears: a taken Allow is over for it. */
const outcome = (ask: FakeAsk) =>
  ask.takenBy === null
    ? { status: ask.status, received: false }
    : { status: "withdrawn", received: true };

const view = (ask: FakeAsk) => ({
  id: ask.id,
  ...outcome(ask),
  telegram: ask.telegram,
  expires_at: "2030-01-01T00:00:00Z",
  console_url: `https://console.example/asks/${ask.id}`,
});

/** Wait until something becomes true (the courier works in the background). */
export async function until(check: () => boolean, ms = 2_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
