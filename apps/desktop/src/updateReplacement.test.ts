// The real electron-updater against a local update server: what a second
// download does to the first one is that library's behavior, not ours.
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import * as FS from "node:fs/promises";
import * as Http from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import * as OS from "node:os";
import * as Path from "node:path";

import type { AppUpdater } from "electron-updater";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { removeReplacementLeftovers, replaceReadyUpdate } from "./updateReplacement.ts";

const require = createRequire(import.meta.url);
const requireFromUpdater = createRequire(require.resolve("electron-updater"));

/** Electron's own updater (Squirrel.Mac): fetches the app from the address it was given. */
class NativeUpdater extends EventEmitter {
  feed: { url: string; headers: Record<string, string> } | null = null;
  installed: string | null = null;
  fetched: string | null = null;
  readonly setFeedURL = (feed: NativeUpdater["feed"]) => void (this.feed = feed);
  readonly checkForUpdates = () => void this.fetchApp();
  readonly quitAndInstall = () => void (this.installed = this.fetched);
  private async fetchApp() {
    try {
      const { url } = (await (await fetch(this.feed!.url, this.feed!)).json()) as { url: string };
      this.fetched = await (await fetch(url)).text();
      this.emit("update-downloaded");
    } catch (error) {
      this.emit("error", error);
    }
  }
}

let native: NativeUpdater;
const electronPath = requireFromUpdater.resolve("electron");
const electronBefore = require.cache[electronPath];

const { HttpExecutor, configureRequestOptions } = requireFromUpdater("builder-util-runtime");
class NodeHttpExecutor extends HttpExecutor {
  createRequest(options: Http.RequestOptions, callback: (response: Http.IncomingMessage) => void) {
    return Http.request(options, callback);
  }
  async download(url: URL, destination: string, options: any) {
    if (diskFull) {
      await FS.writeFile(destination, "half of the app");
      throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
    }
    if (deaf) {
      const gate = deaf;
      await new Promise<void>((resolve) => (gate.finish = resolve));
      return FS.writeFile(destination, bytesOf(release.version));
    }
    return options.cancellationToken.createPromise(
      (resolve: (path: string) => void, reject: (error: Error) => void, onCancel: unknown) => {
        const request = configureRequestOptions({
          protocol: url.protocol,
          hostname: url.hostname,
          port: url.port,
          path: url.pathname,
          headers: options.headers,
        });
        const callback = (error: Error | null) => (error ? reject(error) : resolve(destination));
        this["doDownload"](request, { destination, options, onCancel, callback }, 0);
      },
    );
  }
}

/** What a test makes of a download: the disk fills up, or a cancel changes nothing. */
let diskFull = false;
let deaf: { finish: () => void } | null = null;

interface Release {
  readonly version: string;
  /** The connection drops after half of the file. */
  broken?: boolean;
  /** Half of the file comes, then nothing. */
  stalled?: boolean;
  /** The whole length comes, but it isn't the file the feed promised. */
  spoiled?: boolean;
}

const bytesOf = (version: string) => `app ${version} `.repeat(20_000);

let home: string;
let server: Http.Server;
let release: Release;
let requested: string[];

beforeEach(async () => {
  home = await FS.mkdtemp(Path.join(OS.tmpdir(), "uno-update-"));
  requested = [];
  diskFull = false;
  deaf = null;
  native = new NativeUpdater();
  require.cache[electronPath] = {
    id: electronPath,
    filename: electronPath,
    loaded: true,
    exports: { autoUpdater: native },
  } as unknown as NodeJS.Module;
  server = Http.createServer((request, response) => {
    const { pathname } = new URL(request.url!, "http://x");
    if (pathname.endsWith(".yml")) {
      const sha512 = createHash("sha512").update(bytesOf(release.version)).digest("base64");
      // One name for every version, as our releases have.
      const file = `Uno-Work.${pathname.includes("mac") ? "zip" : "exe"}`;
      const size = bytesOf(release.version).length;
      return response.end(
        `version: ${release.version}\nfiles:\n  - url: ${file}\n    sha512: ${sha512}\n    size: ${size}\npath: ${file}\nsha512: ${sha512}\n`,
      );
    }
    requested.push(pathname);
    const body = release.spoiled
      ? bytesOf(release.version).replaceAll("app", "???")
      : bytesOf(release.version);
    response.writeHead(200, { "content-length": body.length });
    if (!release.broken && !release.stalled) return response.end(body);
    response.write(body.slice(0, body.length / 2), () => {
      if (release.broken) setTimeout(() => response.destroy(), 20);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
});

afterEach(async () => {
  server.closeAllConnections();
  server.close();
  if (electronBefore) require.cache[electronPath] = electronBefore;
  else delete require.cache[electronPath];
  await FS.rm(home, { recursive: true, force: true });
});

type TestUpdater = AppUpdater & {
  readonly installerPath: string | null;
  readonly downloadedUpdateHelper: { readonly cacheDir: string };
  readonly server?: Http.Server;
};

/** An app that was just started: 0.0.239 runs. */
async function startApp(platform: "darwin" | "win32"): Promise<TestUpdater> {
  const file = platform === "darwin" ? "MacUpdater" : "NsisUpdater";
  const Updater = requireFromUpdater(`./${file}.js`)[file];
  const config = Path.join(home, "app-update.yml");
  await FS.writeFile(config, "updaterCacheDirName: work-updater\n");
  const updater = new Updater(null, {
    version: "0.0.239",
    name: "Work",
    isPackaged: true,
    appUpdateConfigPath: config,
    userDataPath: home,
    baseCachePath: home,
    whenReady: () => Promise.resolve(),
    quit: vi.fn(),
    relaunch: vi.fn(),
    onQuit: vi.fn(),
  });
  updater.httpExecutor = new NodeHttpExecutor();
  updater._testOnlyOptions = { platform };
  updater._testOnlyOptions.isUseDifferentialDownload = false;
  updater.logger = null;
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.disableWebInstaller = true;
  updater.on("error", () => undefined);
  updater.setFeedURL({
    provider: "generic",
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  });
  return updater;
}

async function getReady(updater: AppUpdater, version: string) {
  release = { version };
  await updater.checkForUpdates();
  await updater.downloadUpdate();
}

async function replaceWith(updater: AppUpdater, next: Release) {
  release = next;
  const found = await updater.checkForUpdates();
  return replaceReadyUpdate(updater, next.version, found!.cancellationToken!);
}

/** What a restart installs. */
async function restart(updater: TestUpdater, platform: "darwin" | "win32"): Promise<string> {
  if (platform === "win32") return FS.readFile(updater.installerPath!, "utf8");
  native.installed = null;
  updater.quitAndInstall();
  await vi.waitFor(() => expect(native.installed).not.toBeNull());
  updater.server?.close();
  return native.installed!;
}

/** The versions whose whole file lies in the updater's cache. */
async function versionsOnDisk(): Promise<ReadonlyArray<string>> {
  const cache = Path.join(home, "work-updater");
  const found = new Set<string>();
  for (const name of await FS.readdir(cache, { recursive: true })) {
    const text = await FS.readFile(Path.join(cache, name), "utf8").catch(() => "");
    const version = /^app (\S+) /.exec(text)?.[1];
    if (version && text === bytesOf(version)) found.add(version);
  }
  return [...found].toSorted();
}

const nextFolders = async () =>
  (await FS.readdir(Path.join(home, "work-updater"))).filter((name) => name.startsWith("next-"));

describe.each(["darwin", "win32"] as const)("a newer version over a ready one, %s", (platform) => {
  it("shows why: the updater alone loses the ready one when the newer breaks off", async () => {
    const updater = await startApp(platform);
    await getReady(updater, "0.0.240");
    release = { version: "0.0.242", broken: true };
    await updater.checkForUpdates();
    await expect(updater.downloadUpdate()).rejects.toThrow();
    await expect(FS.readdir(Path.join(home, "work-updater", "pending"))).resolves.toEqual([]);
    updater.server?.close();
  });

  it("installs the newer one once it is downloaded", async () => {
    const updater = await startApp(platform);
    await getReady(updater, "0.0.240");
    const downloaded = vi.fn();
    updater.on("update-downloaded", downloaded);
    await (
      await replaceWith(updater, { version: "0.0.242" })
    ).done;
    expect(downloaded).toHaveBeenCalledTimes(1);
    expect(downloaded.mock.calls[0]![0].version).toBe("0.0.242");
    expect(await restart(updater, platform)).toBe(bytesOf("0.0.242"));
  });

  it("installs the ready one after the newer broke off, and tries again", async () => {
    const updater = await startApp(platform);
    await getReady(updater, "0.0.240");
    const { done } = await replaceWith(updater, { version: "0.0.242", broken: true });
    await expect(done).rejects.toThrow();
    expect(await nextFolders()).toEqual([]);
    expect(await restart(updater, platform)).toBe(bytesOf("0.0.240"));
    await (
      await replaceWith(updater, { version: "0.0.242" })
    ).done;
    expect(updater.downloadedUpdateHelper.cacheDir).toContain("next-0.0.242");
    updater.server?.close();
  });

  it("installs the ready one after the newer came spoiled", async () => {
    const updater = await startApp(platform);
    await getReady(updater, "0.0.240");
    const { done } = await replaceWith(updater, { version: "0.0.242", spoiled: true });
    await expect(done).rejects.toThrow("checksum mismatch");
    expect(await nextFolders()).toEqual([]);
    expect(await restart(updater, platform)).toBe(bytesOf("0.0.240"));
  });

  it("installs the ready one after the disk got full", async () => {
    const updater = await startApp(platform);
    await getReady(updater, "0.0.240");
    diskFull = true;
    const { done } = await replaceWith(updater, { version: "0.0.242" });
    await expect(done).rejects.toThrow("ENOSPC");
    // The half that was written makes no trouble for the next try.
    expect(await nextFolders()).toEqual([]);
    expect(await restart(updater, platform)).toBe(bytesOf("0.0.240"));
  });

  it("installs the ready one when the restart comes in the middle of the download", async () => {
    const updater = await startApp(platform);
    await getReady(updater, "0.0.240");
    const replacement = await replaceWith(updater, { version: "0.0.242", stalled: true });
    const outcome = expect(replacement.done).rejects.toThrow("cancelled");
    await vi.waitFor(() => expect(requested).toHaveLength(2));
    const asked = Date.now();
    await replacement.stop();
    expect(Date.now() - asked).toBeLessThan(1_000);
    await outcome;
    expect(await restart(updater, platform)).toBe(bytesOf("0.0.240"));
  });

  it("doesn't let a download that ignores the cancel hold the restart", async () => {
    const updater = await startApp(platform);
    await getReady(updater, "0.0.240");
    const downloaded = vi.fn();
    const failed = vi.fn();
    updater.on("update-downloaded", downloaded);
    updater.on("error", failed);
    deaf = { finish: () => undefined };
    const gate = deaf;
    const replacement = await replaceWith(updater, { version: "0.0.242" });
    const outcome = expect(replacement.done).rejects.toThrow("cancelled");
    await vi.waitFor(() => expect(updater.downloadedUpdateHelper.cacheDir).toContain("next-"));
    const asked = Date.now();
    await replacement.stop(100);
    expect(Date.now() - asked).toBeLessThan(1_000);
    expect(await restart(updater, platform)).toBe(bytesOf("0.0.240"));
    // It comes after all: too late to become the update or to spoil the restart.
    gate.finish();
    await outcome;
    expect(downloaded).not.toHaveBeenCalled();
    expect(failed).not.toHaveBeenCalled();
    expect(await nextFolders()).toEqual([]);
    expect(await versionsOnDisk()).toEqual(["0.0.240"]);
  });

  it("stops at once when nothing has begun", async () => {
    const updater = await startApp(platform);
    await getReady(updater, "0.0.240");
    const replacement = await replaceWith(updater, { version: "0.0.242" });
    const outcome = expect(replacement.done).rejects.toThrow("cancelled");
    await replacement.stop();
    await outcome;
    expect(await restart(updater, platform)).toBe(bytesOf("0.0.240"));
  });

  it("replaces a replacement and keeps one version on the disk", async () => {
    const updater = await startApp(platform);
    await getReady(updater, "0.0.240");
    await (
      await replaceWith(updater, { version: "0.0.241" })
    ).done;
    await (
      await replaceWith(updater, { version: "0.0.242" })
    ).done;
    expect(await versionsOnDisk()).toEqual(["0.0.242"]);
    expect(await restart(updater, platform)).toBe(bytesOf("0.0.242"));
  });

  it("doesn't download the newer one again after a quit without a restart", async () => {
    const before = await startApp(platform);
    await getReady(before, "0.0.240");
    await (
      await replaceWith(before, { version: "0.0.242" })
    ).done;
    before.server?.close();
    const downloads = requested.length;

    const updater = await startApp(platform);
    await removeReplacementLeftovers(updater);
    expect(await nextFolders()).toEqual([]);
    await getReady(updater, "0.0.242");
    expect(requested.length).toBe(downloads);
    expect(await restart(updater, platform)).toBe(bytesOf("0.0.242"));
  });

  it("finds both whole after the app was killed in the middle of the download", async () => {
    const killed = await startApp(platform);
    await getReady(killed, "0.0.240");
    const { done } = await replaceWith(killed, { version: "0.0.242", stalled: true });
    done.catch(() => undefined);
    await vi.waitFor(() => expect(requested).toHaveLength(2));

    const updater = await startApp(platform);
    await removeReplacementLeftovers(updater);
    expect(await versionsOnDisk()).toEqual(["0.0.240"]);
    // The ready one is still good...
    await getReady(updater, "0.0.240");
    expect(requested).toHaveLength(2);
    // ...and the newer comes from the start.
    await getReady(updater, "0.0.242");
    expect(await restart(updater, platform)).toBe(bytesOf("0.0.242"));
    killed.server?.close();
  });
});

it("on a Mac installs the newer one even if Squirrel had prepared the older", async () => {
  const updater = await startApp("darwin");
  await getReady(updater, "0.0.240");
  // A restart that got as far as Squirrel, and the app went on running.
  expect(await restart(updater, "darwin")).toBe(bytesOf("0.0.240"));
  await (
    await replaceWith(updater, { version: "0.0.242" })
  ).done;
  expect(await restart(updater, "darwin")).toBe(bytesOf("0.0.242"));
});
