/**
 * The Uno console's project routes, as a computer uses them: the projects of
 * the account read from the cloud (`GET /api/v1/work/projects`), this
 * computer's report about its working copy (`PUT …/{ref}/hands/{computer}`)
 * and the "new version" stream (`GET /api/v1/work/projects/events`).
 *
 * A console without these routes, or with them off for the account, answers
 * 404 / 403 / 501: that is `CloudUnsupported`, never an error for the person —
 * the computer just keeps syncing the way it always did.
 *
 * @module projectSync/cloudApi
 */
import type { ProjectSyncMode } from "@t3tools/contracts";

export interface CloudAuthor {
  readonly kind: string;
  readonly name: string;
  /** The computer that wrote it, when a computer did. */
  readonly computer?: string;
}

export interface CloudHead {
  readonly version: string;
  readonly seq: number;
  readonly at: string | null;
  readonly by: CloudAuthor | null;
}

export interface CloudProject {
  /** The path segment of the project: its name, or `~<id>` for a shared one. */
  readonly ref: string;
  readonly name: string;
  readonly title: string;
  readonly mode: ProjectSyncMode;
  readonly head: CloudHead | null;
  readonly sizeBytes: number;
  /** Someone else's project shared with this person, or a team project. */
  readonly teamId: number | null;
}

export interface CloudEvent {
  readonly ref: string;
  readonly name: string;
  readonly version: string;
  readonly seq: number;
  readonly by: CloudAuthor | null;
  readonly at: string | null;
}

export interface HandReport {
  readonly name?: string;
  readonly seq: number;
  readonly version?: string;
  readonly lastSyncAt?: string | null;
  readonly dirtySince: string | null;
  readonly problem?: { readonly code: string; readonly detail?: string; readonly since: string };
}

/** The console doesn't have the routes, or they are off for this account. */
export class CloudUnsupported extends Error {
  readonly status: number;
  constructor(status: number, code: string) {
    super(`project routes unavailable (${status}${code ? ` ${code}` : ""})`);
    this.status = status;
  }
}

/** Any other failure: no connection, a 5xx, an answer that isn't JSON. */
export class CloudCallFailed extends Error {
  readonly status: number;
  /** The console's `Retry-After` (429 too many streams, 503 not ready), in ms. */
  readonly retryAfterMs: number | null;
  constructor(message: string, status: number, retryAfterMs: number | null = null) {
    super(message);
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

/** `Retry-After` in seconds (the console never sends a date), capped at 10 minutes. */
export function retryAfterMs(header: string | null): number | null {
  const seconds = Number(header?.trim() ?? "");
  return header && Number.isFinite(seconds) && seconds >= 0 ? Math.min(seconds, 600) * 1000 : null;
}

export interface CloudAccess {
  readonly baseUrl: string;
  /** Read each time: the console may link the computer after start. */
  readonly token: () => Promise<string | null>;
  readonly fetch?: typeof fetch;
}

export interface CloudProjectsApi {
  readonly list: () => Promise<ReadonlyArray<CloudProject>>;
  /** Returns the project's current head, as the console sees it. */
  readonly reportHand: (
    ref: string,
    computer: string,
    report: HandReport,
  ) => Promise<CloudHead | null>;
  /** The open stream: a `text/event-stream` body. */
  readonly openEvents: (
    since: string | null,
    signal: AbortSignal,
  ) => Promise<ReadableStream<Uint8Array>>;
  /** The fallback: one long poll. */
  readonly pollEvents: (
    since: string | null,
    waitSeconds: number,
    signal: AbortSignal,
  ) => Promise<{
    readonly events: ReadonlyArray<CloudEvent>;
    readonly cursor: string | null;
    readonly reset: boolean;
  }>;
}

const ROOT = "/api/v1/work/projects";

/** What says "these routes aren't here for you", rather than "something broke". */
export function isUnsupportedAnswer(status: number): boolean {
  // 401: no key the console takes (the old ways already tell the person);
  // 403: WORK_PROJECTSTORE_DISABLED, or a key these routes don't take;
  // 404/405: a console from before them; 501: there, not working yet.
  return [401, 403, 404, 405, 501].includes(status);
}

const str = (value: unknown): string | null => (typeof value === "string" ? value : null);
const num = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

function authorFrom(raw: unknown): CloudAuthor | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const kind = str(value.kind);
  if (!kind) return null;
  const computer = str(value.computer);
  return { kind, name: str(value.name) ?? "", ...(computer ? { computer } : {}) };
}

export function headFrom(raw: unknown): CloudHead | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const version = str(value.version);
  if (!version) return null;
  return { version, seq: num(value.seq), at: str(value.at), by: authorFrom(value.by) };
}

export function projectFrom(raw: unknown): CloudProject | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const name = str(value.name);
  if (!name) return null;
  const team = value.team as Record<string, unknown> | null | undefined;
  const teamId = team && typeof team.project_id === "number" ? team.project_id : null;
  return {
    ref: str(value.ref) ?? name,
    name,
    title: str(value.title) ?? name,
    mode: value.mode === "git" ? "git" : "snapshot",
    head: headFrom(value.head),
    sizeBytes: num(value.size_bytes),
    teamId,
  };
}

export function eventFrom(raw: unknown): CloudEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const name = str(value.name);
  const version = str(value.version);
  if (!name || !version) return null;
  return {
    ref: str(value.ref) ?? name,
    name,
    version,
    seq: num(value.seq),
    by: authorFrom(value.by),
    at: str(value.at),
  };
}

export function createCloudProjectsApi(access: CloudAccess): CloudProjectsApi {
  const doFetch = access.fetch ?? fetch;

  const call = async (
    method: string,
    route: string,
    init: {
      body?: unknown;
      accept?: string;
      signal?: AbortSignal;
      headers?: Record<string, string>;
    },
  ): Promise<Response> => {
    const token = await access.token();
    if (!token) throw new CloudUnsupported(401, "NO_KEY");
    let response: Response;
    try {
      response = await doFetch(`${access.baseUrl}${route}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: init.accept ?? "application/json",
          ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
          ...init.headers,
        },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        signal: init.signal ?? AbortSignal.timeout(30_000),
      });
    } catch (error) {
      if (init.signal?.aborted) throw error;
      throw new CloudCallFailed("Couldn't reach Uno.", 0);
    }
    if (response.ok) return response;
    // Never the body in a message: it's the console's words, not the person's.
    const text = await response.text().catch(() => "");
    let code = "";
    try {
      const parsed = JSON.parse(text) as { error?: unknown };
      code = typeof parsed?.error === "string" ? parsed.error : "";
    } catch {
      code = "";
    }
    if (isUnsupportedAnswer(response.status)) throw new CloudUnsupported(response.status, code);
    throw new CloudCallFailed(
      `Uno answered ${response.status}${code ? ` ${code}` : ""}.`,
      response.status,
      retryAfterMs(response.headers.get("retry-after")),
    );
  };

  const json = async (response: Response): Promise<unknown> => {
    try {
      return await response.json();
    } catch {
      throw new CloudCallFailed("Uno's answer wasn't readable.", response.status);
    }
  };

  return {
    list: async () => {
      const body = (await json(await call("GET", ROOT, {}))) as { projects?: unknown } | null;
      const raw = Array.isArray(body?.projects) ? body.projects : null;
      // A 200 that isn't the list is some other page: these routes aren't here.
      if (raw === null) throw new CloudUnsupported(200, "NOT_A_LIST");
      return raw.flatMap((item) => {
        const project = projectFrom(item);
        return project ? [project] : [];
      });
    },

    reportHand: async (ref, computer, report) => {
      const response = await call(
        "PUT",
        `${ROOT}/${encodeURIComponent(ref)}/hands/${encodeURIComponent(computer)}`,
        {
          body: {
            ...(report.name ? { name: report.name } : {}),
            seq: report.seq,
            ...(report.version ? { version: report.version } : {}),
            ...(report.lastSyncAt ? { last_sync_at: report.lastSyncAt } : {}),
            dirty_since: report.dirtySince,
            ...(report.problem ? { problem: report.problem } : {}),
          },
        },
      );
      const body = (await json(response)) as { head?: unknown } | null;
      return headFrom(body?.head);
    },

    openEvents: async (since, signal) => {
      const query = since ? `?since=${encodeURIComponent(since)}` : "";
      const response = await call("GET", `${ROOT}/events${query}`, {
        accept: "text/event-stream",
        signal,
        ...(since ? { headers: { "Last-Event-ID": since } } : {}),
      });
      const type = response.headers.get("content-type") ?? "";
      if (!type.includes("text/event-stream") || !response.body) {
        await response.body?.cancel().catch(() => undefined);
        throw new CloudCallFailed(
          "Uno's event stream answered with something else.",
          response.status,
        );
      }
      return response.body;
    },

    pollEvents: async (since, waitSeconds, signal) => {
      const params = new URLSearchParams({ wait: String(waitSeconds) });
      if (since) params.set("since", since);
      const body = (await json(
        await call("GET", `${ROOT}/events?${params.toString()}`, { signal }),
      )) as { events?: unknown; cursor?: unknown; reset?: unknown } | null;
      const events = Array.isArray(body?.events)
        ? body.events.flatMap((item) => {
            const event = eventFrom(item);
            return event ? [event] : [];
          })
        : [];
      return { events, cursor: str(body?.cursor), reset: body?.reset === true };
    },
  };
}
