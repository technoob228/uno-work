/**
 * Computers as hands of projects that live in the cloud: the real sync engine
 * and git helper over a cloud in a folder, and a fake Uno console speaking the
 * project routes over real HTTP (list, hands, the event stream).
 */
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

let root = "";
const cores: Array<{ stop: () => void }> = [];

const vault: ProjectVault = {
  list: async () => [],
  reveal: async () => ({}),
  set: async () => ({ version: 1, changed: true }),
  remove: async () => undefined,
};

interface FakeProject {
  ref: string;
  name: string;
  title: string;
  mode: "snapshot" | "git";
  head: { version: string; seq: number; at: string; by: Record<string, string> } | null;
  size_bytes: number;
  hands: unknown[];
}

/** The console's project routes, in memory. */
function fakeConsole() {
  const state = {
    answer: 200 as 200 | 403 | 404,
    projects: [] as FakeProject[],
    hands: [] as Array<{ ref: string; computer: string; body: Record<string, unknown> }>,
    connections: [] as Array<string | null>,
    events: [] as Array<{ id: number; data: Record<string, unknown> }>,
  };
  const clients = new Set<http.ServerResponse>();
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://console");
    if (state.answer !== 200) {
      res.writeHead(state.answer, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          error: state.answer === 403 ? "WORK_PROJECTSTORE_DISABLED" : "NOT_FOUND",
        }),
      );
      return;
    }
    if (url.pathname === "/api/v1/work/projects" && req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ projects: state.projects }));
      return;
    }
    if (url.pathname === "/api/v1/work/projects/events") {
      const since =
        (req.headers["last-event-id"] as string | undefined) ?? url.searchParams.get("since");
      state.connections.push(since);
      res.writeHead(200, { "content-type": "text/event-stream" });
      const last = state.events.at(-1)?.id ?? 0;
      res.write(`id: ${since ?? last}\n\n`);
      if (since !== null) {
        for (const event of state.events.filter((item) => item.id > Number(since))) {
          res.write(`id: ${event.id}\nevent: version\ndata: ${JSON.stringify(event.data)}\n\n`);
        }
      }
      clients.add(res);
      req.on("close", () => clients.delete(res));
      return;
    }
    const hand = /^\/api\/v1\/work\/projects\/([^/]+)\/hands\/([^/]+)$/.exec(url.pathname);
    if (hand && req.method === "PUT") {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        const ref = decodeURIComponent(hand[1]!);
        state.hands.push({ ref, computer: decodeURIComponent(hand[2]!), body: JSON.parse(body) });
        const project = state.projects.find((item) => item.ref === ref);
        res.writeHead(project ? 200 : 404, { "content-type": "application/json" });
        res.end(
          JSON.stringify(project ? { hand: {}, head: project.head } : { error: "NOT_FOUND" }),
        );
      });
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "NOT_FOUND" }));
  });
  return {
    state,
    clients,
    listen: () =>
      new Promise<string>((resolve) =>
        server.listen(0, "127.0.0.1", () =>
          resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`),
        ),
      ),
    /**
     * A new version of a project: the list's head moves, the stream says so.
     * Its number is the cloud log's when there is one, as the console's is.
     */
    newVersion: (name: string, given: number, size = 100) => {
      const seq = storedSeq(name) ?? given;
      const head = {
        version: `v${seq}`.padEnd(40, "0"),
        seq,
        at: new Date().toISOString(),
        by: { kind: "screen", name: "Edited in the browser" },
      };
      const known = state.projects.find((item) => item.name === name);
      if (known) known.head = head;
      else {
        state.projects.push({
          ref: name,
          name,
          title: name,
          mode: "snapshot",
          head,
          size_bytes: size,
          hands: [],
        });
      }
      const event = { id: state.events.length + 1, data: { ref: name, name, ...head } };
      state.events.push(event);
      for (const client of clients) {
        client.write(`id: ${event.id}\nevent: version\ndata: ${JSON.stringify(event.data)}\n\n`);
      }
    },
    drop: () => {
      for (const client of clients) client.socket?.destroy();
      clients.clear();
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const client of clients) client.socket?.destroy();
        server.close(() => resolve());
      }),
  };
}

type Console = ReturnType<typeof fakeConsole>;

/** The newest version number in the cloud folder's log of `name`, if any. */
function storedSeq(name: string): number | null {
  const log = path.join(root, "cloud", ".uno-git", name, "log");
  const seqs = (fs.existsSync(log) ? fs.readdirSync(log) : [])
    .map((file) => /^(\d{12})\.json$/.exec(file)?.[1])
    .filter((digits): digits is string => Boolean(digits))
    .map(Number);
  return seqs.length > 0 ? Math.max(...seqs) : null;
}

function computer(
  label: string,
  options: {
    url?: string;
    cloudComputer?: boolean;
    /** Change the engine, for what real storage can't be made to do here. */
    engine?: (engine: SyncEngine) => SyncEngine;
  } = {},
) {
  const home = path.join(root, label);
  const stateDir = path.join(home, ".t3", "userdata");
  fs.mkdirSync(stateDir, { recursive: true });
  const projects: ProjectRef[] = [];
  const busy = new Set<string>();
  const watchers = new Map<string, (relative: string | null) => void>();
  const logs: Array<{ level: string; message: string }> = [];
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? "",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: path.join(home, ".gitconfig"),
    UNO_GIT_FAKE_STORAGE_DIR: path.join(root, "cloud"),
  };
  const core = createProjectSyncCore({
    home,
    stateDir,
    hostname: label,
    env,
    engine: async () => {
      await installSdkFiles(home);
      const file = path.join(home, ".uno", "sdk", "js", "uno-sync.mjs");
      const engine = (await import(/* @vite-ignore */ pathToFileURL(file).href)) as SyncEngine;
      return options.engine ? options.engine(engine) : engine;
    },
    available: async () => true,
    person: async () => "Sam",
    turnRunning: async (projectId) => busy.has(projectId),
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
    watch: (dir, onChange) => {
      watchers.set(dir, onChange);
      return () => watchers.delete(dir);
    },
    log: (level, message) => {
      logs.push({ level, message });
      if (process.env.PSYNC_DEBUG) console.log(label, level, message);
    },
    ...(options.url
      ? {
          cloud: {
            api: createCloudProjectsApi({ baseUrl: options.url, token: async () => "key" }),
            computer: async () => ({ id: label, name: label }),
            cloudComputer: async () => options.cloudComputer === true,
            random: () => 0,
          },
        }
      : {}),
  });
  cores.push(core);
  const addProject = (relative: string, at = new Date().toISOString()) => {
    const dir = relative === "" ? home : path.join(home, relative);
    fs.mkdirSync(dir, { recursive: true });
    const id = `p-${label}-${projects.length + 1}`;
    projects.push({ id, title: path.basename(dir), workspaceRoot: dir, createdAt: at });
    return { id, dir };
  };
  return { home, core, projects, busy, watchers, logs, addProject };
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

/** A project saved to the cloud by a computer of the old kind (no console routes). */
async function savedElsewhere(name: string, files: Record<string, string>) {
  const other = computer(`maker-${name}`);
  const { id, dir } = other.addProject(name);
  for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, file), text);
  const on = await other.core.setEnabled(id, true);
  expect(on).toMatchObject({ name, state: "synced" });
  return {
    dir,
    edit: async (file: string, text: string) => {
      fs.writeFileSync(path.join(dir, file), text);
      expect((await other.core.syncNow(id)).state).toBe("synced");
    },
  };
}

let fake: Console;
let url = "";

beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "uno-psync-cloud-")));
  fs.mkdirSync(path.join(root, "cloud"));
  fake = fakeConsole();
  url = await fake.listen();
});

afterEach(async () => {
  for (const core of cores.splice(0)) core.stop();
  await fake.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("a project made in the cloud", { timeout: 120_000 }, () => {
  it("comes to a laptop by itself; a big one stays a row", async () => {
    await savedElsewhere("notes", { "plan.md": "plan\n" });
    await savedElsewhere("films", { "list.md": "films\n" });
    fake.newVersion("notes", 1);
    fake.newVersion("films", 1, 900 * 1024 * 1024);

    const laptop = computer("laptop", { url });
    await laptop.core.start();
    const notes = path.join(laptop.home, "projects", "notes", "plan.md");
    await until(() => read(notes) === "plan\n" && laptop.projects.length === 1, 30_000);
    expect(laptop.projects.map((project) => project.title)).toEqual(["notes"]);
    expect(fs.existsSync(path.join(laptop.home, "projects", "films"))).toBe(false);
    const status = await laptop.core.status();
    expect(status.cloudLive).toBe(true);
    expect(status.elsewhere.map((project) => project.name)).toEqual(["films"]);
    // It says which version it has.
    await until(() => fake.state.hands.some((hand) => hand.ref === "notes"), 5_000);
    expect(fake.state.hands.find((hand) => hand.ref === "notes")).toMatchObject({
      computer: "laptop",
      body: { name: "laptop", seq: 1, dirty_since: null },
    });
  });

  it("a cloud computer takes projects only when they're opened there", async () => {
    await savedElsewhere("notes", { "plan.md": "plan\n" });
    fake.newVersion("notes", 1);
    const box = computer("box", { url, cloudComputer: true });
    await box.core.start();
    expect((await box.core.status()).cloudLive).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(box.projects).toEqual([]);
  });

  it("a computer that already kept projects: older cloud projects stay rows, a new one comes", async () => {
    await savedElsewhere("old-one", { "a.md": "a\n" });
    fake.newVersion("old-one", 1);
    const laptop = computer("laptop", { url });
    const mine = laptop.addProject("projects/mine");
    fs.writeFileSync(path.join(mine.dir, "m.md"), "m\n");
    expect((await laptop.core.setEnabled(mine.id, true)).state).toBe("synced");
    await laptop.core.start();
    await until(() => fake.clients.size === 1, 10_000);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(fs.existsSync(path.join(laptop.home, "projects", "old-one"))).toBe(false);

    // Made in the web a moment later: the stream names it, it comes.
    await savedElsewhere("from-web", { "idea.md": "idea\n" });
    fake.newVersion("from-web", 1);
    await until(
      () => read(path.join(laptop.home, "projects", "from-web", "idea.md")) === "idea\n",
      30_000,
    );
  });
});

describe("a version made elsewhere", { timeout: 120_000 }, () => {
  it("comes here within 2 s, and after a dropped stream from where it stopped", async () => {
    const maker = await savedElsewhere("notes", { "plan.md": "v1\n" });
    fake.newVersion("notes", 1);
    const laptop = computer("laptop", { url });
    await laptop.core.start();
    const plan = path.join(laptop.home, "projects", "notes", "plan.md");
    await until(() => read(plan) === "v1\n", 30_000);
    await until(() => fake.clients.size === 1, 10_000);

    await maker.edit("plan.md", "v2\n");
    fake.newVersion("notes", 2);
    const took = await until(() => read(plan) === "v2\n", 2_000);
    expect(took).toBeLessThanOrEqual(2_000);

    // The stream drops; a version made meanwhile still comes, by the cursor.
    fake.drop();
    await maker.edit("plan.md", "v3\n");
    fake.newVersion("notes", 3);
    await until(() => read(plan) === "v3\n", 10_000);
    expect(fake.state.connections.at(-1)).toBe("2");
    // One reconnection, not a storm.
    expect(fake.state.connections.length).toBe(2);
    expect(laptop.logs.filter((log) => log.level !== "info")).toEqual([]);

    // The hand says it is on version 3, nothing unsent.
    await until(
      () =>
        fake.state.hands.some(
          (hand) =>
            hand.ref === "notes" &&
            hand.body.seq === storedSeq("notes") &&
            hand.body.dirty_since === null,
        ),
      5_000,
    );
  });

  it("an edit here waiting for a chat is reported as unsent, then as sent", async () => {
    await savedElsewhere("notes", { "plan.md": "v1\n" });
    fake.newVersion("notes", 1);
    const laptop = computer("laptop", { url });
    await laptop.core.start();
    const dir = path.join(laptop.home, "projects", "notes");
    // The folder fills before the project row is made: wait for both.
    await until(
      () => read(path.join(dir, "plan.md")) === "v1\n" && laptop.projects.length === 1,
      30_000,
    );
    const projectId = laptop.projects[0]!.id;

    laptop.busy.add(projectId);
    // Past the moment after its arrival, when folder events are Uno's own writes.
    await new Promise((resolve) => setTimeout(resolve, 3_200));
    fs.writeFileSync(path.join(dir, "plan.md"), "mine\n");
    laptop.watchers.get(dir)?.("plan.md");
    await until(
      () => fake.state.hands.some((hand) => typeof hand.body.dirty_since === "string"),
      5_000,
    );
    expect((await laptop.core.entry(projectId)).dirtySince).toEqual(expect.any(String));

    laptop.busy.delete(projectId);
    await laptop.core.syncNow(projectId);
    expect((await laptop.core.entry(projectId)).dirtySince).toBeNull();
    await until(() => fake.state.hands.at(-1)?.body.dirty_since === null, 5_000);
  });
});

describe("on by default, once projects live in the cloud", { timeout: 120_000 }, () => {
  it("any project's folder, not the home folder, a system folder or one inside another", async () => {
    const laptop = computer("laptop", { url });
    const work = laptop.addProject("work/app");
    const inside = laptop.addProject("work/app/site");
    const home = laptop.addProject("");
    const documents = laptop.addProject("Documents");
    const dotted = laptop.addProject(".config/tool");
    fs.writeFileSync(path.join(work.dir, "main.ts"), "x\n");
    await laptop.core.adoptNewProjects();
    const on = async (id: string) => (await laptop.core.entry(id)).enabled;
    expect(await on(work.id)).toBe(true);
    expect(await on(inside.id)).toBe(false);
    expect(await on(home.id)).toBe(false);
    expect(await on(documents.id)).toBe(false);
    expect(await on(dotted.id)).toBe(false);
    // Nothing older is asked about: it just syncs.
    expect((await laptop.core.status()).askAbout).toEqual([]);
  });

  /**
   * The engine says a folder without git is too big (sparse files can't make
   * one cheaply here): the real engine syncs it once the person's yes is passed.
   */
  const tooBigUnlessAllowed =
    (dir: string, canAllow: boolean, calls: Array<boolean>) =>
    (engine: SyncEngine): SyncEngine => ({
      ...engine,
      syncProject: async (input, ctx) => {
        if (input.dir !== dir) return engine.syncProject(input, ctx);
        calls.push(input.allowBig === true);
        if (input.allowBig && canAllow) return engine.syncProject(input, ctx);
        return {
          ok: false,
          name: input.name ?? "media",
          dir,
          mode: "snapshot",
          state: "too-big",
          pushed: false,
          pulled: false,
          conflict: null,
          message: "This project is 1.2 GB; a project syncs up to 1 GB.",
          tooBig: { bytes: 1_200_000_000, limit: 1_073_741_824, canAllow },
        };
      },
    });

  it("too big but able to go: asked once; yes is passed on every sync", async () => {
    const calls: boolean[] = [];
    let media = "";
    const laptop = computer("laptop", {
      url,
      engine: (engine) => tooBigUnlessAllowed(media, true, calls)(engine),
    });
    const project = laptop.addProject("media");
    media = project.dir;
    fs.writeFileSync(path.join(media, "cut.txt"), "cut\n");
    await laptop.core.adoptNewProjects();
    expect((await laptop.core.syncNow(project.id)).state).toBe("too-big");
    const status = await laptop.core.status();
    expect(status.askKind).toBe("big");
    expect(status.askAbout).toEqual([
      { projectId: project.id, title: "media", sizeBytes: 1_200_000_000 },
    ]);

    await laptop.core.answerOld(true);
    await laptop.core.adoptionDone();
    expect((await laptop.core.entry(project.id)).state).toBe("synced");
    expect((await laptop.core.syncNow(project.id)).state).toBe("synced");
    expect(calls.slice(-2)).toEqual([true, true]);
    expect((await laptop.core.status()).askAbout).toEqual([]);
  });

  it("Only on this computer is final; past what a yes allows nothing is asked", async () => {
    const calls: boolean[] = [];
    let media = "";
    let huge = "";
    const hugeCalls: boolean[] = [];
    const laptop = computer("laptop", {
      url,
      engine: (engine) =>
        tooBigUnlessAllowed(
          huge,
          false,
          hugeCalls,
        )(tooBigUnlessAllowed(media, true, calls)(engine)),
    });
    const first = laptop.addProject("media");
    media = first.dir;
    const second = laptop.addProject("archive");
    huge = second.dir;
    await laptop.core.adoptNewProjects();
    await laptop.core.syncNow(first.id);
    expect((await laptop.core.syncNow(second.id)).state).toBe("too-big");
    expect((await laptop.core.status()).askAbout?.map((item) => item.title)).toEqual(["media"]);

    await laptop.core.answerOld(false);
    await laptop.core.adoptionDone();
    expect((await laptop.core.entry(first.id)).enabled).toBe(false);
    expect((await laptop.core.status()).askAbout).toEqual([]);
    await laptop.core.adoptNewProjects();
    expect((await laptop.core.entry(first.id)).enabled).toBe(false);
    expect(calls.every((allowed) => !allowed)).toBe(true);
  });
});

describe("a console without the project routes", { timeout: 120_000 }, () => {
  for (const answer of [404, 403] as const) {
    it(`answering ${answer}: everything as before, and nothing louder than info`, async () => {
      fake.state.answer = answer;
      const laptop = computer("laptop", { url });
      await laptop.core.start();
      const outside = laptop.addProject("work/app");
      fs.writeFileSync(path.join(outside.dir, "main.ts"), "x\n");
      await laptop.core.adoptNewProjects();
      // The old rule: only folders right in ~/projects sync by themselves.
      expect((await laptop.core.entry(outside.id)).enabled).toBe(false);
      const status = await laptop.core.status();
      expect(status.cloudLive).toBe(false);
      expect(status.askKind).toBe("older");
      expect(fake.state.connections).toEqual([]);
      expect(fake.state.hands).toEqual([]);
      expect(laptop.logs.filter((log) => log.level !== "info")).toEqual([]);

      // Turned on by hand it syncs, as it always did.
      expect((await laptop.core.setEnabled(outside.id, true)).state).toBe("synced");
      expect(fake.state.hands).toEqual([]);
    });
  }
});
