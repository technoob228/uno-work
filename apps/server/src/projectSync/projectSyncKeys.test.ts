/**
 * Which keys leave the computer, end to end: the real sync engine and git, the
 * cloud in a folder, the Uno vault in memory. The rule under test: a key the
 * person didn't tick gets out by no way at all.
 */
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { installSdkFiles } from "../appSdk/sdkFiles.ts";
import { createProjectSyncCore, type ProjectRef, type SyncEngine } from "./projectSyncCore.ts";
import type { ProjectVault } from "./vaultProjectSecrets.ts";

let root = "";

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "uno-pkeys-")));
  fs.mkdirSync(path.join(root, "cloud"));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

/** Made up, and shaped like nothing a pattern knows: only the person's choice can hold them. */
const KEPT_VALUE = "correct-horse-battery-41";
const NEW_VALUE = "staple-paper-lantern-77";

function memoryVault() {
  const projects = new Map<string, Map<string, { value: string; version: number }>>();
  /** Everything that was ever handed over, also what was taken out later. */
  const sent: Array<{ name: string; value: string }> = [];
  const fault = { set: false };
  const of = (project: string) => {
    let keys = projects.get(project);
    if (!keys) projects.set(project, (keys = new Map()));
    return keys;
  };
  const vault: ProjectVault = {
    list: async (project) =>
      [...of(project)].map(([name, item]) => ({ name, version: item.version, updatedAt: null })),
    reveal: async (project, names) =>
      Object.fromEntries(
        [...of(project)]
          .filter(([name]) => !names?.length || names.includes(name))
          .map(([name, item]) => [name, item.value]),
      ),
    set: async (project, name, value) => {
      if (fault.set) throw new Error("The Uno vault isn't available right now.");
      sent.push({ name, value });
      const old = of(project).get(name);
      if (old?.value === value) return { version: old.version, changed: false };
      const version = (old?.version ?? 0) + 1;
      of(project).set(name, { value, version });
      return { version, changed: true };
    },
    remove: async (project, name) => void of(project).delete(name),
  };
  return { vault, sent, fault, names: (project: string) => [...of(project).keys()].toSorted() };
}

/** `hidden`: a repository as it syncs once projects live in the cloud, uncommitted files too. */
function computer(label: string, vault: ProjectVault, hidden = false, asksKeys = true) {
  const home = path.join(root, label);
  const stateDir = path.join(home, ".t3", "userdata");
  fs.mkdirSync(stateDir, { recursive: true });
  // The person's window lets them choose keys, unless the test says otherwise.
  fs.writeFileSync(path.join(stateDir, "project-sync.json"), JSON.stringify({ asksKeys }));
  const projects: ProjectRef[] = [];
  const logged: string[] = [];
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? "",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: path.join(home, ".gitconfig"),
    UNO_GIT_FAKE_STORAGE_DIR: path.join(root, "cloud"),
  };
  const start = () =>
    createProjectSyncCore({
      home,
      stateDir,
      hostname: label,
      env,
      engine: async () => {
        await installSdkFiles(home);
        const file = path.join(home, ".uno", "sdk", "js", "uno-sync.mjs");
        const engine = (await import(/* @vite-ignore */ pathToFileURL(file).href)) as SyncEngine;
        if (!hidden) return engine;
        const track = "hidden" as const;
        return {
          ...engine,
          syncProject: (input, ctx) => engine.syncProject(input, { ...ctx, track }),
          getProject: (input, ctx) => engine.getProject(input, { ...ctx, track }),
        };
      },
      available: async () => true,
      vault,
      projects: async () => projects,
      createProject: async (input) => {
        const id = `p-${label}-${projects.length + 1}`;
        projects.push({ id, ...input });
        return id;
      },
      timers: {
        setTimeout: (run, ms) => setTimeout(run, ms),
        clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
        now: () => Date.now(),
      },
      log: (_level, message, data) => void logged.push(`${message} ${JSON.stringify(data ?? {})}`),
    });
  const add = (name: string, files: Record<string, string>, createdAt?: string) => {
    const dir = path.join(home, "projects", name);
    fs.mkdirSync(dir, { recursive: true });
    for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, file), text);
    const id = `p-${label}-${projects.length + 1}`;
    projects.push({ id, title: name, workspaceRoot: dir, ...(createdAt ? { createdAt } : {}) });
    return { id, dir };
  };
  return { home, stateDir, projects, logged, env, add, start, core: start() };
}

/** Every file, and every git object, a computer has got of a project. */
function everythingIn(dir: string): string {
  const texts: string[] = [];
  const walk = (folder: string) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const file = path.join(folder, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile()) texts.push(fs.readFileSync(file).toString("latin1"));
    }
  };
  walk(dir);
  for (const gitDir of [path.join(dir, ".git"), path.join(dir, ".uno-git")]) {
    if (!fs.existsSync(gitDir)) continue;
    const git = (...args: string[]) =>
      execFileSync("git", [`--git-dir=${gitDir}`, ...args], { maxBuffer: 64 * 1024 * 1024 });
    const oids = git("cat-file", "--batch-all-objects", "--batch-check=%(objectname) %(objecttype)")
      .toString()
      .split("\n")
      .filter((line) => line.endsWith(" blob"))
      .map((line) => line.split(" ")[0]!);
    for (const oid of oids) texts.push(git("cat-file", "blob", oid).toString("latin1"));
  }
  return texts.join("\n");
}

const ENV = `SENT_KEY=let-it-go-1234567\nKEPT_KEY=${KEPT_VALUE}\n`;
const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=Alex", "-c", "user.email=alex@example.com", ...args], {
    cwd: dir,
    stdio: "pipe",
  }).toString();

describe("which keys leave the computer", { timeout: 120_000 }, () => {
  for (const kind of ["a folder", "a repository", "a repository, uncommitted files too"] as const) {
    it(`a key without a tick gets out by no way (${kind})`, async () => {
      const repository = kind !== "a folder";
      const committed = kind === "a repository";
      const hidden = repository && !committed;
      const { vault, sent, names } = memoryVault();
      const laptop = computer("laptop", vault, hidden);
      const { id, dir } = laptop.add("shop", {
        ".env": ENV,
        ".env.local": `KEPT_KEY=${KEPT_VALUE}\n`,
        "readme.md": "shop\n",
      });
      if (repository) {
        git(dir, "init", "-q", "-b", "main");
        fs.writeFileSync(path.join(dir, ".gitignore"), "node_modules\n");
        git(dir, "add", "readme.md", ".gitignore");
        git(dir, "commit", "-qm", "first");
      }
      await laptop.core.keysChoose(id, { send: ["SENT_KEY"], keep: ["KEPT_KEY"] });
      expect((await laptop.core.setEnabled(id, true)).state).toBe("synced");

      // The value pasted into the project's own file, an edit of `.env`, more syncs,
      // the switch off and on, a restart, a key asked for again by an agent.
      fs.writeFileSync(path.join(dir, "notes.md"), "goes\n");
      if (committed) {
        git(dir, "add", "notes.md");
        git(dir, "commit", "-qm", "notes");
        await laptop.core.syncNow(id);
      }
      fs.writeFileSync(path.join(dir, "config.js"), `export const key = "${KEPT_VALUE}";\n`);
      if (committed) {
        git(dir, "add", "config.js");
        git(dir, "commit", "-qm", "config");
      }
      fs.appendFileSync(path.join(dir, ".env"), `NEW_KEY=${NEW_VALUE}\n`);
      const held = await laptop.core.syncNow(id);
      expect(held.held).toEqual(["config.js"]);
      expect(held.keysWaiting).toBe(1);
      await laptop.core.setEnabled(id, false);
      await laptop.core.setEnabled(id, true);
      await laptop.core.loadKeys(id);
      await laptop.core.secretWritten({
        cwd: dir,
        file: ".env",
        name: "KEPT_KEY",
        value: KEPT_VALUE,
      });
      await laptop.core.secretSet(id, "KEPT_KEY", KEPT_VALUE);
      const again = laptop.start();
      await again.start();
      await again.syncNow(id);
      again.stop();

      expect(names("shop")).toEqual(["SENT_KEY"]);
      expect(new Set(sent.map((one) => one.name))).toEqual(new Set(["SENT_KEY"]));
      // What another computer gets from the cloud: files and every git object.
      const cloudPc = computer("cloud-pc", vault, hidden);
      await cloudPc.core.getHere("shop");
      const there = path.join(cloudPc.home, "projects", "shop");
      expect(fs.readFileSync(path.join(there, "notes.md"), "utf8")).toBe("goes\n");
      expect(fs.existsSync(path.join(there, "config.js"))).toBe(false);
      const got = everythingIn(there);
      expect(got).toContain("let-it-go-1234567");
      expect(got).not.toContain(KEPT_VALUE);
      expect(got).not.toContain(NEW_VALUE);
      // Nor a value in the log, or in what the computer remembers.
      const kept = `${laptop.logged.join("\n")}${fs.readFileSync(path.join(laptop.stateDir, "project-sync.json"), "utf8")}`;
      expect(kept).not.toContain(KEPT_VALUE);
      expect(kept).not.toContain("let-it-go-1234567");
      // A copy of the project the person asks for goes without it too.
      expect((await again.envCopy(id)).text).not.toContain(KEPT_VALUE);
      expect((await again.envCopy(id)).text).not.toContain(NEW_VALUE);
      expect(await again.withoutKept(dir, `${ENV}NEW_KEY=${NEW_VALUE}\n`)).toBe(
        "SENT_KEY=let-it-go-1234567\n",
      );
      // Let go later: the key and the file that waited for it go.
      fs.rmSync(path.join(dir, ".env.local"));
      const list = await laptop.core.keysChoose(id, { send: ["KEPT_KEY"], keep: [] });
      expect(list?.secrets.find((one) => one.name === "KEPT_KEY")).toMatchObject({ inVault: true });
      expect((await laptop.core.syncNow(id)).held).toEqual([]);
    });
  }

  it("a key sent from the computer that had it answers the one that lacked it", async () => {
    const { vault } = memoryVault();
    const laptop = computer("laptop", vault);
    const { id } = laptop.add("shop", { ".env": ENV, "readme.md": "shop\n" });
    await laptop.core.keysChoose(id, { send: ["SENT_KEY"], keep: ["KEPT_KEY"] });
    await laptop.core.setEnabled(id, true);
    const cloudPc = computer("cloud-pc", vault);
    await cloudPc.core.getHere("shop");
    const there = path.join(cloudPc.home, "projects", "shop");
    expect(await cloudPc.core.keyArrived(there, "KEPT_KEY")).toBe(false);
    // The cloud doesn't learn that there is such a key at all.
    const list = await cloudPc.core.secretsList(cloudPc.projects[0]!.id);
    expect(list.secrets.map((one) => one.name)).toEqual(["SENT_KEY"]);
    await laptop.core.keysChoose(id, { send: ["KEPT_KEY"], keep: [] });
    expect(await cloudPc.core.keyArrived(there, "KEPT_KEY")).toBe(true);
    expect(fs.readFileSync(path.join(there, ".env"), "utf8")).toContain(KEPT_VALUE);
    expect(await cloudPc.core.keyArrived(path.join(root, "elsewhere"), "KEPT_KEY")).toBe(false);
  });

  it("a history with the kept value in it waits as a whole", async () => {
    const { vault } = memoryVault();
    const laptop = computer("laptop", vault);
    const { id, dir } = laptop.add("shop", {
      ".env": ENV,
      ".gitignore": ".env\n",
      "config.js": `export const key = "${KEPT_VALUE}";\n`,
    });
    git(dir, "init", "-q", "-b", "main");
    git(dir, "add", ".gitignore", "config.js");
    git(dir, "commit", "-qm", "first");
    await laptop.core.keysChoose(id, { send: [], keep: ["SENT_KEY", "KEPT_KEY"] });
    const entry = await laptop.core.setEnabled(id, true);
    expect(entry.held).toEqual(["config.js"]);
    const cloudPc = computer("cloud-pc", vault);
    await cloudPc.core.getHere("shop").catch(() => undefined);
    const there = path.join(cloudPc.home, "projects", "shop");
    if (fs.existsSync(there)) expect(everythingIn(there)).not.toContain(KEPT_VALUE);
  });

  it("nobody asked: a project that syncs by itself goes without its keys and says how many wait", async () => {
    const { vault, sent } = memoryVault();
    const laptop = computer("laptop", vault);
    await laptop.core.status();
    const { id } = laptop.add(
      "shop",
      { ".env": ENV, "a.md": "a\n" },
      new Date(Date.now() + 1000).toISOString(),
    );
    await laptop.core.adoptNewProjects();
    expect(await laptop.core.syncNow(id)).toMatchObject({ enabled: true, keysWaiting: 2 });
    expect(sent).toEqual([]);
    // "Later" is not an answer either: they still wait, and can go from the settings.
    await laptop.core.keysChoose(id, { send: [], keep: [] });
    expect(await laptop.core.entry(id)).toMatchObject({ keysWaiting: 2 });
    await laptop.core.keysChoose(id, { send: ["SENT_KEY"], keep: ["KEPT_KEY"] });
    expect(sent.map((one) => one.name)).toEqual(["SENT_KEY"]);
    expect(await laptop.core.entry(id)).toMatchObject({ keysWaiting: 0 });
  });

  describe("a window where keys can't be chosen: they go along, as before", () => {
    it("a project turned on by hand, and a key added before it is turned on again", async () => {
      const { vault, names } = memoryVault();
      const laptop = computer("laptop", vault, false, false);
      const { id, dir } = laptop.add("shop", { ".env": ENV, "a.md": "a\n" });
      expect(await laptop.core.setEnabled(id, true)).toMatchObject({
        state: "synced",
        keysWaiting: 0,
      });
      expect(names("shop")).toEqual(["KEPT_KEY", "SENT_KEY"]);
      // Written into the file by hand it stays, as it always did, until the project goes on anew.
      fs.appendFileSync(path.join(dir, ".env"), `NEW_KEY=${NEW_VALUE}\n`);
      await laptop.core.syncNow(id);
      expect(names("shop")).toEqual(["KEPT_KEY", "SENT_KEY"]);
      await laptop.core.secretSet(id, "TYPED", "typed-1");
      await laptop.core.secretWritten({ cwd: dir, file: ".env", name: "ASKED", value: "asked-1" });
      expect(names("shop")).toEqual(["ASKED", "KEPT_KEY", "SENT_KEY", "TYPED"]);
      await laptop.core.setEnabled(id, false);
      await laptop.core.setEnabled(id, true);
      expect(names("shop")).toContain("NEW_KEY");
      expect((await laptop.core.envCopy(id)).text).toContain(NEW_VALUE);
    });

    it("a new project that syncs by itself, the vault away at first", async () => {
      const { vault, names, fault } = memoryVault();
      const laptop = computer("laptop", vault, false, false);
      await laptop.core.status({ asksKeys: false });
      const later = new Date(Date.now() + 1000).toISOString();
      const { id } = laptop.add("shop", { ".env": ENV, "a.md": "a\n" }, later);
      fault.set = true;
      await laptop.core.adoptNewProjects();
      await laptop.core.syncNow(id);
      expect(names("shop")).toEqual([]);
      fault.set = false;
      const restarted = laptop.start();
      await restarted.syncNow(id);
      expect(names("shop")).toEqual(["KEPT_KEY", "SENT_KEY"]);
    });

    it("back from the window with the choice: what was kept stays, the rest goes", async () => {
      const { vault, sent, names } = memoryVault();
      const laptop = computer("laptop", vault);
      const { id, dir } = laptop.add("shop", { ".env": ENV, "a.md": "a\n" });
      await laptop.core.keysChoose(id, { send: ["SENT_KEY"], keep: ["KEPT_KEY"] });
      await laptop.core.status({ asksKeys: false });
      const back = laptop.start();
      fs.appendFileSync(path.join(dir, ".env"), `NEW_KEY=${NEW_VALUE}\n`);
      await back.setEnabled(id, true);
      expect(names("shop")).toEqual(["NEW_KEY", "SENT_KEY"]);
      // And with the choice again a new key waits.
      await back.status({ asksKeys: true });
      const other = laptop.add("site", { ".env": ENV, "a.md": "a\n" });
      expect(await back.setEnabled(other.id, true)).toMatchObject({ keysWaiting: 2 });
      expect(names("site")).toEqual([]);
      expect(sent.map((one) => one.name)).not.toContain("KEPT_KEY");
    });
  });

  it("the choice made before the project exists is there when it appears", async () => {
    const { vault, names } = memoryVault();
    const laptop = computer("laptop", vault);
    await laptop.core.status();
    const id = "p-laptop-1";
    expect(await laptop.core.keysChoose(id, { send: ["SENT_KEY"], keep: ["KEPT_KEY"] })).toBeNull();
    laptop.add("shop", { ".env": ENV, "a.md": "a\n" }, new Date(Date.now() + 1000).toISOString());
    await laptop.core.adoptNewProjects();
    await laptop.core.syncNow(id);
    expect(names("shop")).toEqual(["SENT_KEY"]);
  });

  it("a project from before the choice keeps all it had; only a new key waits", async () => {
    const { vault, sent, names } = memoryVault();
    const laptop = computer("laptop", vault);
    const { id, dir } = laptop.add("shop", { ".env": ENV, "a.md": "a\n" });
    await laptop.core.keysChoose(id, { send: ["SENT_KEY", "KEPT_KEY"], keep: [] });
    await laptop.core.setEnabled(id, true);
    // As the version before wrote it: no word about choices.
    const file = path.join(laptop.stateDir, "project-sync.json");
    const { keys: _keys, ...old } = JSON.parse(fs.readFileSync(file, "utf8"));
    fs.writeFileSync(file, JSON.stringify(old));
    fs.appendFileSync(path.join(dir, ".env"), `NEW_KEY=${NEW_VALUE}\n`);
    fs.writeFileSync(path.join(dir, "b.md"), `${KEPT_VALUE} ${NEW_VALUE}\n`);
    const before = sent.length;
    const updated = laptop.start();
    const entry = await updated.syncNow(id);
    // Its files go as they always did: nobody has been asked anything here.
    expect(entry).toMatchObject({ state: "synced", keysWaiting: 1, held: [] });
    expect(sent.length).toBe(before);
    expect(names("shop")).toEqual(["KEPT_KEY", "SENT_KEY"]);
    expect((await updated.secretsList(id)).secrets.map((one) => [one.name, one.choice])).toEqual([
      ["KEPT_KEY", "send"],
      ["NEW_KEY", "new"],
      ["SENT_KEY", "send"],
    ]);
    // A key an agent asks for goes along there, as before.
    await updated.secretWritten({ cwd: dir, file: ".env", name: "ASKED", value: "asked-1" });
    expect(names("shop")).toContain("ASKED");
  });

  it("a tick taken off: the key stays in the vault until the person says so, then only `.env` has it", async () => {
    const { vault, names } = memoryVault();
    const laptop = computer("laptop", vault);
    const { id, dir } = laptop.add("shop", { ".env": ENV, "a.md": "a\n" });
    await laptop.core.keysChoose(id, { send: ["SENT_KEY", "KEPT_KEY"], keep: [] });
    await laptop.core.setEnabled(id, true);
    await expect(laptop.core.keysForget(id, ["KEPT_KEY"])).rejects.toThrow("Keep KEPT_KEY");
    const list = await laptop.core.keysChoose(id, { send: [], keep: ["KEPT_KEY"] });
    expect(list?.secrets.find((one) => one.name === "KEPT_KEY")).toMatchObject({
      choice: "keep",
      inVault: true,
    });
    // Changed elsewhere meanwhile: this computer's own value isn't written over.
    await vault.set("shop", "KEPT_KEY", "from-elsewhere");
    await laptop.core.syncNow(id);
    expect(fs.readFileSync(path.join(dir, ".env"), "utf8")).toBe(ENV);
    await laptop.core.keysForget(id, ["KEPT_KEY"]);
    await laptop.core.syncNow(id);
    expect(names("shop")).toEqual(["SENT_KEY"]);
    expect(fs.readFileSync(path.join(dir, ".env"), "utf8")).toBe(ENV);
    // Ticked again it goes with the value it has here.
    await laptop.core.keysChoose(id, { send: ["KEPT_KEY"], keep: [] });
    expect((await vault.reveal("shop", ["KEPT_KEY"])).KEPT_KEY).toBe(KEPT_VALUE);
  });

  it("the vault is away: the ticked key goes with a later sync, the other one never", async () => {
    const { vault, sent, fault } = memoryVault();
    const laptop = computer("laptop", vault);
    const { id } = laptop.add("shop", { ".env": ENV, "a.md": "a\n" });
    fault.set = true;
    await laptop.core.keysChoose(id, { send: ["SENT_KEY"], keep: ["KEPT_KEY"] });
    await laptop.core.setEnabled(id, true);
    expect(sent).toEqual([]);
    fault.set = false;
    const restarted = laptop.start();
    await restarted.syncNow(id);
    expect(sent.map((one) => one.name)).toEqual(["SENT_KEY"]);
  });

  it("said while the key before it is on its way: the next one stays", async () => {
    const { vault, sent } = memoryVault();
    let meanwhile: () => Promise<unknown> = async () => undefined;
    const slow: ProjectVault = {
      ...vault,
      set: async (...args) => {
        const saved = await vault.set(...args);
        const now = meanwhile;
        meanwhile = async () => undefined;
        void now();
        await new Promise((resolve) => setTimeout(resolve, 20));
        return saved;
      },
    };
    const laptop = computer("laptop", slow);
    const { id } = laptop.add("shop", { ".env": ENV, "a.md": "a\n" });
    await laptop.core.keysChoose(id, { send: ["SENT_KEY", "KEPT_KEY"], keep: [] });
    meanwhile = () => laptop.core.keysChoose(id, { send: [], keep: ["KEPT_KEY", "SENT_KEY"] });
    await laptop.core.setEnabled(id, true);
    await laptop.core.syncNow(id);
    expect(sent).toHaveLength(1);
  });

  it("lists names by file, never a value, and nothing of a certificate's lines", async () => {
    const { vault } = memoryVault();
    const laptop = computer("laptop", vault);
    const pem = "-----BEGIN PRIVATE KEY-----\nabcDEF0123==\nzyxWVU=\n-----END PRIVATE KEY-----";
    const { id, dir } = laptop.add("shop", {
      ".env": `A_KEY=one-value\nCERT="${pem}"\nEMPTY=\nNODE_OPTIONS=--x\n`,
      ".env.local": "B_KEY=two-value\n",
      ".env.example": "C_KEY=\n",
    });
    const look = await laptop.core.keysLook([
      { projectId: id },
      { folder: dir },
      { folder: "~/nope" },
    ]);
    const shop = {
      keys: [
        { name: "A_KEY", choice: "new" },
        { name: "CERT", choice: "new" },
      ],
      stay: [{ file: ".env.local", keys: 1 }],
    };
    expect(look.projects).toEqual([shop, shop, { keys: [], stay: [] }]);
    await laptop.core.keysChoose(id, { send: ["CERT"], keep: ["A_KEY"] });
    await laptop.core.setEnabled(id, true).catch(() => undefined);
    expect((await vault.reveal("shop")).CERT).toBe(pem);
    expect(await laptop.core.withoutKept(dir, `A_KEY="1\n2"\nCERT="${pem}"\n`)).toBe(
      `CERT="${pem}"\n`,
    );
  });

  it("the vault is written to in one place only", () => {
    const source = fs.readFileSync(new URL("./projectSyncCore.ts", import.meta.url), "utf8");
    // Another way to send a key would go around the person's choice: use `sendKey`.
    expect(source.match(/vault\s*\.set\(/g)).toHaveLength(1);
  });
});
