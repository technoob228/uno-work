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

import { downloadBesideReadyUpdate, removeReplacementLeftovers } from "./updateReplacement.ts";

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

interface Release {
  readonly version: string;
  /** The connection drops after half of the file. */
  broken?: boolean;
  /** Half of the file comes, then nothing. */
  stalled?: boolean;
}

const bytesOf = (version: string) => `app ${version} `.repeat(20_000);

let home: string;
let server: Http.Server;
let release: Release;
let requested: string[];

beforeEach(async () => {
  home = await FS.mkdtemp(Path.join(OS.tmpdir(), "uno-update-"));
  requested = [];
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
      const file = `Work-${release.version}.${pathname.includes("mac") ? "zip" : "exe"}`;
      const size = bytesOf(release.version).length;
      return response.end(
        `version: ${release.version}\nfiles:\n  - url: ${file}\n    sha512: ${sha512}\n    size: ${size}\npath: ${file}\nsha512: ${sha512}\n`,
      );
    }
    requested.push(pathname);
    const body = bytesOf(release.version);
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
  return {
    token: found!.cancellationToken!,
    done: downloadBesideReadyUpdate(updater, next.version, found!.cancellationToken),
  };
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

const cacheFiles = async () =>
  (await FS.readdir(Path.join(home, "work-updater"), { recursive: true })).toSorted();

describe.each(["darwin", "win32"] as const)("a newer version over a ready one, %s", (platform) => {
  it("shows why: the updater alone loses the ready one when the newer breaks off", async () => {
    const updater = await startApp(platform);
    await getReady(updater, "0.0.240");
    release = { version: "0.0.242", broken: true };
    await updater.checkForUpdates();
    await expect(updater.downloadUpdate()).rejects.toThrow();
    expect((await cacheFiles()).filter((name) => name.includes("0.0.240"))).toEqual([]);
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
    expect((await cacheFiles()).filter((name) => name.startsWith("next-"))).toEqual([]);
    expect(await restart(updater, platform)).toBe(bytesOf("0.0.240"));
    await (
      await replaceWith(updater, { version: "0.0.242" })
    ).done;
    expect(updater.downloadedUpdateHelper.cacheDir).toContain("next-0.0.242");
    updater.server?.close();
  });

  it("installs the ready one when the restart comes in the middle of the download", async () => {
    const updater = await startApp(platform);
    await getReady(updater, "0.0.240");
    const { token, done } = await replaceWith(updater, { version: "0.0.242", stalled: true });
    const outcome = expect(done).rejects.toThrow("cancelled");
    await vi.waitFor(() => expect(requested.at(-1)).toContain("0.0.242"));
    token.cancel();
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
    const files = await cacheFiles();
    expect(files.filter((name) => /0\.0\.24[01]/.test(name))).toEqual([]);
    expect(await restart(updater, platform)).toBe(bytesOf("0.0.242"));
  });

  it("doesn't download the newer one again after a quit without a restart", async () => {
    const before = await startApp(platform);
    await getReady(before, "0.0.240");
    await (
      await replaceWith(before, { version: "0.0.242" })
    ).done;
    before.removeAllListeners();
    const downloads = requested.length;

    const updater = await startApp(platform);
    await removeReplacementLeftovers(updater);
    expect((await cacheFiles()).filter((name) => name.startsWith("next-"))).toEqual([]);
    await getReady(updater, "0.0.242");
    expect(requested.length).toBe(downloads);
    expect(await restart(updater, platform)).toBe(bytesOf("0.0.242"));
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
