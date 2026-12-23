/**
 * The console's "requests to the person" (`/api/v1/work/asks`) as this
 * computer sees them: file a request, close it, long-poll the person's
 * decisions. The computer's own token opens these and nothing more: deciding
 * takes the person's own session or their Telegram.
 *
 * Every answer is a value, never an exception, and nothing here logs: a
 * request's words and the token stay out of the logs.
 *
 * @module personAsks/consoleClient
 */
import { longPollSignal } from "../economy/wakeSignal.ts";
import { controlPlaneBaseUrl } from "../workspaceRegistry/unoCloudParse.ts";
import type { FetchLike } from "../manager/workConsole.ts";

export type AskStatus = "pending" | "allowed" | "declined" | "expired" | "withdrawn";
export type AskFinalStatus = Exclude<AskStatus, "pending">;
export type AskKind = "approval" | "question";

/**
 * Where the console's Telegram message is: `sent` — with buttons; `digest` —
 * counted in one summary line; `own_bot` — this computer sent it through the
 * person's own bot; `not_linked`; `failed` — not sent, or not confirmed yet.
 */
export type AskTelegram = "sent" | "digest" | "own_bot" | "not_linked" | "failed";

/**
 * Who closed a request: the person (`console`, `telegram`), this computer
 * itself, or the console on its own (`system`: the time was up). Null: the
 * console doesn't say.
 */
export type AskDecider = "console" | "telegram" | "computer" | "system";

/** Only the person's own word is a consent. */
export const isPerson = (by: AskDecider | null): boolean => by === "console" || by === "telegram";

/** Who this computer is for the console. */
export interface AskCaller {
  readonly token: string;
  /** The cloud computer's id; null on a laptop. */
  readonly computerId: number | null;
}

export interface AskParent {
  readonly computer_id: number | null;
  readonly thread_id: string;
}

export interface CreateAskBody {
  readonly request_id: string;
  readonly kind: AskKind;
  readonly thread_id: string;
  readonly thread_title: string;
  readonly open_path?: string;
  readonly parent: AskParent | null;
  readonly title: string;
  readonly detail: string;
  readonly sent_by_own_bot: boolean;
  readonly lang: "ru" | "en";
}

export interface FiledAsk {
  readonly id: string;
  readonly status: AskStatus;
  readonly decidedBy: AskDecider | null;
  /** The person allowed it, and that Allow was used already. */
  readonly received: boolean;
  readonly telegram: AskTelegram;
  readonly consoleUrl: string | null;
}

export interface AskDecision {
  readonly rev: number;
  readonly id: string;
  readonly requestId: string;
  readonly status: AskFinalStatus;
  readonly decidedBy: AskDecider | null;
}

/** Why a call brought nothing. */
export type AskCallProblem =
  /** The console has no such feature for this account, or not for this token. */
  | { readonly kind: "off" }
  /** Too many requests for now. */
  | { readonly kind: "busy" }
  /** No network, a timeout, a 5xx. */
  | { readonly kind: "unreachable" };

export type CreateAskResult =
  | { readonly kind: "ok"; readonly ask: FiledAsk }
  /** The same `request_id` already belongs to another request. */
  | { readonly kind: "reused" }
  /** The console won't take this request as it is. */
  | { readonly kind: "refused" }
  | AskCallProblem;

export type SettleAskResult =
  | { readonly kind: "ok" }
  /** The person (or the console) was first: this is what counts. */
  | {
      readonly kind: "decided";
      readonly status: AskFinalStatus;
      readonly decidedBy: AskDecider | null;
      /** The person allowed it, and that Allow was used already. */
      readonly received: boolean;
    }
  | { readonly kind: "not_found" }
  | AskCallProblem;

export type TakeAskResult =
  /** The person's Allow is this taker's: run it. */
  | { readonly kind: "ok" }
  /** Somebody took it before: this computer from before a restore, or its copy. */
  | { readonly kind: "taken" }
  /** Nothing to take under this id for this computer. */
  | { readonly kind: "not_found" }
  /** This console can't give an Allow out: an older one, or switched off for the account. */
  | { readonly kind: "unsupported" }
  | AskCallProblem;

export type DecisionsResult =
  | {
      readonly kind: "ok";
      readonly decisions: ReadonlyArray<AskDecision>;
      readonly rev: number;
    }
  | AskCallProblem;

export interface PersonAsksClient {
  readonly create: (caller: AskCaller, body: CreateAskBody) => Promise<CreateAskResult>;
  readonly settle: (
    caller: AskCaller,
    id: string,
    status: AskFinalStatus,
  ) => Promise<SettleAskResult>;
  /**
   * Take the person's Allow before running what it is for: the console gives
   * it to one `taker` only, and to the same one again if the answer got lost.
   */
  readonly take: (caller: AskCaller, id: string, taker: string) => Promise<TakeAskResult>;
  readonly decisions: (caller: AskCaller, after: number) => Promise<DecisionsResult>;
  /** Is the feature there for this computer? */
  readonly probe: (caller: AskCaller) => Promise<"on" | "off" | "unknown">;
}

/** How long the console holds `decisions` when there is nothing new. */
export const DECISIONS_WAIT_SEC = 25;
const DECISIONS_TIMEOUT_MS = (DECISIONS_WAIT_SEC + 15) * 1_000;
/** Filing waits for Telegram on the console's side (up to 8 s). */
const CREATE_TIMEOUT_MS = 20_000;
const CALL_TIMEOUT_MS = 10_000;

const FINAL: ReadonlySet<unknown> = new Set(["allowed", "declined", "expired", "withdrawn"]);
const TELEGRAM: ReadonlySet<unknown> = new Set([
  "sent",
  "digest",
  "own_bot",
  "not_linked",
  "failed",
]);

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const DECIDERS: ReadonlySet<unknown> = new Set(["console", "telegram", "computer", "system"]);

/** Without the time of the decision the console's "who" isn't a whole answer. */
function deciderOf(raw: Record<string, unknown>): AskDecider | null {
  const at = raw["decided_at"];
  return DECIDERS.has(raw["decided_by"]) && typeof at === "string" && !Number.isNaN(Date.parse(at))
    ? (raw["decided_by"] as AskDecider)
    : null;
}

const isFinal = (value: unknown): value is AskFinalStatus => FINAL.has(value);

/** Only an https page is shown to the person as "answer here". */
function httpsUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2_000) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export function parseFiledAsk(body: unknown): FiledAsk | null {
  const raw = asRecord(body);
  const id = raw["id"];
  const status = raw["status"];
  if ((typeof id !== "string" && typeof id !== "number") || String(id).length === 0) return null;
  if (status !== "pending" && !isFinal(status)) return null;
  return {
    id: String(id),
    status,
    decidedBy: deciderOf(raw),
    received: raw["received"] === true,
    telegram: TELEGRAM.has(raw["telegram"]) ? (raw["telegram"] as AskTelegram) : "failed",
    consoleUrl: httpsUrl(raw["console_url"]),
  };
}

export function parseDecisions(
  body: unknown,
  after: number,
): { readonly decisions: ReadonlyArray<AskDecision>; readonly rev: number } {
  const raw = asRecord(body);
  const decisions = (Array.isArray(raw["decisions"]) ? raw["decisions"] : []).flatMap(
    (entry): AskDecision[] => {
      const one = asRecord(entry);
      const { id, request_id: requestId, status, rev } = one;
      return (typeof id === "string" || typeof id === "number") &&
        typeof requestId === "string" &&
        typeof rev === "number" &&
        isFinal(status)
        ? [{ rev, id: String(id), requestId, status, decidedBy: deciderOf(one) }]
        : [];
    },
  );
  const rev = raw["rev"];
  return {
    decisions,
    rev: typeof rev === "number" && Number.isFinite(rev) && rev >= after ? rev : after,
  };
}

interface Answer {
  readonly status: number;
  readonly body: unknown;
}

/** What an answer that isn't the call's own result means. */
function problemOf(answer: Answer): AskCallProblem {
  const { status } = answer;
  if (status === 429) return { kind: "busy" };
  // 404 PERSON_ASKS_DISABLED, a console without the route (404 / 405 / 501),
  // a token the console doesn't take here (401 / 403).
  if ([401, 403, 404, 405, 501].includes(status)) return { kind: "off" };
  return { kind: "unreachable" };
}

export function makePersonAsksClient(options?: {
  readonly fetchImpl?: FetchLike | undefined;
  readonly baseUrl?: (() => string) | undefined;
}): PersonAsksClient {
  const baseUrl = options?.baseUrl ?? controlPlaneBaseUrl;
  const call = async (
    caller: AskCaller,
    method: "GET" | "POST",
    path: string,
    body: unknown,
    signal: AbortSignal,
  ): Promise<Answer | null> => {
    try {
      const response = await (options?.fetchImpl ?? globalThis.fetch)(`${baseUrl()}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${caller.token}`,
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal,
      });
      const text = await response.text();
      let parsed: unknown = null;
      try {
        parsed = text.length > 0 ? JSON.parse(text) : null;
      } catch {
        // A proxy's HTML page: no feature behind it.
      }
      return { status: response.status, body: parsed };
    } catch {
      return null;
    }
  };

  return {
    create: async (caller, body) => {
      const answer = await call(
        caller,
        "POST",
        "/api/v1/work/asks",
        body,
        AbortSignal.timeout(CREATE_TIMEOUT_MS),
      );
      if (answer === null) return { kind: "unreachable" };
      if (answer.status === 200 || answer.status === 201) {
        const ask = parseFiledAsk(answer.body);
        return ask === null ? { kind: "unreachable" } : { kind: "ok", ask };
      }
      if (answer.status === 409) return { kind: "reused" };
      if (answer.status === 400 || answer.status === 413 || answer.status === 422) {
        return { kind: "refused" };
      }
      return problemOf(answer);
    },
    settle: async (caller, id, status) => {
      const answer = await call(
        caller,
        "POST",
        `/api/v1/work/asks/${encodeURIComponent(id)}/settle`,
        { status },
        AbortSignal.timeout(CALL_TIMEOUT_MS),
      );
      if (answer === null) return { kind: "unreachable" };
      if (answer.status === 200) return { kind: "ok" };
      if (answer.status === 409) {
        const decided = asRecord(answer.body);
        const final = decided["status"];
        return isFinal(final)
          ? {
              kind: "decided",
              status: final,
              decidedBy: deciderOf(decided),
              received: decided["received"] === true,
            }
          : { kind: "not_found" };
      }
      if (answer.status === 404 && asRecord(answer.body)["error"] === "ASK_NOT_FOUND") {
        return { kind: "not_found" };
      }
      return problemOf(answer);
    },
    take: async (caller, id, taker) => {
      const answer = await call(
        caller,
        "POST",
        `/api/v1/work/asks/${encodeURIComponent(id)}/take`,
        { taker },
        AbortSignal.timeout(CALL_TIMEOUT_MS),
      );
      if (answer === null) return { kind: "unreachable" };
      if (answer.status === 200) return { kind: "ok" };
      const { error } = asRecord(answer.body);
      if (answer.status === 409) {
        return { kind: error === "ASK_ALREADY_TAKEN" ? "taken" : "not_found" };
      }
      if (answer.status === 404 && error === "ASK_NOT_FOUND") return { kind: "not_found" };
      if ([404, 405, 501].includes(answer.status)) return { kind: "unsupported" };
      return problemOf(answer);
    },
    decisions: async (caller, after) => {
      const answer = await call(
        caller,
        "GET",
        `/api/v1/work/asks/decisions?wait=${DECISIONS_WAIT_SEC}&after=${after}`,
        undefined,
        longPollSignal(DECISIONS_TIMEOUT_MS),
      );
      if (answer === null) return { kind: "unreachable" };
      return answer.status === 200
        ? { kind: "ok", ...parseDecisions(answer.body, after) }
        : problemOf(answer);
    },
    probe: async (caller) => {
      const answer = await call(
        caller,
        "GET",
        "/api/v1/work/asks?status=pending",
        undefined,
        AbortSignal.timeout(CALL_TIMEOUT_MS),
      );
      if (answer === null) return "unknown";
      if (answer.status === 200) return "on";
      return problemOf(answer).kind === "off" ? "off" : "unknown";
    },
  };
}
