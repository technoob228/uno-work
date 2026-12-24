/**
 * `POST /api/internal/my-computer/ticket`: the console knocks when a bot wants
 * to read on the person's computer.
 *
 * Anyone may knock, so nothing here is trusted: not the address, not a header,
 * not the body. The body is a one-time ticket; what to do comes from the
 * console, asked with this computer's own token (`ticket/take`), and the answer
 * goes there too (`ticket/done`). The caller learns one thing: 204, the job was
 * done, or 404. A made-up, used, late or another computer's ticket is a 404
 * from the console, and nothing reaches the person's computer.
 *
 * A laptop has no machine token: every knock there is a 404 without a request.
 * The connection stays open while the job runs; when the console hangs up (the
 * person switched bots off), the reading stops.
 *
 * @module myComputer/ticketHttp
 */
import os from "node:os";

import { Effect, Option } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/unstable/http";

import { isLoopbackIp, normalizeIp } from "../auth/loopbackPeer.ts";
import { runLookJob, type LookAct, type LookJob } from "./botLook.ts";
import { MyComputerService } from "./MyComputerService.ts";
import type { MyComputerCore } from "./myComputerCore.ts";
import type { TrustStore } from "./trust/trustStore.ts";

export const COMPUTER_TICKET_PATH = "/api/internal/my-computer/ticket";

const TICKET = /^[A-Za-z0-9_-]{43}$/;
const COMPUTER_ID = /^[1-9]\d{0,18}$/;
const BOT_ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const ACTS: ReadonlySet<string> = new Set(["list", "read", "chats", "chat", "run", "work"]);
/** Knocks at once and per minute: a program that guesses must not load the console. */
const CONSOLE_LIMIT = { atOnce: 8, perMinute: 120 };
/** Everyone the console certainly isn't, together: their knocks never use up the console's. */
const STRANGERS = "strangers";
const STRANGERS_LIMIT = { atOnce: 2, perMinute: 20 };
/** How many distinct non-pinned caller addresses are tracked before evicting the oldest idle one. */
const MAX_ADDRESSES = 32;
const MAX_PINNED = 8;
const MAX_FOLDERS = 100;
const MAX_FOLDER_LENGTH = 1000;
const ANSWER_WITHIN_MS = 45_000;
const MAX_COMMAND_LENGTH = 8_000;
const MAX_RUN_S = 40;

const record = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const whole = (value: unknown) =>
  value === undefined || value === null
    ? 0
    : typeof value === "number" && Number.isSafeInteger(value) && value >= 0
      ? value
      : null;

export function parseJob(
  body: unknown,
): (LookJob & { readonly receipt: string; readonly withinMs: number }) | null {
  const raw = record(body);
  const { receipt, computerId, botId, act, path, folders } = raw;
  const [offset, limit, since] = [whole(raw["offset"]), whole(raw["limit"]), whole(raw["since"])];
  if (
    typeof receipt !== "string" ||
    !TICKET.test(receipt) ||
    typeof computerId !== "string" ||
    !COMPUTER_ID.test(computerId) ||
    typeof botId !== "string" ||
    !BOT_ID.test(botId) ||
    typeof act !== "string" ||
    !ACTS.has(act) ||
    typeof path !== "string" ||
    path.length === 0 ||
    path.length > 4096 ||
    path.includes("\0") ||
    !Array.isArray(folders) ||
    folders.length > MAX_FOLDERS ||
    !folders.every((folder) => typeof folder === "string" && folder.length <= MAX_FOLDER_LENGTH) ||
    offset === null ||
    limit === null ||
    since === null
  ) {
    return null;
  }
  const { command, botName } = raw;
  const timeoutS = whole(raw["timeoutS"]);
  if (
    act === "run" &&
    (typeof command !== "string" ||
      command.trim() === "" ||
      command.length > MAX_COMMAND_LENGTH ||
      command.includes("\0") ||
      timeoutS === null ||
      timeoutS > MAX_RUN_S)
  ) {
    return null;
  }
  const within = whole(raw["answerWithinMs"]) ?? 0;
  return {
    receipt,
    computerId,
    botId,
    act: act as LookAct,
    path,
    folders: folders as Array<string>,
    offset,
    limit,
    since,
    ...(act === "run" ? { command: command as string, timeoutS: timeoutS! } : {}),
    ...(typeof botName === "string" ? { botName: botName.trim().slice(0, 80) } : {}),
    withinMs: within > 0 ? Math.min(within, ANSWER_WITHIN_MS) : ANSWER_WITHIN_MS,
  };
}

/** True: a job was taken for this ticket and its outcome reached the console. */
export async function answerTicket(
  input: { readonly core: MyComputerCore; readonly trust: Pick<TrustStore, "paused" | "settings"> },
  ticket: string,
  signal?: AbortSignal,
): Promise<boolean> {
  const taken = await input.core.console(
    { method: "POST", path: "/api/v1/work/computers/ticket/take", body: { ticket } },
    "take a reading job",
  );
  if (taken.status !== 200) return false;
  const job = parseJob(taken.body);
  if (job === null) return false;
  const deadline = AbortSignal.timeout(job.withinMs);
  const outcome = await runLookJob(
    input.core,
    input.trust,
    job,
    signal ? AbortSignal.any([signal, deadline]) : deadline,
  );
  if (signal?.aborted) return false;
  const done = await input.core.console(
    {
      method: "POST",
      path: "/api/v1/work/computers/ticket/done",
      body:
        "result" in outcome
          ? { receipt: job.receipt, result: outcome.result }
          : { receipt: job.receipt, code: outcome.code, message: outcome.message.slice(0, 500) },
    },
    "hand back what was read",
  );
  return done.status === 200;
}

const ownAddresses = (): ReadonlySet<string> =>
  new Set(
    Object.values(os.networkInterfaces()).flatMap((addresses) =>
      (addresses ?? []).map((address) => normalizeIp(address.address)),
    ),
  );

/**
 * Whose limit a knock uses. The console knocks through its node: from another
 * machine's address and past exactly one proxy. A program on this computer, and
 * a request from the internet (the edge and the Work proxy always leave their
 * headers), are strangers. This only shares out the limits; it lets nobody in.
 */
export function knockerOf(
  request: {
    readonly headers: Readonly<Record<string, string | undefined>>;
    readonly source: unknown;
  },
  own: ReadonlySet<string> = ownAddresses(),
): string {
  const { headers, source } = request;
  const { socket } = record(source);
  const { remoteAddress } = record(socket);
  if (typeof remoteAddress !== "string" || isLoopbackIp(remoteAddress)) return STRANGERS;
  const address = normalizeIp(remoteAddress);
  const passed = headers["x-forwarded-for"]?.split(",").length ?? 0;
  return own.has(address) ||
    passed !== 1 ||
    headers["x-forwarded-host"] !== undefined ||
    headers["x-real-ip"] !== undefined ||
    headers["forwarded"] !== undefined
    ? STRANGERS
    : address;
}

/** Lets a knock in, or not (null); the caller calls what it got when the knock is over. */
export function makeDoor(now: () => number = Date.now) {
  type Bucket = { inside: number; recent: Array<number> };
  const callers = new Map<string, Bucket>();
  const pinned = new Set<string>();
  const strangers: Bucket = { inside: 0, recent: [] };
  const isPinned = (who: string) => isLoopbackIp(who) || pinned.has(who);

  const prune = (bucket: Bucket, at: number) => {
    bucket.recent = bucket.recent.filter((time) => at - time < 60_000);
  };

  return {
    confirm: (who: string): void => {
      if (who === STRANGERS || isLoopbackIp(who)) return;
      pinned.delete(who);
      pinned.add(who);
      if (pinned.size > MAX_PINNED) {
        const oldest = pinned.values().next().value;
        if (oldest !== undefined) pinned.delete(oldest);
      }
    },
    enter: (who: string): (() => void) | null => {
      const at = now();
      prune(strangers, at);
      if (who === STRANGERS) {
        if (
          strangers.inside >= STRANGERS_LIMIT.atOnce ||
          strangers.recent.length >= STRANGERS_LIMIT.perMinute
        ) {
          return null;
        }
        strangers.recent.push(at);
        strangers.inside += 1;
        return () => {
          strangers.inside -= 1;
        };
      }
      for (const [name, caller] of callers) {
        prune(caller, at);
        if (caller.inside === 0 && caller.recent.length === 0) callers.delete(name);
      }
      let caller = callers.get(who);
      if (caller === undefined) {
        let unpinnedCount = 0;
        let evictCandidate: string | null = null;
        for (const [name, entry] of callers) {
          if (isPinned(name)) continue;
          unpinnedCount += 1;
          if (evictCandidate === null && entry.inside === 0) evictCandidate = name;
        }
        if (!isPinned(who) && unpinnedCount >= MAX_ADDRESSES) {
          if (evictCandidate !== null) callers.delete(evictCandidate);
          else {
            if (
              strangers.inside >= STRANGERS_LIMIT.atOnce ||
              strangers.recent.length >= STRANGERS_LIMIT.perMinute
            ) {
              return null;
            }
            strangers.recent.push(at);
            strangers.inside += 1;
            return () => {
              strangers.inside -= 1;
            };
          }
        }
        caller = { inside: 0, recent: [] };
      } else {
        // Refresh insertion order for LRU.
        callers.delete(who);
      }
      if (
        caller.inside >= CONSOLE_LIMIT.atOnce ||
        caller.recent.length >= CONSOLE_LIMIT.perMinute
      ) {
        callers.set(who, caller);
        return null;
      }
      callers.set(who, caller);
      caller.recent.push(at);
      caller.inside += 1;
      return () => {
        caller.inside -= 1;
      };
    },
  };
}

const nothing = HttpServerResponse.empty({ status: 404 });

/** `who` is for tests, where the console knocks from this same computer. */
export const computerTicketRoute = (
  who: (request: Parameters<typeof knockerOf>[0]) => string = knockerOf,
) => {
  const door = makeDoor();
  return HttpRouter.add(
    "POST",
    COMPUTER_TICKET_PATH,
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      // A browser names the page it came from on every POST; the console never does.
      if (
        request.headers["origin"] !== undefined ||
        request.headers["sec-fetch-site"] !== undefined
      ) {
        return nothing;
      }
      // Unknown length counts as too long.
      if (!(Number(request.headers["content-length"] ?? Number.NaN) <= 1024)) return nothing;
      const service = yield* Effect.serviceOption(MyComputerService);
      if (Option.isNone(service)) return nothing;
      const body = yield* request.json.pipe(Effect.orElseSucceed(() => null));
      const ticket = record(body)["ticket"];
      if (typeof ticket !== "string" || !TICKET.test(ticket)) return nothing;
      const knocker = who(request);
      const leave = door.enter(knocker);
      if (leave === null) return HttpServerResponse.empty({ status: 429 });
      const done = yield* Effect.tryPromise((signal) =>
        answerTicket({ core: service.value.core, trust: service.value.trust }, ticket, signal),
      ).pipe(
        Effect.orElseSucceed(() => false),
        Effect.ensuring(Effect.sync(leave)),
      );
      if (done) door.confirm(knocker);
      return done ? HttpServerResponse.empty({ status: 204 }) : nothing;
    }),
  );
};

export const computerTicketRouteLayer = computerTicketRoute();
