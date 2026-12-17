/**
 * Two computers on one repository, end to end: the real daemon core, sync
 * engine and git helper, against one fake console on a local port that keeps
 * the storage, takes versions (`advance`), lists projects, hears hands and
 * streams "new version" events. A version saved on one computer reaches the
 * other through the stream, not the 3-minute poll.
 */
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { installSdkFiles } from "../appSdk/sdkFiles.ts";
import { createCloudProjectsApi } from "./cloudApi.ts";
import { createProjectSyncCore, type ProjectRef, type SyncEngine } from "./projectSyncCore.ts";
import type { ProjectVault } from "./vaultProjectSecrets.ts";

const TOKEN = "uno_usr_versions_test";
const BUCKET = "/api/v1/buckets/7";

const vault: ProjectVault = {
  list: async () => [],
  reveal: async () => ({}),
  set: async () => ({ version: 1, changed: true }),
  remove: async () => undefined,
};

/** The console: storage, versions, the project list, hands and the event stream. */
function fakeConsole() {
  const objects = new Map<string, Buffer>();
  const clients = new Set<http.ServerResponse>();
  const state = {
    events: [] as Array<{ id: number; at: number; data: Record<string, any> }>,
    hands: [] as Array<{ ref: string; computer: string; body: Record<string, any> }>,
    advances: [] as any[],
  };
  let base = "";

  const send = (res: http.ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const logOf = (name: string) =>
    [...objects.keys()]
      .filter((key) => key.startsWith(`.uno-git/${name}/log/`))
      .toSorted()
      .map((key) => JSON.parse(String(objects.get(key))));
  const headOf = (name: string) => {
    const entry = logOf(name).at(-1);
    return entry
      ? {
          version: entry.root_commit ?? entry.rev,
          seq: entry.seq,
          at: entry.updatedAt,
          by: entry.updatedBy,
        }
      : null;
  };
  const names = () =>
    [
      ...new Set([...objects.keys()].map((key) => /^\.uno-git\/([^/]+)\/log\//.exec(key)?.[1])),
    ].filter((name): name is string => Boolean(name));
  const listing = (prefix: string) => {
    const rest = [...objects.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, bytes]) => ({ key, rest: key.slice(prefix.length), bytes }));
    return {
      objects: rest
        .filter((item) => !item.rest.includes("/"))
        .map((item) => ({
          key: item.key,
          size: item.bytes.length,
          last_modified: new Date().toISOString(),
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

  const advance = (res: http.ServerResponse, name: string, body: any) => {
    state.advances.push(body);
    const newest = logOf(name).at(-1)?.seq ?? 0;
    if (body.from_seq !== newest) return send(res, 409, { error: "FETCH_FIRST", seq: newest });
    const seq = newest + 1;
    const by = body.author ?? { kind: "computer", name: "?" };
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
      updatedBy: by,
    };
    objects.set(
      `.uno-git/${name}/log/${String(seq).padStart(12, "0")}.json`,
      Buffer.from(JSON.stringify(entry)),
    );
    send(res, 200, { seq });
    const event = {
      id: state.events.length + 1,
      at: Date.now(),
      data: { ref: name, name, ...headOf(name) },
    };
    state.events.push(event);
    for (const client of clients) {
      client.write(`id: ${event.id}\nevent: version\ndata: ${JSON.stringify(event.data)}\n\n`);
    }
  };

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const bytes = Buffer.concat(chunks);
      const url = new URL(req.url ?? "/", base);
      if (url.pathname === "/storage/object") {
        const key = url.searchParams.get("key") ?? "";
        if (req.method === "PUT") {
          if (req.headers["if-none-match"] === "*" && objects.has(key)) return send(res, 412, {});
          objects.set(key, bytes);
          return send(res, 200, {});
        }
        const object = objects.get(key);
        if (!object) return send(res, 404, {});
        res.writeHead(200, { "content-length": object.length });
        return res.end(object);
      }
      if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(res, 401, {});
      if (url.pathname === "/api/v1/drive") return send(res, 200, { bucket_id: 7 });
      if (url.pathname.startsWith(BUCKET)) {
        if (url.pathname.endsWith("/presign")) {
          const body = JSON.parse(String(bytes));
          const link = `${base}/storage/object?key=${encodeURIComponent(body.key)}`;
          return send(res, 200, { url: link, method: body.method ?? "get" });
        }
        if (req.method === "DELETE") {
          objects.delete(url.searchParams.get("key") ?? "");
          return send(res, 200, {});
        }
        return send(res, 200, listing(url.searchParams.get("prefix") ?? ""));
      }
      if (url.pathname === "/api/v1/work/projects" && req.method === "GET") {
        const projects = names().map((name) => ({
          ref: name,
          name,
          title: name,
          mode: "git",
          head: headOf(name),
          size_bytes: 100,
          hands: [],
        }));
        return send(res, 200, { projects });
      }
      if (url.pathname === "/api/v1/work/projects/events") {
        const since =
          (req.headers["last-event-id"] as string | undefined) ?? url.searchParams.get("since");
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(`id: ${since ?? state.events.at(-1)?.id ?? 0}\n\n`);
        clients.add(res);
        res.on("close", () => clients.delete(res));
        return;
      }
      const own = /^\/api\/v1\/work\/projects\/([^/]+)\/advance$/.exec(url.pathname);
      if (own && req.method === "POST")
        return advance(res, decodeURIComponent(own[1]!), JSON.parse(String(bytes)));
      const hand = /^\/api\/v1\/work\/projects\/([^/]+)\/hands\/([^/]+)$/.exec(url.pathname);
      if (hand && req.method === "PUT") {
        const ref = decodeURIComponent(hand[1]!);
        state.hands.push({
          ref,
          computer: decodeURIComponent(hand[2]!),
          body: JSON.parse(String(bytes)),
        });
        return send(res, 200, { hand: {}, head: headOf(ref) });
      }
      return send(res, 404, { error: "NOT_FOUND" });
    });
  });
  return {
    state,
    clients,
    headOf,
    listen: () =>
      new Promise<string>((resolve) =>
        server.listen(0, "127.0.0.1", () => {
          base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
          resolve(base);
        }),
      ),
    close: () =>
      new Promise<void>((resolve) => {
        for (const client of clients) client.socket?.destroy();
        server.close(() => resolve());
      }),
  };
}

let root = "";
let url = "";
let fake: ReturnType<typeof fakeConsole>;
const cores: Array<{ stop: () => void }> = [];

/** A computer with the Work daemon's project sync, signed in to the fake console. */
function computer(label: string) {
  const home = path.join(root, label);
  const stateDir = path.join(home, ".t3", "userdata");
  fs.mkdirSync(stateDir, { recursive: true });
  const settingsPath = path.join(home, "settings.json");
  fs.writeFileSync(settingsPath, JSON.stringify({ uno: { apiKey: TOKEN } }));
  fs.writeFileSync(
    path.join(home, ".gitconfig"),
    "[user]\n\tname = Sam\n\temail = sam@example.com\n[init]\n\tdefaultBranch = main\n",
  );
  const projects: ProjectRef[] = [];
  const logs: Array<{ level: string; message: string }> = [];
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? "",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: path.join(home, ".gitconfig"),
  };
  const core = createProjectSyncCore({
    home,
    stateDir,
    hostname: label,
    env,
    engine: async () => {
      await installSdkFiles(home, { settingsPath, consoleUrl: url });
      const file = path.join(home, ".uno", "sdk", "js", "uno-sync.mjs");
      return (await import(/* @vite-ignore */ pathToFileURL(file).href)) as SyncEngine;
    },
    available: async () => true,
    person: async () => "Sam",
    turnRunning: async () => false,
    vault,
    projects: async () => projects,
    createProject: async (input) => {
      const id = `p-${label}-${projects.length + 1}`;
      projects.push({ id, title: input.title, workspaceRoot: input.workspaceRoot });
      return id;
    },
    timers: {
      setTimeout: (run, ms) => setTimeout(run, ms),
      clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      now: () => Date.now(),
    },
    watch: () => () => undefined,
    log: (level, message) => {
      logs.push({ level, message });
      if (process.env.PSYNC_DEBUG) console.log(label, level, message);
    },
    cloud: {
      api: createCloudProjectsApi({ baseUrl: url, token: async () => TOKEN }),
      computer: async () => ({ id: `${label}-id`, name: label }),
      cloudComputer: async () => false,
      random: () => 0,
    },
  });
  cores.push(core);
  return { home, core, projects, logs };
}

const until = async (check: () => boolean | Promise<boolean>, ms: number) => {
  const started = Date.now();
  while (Date.now() - started < ms) {
    if (await check()) return Date.now() - started;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`not within ${ms} ms`);
};
const read = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null);

beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "uno-psync-versions-")));
  fake = fakeConsole();
  url = await fake.listen();
});

afterEach(async () => {
  for (const core of cores.splice(0)) core.stop();
  await fake.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("a version saved on one computer", { timeout: 120_000 }, () => {
  it("reaches the other through the stream within 2 s, and both know which it is", async () => {
    const mac = computer("mac");
    const dir = path.join(mac.home, "projects", "notes");
    fs.mkdirSync(dir, { recursive: true });
    const { spawnSync } = await import("node:child_process");
    const git = (...args: string[]) => {
      const result = spawnSync("git", args, {
        cwd: dir,
        encoding: "utf8",
        env: {
          ...process.env,
          HOME: mac.home,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: path.join(mac.home, ".gitconfig"),
        },
      });
      if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
      return result.stdout.trim();
    };
    git("init", "-q", "-b", "main");
    fs.writeFileSync(path.join(dir, "plan.md"), "v1\n");
    git("add", "-A");
    git("commit", "-q", "-m", "first");
    const id = "p-mac-1";
    mac.projects.push({ id, title: "notes", workspaceRoot: dir });
    // Cloud mode (the console answered): the hidden track and this computer's id.
    await mac.core.start();
    await until(async () => (await mac.core.status()).cloudLive === true, 10_000);
    expect(await mac.core.setEnabled(id, true)).toMatchObject({ name: "notes", state: "synced" });
    // The console was told which computer saved it.
    expect(fake.state.advances.at(-1)?.author).toMatchObject({
      kind: "computer",
      computer: "mac-id",
    });

    const box = computer("box");
    await box.core.start();
    const plan = path.join(box.home, "projects", "notes", "plan.md");
    await until(() => read(plan) === "v1\n" && box.projects.length === 1, 30_000);
    await until(() => fake.clients.size === 2, 10_000);

    // Saved on the Mac, not committed: only the hidden track (cloud mode) carries that.
    // The event goes out, the other computer has it.
    fs.writeFileSync(path.join(dir, "plan.md"), "v2\n");
    const events = fake.state.events.length;
    expect((await mac.core.syncNow(id)).state).toBe("synced");
    const event = fake.state.events.at(-1)!;
    expect(fake.state.events.length).toBeGreaterThan(events);
    expect(event.data.by).toMatchObject({ computer: "mac-id" });
    await until(() => read(plan) === "v2\n", 5_000);
    expect(Date.now() - event.at).toBeLessThanOrEqual(2_000);

    // The other computer reports the very version it now has (the engine's `cloud`).
    const head = fake.headOf("notes")!;
    await until(
      () =>
        fake.state.hands.some(
          (hand) =>
            hand.computer === "box-id" &&
            hand.body.seq === head.seq &&
            hand.body.version === head.version,
        ),
      5_000,
    );
    expect(git("log", "--branches", "--format=%s")).toBe("first");
    expect(box.logs.filter((log) => log.level !== "info")).toEqual([]);
  });

  it("a project over 1 GB: asked, kept everywhere, then it syncs (the real engine)", async () => {
    const laptop = computer("laptop");
    const dir = path.join(laptop.home, "media");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "cut.txt"), "cut\n");
    // Sparse and all alike: 1.1 GB on paper, nothing on disk, one object in git.
    for (let n = 0; n < 11; n += 1) {
      const fd = fs.openSync(path.join(dir, `part-${n}.bin`), "w");
      fs.ftruncateSync(fd, 100 * 1024 * 1024);
      fs.closeSync(fd);
    }
    const id = "p-laptop-1";
    laptop.projects.push({ id, title: "media", workspaceRoot: dir });
    await laptop.core.start();
    await until(async () => (await laptop.core.status()).cloudLive === true, 10_000);

    await laptop.core.adoptNewProjects();
    expect((await laptop.core.syncNow(id)).state).toBe("too-big");
    const asked = await laptop.core.status();
    expect(asked.askKind).toBe("big");
    expect(asked.askAbout).toEqual([
      { projectId: id, title: "media", sizeBytes: expect.any(Number) },
    ]);
    expect(asked.askAbout?.[0]?.sizeBytes).toBeGreaterThan(1024 * 1024 * 1024);
    expect(fake.headOf("media")).toBeNull();

    await laptop.core.answerOld(true);
    await laptop.core.adoptionDone();
    expect((await laptop.core.entry(id)).state).toBe("synced");
    expect((await laptop.core.status()).askAbout).toEqual([]);
    expect(fake.headOf("media")).toMatchObject({ seq: 1, by: { computer: "laptop-id" } });
    // The yes stays: the next save goes too.
    fs.writeFileSync(path.join(dir, "cut.txt"), "cut, longer\n");
    expect((await laptop.core.syncNow(id)).state).toBe("synced");
    expect(fake.headOf("media")?.seq).toBe(2);
  });
});
