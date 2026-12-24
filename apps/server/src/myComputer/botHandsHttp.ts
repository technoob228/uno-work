/**
 * `POST /api/internal/my-computer/bot`: a bot's executor on this cloud computer
 * runs a command on the person's computer (`uno mac`, uno-cli.mjs). What lets
 * it is the pass of its task (`botPass.ts`), not where the call comes from;
 * only this computer itself may call all the same.
 *
 *   { pass, command, cwd?, timeoutS? }  start it, and wait a while for its end
 *   { pass, wait: id }                  wait on
 *   { pass, stop: id }                  stop it
 *
 * @module myComputer/botHandsHttp
 */
import { Effect, Option } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/unstable/http";

import { isLoopbackIp } from "../auth/loopbackPeer.ts";
import { makeBotHands, MAX_COMMAND_CHARS, MAX_TIMEOUT_S, type BotHands } from "./botHands.ts";
import { botPassesOf } from "./botPass.ts";
import { MyComputerService } from "./MyComputerService.ts";
import { macSideOf } from "./macSideOf.ts";

export const BOT_HANDS_PATH = "/api/internal/my-computer/bot";

/** An executor's shell gives up after two minutes by itself. */
const WAIT_MS = 100_000;
const MAX_BODY_BYTES = 128 * 1024;
const JOB_ID = /^[A-Za-z0-9_-]{12}$/;

const record = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const say = (status: number, message: string) =>
  HttpServerResponse.jsonUnsafe({ state: "refused", message }, { status });

const LOOPBACK_HOST_RE = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::(\d{1,5}))?$/i;

const FORBIDDEN_HEADERS: ReadonlySet<string> = new Set([
  "origin",
  "referer",
  "cookie",
  "sec-fetch-site",
  "sec-fetch-dest",
  "sec-fetch-user",
  "forwarded",
  "via",
  "x-real-ip",
  "true-client-ip",
  "x-client-ip",
  "x-cluster-client-ip",
  "fly-client-ip",
  "x-original-forwarded-for",
  "proxy-connection",
  "proxy-authorization",
]);

const FORBIDDEN_HEADER_PREFIXES: ReadonlyArray<string> = [
  "x-forwarded-",
  "x-uno-",
  "cf-",
  "tailscale-",
];

function isLoopbackHostHeader(raw: string | undefined): boolean {
  if (typeof raw !== "string") return false;
  const match = LOOPBACK_HOST_RE.exec(raw.trim());
  if (match === null) return false;
  if (match[1] === undefined) return true;
  const port = Number(match[1]);
  return Number.isInteger(port) && port >= 1 && port <= 65_535;
}

function isJsonContentType(raw: string | undefined): boolean {
  if (typeof raw !== "string") return false;
  const media = raw.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return media === "application/json";
}

/** From this computer and past no proxy: loopback socket, loopback Host, no proxy/browser headers. */
export function calledHere(request: {
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly source: unknown;
}): boolean {
  const { remoteAddress } = record(record(request.source)["socket"]);
  if (typeof remoteAddress !== "string" || !isLoopbackIp(remoteAddress)) return false;
  if (!isLoopbackHostHeader(request.headers["host"])) return false;
  for (const [rawName, value] of Object.entries(request.headers)) {
    if (value === undefined) continue;
    const name = rawName.toLowerCase();
    if (
      FORBIDDEN_HEADERS.has(name) ||
      FORBIDDEN_HEADER_PREFIXES.some((prefix) => name.startsWith(prefix))
    ) {
      return false;
    }
  }
  return true;
}

export type BotAsked =
  | {
      readonly kind: "run";
      readonly command: string;
      readonly cwd?: string;
      readonly timeoutS?: number;
    }
  | { readonly kind: "wait" | "stop"; readonly id: string };

export function parseBotAsked(body: Readonly<Record<string, unknown>>): BotAsked | null {
  const { command, cwd, timeoutS, wait, stop } = body;
  const present = [command !== undefined, wait !== undefined, stop !== undefined].filter(
    Boolean,
  ).length;
  if (present !== 1) return null;
  for (const [kind, id] of [
    ["wait", wait],
    ["stop", stop],
  ] as const) {
    if (id !== undefined) {
      if (cwd !== undefined || timeoutS !== undefined) return null;
      return typeof id === "string" && JOB_ID.test(id) ? { kind, id } : null;
    }
  }
  if (
    typeof command !== "string" ||
    command.trim() === "" ||
    command.length > MAX_COMMAND_CHARS ||
    command.includes("\0") ||
    (cwd !== undefined &&
      (typeof cwd !== "string" || cwd === "" || cwd.length > 4_096 || cwd.includes("\0"))) ||
    (timeoutS !== undefined &&
      (!Number.isSafeInteger(timeoutS) ||
        (timeoutS as number) < 1 ||
        (timeoutS as number) > MAX_TIMEOUT_S))
  ) {
    return null;
  }
  return {
    kind: "run",
    command,
    ...(cwd === undefined ? {} : { cwd }),
    ...(timeoutS === undefined ? {} : { timeoutS: timeoutS as number }),
  };
}

export const botHandsRoute = (
  here: (request: Parameters<typeof calledHere>[0]) => boolean = calledHere,
  waitMs = WAIT_MS,
  options?: {
    readonly accessCheckMs?: number | undefined;
    readonly now?: (() => number) | undefined;
  },
) => {
  /** One per daemon: its commands outlive the request that started them. */
  let hands: { readonly of: object; readonly made: BotHands } | null = null;
  return HttpRouter.add(
    "POST",
    BOT_HANDS_PATH,
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      if (!here(request)) return HttpServerResponse.empty({ status: 404 });
      if (!isJsonContentType(request.headers["content-type"])) {
        return say(415, "Content-Type must be application/json.");
      }
      if (request.headers["transfer-encoding"] !== undefined) {
        return say(413, "The command is too long.");
      }
      const rawLength = request.headers["content-length"];
      const length =
        rawLength !== undefined && /^\d+$/.test(rawLength.trim()) ? Number(rawLength) : Number.NaN;
      if (!(length <= MAX_BODY_BYTES)) {
        return say(413, "The command is too long.");
      }
      const service = yield* Effect.serviceOption(MyComputerService);
      if (Option.isNone(service)) {
        return say(503, "This Uno Work can't reach the person's own computers.");
      }
      const rawText = yield* request.text.pipe(Effect.orElseSucceed(() => null));
      if (rawText === null) return say(400, "Invalid JSON body.");
      if (Buffer.byteLength(rawText, "utf8") > MAX_BODY_BYTES) {
        return say(413, "The command is too long.");
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        return say(400, "Invalid JSON body.");
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return say(400, "Invalid JSON body.");
      }
      const body = parsed as Record<string, unknown>;
      const pass =
        typeof body["pass"] === "string"
          ? yield* Effect.promise(() =>
              botPassesOf(service.value.core).read(body["pass"] as string),
            )
          : null;
      if (pass === null) {
        return say(
          403,
          "This task has no right to the person's computer, or its time is over. Don't look for another way: say so in one sentence.",
        );
      }
      const asked = parseBotAsked(body);
      if (asked === null) return say(400, "Give a command of up to 20,000 characters.");
      if (hands === null || hands.of !== service.value.core) {
        hands = {
          of: service.value.core,
          made: makeBotHands({
            api: service.value,
            macSide: macSideOf(service.value),
            ...(options?.accessCheckMs === undefined
              ? {}
              : { accessCheckMs: options.accessCheckMs }),
            ...(options?.now === undefined ? {} : { now: options.now }),
          }),
        };
      }
      const { made } = hands;
      if (asked.kind === "stop") {
        return made.stop(pass, asked.id)
          ? HttpServerResponse.jsonUnsafe({ state: "stopped" })
          : say(404, "There is no such command.");
      }
      const answer = yield* Effect.promise(() =>
        asked.kind === "run" ? made.run(pass, asked, waitMs) : made.wait(pass, asked.id, waitMs),
      );
      return answer === null
        ? say(
            404,
            "There is no such command: Uno Work restarted, or it ended long ago. Look there what it did.",
          )
        : HttpServerResponse.jsonUnsafe(answer);
    }),
  );
};

export const botHandsRouteLayer = botHandsRoute();
