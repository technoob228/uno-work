/**
 * The file view (git-remote-uno-mirror.mjs) and versions the console takes
 * (`advance`), against a fake console and storage on a local port: real git,
 * the real helper process, real `fetch`. The fake console takes a version the
 * way the contract says: only right after the newest one (409 FETCH_FIRST
 * otherwise), and only with its file view already in storage.
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { logKey, remoteUrl } from "./git-remote-uno.mjs";
import {
  ADVANCE_OFF_MS,
  ADVANCE_RETRY_MS,
  COMPUTER_ID_ENV,
  MIRROR_INLINE_MAX,
  advanceAnswer,
  fileKey,
  readCloudVersion,
  rootCommitOf,
  treeKey,
} from "./git-remote-uno-mirror.mjs";
import { getProject, syncProject } from "./uno-sync.mjs";

const helperModule = path.join(path.dirname(fileURLToPath(import.meta.url)), "git-remote-uno.mjs");

const OWNER_TOKEN = "uno_usr_owner_mirror_test";
const MEMBER_TOKEN = "uno_usr_member_mirror_test";
const TEAM_ID = 12;
const TEAM_ROOT = `/api/v1/work/team/projects/${TEAM_ID}/git`;
const BUCKET_ROOT = "/api/v1/buckets/7";
const PROJECT = "notes";

interface Call {
  readonly method: string;
  readonly path: string;
  readonly key: string;
  readonly who: "owner" | "member" | "nobody";
  readonly status: number;
}

/** The console (with `advance`) and storage, on one port. */
async function fakeCloud() {
  const objects = new Map<string, { bytes: Buffer; at: number }>();
  const calls: Call[] = [];
  const settings = {
    /** "yes": takes versions; "missing": an older console; "off": not for this account; "broken": 500. */
    advance: "yes" as "yes" | "missing" | "off" | "broken",
    /** Every request waits this long first (a real network). */
    latencyMs: 0,
    /** An advance waits this long before looking at the log (pushes overlap). */
    advanceDelayMs: 0,
  };
  const advanced: Array<{ who: string; seq: number }> = [];
  const bodies: any[] = [];
  let base = "";

  const send = (response: http.ServerResponse, status: number, body: unknown) => {
    response.writeHead(status, {
      "content-type": "application/json",
      date: new Date().toUTCString(),
    });
    response.end(JSON.stringify(body));
    return status;
  };

  const listing = (prefix: string) => {
    const rest = [...objects.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, value]) => ({ key, rest: key.slice(prefix.length), value }));
    return {
      objects: rest
        .filter((item) => !item.rest.includes("/"))
        .map((item) => ({
          key: item.key,
          size: item.value.bytes.length,
          last_modified: new Date(item.value.at).toISOString(),
        })),
      folders: [
        ...new Set(
          rest
            .filter((item) => item.rest.includes("/"))
            .map((item) => `${prefix}${item.rest.split("/")[0]}/`),
        ),
      ],
      truncated: false,
    };
  };

  const newestSeq = (name: string) => {
    const prefix = `.uno-git/${name}/log/`;
    let newest = 0;
    for (const key of objects.keys()) {
      const digits = key.startsWith(prefix) ? /(\d{12})\.json$/.exec(key)?.[1] : undefined;
      if (digits) newest = Math.max(newest, Number(digits));
    }
    return newest;
  };

  const advance = async (response: http.ServerResponse, name: string, who: string, body: any) => {
    bodies.push(body);
    if (settings.advance === "missing") return send(response, 404, { error: "NO_SUCH_ROUTE" });
    if (settings.advance === "off") return send(response, 403, { error: "FORBIDDEN" });
    if (settings.advance === "broken") return send(response, 500, { error: "INTERNAL" });
    if (settings.advanceDelayMs) {
      await new Promise((resolve) => setTimeout(resolve, settings.advanceDelayMs));
    }
    const newest = newestSeq(name);
    if (body.from_seq !== newest) return send(response, 409, { error: "FETCH_FIRST", seq: newest });
    if (body.root_tree && !objects.has(treeKey(name, body.root_tree))) {
      return send(response, 422, { error: "VIEW_MISSING" });
    }
    for (const bundle of body.bundles ?? []) {
      if (!objects.has(bundle.key)) return send(response, 422, { error: "BUNDLE_MISSING" });
    }
    const seq = newest + 1;
    const entry = {
      version: 1,
      seq,
      refs: body.refs,
      head: body.head,
      bundles: body.bundles,
      root_tree: body.root_tree,
      root_commit: body.root_commit,
      rev: randomBytes(8).toString("hex"),
      updatedAt: new Date().toISOString(),
      updatedBy: { kind: "computer", name: who },
    };
    objects.set(logKey(name, seq), { bytes: Buffer.from(JSON.stringify(entry)), at: Date.now() });
    advanced.push({ who, seq });
    return send(response, 200, { seq });
  };

  const route = async (
    request: http.IncomingMessage,
    response: http.ServerResponse,
    bytes: Buffer,
  ): Promise<number> => {
    if (settings.latencyMs) await new Promise((resolve) => setTimeout(resolve, settings.latencyMs));
    const url = new URL(request.url ?? "/", base);
    const token = String(request.headers.authorization ?? "").replace(/^Bearer /, "");
    const who = token === OWNER_TOKEN ? "owner" : token === MEMBER_TOKEN ? "member" : "nobody";
    if (url.pathname === "/storage/object") {
      const key = url.searchParams.get("key") ?? "";
      if (request.method === "PUT") {
        const conditional = request.headers["if-none-match"] === "*";
        if (url.searchParams.has("new") && !conditional) return send(response, 403, {});
        if (conditional && objects.has(key)) return send(response, 412, {});
        objects.set(key, { bytes, at: Date.now() });
        return send(response, 200, {});
      }
      const object = objects.get(key);
      if (!object) return send(response, 404, {});
      response.writeHead(200, { "content-length": object.bytes.length });
      response.end(object.bytes);
      return 200;
    }
    if (who === "nobody") return send(response, 401, { error: "UNAUTHORIZED" });
    if (url.pathname === "/api/v1/drive") return send(response, 200, { bucket_id: 7 });
    const own = /^\/api\/v1\/work\/projects\/([^/]+)\/advance$/.exec(url.pathname);
    if (own && request.method === "POST" && who === "owner") {
      return advance(response, decodeURIComponent(own[1] ?? ""), who, JSON.parse(String(bytes)));
    }
    if (url.pathname === `${TEAM_ROOT}/advance` && request.method === "POST") {
      return advance(response, PROJECT, who, JSON.parse(String(bytes)));
    }
    if (url.pathname.startsWith(BUCKET_ROOT) && who === "owner") {
      if (url.pathname.endsWith("/presign")) {
        const body = JSON.parse(String(bytes));
        const link = `${base}/storage/object?key=${encodeURIComponent(body.key)}`;
        return send(response, 200, { url: link, method: body.method ?? "get" });
      }
      if (request.method === "DELETE") {
        objects.delete(url.searchParams.get("key") ?? "");
        return send(response, 200, {});
      }
      return send(response, 200, listing(url.searchParams.get("prefix") ?? ""));
    }
    if (url.pathname.startsWith(TEAM_ROOT)) {
      if (url.pathname.endsWith("/presign")) {
        const body = JSON.parse(String(bytes));
        if (!String(body.key).startsWith(`.uno-git/${PROJECT}/`)) {
          return send(response, 403, { error: "GIT_KEY_OUTSIDE_PROJECT" });
        }
        const link = `${base}/storage/object?key=${encodeURIComponent(body.key)}`;
        if ((body.method ?? "get") === "get") return send(response, 200, { url: link });
        if (objects.has(body.key)) return send(response, 409, { error: "OBJECT_EXISTS" });
        return send(response, 200, {
          url: `${link}&new=1`,
          headers: { "If-None-Match": "*", "Content-Length": String(body.size) },
        });
      }
      const prefix = url.searchParams.get("prefix") ?? "";
      if (!prefix.startsWith(`.uno-git/${PROJECT}/`) || !prefix.endsWith("/")) {
        return send(response, 403, { error: "GIT_KEY_OUTSIDE_PROJECT" });
      }
      return send(response, 200, listing(prefix));
    }
    return send(response, 404, { error: "NO_SUCH_ROUTE" });
  };

  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const url = new URL(request.url ?? "/", base);
      const token = String(request.headers.authorization ?? "").replace(/^Bearer /, "");
      void route(request, response, Buffer.concat(chunks)).then(
        (status) =>
          calls.push({
            method: request.method ?? "",
            path: url.pathname,
            key: url.searchParams.get("key") ?? "",
            who: token === OWNER_TOKEN ? "owner" : token === MEMBER_TOKEN ? "member" : "nobody",
            status,
          }),
        (error) => {
          response.writeHead(500);
          response.end(String(error));
        },
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, objects, calls, settings, advanced, bodies, close: () => server.close() };
}

type Cloud = Awaited<ReturnType<typeof fakeCloud>>;

let root = "";
let bin = "";
let cloud: Cloud;

/** A computer signed in with `token`: settings where the helper reads them. */
function computer(label: string, token: string) {
  const home = path.join(root, label);
  fs.mkdirSync(path.join(home, ".uno", "sdk"), { recursive: true });
  const settings = path.join(home, "settings.json");
  fs.writeFileSync(settings, JSON.stringify({ uno: { apiKey: token } }));
  fs.writeFileSync(
    path.join(home, ".uno", "sdk", "daemon.json"),
    JSON.stringify({ settingsPath: settings, consoleUrl: cloud.base }),
  );
  return {
    label,
    home,
    memory: path.join(home, ".uno", "git-remote-uno.json"),
    env: {
      PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`,
      HOME: home,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: path.join(home, ".gitconfig"),
      GIT_AUTHOR_NAME: label,
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: label,
      GIT_COMMITTER_EMAIL: "t@example.com",
    } as NodeJS.ProcessEnv,
  };
}
type Computer = ReturnType<typeof computer>;

/** This computer already saw the console take a version (skips the first plain push). */
function trusted(at: Computer, kind = "own") {
  fs.writeFileSync(
    at.memory,
    JSON.stringify({ [`${cloud.base} ${kind}`]: { state: "on", until: Date.now() + 3600_000 } }),
  );
  return at;
}

function run(at: Computer, cwd: string, ...args: string[]) {
  return new Promise<{ code: number; out: string }>((resolve) => {
    const child = spawn("git", args, { cwd, env: at.env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (out += chunk));
    child.on("close", (code) => resolve({ code: code ?? 1, out }));
  });
}

async function ok(at: Computer, cwd: string, ...args: string[]) {
  const result = await run(at, cwd, ...args);
  if (result.code !== 0) throw new Error(`git ${args.join(" ")} failed:\n${result.out}`);
  return result.out.trim();
}

async function commit(at: Computer, dir: string, file: string, content: string | Buffer) {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), content);
  await ok(at, dir, "add", file);
  await ok(at, dir, "commit", "-q", "-m", `change ${file}`);
}

/** A project with a few folders, pushed once. */
async function project(at: Computer) {
  const dir = path.join(at.home, PROJECT);
  fs.mkdirSync(dir);
  await ok(at, dir, "init", "-q", "-b", "main");
  for (const [file, content] of [
    ["readme.md", "hello\n"],
    ["src/app.js", "console.log(1);\n"],
    ["src/lib/util.js", "export const x = 1;\n"],
    ["src/lib/same-a.txt", "same\n"],
    ["src/lib/same-b.txt", "same\n"],
    ["docs/guide.md", "# Guide\n"],
  ] as const) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), content);
  }
  fs.symlinkSync("readme.md", path.join(dir, "link.md"));
  fs.writeFileSync(path.join(dir, "run.sh"), "#!/bin/sh\n", { mode: 0o755 });
  await ok(at, dir, "add", "-A");
  await ok(at, dir, "commit", "-q", "-m", "first");
  await ok(at, dir, "remote", "add", "uno", "uno::notes");
  await ok(at, dir, "push", "-q", "uno", "main");
  return dir;
}

/** The newest log entry of the project in the fake cloud. */
function current(name = PROJECT) {
  const prefix = `.uno-git/${name}/log/`;
  const keys = [...cloud.objects.keys()].filter((key) => key.startsWith(prefix)).toSorted();
  const newest = keys.at(-1);
  return newest ? JSON.parse(String(cloud.objects.get(newest)?.bytes)) : null;
}

/** Mirror writes that went to storage (PUTs that landed) since `from`. */
function viewWrites(from = 0) {
  return cloud.calls
    .slice(from)
    .filter(
      (call) =>
        call.method === "PUT" &&
        call.status === 200 &&
        /\/(trees|files)\//.test(call.key) &&
        call.path === "/storage/object",
    )
    .map((call) => call.key);
}

/** The view under `tree` is exactly `git ls-tree` of it, every file byte for byte. */
async function expectViewMatches(at: Computer, dir: string, tree: string) {
  const json = cloud.objects.get(treeKey(PROJECT, tree));
  expect(json, `trees/${tree}.json`).toBeDefined();
  const entries = JSON.parse(String(json?.bytes));
  const listed = (await ok(at, dir, "ls-tree", "-l", tree))
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [meta = "", name = ""] = line.split("\t");
      const [m, type, id, size] = meta.trim().split(/\s+/);
      return { n: name, id, m, s: type === "blob" ? Number(size) : 0, type };
    });
  expect(entries).toEqual(listed.map(({ n, id, m, s }) => ({ n, id, m, s })));
  for (const entry of listed) {
    if (entry.type === "tree") await expectViewMatches(at, dir, entry.id ?? "");
    else if (entry.type === "blob") {
      const stored = cloud.objects.get(fileKey(PROJECT, entry.id ?? ""));
      expect(stored, `files/${entry.id} (${entry.n})`).toBeDefined();
      const bytes = await new Promise<Buffer>((resolve) => {
        const child = spawn("git", ["cat-file", "blob", entry.id ?? ""], { cwd: dir, env: at.env });
        const chunks: Buffer[] = [];
        child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
        child.on("close", () => resolve(Buffer.concat(chunks)));
      });
      expect(stored?.bytes.equals(bytes)).toBe(true);
    }
  }
}

const treeOfRef = (at: Computer, dir: string, ref: string) =>
  ok(at, dir, "rev-parse", `${ref}^{tree}`);

beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "uno-mirror-")));
  bin = path.join(root, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(
    path.join(bin, "git-remote-uno"),
    `#!${process.execPath}\nimport(${JSON.stringify(pathToFileURL(helperModule).href)}).then((h) => h.main(process.argv.slice(2)));\n`,
    { mode: 0o755 },
  );
  cloud = await fakeCloud();
});

afterEach(() => {
  cloud.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("answers and the shown commit", () => {
  it("reads what the console says", () => {
    expect(advanceAnswer(200, '{"seq":7}')).toMatchObject({ kind: "ok", seq: 7 });
    expect(advanceAnswer(409, '{"error":"FETCH_FIRST","seq":7}')).toEqual({ kind: "fetch-first" });
    for (const status of [403, 404, 405, 501]) {
      expect(advanceAnswer(status, "")).toEqual({ kind: "off", forMs: ADVANCE_OFF_MS });
    }
    expect(advanceAnswer(500, "")).toEqual({ kind: "off", forMs: ADVANCE_RETRY_MS });
    expect(advanceAnswer(0, "")).toEqual({ kind: "off", forMs: ADVANCE_RETRY_MS });
    expect(advanceAnswer(401, "")).toEqual({ kind: "off", forMs: 0 });
  });

  it("shows the hidden working ref of HEAD's branch when there is one", () => {
    const a = "a".repeat(40);
    const b = "b".repeat(40);
    expect(rootCommitOf({ refs: { "refs/heads/main": a }, head: "refs/heads/main" })).toBe(a);
    expect(
      rootCommitOf({
        refs: { "refs/heads/main": a, "refs/uno/wip/main": b, "refs/uno/wip/other": a },
        head: "refs/heads/main",
      }),
    ).toBe(b);
    expect(rootCommitOf({ refs: { "refs/uno/wip/main": b }, head: null })).toBeNull();
    expect(rootCommitOf({ refs: {}, head: "refs/heads/main" })).toBeNull();
  });
});

describe("a console that takes versions", { timeout: 120_000 }, () => {
  it("first push goes plain, then each version has its view, and only changes go up", async () => {
    const mac = computer("mac", OWNER_TOKEN);
    const dir = await project(mac);
    // The first push asked the console and it took the version (no view yet).
    expect(cloud.advanced).toEqual([{ who: "owner", seq: 1 }]);
    expect(current().root_tree).toBeNull();
    expect(viewWrites()).toEqual([]);

    // From now on a view goes with each push: the whole one first.
    await commit(mac, dir, "docs/more.md", "more\n");
    await ok(mac, dir, "push", "-q", "uno", "main");
    const second = current();
    expect(second.seq).toBe(2);
    expect(second.updatedBy).toEqual({ kind: "computer", name: "owner" });
    expect(second.root_commit).toBe(await ok(mac, dir, "rev-parse", "main"));
    expect(second.root_tree).toBe(await treeOfRef(mac, dir, "main"));
    await expectViewMatches(mac, dir, second.root_tree);
    // Two files with the same bytes are stored once.
    const sameId = await ok(mac, dir, "rev-parse", "main:src/lib/same-a.txt");
    expect(viewWrites().filter((key) => key === fileKey(PROJECT, sameId))).toHaveLength(1);

    // A small edit: that file and the folders above it, nothing else.
    const mark = cloud.calls.length;
    await commit(mac, dir, "src/lib/util.js", "export const x = 2;\n");
    await ok(mac, dir, "push", "-q", "uno", "main");
    const third = current();
    await expectViewMatches(mac, dir, third.root_tree);
    const written = viewWrites(mark).toSorted();
    expect(written).toEqual(
      [
        fileKey(PROJECT, await ok(mac, dir, "rev-parse", "main:src/lib/util.js")),
        treeKey(PROJECT, await ok(mac, dir, "rev-parse", "main:src/lib")),
        treeKey(PROJECT, await ok(mac, dir, "rev-parse", "main:src")),
        treeKey(PROJECT, third.root_tree),
      ].toSorted(),
    );
    // Nothing was even offered for the folders and files that didn't change.
    expect(
      cloud.calls.slice(mark).filter((call) => /\/(trees|files)\//.test(call.key)),
    ).toHaveLength(written.length);
  });

  it("uploads nothing for a push that doesn't change the files", async () => {
    const mac = trusted(computer("mac", OWNER_TOKEN));
    const dir = await project(mac);
    const first = current();
    await expectViewMatches(mac, dir, first.root_tree);

    // Another branch at the same commit: the shown version didn't change.
    let mark = cloud.calls.length;
    await ok(mac, dir, "push", "-q", "uno", "main:refs/heads/copy");
    expect(current().root_tree).toBe(first.root_tree);
    expect(viewWrites(mark)).toEqual([]);

    // A commit with the same files: a new commit, the same view.
    mark = cloud.calls.length;
    await ok(mac, dir, "commit", "-q", "--allow-empty", "-m", "nothing");
    await ok(mac, dir, "push", "-q", "uno", "main");
    expect(current().root_commit).toBe(await ok(mac, dir, "rev-parse", "main"));
    expect(current().root_tree).toBe(first.root_tree);
    expect(cloud.calls.slice(mark).filter((call) => /\/(trees|files)\//.test(call.key))).toEqual(
      [],
    );

    // Nothing new at all: git doesn't even ask.
    mark = cloud.calls.length;
    await ok(mac, dir, "push", "-q", "uno", "main");
    expect(viewWrites(mark)).toEqual([]);
  });

  it("sends a big file once, by the upload path, and never again", async () => {
    const mac = trusted(computer("mac", OWNER_TOKEN));
    const dir = await project(mac);
    const big = randomBytes(MIRROR_INLINE_MAX + 1024);
    let mark = cloud.calls.length;
    await commit(mac, dir, "media/clip.bin", big);
    await ok(mac, dir, "push", "-q", "uno", "main");
    const id = await ok(mac, dir, "rev-parse", "main:media/clip.bin");
    expect(cloud.objects.get(fileKey(PROJECT, id))?.bytes.equals(big)).toBe(true);
    expect(viewWrites(mark).filter((key) => key === fileKey(PROJECT, id))).toHaveLength(1);
    await expectViewMatches(mac, dir, current().root_tree);

    mark = cloud.calls.length;
    await commit(mac, dir, "media/notes.md", "about the clip\n");
    await ok(mac, dir, "push", "-q", "uno", "main");
    expect(cloud.calls.slice(mark).some((call) => call.key === fileKey(PROJECT, id))).toBe(false);
    await expectViewMatches(mac, dir, current().root_tree);
  });

  it("shows the hidden working ref of HEAD's branch", async () => {
    const mac = trusted(computer("mac", OWNER_TOKEN));
    const dir = await project(mac);
    // The working folder as a commit on top of the branch (what the sync engine pushes).
    fs.writeFileSync(path.join(dir, "draft.md"), "not committed yet\n");
    await ok(mac, dir, "add", "draft.md");
    const tree = await ok(mac, dir, "write-tree");
    const wip = await ok(mac, dir, "commit-tree", tree, "-p", "main", "-m", "working folder");
    await ok(mac, dir, "reset", "-q");
    await ok(mac, dir, "push", "-q", "uno", `${wip}:refs/uno/wip/main`);
    expect(current().root_commit).toBe(wip);
    expect(current().root_tree).toBe(tree);
    await expectViewMatches(mac, dir, tree);
  });

  it("follows the branch the computer is on, with the sync engine's hidden refs", async () => {
    const mac = trusted(computer("mac", OWNER_TOKEN));
    const dir = await project(mac);
    expect(current().head).toBe("refs/heads/main");
    /** The working folder as the sync engine records it: branch first, earlier wip second. */
    const wipOf = async (file: string, parents: string[]) => {
      fs.writeFileSync(path.join(dir, file), `${file} not committed\n`);
      await ok(mac, dir, "add", file);
      const tree = await ok(mac, dir, "write-tree");
      await ok(mac, dir, "reset", "-q");
      const args = parents.flatMap((parent) => ["-p", parent]);
      return {
        tree,
        wip: await ok(mac, dir, "commit-tree", tree, ...args, "-m", "working folder"),
      };
    };

    // main → feature-x: a commit and the folder there; the cloud's branch and view follow.
    await ok(mac, dir, "checkout", "-q", "-b", "feature-x");
    await commit(mac, dir, "feature.md", "feature\n");
    const first = await wipOf("draft.md", ["feature-x"]);
    await ok(mac, dir, "push", "-q", "uno", "feature-x", `${first.wip}:refs/uno/wip/feature-x`);
    expect(current().head).toBe("refs/heads/feature-x");
    expect(current().root_commit).toBe(first.wip);
    expect(current().root_tree).toBe(first.tree);
    await expectViewMatches(mac, dir, first.tree);

    // Only the folder changed: the next wip sits on the branch and the earlier wip.
    const second = await wipOf("draft2.md", ["feature-x", first.wip]);
    await ok(mac, dir, "push", "-q", "uno", `${second.wip}:refs/uno/wip/feature-x`);
    expect(current().head).toBe("refs/heads/feature-x");
    expect(current().root_tree).toBe(second.tree);
    await expectViewMatches(mac, dir, second.tree);

    // A stash, or another branch, pushed from here doesn't move the cloud's branch.
    const stash = await wipOf("stashed.md", ["feature-x"]);
    await ok(mac, dir, "push", "-q", "uno", `${stash.wip}:refs/uno/stash/${stash.wip}`);
    await ok(mac, dir, "push", "-q", "uno", "main:refs/heads/other");
    expect(current().head).toBe("refs/heads/feature-x");
    expect(current().root_tree).toBe(second.tree);

    // Back on main and pushing it: main again.
    await ok(mac, dir, "checkout", "-q", "main");
    await commit(mac, dir, "back.md", "back\n");
    await ok(mac, dir, "push", "-q", "uno", "main");
    expect(current().head).toBe("refs/heads/main");
    expect(current().root_tree).toBe(await treeOfRef(mac, dir, "main"));
    await expectViewMatches(mac, dir, current().root_tree);
  });

  it("two computers pushing at once make one line of versions", async () => {
    const mac = trusted(computer("mac", OWNER_TOKEN));
    const cloudBox = trusted(computer("box", OWNER_TOKEN));
    const macDir = await project(mac);
    const boxDir = path.join(cloudBox.home, PROJECT);
    await ok(cloudBox, cloudBox.home, "clone", "-q", "-o", "uno", "uno::notes", boxDir);
    cloud.settings.advanceDelayMs = 1500;

    // Different branches: both land, one after the other.
    await commit(mac, macDir, "a.md", "from mac\n");
    await ok(cloudBox, boxDir, "checkout", "-q", "-b", "box");
    await commit(cloudBox, boxDir, "b.md", "from box\n");
    const [one, two] = await Promise.all([
      run(mac, macDir, "push", "-q", "uno", "main"),
      run(cloudBox, boxDir, "push", "-q", "uno", "box"),
    ]);
    expect(one.code, one.out).toBe(0);
    expect(two.code, two.out).toBe(0);
    expect(cloud.calls.some((call) => call.path.endsWith("/advance") && call.status === 409)).toBe(
      true,
    );
    const after = current();
    expect(Object.keys(after.refs).toSorted()).toEqual(["refs/heads/box", "refs/heads/main"]);
    expect(cloud.advanced.map((entry) => entry.seq)).toEqual([1, 2, 3]);

    // The same branch: one wins, the other is told to fetch first, then lands on top.
    await ok(cloudBox, boxDir, "checkout", "-q", "main");
    await ok(cloudBox, boxDir, "pull", "-q", "uno", "main");
    await commit(mac, macDir, "c.md", "mac again\n");
    await commit(cloudBox, boxDir, "d.md", "box again\n");
    const [macPush, boxPush] = await Promise.all([
      run(mac, macDir, "push", "-q", "uno", "main"),
      run(cloudBox, boxDir, "push", "-q", "uno", "main"),
    ]);
    expect([macPush.code, boxPush.code].toSorted()).toEqual([0, 1]);
    const [loser, loserDir] = macPush.code === 0 ? [cloudBox, boxDir] : [mac, macDir];
    await ok(loser, loserDir, "pull", "-q", "--no-rebase", "--no-edit", "uno", "main");
    await ok(loser, loserDir, "push", "-q", "uno", "main");

    const last = current();
    const seqs = cloud.advanced.map((entry) => entry.seq);
    expect(seqs).toEqual(seqs.map((_, index) => index + 1));
    expect(last.seq).toBe(seqs.length);
    // Every version in the log is still there, one after the other.
    for (let seq = 1; seq <= last.seq; seq += 1) {
      expect(cloud.objects.has(logKey(PROJECT, seq))).toBe(true);
    }
    await ok(mac, macDir, "pull", "-q", "uno", "main");
    for (const file of ["a.md", "c.md", "d.md"]) {
      expect(fs.existsSync(path.join(macDir, file)), file).toBe(true);
    }
    expect(last.root_tree).toBe(await treeOfRef(mac, macDir, "main"));
    await expectViewMatches(mac, macDir, last.root_tree);
  });

  it("takes a version the console made (from a phone) like any other", async () => {
    const mac = trusted(computer("mac", OWNER_TOKEN));
    const dir = await project(mac);
    const before = current();

    // What the console does for an edit on a phone: a commit on top, a thin
    // bundle of it, a log entry with its view.
    const scratch = path.join(root, "console-side");
    await ok(mac, root, "clone", "-q", dir, scratch);
    fs.writeFileSync(path.join(scratch, "readme.md"), "edited on a phone\n");
    await ok(mac, scratch, "commit", "-q", "-am", "Edited in the browser (iPhone)");
    const commitId = await ok(mac, scratch, "rev-parse", "HEAD");
    const parent = before.refs["refs/heads/main"];
    await ok(mac, scratch, "update-ref", "refs/heads/out", commitId);
    const bundleFile = path.join(root, "phone.bundle");
    await ok(mac, scratch, "bundle", "create", "-q", bundleFile, "refs/heads/out", `^${parent}`);
    const bundleKey = `.uno-git/${PROJECT}/bundles/console-${randomBytes(4).toString("hex")}.bundle`;
    cloud.objects.set(bundleKey, { bytes: fs.readFileSync(bundleFile), at: Date.now() });
    const rootTree = await treeOfRef(mac, scratch, "HEAD");
    cloud.objects.set(logKey(PROJECT, before.seq + 1), {
      bytes: Buffer.from(
        JSON.stringify({
          version: 1,
          seq: before.seq + 1,
          refs: { "refs/heads/main": commitId },
          head: "refs/heads/main",
          bundles: [
            ...before.bundles,
            {
              key: bundleKey,
              created: new Date().toISOString(),
              size: fs.statSync(bundleFile).size,
              tips: { "refs/heads/main": commitId },
              prerequisites: [parent],
            },
          ],
          root_tree: rootTree,
          updatedAt: new Date().toISOString(),
          rev: "c0ffee",
          updatedBy: { kind: "screen", name: "iPhone" },
        }),
      ),
      at: Date.now(),
    });

    await ok(mac, dir, "pull", "-q", "uno", "main");
    expect(fs.readFileSync(path.join(dir, "readme.md"), "utf8")).toBe("edited on a phone\n");

    // Pushing on top builds on the console's view: only the change goes up.
    const mark = cloud.calls.length;
    await commit(mac, dir, "docs/guide.md", "# Guide, longer\n");
    await ok(mac, dir, "push", "-q", "uno", "main");
    expect(viewWrites(mark)).toHaveLength(3);
    expect(current().root_tree).toBe(await treeOfRef(mac, dir, "main"));
    expect(current().root_commit).toBe(await ok(mac, dir, "rev-parse", "main"));
  });
});

describe("which computer, and which version it is on", { timeout: 120_000 }, () => {
  it("names the computer to the console and notes the version for the sync engine", async () => {
    const mac = trusted(computer("mac", OWNER_TOKEN));
    mac.env[COMPUTER_ID_ENV] = "3f2b6c1e-0d6a-4f0e-9d7c-2a1b3c4d5e6f";
    const dir = await project(mac);
    expect(cloud.bodies.at(-1).author).toEqual({
      kind: "computer",
      computer: "3f2b6c1e-0d6a-4f0e-9d7c-2a1b3c4d5e6f",
      name: os.hostname(),
    });
    const gitDir = path.join(dir, ".git");
    expect(await readCloudVersion(gitDir, PROJECT)).toEqual({
      seq: current().seq,
      version: await ok(mac, dir, "rev-parse", "main"),
    });

    // A cloud computer is box-<id>, whatever the environment says.
    const box = trusted(computer("box", "unused"));
    const settings = path.join(box.home, "settings.json");
    fs.writeFileSync(settings, JSON.stringify({ uno: { boxToken: OWNER_TOKEN, boxId: 42 } }));
    box.env[COMPUTER_ID_ENV] = "not-this-one";
    const boxDir = path.join(box.home, PROJECT);
    await ok(box, box.home, "clone", "-q", "-o", "uno", "uno::notes", boxDir);
    await commit(box, boxDir, "from-box.md", "box\n");
    await ok(box, boxDir, "push", "-q", "uno", "main");
    expect(cloud.bodies.at(-1).author.computer).toBe("box-42");

    // Pulling it: the Mac notes the version it now has.
    await ok(mac, dir, "pull", "-q", "uno", "main");
    expect(await readCloudVersion(gitDir, PROJECT)).toEqual({
      seq: current().seq,
      version: await ok(box, boxDir, "rev-parse", "main"),
    });
    expect(await readCloudVersion(gitDir, PROJECT, TEAM_ID)).toBeNull();
  });
});

describe("a console that doesn't take versions", { timeout: 120_000 }, () => {
  for (const [what, answer] of [
    ["an older console (no such route)", "missing"],
    ["not turned on for this account", "off"],
  ] as const) {
    it(`${what}: works as before, asks once, writes no view`, async () => {
      cloud.settings.advance = answer;
      // An older console was never asked; one turned off had taken versions before.
      const mac =
        answer === "off" ? trusted(computer("mac", OWNER_TOKEN)) : computer("mac", OWNER_TOKEN);
      const dir = await project(mac);
      await commit(mac, dir, "a.md", "a\n");
      await ok(mac, dir, "push", "-q", "uno", "main");
      await commit(mac, dir, "b.md", "b\n");
      await ok(mac, dir, "push", "-q", "uno", "main");

      const asked = cloud.calls.filter((call) => call.path.endsWith("/advance"));
      expect(asked).toHaveLength(1);
      // Written here, as before (a tidy-up after a push may add one more).
      expect(current().seq).toBeGreaterThanOrEqual(3);
      expect(current().updatedBy).toMatchObject({ hostname: os.hostname() });
      // Only the first push (it didn't know yet) wrote a view; after the answer, none.
      const views = cloud.calls.filter(
        (call) => call.method === "PUT" && /\/(trees|files)\//.test(call.key),
      );
      const firstAsk = cloud.calls.indexOf(asked[0] as Call);
      expect(views.every((call) => cloud.calls.indexOf(call) < firstAsk)).toBe(true);
      expect(current().root_tree ?? null).toBeNull();

      const box = computer("box", OWNER_TOKEN);
      const clone = path.join(box.home, PROJECT);
      await ok(box, box.home, "clone", "-q", "-o", "uno", "uno::notes", clone);
      expect(fs.readFileSync(path.join(clone, "b.md"), "utf8")).toBe("b\n");
    });
  }

  it("a console that fails: the push still lands, and the next one doesn't wait on it", async () => {
    cloud.settings.advance = "broken";
    const mac = trusted(computer("mac", OWNER_TOKEN));
    const dir = await project(mac);
    expect(current().seq).toBe(1);
    await commit(mac, dir, "a.md", "a\n");
    await ok(mac, dir, "push", "-q", "uno", "main");
    expect(current().seq).toBe(2);
    expect(cloud.calls.filter((call) => call.path.endsWith("/advance"))).toHaveLength(1);
    const memory = JSON.parse(fs.readFileSync(mac.memory, "utf8"));
    const until = memory[`${cloud.base} own`]?.until ?? 0;
    expect(until - Date.now()).toBeLessThanOrEqual(ADVANCE_RETRY_MS);
    expect(until - Date.now()).toBeGreaterThan(ADVANCE_RETRY_MS - 60_000);
  });
});

describe("someone else's project", { timeout: 120_000 }, () => {
  it("goes through the project's own route, with its view", async () => {
    const owner = trusted(computer("owner", OWNER_TOKEN));
    const ownerDir = await project(owner);
    const member = trusted(computer("member", MEMBER_TOKEN), `team/${TEAM_ID}`);
    const memberDir = path.join(member.home, PROJECT);
    await ok(
      member,
      member.home,
      "clone",
      "-q",
      "-o",
      "uno",
      remoteUrl(PROJECT, TEAM_ID),
      memberDir,
    );

    const mark = cloud.calls.length;
    await commit(member, memberDir, "src/from-member.js", "hi\n");
    await ok(member, memberDir, "push", "-q", "uno", "main");
    const mine = cloud.calls.slice(mark).filter((call) => call.who === "member");
    expect(mine.filter((call) => call.path === `${TEAM_ROOT}/advance`)).toHaveLength(1);
    expect(mine.some((call) => call.path.startsWith(BUCKET_ROOT))).toBe(false);
    expect(cloud.advanced.at(-1)).toEqual({ who: "member", seq: 2 });
    // Only what changed went up, through the project's own routes.
    expect(viewWrites(mark)).toHaveLength(3);
    expect(current().root_tree).toBe(await treeOfRef(member, memberDir, "main"));
    await expectViewMatches(member, memberDir, current().root_tree);

    expect(await readCloudVersion(path.join(memberDir, ".git"), PROJECT, TEAM_ID)).toEqual({
      seq: 2,
      version: await ok(member, memberDir, "rev-parse", "main"),
    });

    await ok(owner, ownerDir, "pull", "-q", "uno", "main");
    expect(fs.readFileSync(path.join(ownerDir, "src/from-member.js"), "utf8")).toBe("hi\n");
  });
});

// ── The whole way: the sync engine on two computers, the helper, the console ──

describe(
  "two computers, a repository, the console that takes versions",
  { timeout: 180_000 },
  () => {
    /** A computer the way the sync engine sees it. */
    /** `hidden`: what the Work daemon does in cloud mode; `legacy`: without it, as before. */
    const hand = (label: string, track: "hidden" | "legacy" = "hidden") => {
      const at = computer(label, OWNER_TOKEN);
      fs.writeFileSync(
        path.join(at.home, ".gitconfig"),
        "[user]\n\tname = Sam\n\temail = sam@example.com\n[init]\n\tdefaultBranch = main\n",
      );
      // What the Work daemon passes in cloud mode: this computer's id, for the console.
      const env = track === "hidden" ? { ...at.env, [COMPUTER_ID_ENV]: `${label}-id` } : at.env;
      return { ...at, ctx: { home: at.home, env, hostname: label, track } };
    };
    type Hand = ReturnType<typeof hand>;
    const sync = (at: Hand, dir: string) => syncProject({ dir, name: PROJECT }, at.ctx);
    const write = (file: string, text: string) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    };
    const status = async (at: Hand, dir: string) =>
      (await run(at, dir, "status", "--porcelain", "--untracked-files=all")).out
        .split("\n")
        .filter(Boolean)
        .toSorted();
    const viewHas = (tree: string, file: string, at: Hand, dir: string) =>
      ok(at, dir, "rev-parse", `${tree}:${file}`).then((id) => {
        const stored = cloud.objects.get(fileKey(PROJECT, id));
        return stored ? String(stored.bytes) : null;
      });

    /** Mac: main, then feature-x with a commit and 3 changes not committed; the cloud computer arrives. */
    async function macOnFeatureX() {
      const mac = hand("mac");
      const box = hand("cloud-pc");
      const dir = path.join(mac.home, "projects", PROJECT);
      fs.mkdirSync(dir, { recursive: true });
      await ok(mac, dir, "init", "-q", "-b", "main");
      write(path.join(dir, "README.md"), "# notes\n");
      write(path.join(dir, "plan.md"), "one\ntwo\n");
      await ok(mac, dir, "add", "-A");
      await ok(mac, dir, "commit", "-q", "-m", "first");
      expect(await sync(mac, dir)).toMatchObject({ ok: true, state: "synced", pushed: true });

      await ok(mac, dir, "checkout", "-q", "-b", "feature-x");
      write(path.join(dir, "feature.md"), "x\n");
      await ok(mac, dir, "add", "feature.md");
      await ok(mac, dir, "commit", "-q", "-m", "feature x");
      const tip = await ok(mac, dir, "rev-parse", "HEAD");
      write(path.join(dir, "README.md"), "# notes, edited\n");
      write(path.join(dir, "staged.md"), "staged\n");
      await ok(mac, dir, "add", "staged.md");
      write(path.join(dir, "ideas", "idea.md"), "idea\n");
      const changes = ["?? ideas/idea.md", "A  staged.md", " M README.md"].toSorted();
      expect(await status(mac, dir)).toEqual(changes);
      const saved = await sync(mac, dir);
      expect(saved).toMatchObject({ ok: true, state: "synced", pushed: true });
      expect(await status(mac, dir)).toEqual(changes);

      const got = await getProject({ name: PROJECT }, box.ctx);
      expect(got).toMatchObject({ ok: true, mode: "git" });
      const there = path.join(box.home, "projects", PROJECT);
      expect(await ok(box, there, "symbolic-ref", "--short", "HEAD")).toBe("feature-x");
      expect(await ok(box, there, "rev-parse", "HEAD")).toBe(tip);
      expect(await status(box, there)).toEqual(changes);
      return { mac, box, dir, there, tip, changes, saved };
    }

    async function noUnoInHistory(at: Hand, dir: string) {
      const log = await ok(at, dir, "log", "--branches", "--format=%s%n%an");
      expect(log).not.toContain("(Uno sync)");
      expect(log).not.toMatch(/^Uno\b/m);
      expect(await ok(at, dir, "log", "--branches", "--merges", "--format=%s")).toBe("");
      expect(
        (await ok(at, dir, "branch", "--format=%(refname:short)")).split("\n").toSorted(),
      ).toEqual(["feature-x", "main"]);
    }

    it("the cloud shows the branch the Mac is on, folder and all, and follows it back to main", async () => {
      const { mac, box, dir, there, saved } = await macOnFeatureX();

      // The cloud's version: the Mac's branch, the view = its working folder (hidden track).
      const entry = current();
      expect(entry.head).toBe("refs/heads/feature-x");
      const wip = entry.refs["refs/uno/wip/feature-x"];
      expect(wip).toMatch(/^[0-9a-f]{40}$/);
      expect(entry.root_commit).toBe(wip);
      expect(entry.root_tree).toBe(await treeOfRef(mac, dir, wip));
      await expectViewMatches(mac, dir, entry.root_tree);
      expect(await viewHas(entry.root_tree, "README.md", mac, dir)).toBe("# notes, edited\n");
      expect(await viewHas(entry.root_tree, "staged.md", mac, dir)).toBe("staged\n");
      expect(await viewHas(entry.root_tree, "ideas/idea.md", mac, dir)).toBe("idea\n");
      expect(cloud.advanced.length).toBeGreaterThan(0);
      // The console heard which computer saved it; the engine says which version it is on.
      expect(cloud.bodies.at(-1).author).toMatchObject({ kind: "computer", computer: "mac-id" });
      expect(saved.cloud).toEqual({ seq: entry.seq, version: wip });

      // Back to main with a clean folder (the changes saved on feature-x first).
      await ok(mac, dir, "add", "-A");
      await ok(mac, dir, "commit", "-q", "-m", "feature x, done");
      await ok(mac, dir, "checkout", "-q", "main");
      expect(await status(mac, dir)).toEqual([]);
      expect(await sync(mac, dir)).toMatchObject({ ok: true, state: "synced" });
      const back = current();
      expect(back.head).toBe("refs/heads/main");
      expect(back.root_tree).toBe(await treeOfRef(mac, dir, "main"));
      await expectViewMatches(mac, dir, back.root_tree);

      // The cloud computer, still on feature-x, gets the commit; nobody's history has Uno in it.
      expect(await sync(box, there)).toMatchObject({ ok: true });
      expect(await ok(box, there, "rev-parse", "HEAD")).toBe(
        await ok(mac, dir, "rev-parse", "feature-x"),
      );
      await noUnoInHistory(mac, dir);
      await noUnoInHistory(box, there);
    });

    it("an older console (no advance): the daemon stays as before, the old way, no view", async () => {
      cloud.settings.advance = "missing";
      // No cloud mode in the daemon: the old engine path, no computer id.
      const mac = hand("mac", "legacy");
      const box = hand("cloud-pc", "legacy");
      const dir = path.join(mac.home, "projects", PROJECT);
      fs.mkdirSync(dir, { recursive: true });
      await ok(mac, dir, "init", "-q", "-b", "main");
      write(path.join(dir, "README.md"), "# notes\n");
      await ok(mac, dir, "add", "-A");
      await ok(mac, dir, "commit", "-q", "-m", "first");
      expect(await sync(mac, dir)).toMatchObject({ ok: true, state: "synced", pushed: true });
      await ok(mac, dir, "checkout", "-q", "-b", "feature-x");
      write(path.join(dir, "feature.md"), "x\n");
      await ok(mac, dir, "add", "feature.md");
      await ok(mac, dir, "commit", "-q", "-m", "feature x");
      const tip = await ok(mac, dir, "rev-parse", "HEAD");
      write(path.join(dir, "README.md"), "# notes, edited\n");
      write(path.join(dir, "ideas", "idea.md"), "idea\n");
      const changes = await status(mac, dir);
      expect(await sync(mac, dir)).toMatchObject({ ok: true, state: "synced" });
      expect(await status(mac, dir)).toEqual(changes);

      expect(cloud.calls.filter((call) => call.path.endsWith("/advance"))).toHaveLength(1);
      expect(cloud.advanced).toEqual([]);
      expect(
        cloud.calls.some((call) => call.method === "PUT" && /\/(trees|files)\//.test(call.key)),
      ).toBe(false);
      const entry = current();
      expect(entry.root_tree ?? null).toBeNull();
      expect(entry.updatedBy).toMatchObject({ hostname: os.hostname() });
      expect(entry.refs["refs/heads/feature-x"]).toBe(tip);
      expect(Object.keys(entry.refs).filter((ref) => ref.startsWith("refs/uno/"))).toEqual([]);

      // The other computer gets the commits; what isn't committed stays on the Mac.
      expect(await getProject({ name: PROJECT }, box.ctx)).toMatchObject({ ok: true, mode: "git" });
      const there = path.join(box.home, "projects", PROJECT);
      await ok(box, there, "cat-file", "-e", `${tip}^{commit}`);
      expect(fs.existsSync(path.join(there, "ideas", "idea.md"))).toBe(false);
      expect(await ok(mac, dir, "log", "--branches", "--format=%s")).not.toContain("(Uno sync)");
    });
  },
);
