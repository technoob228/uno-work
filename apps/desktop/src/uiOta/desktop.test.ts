import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  pageIsFromUiDir,
  pointUiCurrent,
  readUiOtaState,
  recordUiLoad,
  uiCurrentTarget,
} from "./cache.ts";
import {
  checkForUiUpdate,
  consumeUiSafeModeRequest,
  readCappedBody,
  reloadIdleWindow,
  requestUiSafeModeOnNextLaunch,
} from "./desktop.ts";
import { uiPublicKeysConfigured } from "./keys.ts";

const dirs: string[] = [];
function tmp(): string {
  const d = FS.mkdtempSync(Path.join(OS.tmpdir(), "ui-ota-desktop-"));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) FS.rmSync(d, { recursive: true, force: true });
});
const log = () => {};

describe("recordUiLoad", () => {
  it("condemns an unproven version only after two failed loads in a row", () => {
    const root = tmp();
    expect(recordUiLoad(root, 20261221120000, false)).toBe("retry");
    expect(readUiOtaState(root).bad).toEqual([]);
    expect(recordUiLoad(root, 20261221120000, false)).toBe("bad");
    expect(readUiOtaState(root).bad).toContain(20261221120000);
  });

  it("a mount resets the streak, and a proven version is never condemned", () => {
    const root = tmp();
    expect(recordUiLoad(root, 20261221120000, false)).toBe("retry");
    expect(recordUiLoad(root, 20261221120000, true)).toBe("proven");
    expect(recordUiLoad(root, 20261221120000, false)).toBe("ignored");
    expect(recordUiLoad(root, 20261221120000, false)).toBe("ignored");
    expect(readUiOtaState(root).bad).toEqual([]);
  });
});

describe("pointUiCurrent", () => {
  it("swaps the pointer the daemon serves from", () => {
    const root = tmp();
    const a = tmp();
    const b = tmp();
    FS.writeFileSync(Path.join(a, "index.html"), "a");
    FS.writeFileSync(Path.join(b, "index.html"), "b");
    const link = pointUiCurrent(root, a);
    expect(FS.readFileSync(Path.join(link, "index.html"), "utf8")).toBe("a");
    pointUiCurrent(root, b);
    expect(FS.readFileSync(Path.join(link, "index.html"), "utf8")).toBe("b");
    expect(uiCurrentTarget(root)).toBe(Path.resolve(b));
    expect(FS.readdirSync(root).filter((n) => n.startsWith("current.new"))).toEqual([]);
  });

  it("built-in UI removes the pointer (never a link into app.asar)", () => {
    const root = tmp();
    const a = tmp();
    FS.writeFileSync(Path.join(a, "index.html"), "a");
    const link = pointUiCurrent(root, a);
    pointUiCurrent(root, null);
    expect(FS.existsSync(link)).toBe(false);
    expect(uiCurrentTarget(root)).toBeNull();
    pointUiCurrent(root, null);
    pointUiCurrent(root, a);
    expect(FS.readFileSync(Path.join(link, "index.html"), "utf8")).toBe("a");
  });
});

describe("pageIsFromUiDir", () => {
  it("matches the page's entry script against the version's index.html", () => {
    const dir = tmp();
    FS.writeFileSync(
      Path.join(dir, "index.html"),
      '<script type="module" src="/assets2/index-NEW123.js"></script>',
    );
    expect(pageIsFromUiDir(dir, "/assets2/index-NEW123.js")).toBe(true);
    expect(pageIsFromUiDir(dir, "/assets2/index-OLD999.js")).toBe(false);
    expect(pageIsFromUiDir(dir, "")).toBe(true);
    expect(pageIsFromUiDir(tmp(), "/assets2/index-NEW123.js")).toBe(true);
  });
});

describe("safe mode", () => {
  it("is requested by flag or by a one-shot file", () => {
    const root = tmp();
    expect(consumeUiSafeModeRequest(root, ["x"])).toBe(false);
    expect(consumeUiSafeModeRequest(root, ["x", "--safe-mode"])).toBe(true);
    requestUiSafeModeOnNextLaunch(root);
    expect(consumeUiSafeModeRequest(root, [])).toBe(true);
    expect(consumeUiSafeModeRequest(root, [])).toBe(false);
  });
});

describe("readCappedBody", () => {
  it("refuses bodies over the cap, declared or streamed", async () => {
    await expect(
      readCappedBody(new Response("x".repeat(10), { headers: { "content-length": "10" } }), 5),
    ).rejects.toThrow(/larger/);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < 4; i += 1) controller.enqueue(new Uint8Array(4));
        controller.close();
      },
    });
    await expect(readCappedBody(new Response(stream), 10)).rejects.toThrow(/larger/);
    expect((await readCappedBody(new Response("abc"), 10)).length).toBe(3);
  });
});

describe("checkForUiUpdate", () => {
  const base = (root: string) => ({
    root,
    current: { source: "builtin" as const, dir: root, serial: 0, skipped: [] },
    env: { shellVersion: "0.0.217", serverVersion: "0.0.217" },
    manifestUrl: "https://console.test/api/v1/work/ui/manifest",
    authToken: "tok",
    blobUrl: (sha: string) => `https://console.test/ui/blobs/${sha}`,
    log,
  });
  const json = (status: number, body: unknown) =>
    new Response(typeof body === "string" ? body : JSON.stringify(body), { status });

  it("does nothing for the builtin channel, errors, garbage or no account — and never throws", async () => {
    const root = tmp();
    for (const res of [
      json(200, { channel: "builtin" }),
      json(404, {}),
      json(200, "nope"),
      json(200, { channel: "early", manifest: "e30=" }),
    ]) {
      const fetch = vi.fn(async (url: string) => {
        if (url.includes("/ui/blobs/")) throw new Error("must not download");
        return res;
      });
      await expect(checkForUiUpdate({ ...base(root), fetch })).resolves.toBeNull();
    }
    const offline = vi.fn(async () => {
      throw new Error("offline");
    });
    await expect(checkForUiUpdate({ ...base(root), fetch: offline })).resolves.toBeNull();
    const never = vi.fn();
    await expect(
      checkForUiUpdate({ ...base(root), authToken: null, fetch: never }),
    ).resolves.toBeNull();
    expect(never).not.toHaveBeenCalled();
  });

  it("refuses a manifest not signed by the built-in keys, before any download", async () => {
    expect(uiPublicKeysConfigured()).toBe(true);
    const root = tmp();
    const fetch = vi.fn(async (url: string) => {
      if (url.includes("/ui/blobs/")) throw new Error("must not download");
      return json(200, {
        channel: "early",
        manifest: "e30=",
        sig_slhdsa: "AA==",
        sig_ed25519: "AA==",
      });
    });
    await expect(checkForUiUpdate({ ...base(root), fetch })).resolves.toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("reloadIdleWindow", () => {
  /** A window whose page answers `answer` to "would a reload lose something?". */
  function idleWindow(answer: () => Promise<unknown>) {
    const reload = vi.fn<() => void>();
    const window = {
      isDestroyed: () => false,
      webContents: { reload, executeJavaScript: answer },
    };
    return { window, reload };
  }
  const nothingElse = { saveDrafts: async () => undefined, stillWaiting: () => true };

  it("shows the new interface when the page has nothing to lose", async () => {
    const { window, reload } = idleWindow(async () => false);
    expect(await reloadIdleWindow({ window, ...nothingElse })).toBe(true);
    expect(reload).toHaveBeenCalledOnce();
  });

  // The person records their screen in another app: this window looks idle.
  it.each<[string, () => Promise<unknown>]>([
    ["a recording, a dictation or an unsent file is in it", async () => true],
    ["the page doesn't know the question", async () => undefined],
    ["the page can't answer", () => Promise.reject(new Error("gone"))],
  ])("leaves the page alone when %s", async (_what, answer) => {
    const { window, reload } = idleWindow(answer);
    expect(await reloadIdleWindow({ window, ...nothingElse })).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it("asks again after the drafts are saved: a recording may have started", async () => {
    let recording = false;
    const { window, reload } = idleWindow(async () => recording);
    await reloadIdleWindow({
      window,
      stillWaiting: () => true,
      saveDrafts: async () => {
        recording = true;
      },
    });
    expect(reload).not.toHaveBeenCalled();
  });
});
