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
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";

import * as NodeStream from "@effect/platform-node/NodeStream";
import { Effect, Layer, Option, Stream } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/unstable/http";

import { isLoopbackIp } from "../auth/loopbackPeer.ts";
import { makeBotHands, MAX_COMMAND_CHARS, MAX_TIMEOUT_S, type BotHands } from "./botHands.ts";
import { makeBotHandsFiles, type BotHandsFiles } from "./botHandsFiles.ts";
import { botPassesOf } from "./botPass.ts";
import { MAX_FILE_BYTES } from "./myComputerCore.ts";
import { MyComputerService, type MyComputerShape } from "./MyComputerService.ts";
import { macSideOf } from "./macSideOf.ts";

export const BOT_HANDS_PATH = "/api/internal/my-computer/bot";
export const BOT_HANDS_FILE_PATH = "/api/internal/my-computer/bot/file";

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

function isOctetStreamContentType(raw: string | undefined): boolean {
  if (typeof raw !== "string") return false;
  const media = raw.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return media === "application/octet-stream";
}

function bearerPass(raw: string | undefined): string | null {
  if (typeof raw !== "string") return null;
  const match = /^Bearer\s+(\S+)$/i.exec(raw.trim());
  return match?.[1] ?? null;
}

const PASS_REFUSED_MESSAGE =
  "This task has no right to the person's computer, or its time is over. Don't look for another way: say so in one sentence.";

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
  let files: { readonly of: object; readonly made: BotHandsFiles } | null = null;

  const depsOf = (api: MyComputerShape) => ({
    api,
    macSide: macSideOf(api),
    ...(options?.accessCheckMs === undefined ? {} : { accessCheckMs: options.accessCheckMs }),
    ...(options?.now === undefined ? {} : { now: options.now }),
  });

  const filesOf = (api: MyComputerShape): BotHandsFiles => {
    if (files === null || files.of !== api.core) {
      files = { of: api.core, made: makeBotHandsFiles(depsOf(api)) };
    }
    return files.made;
  };

  const commandRoute = HttpRouter.add(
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
        return say(403, PASS_REFUSED_MESSAGE);
      }
      const asked = parseBotAsked(body);
      if (asked === null) return say(400, "Give a command of up to 20,000 characters.");
      if (hands === null || hands.of !== service.value.core) {
        hands = {
          of: service.value.core,
          made: makeBotHands(depsOf(service.value)),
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

  const fileGetRoute = HttpRouter.add(
    "GET",
    BOT_HANDS_FILE_PATH,
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      if (!here(request)) return HttpServerResponse.empty({ status: 404 });
      const service = yield* Effect.serviceOption(MyComputerService);
      if (Option.isNone(service)) {
        return say(503, "This Uno Work can't reach the person's own computers.");
      }
      const rawPass = bearerPass(request.headers["authorization"]);
      const pass =
        rawPass !== null
          ? yield* Effect.promise(() => botPassesOf(service.value.core).read(rawPass))
          : null;
      if (pass === null) return say(403, PASS_REFUSED_MESSAGE);

      const url = HttpServerRequest.toURL(request);
      if (Option.isNone(url)) return say(400, "Invalid request URL.");
      const remotePath = url.value.searchParams.get("path");
      if (
        remotePath === null ||
        remotePath.trim() === "" ||
        remotePath.length > 4_096 ||
        // oxlint-disable-next-line no-control-regex -- resolver reads one path per line
        /[\u0000-\u001f]/.test(remotePath)
      ) {
        return say(400, "Give a valid file path.");
      }

      const result = yield* Effect.promise(() =>
        filesOf(service.value).get(pass, { path: remotePath }),
      );
      if (result.state === "refused") return say(result.status, result.message);
      if (result.bytes === 0) {
        yield* Effect.promise(() => result.cleanup());
        return HttpServerResponse.empty({
          status: 200,
          headers: {
            "content-type": "application/octet-stream",
            "content-length": "0",
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
          },
        });
      }
      const stream = NodeStream.fromReadable({
        evaluate: () => fs.createReadStream(result.tempFile),
        onError: (cause) => cause,
      }).pipe(Stream.ensuring(Effect.promise(() => result.cleanup())));
      return HttpServerResponse.stream(stream, {
        status: 200,
        contentType: "application/octet-stream",
        contentLength: result.bytes,
        headers: {
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          ...(result.redacted ? { "x-uno-redacted": "1" } : {}),
        },
      });
    }),
  );

  const filePutRoute = HttpRouter.add(
    "PUT",
    BOT_HANDS_FILE_PATH,
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      if (!here(request)) return HttpServerResponse.empty({ status: 404 });
      if (!isOctetStreamContentType(request.headers["content-type"])) {
        return say(415, "Content-Type must be application/octet-stream.");
      }
      if (request.headers["transfer-encoding"] !== undefined) {
        return say(413, `The file is too large (up to ${MAX_FILE_BYTES} bytes).`);
      }
      const rawLength = request.headers["content-length"];
      const declared =
        rawLength !== undefined && /^\d+$/.test(rawLength.trim()) ? Number(rawLength) : Number.NaN;
      if (!Number.isSafeInteger(declared) || declared < 0 || declared > MAX_FILE_BYTES) {
        return say(413, `The file is too large (up to ${MAX_FILE_BYTES} bytes).`);
      }
      const service = yield* Effect.serviceOption(MyComputerService);
      if (Option.isNone(service)) {
        return say(503, "This Uno Work can't reach the person's own computers.");
      }
      const rawPass = bearerPass(request.headers["authorization"]);
      const pass =
        rawPass !== null
          ? yield* Effect.promise(() => botPassesOf(service.value.core).read(rawPass))
          : null;
      if (pass === null) return say(403, PASS_REFUSED_MESSAGE);

      const url = HttpServerRequest.toURL(request);
      if (Option.isNone(url)) return say(400, "Invalid request URL.");
      const remotePath = url.value.searchParams.get("path");
      if (
        remotePath === null ||
        remotePath.trim() === "" ||
        remotePath.length > 4_096 ||
        // oxlint-disable-next-line no-control-regex -- resolver reads one path per line
        /[\u0000-\u001f]/.test(remotePath)
      ) {
        return say(400, "Give a valid file path.");
      }
      const forceParam = url.value.searchParams.get("force");
      const force = forceParam === "1" || forceParam === "true";

      const tempFile = path.join(
        os.tmpdir(),
        `uno-bot-put-${process.pid}-${randomBytes(8).toString("hex")}.tmp`,
      );
      return yield* Effect.gen(function* () {
        const fh = yield* Effect.tryPromise(() => fsp.open(tempFile, "wx", 0o600)).pipe(
          Effect.orElseSucceed(() => null),
        );
        if (fh === null) return say(500, "Couldn't stage the uploaded file.");
        let received = 0;
        let tooLarge = false;
        const streamed = yield* Stream.runForEach(request.stream, (chunk) =>
          Effect.tryPromise(async () => {
            received += chunk.byteLength;
            if (received > MAX_FILE_BYTES) {
              tooLarge = true;
              throw new Error("TOO_LARGE");
            }
            if (chunk.byteLength > 0) {
              await fh.write(chunk);
            }
          }),
        ).pipe(
          Effect.ensuring(Effect.promise(() => fh.close().catch(() => undefined))),
          Effect.result,
        );
        if (streamed._tag === "Failure") {
          return tooLarge
            ? say(413, `The file is too large (up to ${MAX_FILE_BYTES} bytes).`)
            : say(400, "Couldn't read upload body.");
        }
        if (received !== declared) {
          return say(400, "Upload body length did not match Content-Length.");
        }
        const result = yield* Effect.promise(() =>
          filesOf(service.value).put(pass, {
            path: remotePath,
            localFile: tempFile,
            size: received,
            force,
          }),
        );
        return result.state === "refused"
          ? say(result.status, result.message)
          : HttpServerResponse.jsonUnsafe(result);
      }).pipe(Effect.ensuring(Effect.promise(() => fsp.unlink(tempFile).catch(() => undefined))));
    }),
  );

  return Layer.mergeAll(commandRoute, fileGetRoute, filePutRoute);
};

export const botHandsRouteLayer = botHandsRoute();
