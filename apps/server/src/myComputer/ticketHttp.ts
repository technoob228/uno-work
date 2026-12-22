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
import { Effect, Option } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/unstable/http";

import { runLookJob, type LookAct, type LookJob } from "./botLook.ts";
import { MyComputerService } from "./MyComputerService.ts";
import type { MyComputerCore } from "./myComputerCore.ts";
import type { TrustStore } from "./trust/trustStore.ts";

export const COMPUTER_TICKET_PATH = "/api/internal/my-computer/ticket";

const TICKET = /^[A-Za-z0-9_-]{43}$/;
const COMPUTER_ID = /^[1-9]\d{0,18}$/;
const BOT_ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const ACTS: ReadonlySet<string> = new Set(["list", "read", "chats", "chat"]);
/** Knocks at once and per minute: a program that guesses must not load the console. */
const MAX_AT_ONCE = 8;
const MAX_PER_MINUTE = 120;
const ANSWER_WITHIN_MS = 45_000;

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
    !folders.every((folder) => typeof folder === "string") ||
    offset === null ||
    limit === null ||
    since === null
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

/** Lets a knock in, or not; `leave` when it is over. */
export function makeDoor(now: () => number = Date.now) {
  let inside = 0;
  let recent: Array<number> = [];
  return {
    enter: (): boolean => {
      const at = now();
      recent = recent.filter((time) => at - time < 60_000);
      if (inside >= MAX_AT_ONCE || recent.length >= MAX_PER_MINUTE) return false;
      recent.push(at);
      inside += 1;
      return true;
    },
    leave: () => {
      inside -= 1;
    },
  };
}

const door = makeDoor();

const nothing = HttpServerResponse.empty({ status: 404 });

export const computerTicketRouteLayer = HttpRouter.add(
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
    if (!door.enter()) return HttpServerResponse.empty({ status: 429 });
    const done = yield* Effect.tryPromise((signal) =>
      answerTicket({ core: service.value.core, trust: service.value.trust }, ticket, signal),
    ).pipe(
      Effect.orElseSucceed(() => false),
      Effect.ensuring(Effect.sync(door.leave)),
    );
    return done ? HttpServerResponse.empty({ status: 204 }) : nothing;
  }),
);
