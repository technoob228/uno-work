/**
 * The account's projects in the cloud (Uno Git in Uno Drive), read and written
 * by the interface itself — no computer has to be on (PROJECT_SYNC_SPEC §12.1,
 * console `work_projects.go`). It goes with the person's sign-in
 * (`accountRequest`), like the project teams.
 *
 * The routes are open per account. Anything that says "not here" — the flag is
 * off (`403 WORK_PROJECTSTORE_DISABLED`), an older console without the routes
 * (404/405/501, `NOT_ALLOWED`), no sign-in in this interface — reads as `null`:
 * Files then keeps working through the computers, as before, with no error on
 * the screen.
 *
 * Busy answers are waited out quietly (by the console's `Retry-After` when it
 * sends one): after a computer pushes, the console may answer reads with `429
 * RATE_LIMITED` for a while, `503 TRY_AGAIN` when the project was busy. The
 * person sees the folder loading a little longer, never the error. A read of a
 * version the cloud is still laying out (`409 MIRROR_NOT_READY`) is waited out
 * by its query with "Preparing the project…"; a history past the cloud's limits
 * (`422 HISTORY_TOO_LARGE`) is read through a computer instead.
 *
 * The console speaks snake_case; answers are read leniently.
 *
 * @module uno2/projectStoreClient
 */
import {
  AccountHttpError,
  AccountSignInRequiredError,
  AccountUnavailableError,
  accountRequest,
  accountTransport,
} from "../account/unoAccount";

const ROOT = "/api/v1/work/projects";

// ── Types ────────────────────────────────────────────────────────────────────

export type CloudAuthorKind = "person" | "computer" | "screen" | "bot";

export interface CloudAuthor {
  readonly kind: CloudAuthorKind;
  readonly name: string;
  /** The computer that wrote it, when one did. */
  readonly computer: string | null;
}

export interface CloudHead {
  /** Commit id of the version. */
  readonly version: string;
  readonly seq: number;
  readonly at: string | null;
  readonly by: CloudAuthor | null;
  readonly message: string;
  readonly branch: string;
}

export interface CloudProblem {
  readonly code: string;
  readonly detail: string;
  readonly since: string | null;
  /** The detail was written by a computer: show as text only. */
  readonly clientText: boolean;
}

/** A computer with a working copy of the project. */
export interface CloudHand {
  readonly computer: string;
  readonly name: string;
  readonly online: boolean;
  readonly seq: number;
  readonly version: string;
  readonly lastSyncAt: string | null;
  /** Edits not yet in the cloud since; null — none. */
  readonly dirtySince: string | null;
  readonly problem: CloudProblem | null;
}

export interface CloudProject {
  /** What goes in the paths: the name, or `~<id>` for a project shared with the person. */
  readonly ref: string;
  readonly name: string;
  readonly title: string;
  readonly mode: "snapshot" | "git";
  readonly head: CloudHead | null;
  readonly sizeBytes: number;
  readonly team: {
    readonly projectId: number;
    readonly role: "owner" | "editor";
    readonly members: number;
    readonly ownerName: string | null;
  } | null;
  readonly hands: ReadonlyArray<CloudHand>;
  readonly problem: CloudProblem | null;
}

export type CloudEntryKind = "file" | "dir" | "link" | "submodule";

export interface CloudTreeEntry {
  readonly name: string;
  readonly kind: CloudEntryKind;
  readonly size: number;
  /** git object id: the file's content id, the folder's tree id. */
  readonly id: string;
  readonly mode: string;
  readonly large: boolean;
}

export interface CloudTree {
  readonly version: string;
  readonly path: string;
  readonly entries: ReadonlyArray<CloudTreeEntry>;
}

/** One file: small text inline (`content`), anything else a signed link (`url`). */
export interface CloudFile {
  readonly path: string;
  readonly version: string;
  readonly id: string;
  readonly size: number;
  readonly content: string | null;
  readonly url: string | null;
  /** The link opens in the browser (images, PDF). */
  readonly inline: boolean;
}

export interface CloudVersion {
  readonly version: string;
  readonly seq: number;
  readonly at: string | null;
  readonly by: CloudAuthor | null;
  readonly message: string;
  readonly marked: boolean;
  readonly restoredFrom: string | null;
}

export interface CloudVersionsPage {
  readonly versions: ReadonlyArray<CloudVersion>;
  /** `before` of the next page; 0 — no more. */
  readonly nextBefore: number;
}

export type CloudChange =
  | {
      readonly op: "put";
      readonly path: string;
      readonly content: string;
      readonly encoding?: "utf-8" | "base64";
      /** "Keep mine": write only over exactly this file id ("" — no file). */
      readonly expectId?: string;
    }
  | { readonly op: "delete"; readonly path: string; readonly expectId?: string }
  | { readonly op: "move"; readonly path: string; readonly to: string };

export interface CloudConflictPath {
  readonly path: string;
  readonly baseId: string;
  /** In the current version; "" — they deleted it. */
  readonly theirsId: string;
  readonly mineId: string;
  readonly reason: string;
}

export type CloudSaveResult =
  | {
      readonly ok: true;
      readonly version: string;
      readonly seq: number;
      /** Paths merged with someone else's edits. */
      readonly merged: ReadonlyArray<string>;
    }
  | {
      readonly ok: false;
      readonly kind: "conflict";
      readonly head: CloudHead | null;
      readonly conflicts: ReadonlyArray<CloudConflictPath>;
    }
  | {
      readonly ok: false;
      /** A key in the file, or a path Uno never keeps (`.env`, `node_modules`…). */
      readonly kind: "key" | "excluded";
      readonly paths: ReadonlyArray<string>;
    };

// ── Reading answers ──────────────────────────────────────────────────────────

type Raw = Record<string, unknown>;

const obj = (value: unknown): Raw =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Raw) : {};
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const strOrNull = (value: unknown): string | null =>
  typeof value === "string" && value !== "" ? value : null;
const num = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;
const arr = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);

const AUTHOR_KINDS: ReadonlySet<string> = new Set(["person", "computer", "screen", "bot"]);

function readAuthor(value: unknown): CloudAuthor | null {
  if (!value || typeof value !== "object") return null;
  const raw = obj(value);
  const kind = str(raw["kind"]);
  return {
    kind: (AUTHOR_KINDS.has(kind) ? kind : "person") as CloudAuthorKind,
    name: str(raw["name"]),
    computer: strOrNull(raw["computer"]),
  };
}

function readHead(value: unknown): CloudHead | null {
  if (!value || typeof value !== "object") return null;
  const raw = obj(value);
  const version = str(raw["version"]);
  if (!version) return null;
  return {
    version,
    seq: num(raw["seq"]),
    at: strOrNull(raw["at"]),
    by: readAuthor(raw["by"]),
    message: str(raw["message"]),
    branch: str(raw["branch"]),
  };
}

function readProblem(value: unknown): CloudProblem | null {
  if (!value || typeof value !== "object") return null;
  const raw = obj(value);
  const code = str(raw["code"]);
  if (!code) return null;
  return {
    code,
    detail: str(raw["detail"]),
    since: strOrNull(raw["since"]),
    clientText: raw["client_text"] === true,
  };
}

function readHand(value: unknown): CloudHand {
  const raw = obj(value);
  return {
    computer: str(raw["computer"]),
    name: str(raw["name"]),
    online: raw["online"] === true,
    seq: num(raw["seq"]),
    version: str(raw["version"]),
    lastSyncAt: strOrNull(raw["last_sync_at"]),
    dirtySince: strOrNull(raw["dirty_since"]),
    problem: readProblem(raw["problem"]),
  };
}

export function readCloudProject(value: unknown): CloudProject | null {
  const raw = obj(value);
  const name = str(raw["name"]);
  const ref = str(raw["ref"]) || name;
  if (!ref) return null;
  const team = raw["team"] && typeof raw["team"] === "object" ? obj(raw["team"]) : null;
  return {
    ref,
    name: name || ref,
    title: str(raw["title"]) || name || ref,
    mode: raw["mode"] === "git" ? "git" : "snapshot",
    head: readHead(raw["head"]),
    sizeBytes: num(raw["size_bytes"]),
    team: team
      ? {
          projectId: num(team["project_id"]),
          role: team["role"] === "editor" ? "editor" : "owner",
          members: num(team["members"]),
          ownerName: strOrNull(team["owner_name"]),
        }
      : null,
    hands: arr(raw["hands"])
      .map(readHand)
      .filter((hand) => hand.computer !== ""),
    problem: readProblem(raw["problem"]),
  };
}

const ENTRY_KINDS: ReadonlySet<string> = new Set(["file", "dir", "link", "submodule"]);

function readTree(value: unknown): CloudTree {
  const raw = obj(value);
  return {
    version: str(raw["version"]),
    path: str(raw["path"]),
    entries: arr(raw["entries"]).flatMap((item): CloudTreeEntry[] => {
      const entry = obj(item);
      const name = str(entry["name"]);
      const kind = str(entry["kind"]);
      if (!name || !ENTRY_KINDS.has(kind)) return [];
      return [
        {
          name,
          kind: kind as CloudEntryKind,
          size: num(entry["size"]),
          id: str(entry["id"]),
          mode: str(entry["mode"]),
          large: entry["large"] === true,
        },
      ];
    }),
  };
}

function readFile(value: unknown): CloudFile {
  const raw = obj(value);
  return {
    path: str(raw["path"]),
    version: str(raw["version"]),
    id: str(raw["id"]),
    size: num(raw["size"]),
    content: typeof raw["content"] === "string" ? raw["content"] : null,
    url: strOrNull(raw["url"]),
    inline: raw["inline"] === true,
  };
}

function readVersion(value: unknown): CloudVersion | null {
  const raw = obj(value);
  const version = str(raw["version"]);
  if (!version) return null;
  return {
    version,
    seq: num(raw["seq"]),
    at: strOrNull(raw["at"]),
    by: readAuthor(raw["by"]),
    message: str(raw["message"]),
    marked: raw["marked"] === true,
    restoredFrom: strOrNull(raw["restored_from"]),
  };
}

// ── Errors and waiting ───────────────────────────────────────────────────────

/** The error code of a console refusal (`{"error":"CODE"}`), else "". */
export function cloudErrorCode(error: unknown): string {
  if (!(error instanceof AccountHttpError)) return "";
  return str(obj(error.body)["error"]);
}

const statusOf = (error: unknown): number => (error instanceof AccountHttpError ? error.status : 0);

/**
 * "The cloud is not open here": the flag is off, the console is older, this
 * interface has no sign-in. The caller goes the old way, silently.
 */
export function isCloudUnavailable(error: unknown): boolean {
  if (error instanceof AccountUnavailableError || error instanceof AccountSignInRequiredError) {
    return true;
  }
  const status = statusOf(error);
  const code = cloudErrorCode(error);
  if (status === 403) {
    return (
      code === "WORK_PROJECTSTORE_DISABLED" ||
      code === "NOT_ALLOWED" ||
      code === "" ||
      code === "BOX_PRINCIPAL_RESTRICTED"
    );
  }
  return status === 405 || status === 501 || (status === 404 && code !== "NOT_FOUND");
}

/** Worth waiting out: the console is busy, not refusing. */
export function isCloudBusy(error: unknown): boolean {
  const status = statusOf(error);
  const code = cloudErrorCode(error);
  if (status === 429 || status === 503) return true;
  if (status === 409) return code === "MIRROR_NOT_READY" || code === "IDEMPOTENCY_IN_PROGRESS";
  return false;
}

/**
 * The cloud is still laying this version's files out (`409 MIRROR_NOT_READY`,
 * comes back with `Retry-After`): reads wait for it with a calm "Preparing the
 * project…" (the query retries, see `cloudQueryRetry`), never the error.
 */
export function isCloudPreparing(error: unknown): boolean {
  return statusOf(error) === 409 && cloudErrorCode(error) === "MIRROR_NOT_READY";
}

/**
 * The project's history is past what the cloud unpacks (`422
 * HISTORY_TOO_LARGE`): retrying won't help. Read it through a computer that is
 * on; with none on, it opens only on a computer for now.
 */
export function isCloudTooBig(error: unknown): boolean {
  return statusOf(error) === 422 && cloudErrorCode(error) === "HISTORY_TOO_LARGE";
}

/** How long the console asked to wait, within 1–30 s; null when it didn't say. */
export function cloudRetryAfterMs(error: unknown): number | null {
  const ms = error instanceof AccountHttpError ? error.retryAfterMs : null;
  return ms === null ? null : Math.min(30_000, Math.max(1_000, ms));
}

/** Tries of a read while the cloud prepares a project: several minutes with its pauses. */
const PREPARING_TRIES = 40;

/** react-query `retry` of cloud reads: only "still preparing" is waited out there. */
export function cloudQueryRetry(failureCount: number, error: unknown): boolean {
  return isCloudPreparing(error) && failureCount < PREPARING_TRIES;
}

/** react-query `retryDelay` of cloud reads: the console's `Retry-After`, else 3 s. */
export function cloudQueryRetryDelay(_failureCount: number, error: unknown): number {
  return cloudRetryAfterMs(error) ?? 3_000;
}

/** Pauses between quiet retries: about 50 s in all, longer than the console's ~30 s busy spell. */
export const CLOUD_RETRY_DELAYS_MS: ReadonlyArray<number> = [
  1_000, 2_000, 3_000, 5_000, 8_000, 10_000, 10_000, 10_000,
];

let sleepImpl = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Tests: no real waiting. */
export function __setCloudSleepForTests(fn: (ms: number) => Promise<void>): void {
  sleepImpl = fn;
}

async function call(
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
  idempotencyKey?: string,
): Promise<unknown> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await accountRequest(
        method,
        path,
        body,
        idempotencyKey ? { headers: { "Idempotency-Key": idempotencyKey } } : undefined,
      );
    } catch (error) {
      const delay = CLOUD_RETRY_DELAYS_MS[attempt];
      // Writes retry only with their idempotency key: the console replays the first answer.
      const safe = method === "GET" || idempotencyKey !== undefined;
      // A read of a project still being prepared goes back to its query, which
      // shows "Preparing the project…" while it waits.
      if (method === "GET" && isCloudPreparing(error)) throw error;
      if (!safe || delay === undefined || !isCloudBusy(error)) throw error;
      await sleepImpl(cloudRetryAfterMs(error) ?? delay);
    }
  }
}

const enc = encodeURIComponent;
const projectPath = (ref: string) => `${ROOT}/${ref.startsWith("~") ? ref : enc(ref)}`;

function query(params: Record<string, string | number | undefined | null>): string {
  const parts = Object.entries(params).flatMap(([key, value]) =>
    value === undefined || value === null || value === "" ? [] : [`${key}=${enc(String(value))}`],
  );
  return parts.length > 0 ? `?${parts.join("&")}` : "";
}

/** A fresh idempotency key for one write (retries reuse it). */
export function newIdempotencyKey(prefix = "files"): string {
  const random =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().replaceAll("-", "")
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  return `${prefix}-${random}`.slice(0, 128);
}

// ── Calls ────────────────────────────────────────────────────────────────────

/** The account's projects from the cloud; null — the cloud is not open here. */
export async function listCloudProjects(): Promise<ReadonlyArray<CloudProject> | null> {
  if (accountTransport() === "none") return null;
  try {
    const answer = obj(await call("GET", ROOT));
    return arr(answer["projects"]).flatMap((item) => {
      const project = readCloudProject(item);
      return project ? [project] : [];
    });
  } catch (error) {
    if (isCloudUnavailable(error)) return null;
    throw error;
  }
}

export async function getCloudProject(ref: string): Promise<CloudProject | null> {
  return readCloudProject(await call("GET", projectPath(ref)));
}

/** One folder of a version; `path` relative, "" — the root. */
export async function readCloudTree(
  ref: string,
  path: string,
  version?: string,
): Promise<CloudTree> {
  return readTree(await call("GET", `${projectPath(ref)}/tree${query({ path, version })}`));
}

/** One file: text inline, anything else a signed link (never a redirect). */
export async function readCloudFile(
  ref: string,
  path: string,
  version?: string,
): Promise<CloudFile> {
  return readFile(
    await call("GET", `${projectPath(ref)}/file${query({ path, version, redirect: "false" })}`),
  );
}

export async function createCloudProject(input: {
  readonly name: string;
  readonly title?: string;
  readonly author?: { readonly kind: CloudAuthorKind; readonly name: string };
}): Promise<CloudProject> {
  const project = readCloudProject(
    await call(
      "POST",
      ROOT,
      {
        name: input.name,
        ...(input.title ? { title: input.title } : {}),
        ...(input.author ? { author: input.author } : {}),
      },
      newIdempotencyKey("new"),
    ),
  );
  if (!project) throw new Error("Uno did not return the new project.");
  return project;
}

function conflictPaths(value: unknown): CloudConflictPath[] {
  return arr(value).map((item) => {
    const raw = obj(item);
    return {
      path: str(raw["path"]),
      baseId: str(raw["base_id"]),
      theirsId: str(raw["theirs_id"]),
      mineId: str(raw["mine_id"]),
      reason: str(raw["reason"]),
    };
  });
}

/** Save a batch of edits as one new version. Conflicts and keys are answers, not throws. */
export async function saveCloudChanges(
  ref: string,
  input: {
    readonly baseVersion: string;
    readonly message: string;
    readonly author: { readonly kind: CloudAuthorKind; readonly name: string };
    readonly changes: ReadonlyArray<CloudChange>;
    readonly idempotencyKey?: string;
  },
): Promise<CloudSaveResult> {
  const body = {
    base_version: input.baseVersion,
    message: input.message,
    author: input.author,
    changes: input.changes.map((change) =>
      change.op === "move"
        ? { op: "move", path: change.path, to: change.to }
        : change.op === "delete"
          ? {
              op: "delete",
              path: change.path,
              ...(change.expectId !== undefined ? { expect_id: change.expectId } : {}),
            }
          : {
              op: "put",
              path: change.path,
              content: change.content,
              ...(change.encoding ? { encoding: change.encoding } : {}),
              ...(change.expectId !== undefined ? { expect_id: change.expectId } : {}),
            },
    ),
  };
  try {
    const answer = obj(
      await call(
        "POST",
        `${projectPath(ref)}/changes`,
        body,
        input.idempotencyKey ?? newIdempotencyKey(),
      ),
    );
    return {
      ok: true,
      version: str(answer["version"]),
      seq: num(answer["seq"]),
      merged: arr(answer["merged"]).filter((path): path is string => typeof path === "string"),
    };
  } catch (error) {
    const code = cloudErrorCode(error);
    const raw = error instanceof AccountHttpError ? obj(error.body) : {};
    if (code === "CONFLICT") {
      return {
        ok: false,
        kind: "conflict",
        head: readHead(raw["head"]),
        conflicts: conflictPaths(raw["conflicts"]),
      };
    }
    if (code === "KEY_IN_FILE" || code === "PATH_EXCLUDED") {
      return {
        ok: false,
        kind: code === "KEY_IN_FILE" ? "key" : "excluded",
        paths: arr(raw["paths"]).filter((path): path is string => typeof path === "string"),
      };
    }
    throw error;
  }
}

export async function listCloudVersions(
  ref: string,
  before?: number,
  limit = 50,
): Promise<CloudVersionsPage> {
  const answer = obj(
    await call(
      "GET",
      `${projectPath(ref)}/versions${query({ before: before || undefined, limit })}`,
    ),
  );
  return {
    versions: arr(answer["versions"]).flatMap((item) => {
      const version = readVersion(item);
      return version ? [version] : [];
    }),
    nextBefore: num(answer["next_before"]),
  };
}

export async function markCloudVersion(ref: string, version: string, marked: boolean) {
  const path = `${projectPath(ref)}/versions/${enc(version)}/mark`;
  return readVersion(await call(marked ? "POST" : "DELETE", path, marked ? {} : undefined));
}

/** Bring a version (or some paths of it) back as a new version. */
export async function restoreCloudVersion(
  ref: string,
  input: {
    readonly version: string;
    readonly paths?: ReadonlyArray<string>;
    readonly author: { readonly kind: CloudAuthorKind; readonly name: string };
  },
): Promise<{ readonly version: string; readonly seq: number }> {
  const answer = obj(
    await call(
      "POST",
      `${projectPath(ref)}/restore`,
      {
        version: input.version,
        ...(input.paths && input.paths.length > 0 ? { paths: input.paths } : {}),
        author: input.author,
      },
      newIdempotencyKey("restore"),
    ),
  );
  return { version: str(answer["version"]), seq: num(answer["seq"]) };
}
