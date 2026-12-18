import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(
  () => [] as Array<{ method: string; path: string; body: unknown; headers: unknown }>,
);
const script = vi.hoisted(() => ({
  answers: [] as Array<() => unknown>,
  transport: "work-proxy" as "work-proxy" | "desktop" | "none",
}));

vi.mock("../account/unoAccount", () => {
  class AccountHttpError extends Error {
    readonly status: number;
    readonly body: unknown;
    readonly retryAfterMs: number | null;
    constructor(
      status: number,
      message: string,
      body: unknown,
      retryAfterMs: number | null = null,
    ) {
      super(message);
      this.status = status;
      this.body = body;
      this.retryAfterMs = retryAfterMs;
    }
  }
  class AccountSignInRequiredError extends Error {}
  class AccountUnavailableError extends Error {}
  return {
    AccountHttpError,
    AccountSignInRequiredError,
    AccountUnavailableError,
    accountTransport: () => script.transport,
    accountRequest: vi.fn(
      async (method: string, path: string, body?: unknown, options?: { headers?: unknown }) => {
        calls.push({ method, path, body, headers: options?.headers });
        const next = script.answers.shift();
        if (!next) throw new Error(`unexpected call ${method} ${path}`);
        return next();
      },
    ),
  };
});

const client = await import("./projectStoreClient");
const { AccountHttpError, AccountSignInRequiredError } =
  (await import("../account/unoAccount")) as unknown as {
    AccountHttpError: new (
      status: number,
      message: string,
      body: unknown,
      retryAfterMs?: number | null,
    ) => Error;
    AccountSignInRequiredError: new () => Error;
  };

const refuse =
  (status: number, error: string, extra: object = {}) =>
  () => {
    throw new AccountHttpError(status, `${status}`, { error, ...extra });
  };
const answer = (value: unknown) => () => value;

const slept: number[] = [];
client.__setCloudSleepForTests(async (ms) => {
  slept.push(ms);
});

beforeEach(() => {
  calls.length = 0;
  slept.length = 0;
  script.answers = [];
  script.transport = "work-proxy";
});

describe("projects in the account's cloud", () => {
  it("lists projects, read leniently from snake_case", async () => {
    script.answers.push(
      answer({
        projects: [
          {
            ref: "notes",
            name: "notes",
            title: "Notes",
            mode: "snapshot",
            head: {
              version: "abc",
              seq: 3,
              at: "2026-12-18T10:00:00Z",
              by: { kind: "screen", name: "x" },
            },
            size_bytes: 120,
            hands: [
              {
                computer: "box-1",
                name: "uno-work",
                online: false,
                dirty_since: "2026-12-18T09:00:00Z",
              },
            ],
          },
          { name: "" },
        ],
      }),
    );
    const projects = await client.listCloudProjects();
    expect(projects).toHaveLength(1);
    expect(projects?.[0]).toMatchObject({
      ref: "notes",
      title: "Notes",
      head: { version: "abc", seq: 3 },
      hands: [{ computer: "box-1", online: false, dirtySince: "2026-12-18T09:00:00Z" }],
    });
  });

  it("reads as 'not open here' (null) when the flag is off, the route is missing or nobody signed in", async () => {
    script.answers.push(refuse(403, "WORK_PROJECTSTORE_DISABLED"));
    expect(await client.listCloudProjects()).toBeNull();
    script.answers.push(refuse(404, ""));
    expect(await client.listCloudProjects()).toBeNull();
    script.answers.push(refuse(501, "NOT_IMPLEMENTED"));
    expect(await client.listCloudProjects()).toBeNull();
    script.answers.push(() => {
      throw new AccountSignInRequiredError();
    });
    expect(await client.listCloudProjects()).toBeNull();
    script.transport = "none";
    expect(await client.listCloudProjects()).toBeNull();
    expect(slept).toEqual([]);
  });

  it("waits out a busy console quietly (429 after a push, a busy project)", async () => {
    script.answers.push(
      refuse(429, "RATE_LIMITED"),
      refuse(503, "TRY_AGAIN"),
      () => {
        throw new AccountHttpError(429, "429", { error: "RATE_LIMITED" }, 7_000);
      },
      answer({
        version: "abc",
        path: "docs",
        entries: [{ name: "a.md", kind: "file", size: 4, id: "f1", mode: "100644" }],
      }),
    );
    const tree = await client.readCloudTree("notes", "docs");
    expect(tree.entries).toEqual([
      { name: "a.md", kind: "file", size: 4, id: "f1", mode: "100644", large: false },
    ]);
    // The console's Retry-After wins over the built-in pause.
    expect(slept).toEqual([1_000, 2_000, 7_000]);
    expect(calls[0]?.path).toBe("/api/v1/work/projects/notes/tree?path=docs");
  });

  it("hands a project still being prepared back to its query, which waits by Retry-After", async () => {
    script.answers.push(() => {
      throw new AccountHttpError(409, "409", { error: "MIRROR_NOT_READY" }, 4_000);
    });
    const failure = await client.readCloudTree("notes", "").catch((error: unknown) => error);
    expect(client.isCloudPreparing(failure)).toBe(true);
    expect(slept).toEqual([]);
    expect(client.cloudQueryRetry(3, failure)).toBe(true);
    expect(client.cloudQueryRetry(40, failure)).toBe(false);
    expect(client.cloudQueryRetryDelay(1, failure)).toBe(4_000);
    expect(
      client.cloudQueryRetryDelay(
        1,
        new AccountHttpError(409, "409", { error: "MIRROR_NOT_READY" }),
      ),
    ).toBe(3_000);
  });

  it("a history past the cloud's limits is not retried", async () => {
    script.answers.push(refuse(422, "HISTORY_TOO_LARGE"));
    const failure = await client.readCloudTree("big", "").catch((error: unknown) => error);
    expect(client.isCloudTooBig(failure)).toBe(true);
    expect(client.cloudQueryRetry(0, failure)).toBe(false);
    expect(slept).toEqual([]);
  });

  it("gives up after about 50 seconds of busy answers", async () => {
    for (let index = 0; index < 20; index += 1) script.answers.push(refuse(429, "RATE_LIMITED"));
    await expect(client.readCloudFile("notes", "a.md")).rejects.toThrow();
    expect(slept.reduce((sum, ms) => sum + ms, 0)).toBeGreaterThanOrEqual(45_000);
    expect(slept.reduce((sum, ms) => sum + ms, 0)).toBeLessThanOrEqual(60_000);
  });

  it("asks a file as JSON (never a redirect) and keeps a shared project's ref as is", async () => {
    script.answers.push(
      answer({ path: "img/a b.png", url: "https://s3/x", inline: true, id: "f" }),
    );
    const file = await client.readCloudFile("~12", "img/a b.png");
    expect(file).toMatchObject({ content: null, url: "https://s3/x", inline: true });
    expect(calls[0]?.path).toBe(
      "/api/v1/work/projects/~12/file?path=img%2Fa%20b.png&redirect=false",
    );
  });

  it("saves with an idempotency key, the same one on a retry", async () => {
    script.answers.push(
      refuse(429, "RATE_LIMITED"),
      answer({ version: "v2", seq: 4, merged: ["b.md"] }),
    );
    const result = await client.saveCloudChanges("notes", {
      baseVersion: "v1",
      message: "Edited in the browser",
      author: { kind: "screen", name: "Edited in the browser" },
      changes: [{ op: "put", path: "README.md", content: "hi" }],
    });
    expect(result).toEqual({ ok: true, version: "v2", seq: 4, merged: ["b.md"] });
    const keys = calls.map((call) => (call.headers as Record<string, string>)["Idempotency-Key"]);
    expect(keys[0]).toMatch(/^files-[A-Za-z0-9]{8,}$/);
    expect(keys[1]).toBe(keys[0]);
    expect(calls[0]?.body).toMatchObject({
      base_version: "v1",
      changes: [{ op: "put", path: "README.md", content: "hi" }],
    });
  });

  it("turns a conflict and a key into answers, not errors", async () => {
    script.answers.push(
      refuse(409, "CONFLICT", {
        head: { version: "v3", seq: 5 },
        conflicts: [
          { path: "README.md", base_id: "a", theirs_id: "b", mine_id: "c", reason: "content" },
        ],
      }),
    );
    const conflict = await client.saveCloudChanges("notes", {
      baseVersion: "v1",
      message: "m",
      author: { kind: "screen", name: "x" },
      changes: [{ op: "put", path: "README.md", content: "x", expectId: "b" }],
    });
    expect(conflict).toMatchObject({
      ok: false,
      kind: "conflict",
      head: { version: "v3" },
      conflicts: [{ path: "README.md", theirsId: "b", mineId: "c" }],
    });
    expect(
      (calls[0]!.body as { changes: Array<{ expect_id?: string }> }).changes[0]?.expect_id,
    ).toBe("b");
    script.answers.push(refuse(422, "KEY_IN_FILE", { paths: ["config.json"] }));
    expect(
      await client.saveCloudChanges("notes", {
        baseVersion: "v1",
        message: "m",
        author: { kind: "screen", name: "x" },
        changes: [{ op: "put", path: "config.json", content: "x" }],
      }),
    ).toEqual({ ok: false, kind: "key", paths: ["config.json"] });
  });

  it("never retries a write without a key and never hides a real refusal", async () => {
    script.answers.push(refuse(404, "NOT_FOUND"));
    await expect(client.getCloudProject("gone")).rejects.toThrow();
    expect(slept).toEqual([]);
  });
});
