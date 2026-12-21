import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { readUiOtaState } from "./cache.ts";
import {
  checkForUiUpdate,
  consumeUiSafeModeRequest,
  requestUiSafeModeOnNextLaunch,
  UiHealthWatch,
} from "./desktop.ts";
import { uiPublicKeysConfigured } from "./keys.ts";

const dirs: string[] = [];
function tmp(): string {
  const d = FS.mkdtempSync(Path.join(OS.tmpdir(), "ui-ota-desktop-"));
  dirs.push(d);
  return d;
}
afterEach(() => {
  vi.useRealTimers();
  for (const d of dirs.splice(0)) FS.rmSync(d, { recursive: true, force: true });
});

const cached = (root: string) => ({
  source: "cache" as const,
  dir: Path.join(root, "versions", "20261221120000"),
  serial: 20261221120000,
  skipped: [],
});
const log = () => {};

describe("UiHealthWatch", () => {
  it("marks a cached UI bad when content-ready does not come in 20 s", () => {
    vi.useFakeTimers();
    const root = tmp();
    const onBad = vi.fn();
    const watch = new UiHealthWatch({ root, choice: cached(root), onBad, log });
    vi.advanceTimersByTime(20_001);
    watch.dispose();
    expect(onBad).toHaveBeenCalledOnce();
    expect(readUiOtaState(root).bad).toContain(20261221120000);
  });

  it("is quiet after content-ready, and fails on two crashes in 10 minutes", () => {
    vi.useFakeTimers();
    const root = tmp();
    const onBad = vi.fn();
    const watch = new UiHealthWatch({ root, choice: cached(root), onBad, log });
    watch.contentReady();
    vi.advanceTimersByTime(60_000);
    expect(onBad).not.toHaveBeenCalled();
    watch.rendererGone(1_000);
    watch.rendererGone(1_000 + 11 * 60_000);
    expect(onBad).not.toHaveBeenCalled();
    watch.rendererGone(1_000 + 12 * 60_000);
    expect(onBad).toHaveBeenCalledOnce();
  });

  it("never acts on the built-in UI", () => {
    vi.useFakeTimers();
    const root = tmp();
    const onBad = vi.fn();
    const watch = new UiHealthWatch({
      root,
      choice: { source: "builtin", dir: root, serial: 0, skipped: [] },
      onBad,
      log,
    });
    vi.advanceTimersByTime(60_000);
    watch.rendererGone(1);
    watch.rendererGone(2);
    expect(onBad).not.toHaveBeenCalled();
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

describe("checkForUiUpdate", () => {
  const base = (root: string) => ({
    root,
    current: { source: "builtin" as const, dir: root, serial: 0, skipped: [] },
    env: { shellVersion: "0.0.217", serverVersion: "0.0.217" },
    blobUrl: (sha: string) => `https://console.test/ui/blobs/${sha}`,
    log,
  });

  it("does nothing for the builtin channel, errors or garbage — and never throws", async () => {
    const root = tmp();
    const fetch = vi.fn();
    for (const answer of [
      { status: 200, body: { channel: "builtin" } },
      { status: 404, body: null },
      { status: 200, body: "nope" },
      { status: 200, body: { channel: "early", manifest: "e30=" } },
    ]) {
      await expect(
        checkForUiUpdate({ ...base(root), fetchManifest: async () => answer, fetch }),
      ).resolves.toBeNull();
    }
    await expect(
      checkForUiUpdate({
        ...base(root),
        fetchManifest: async () => {
          throw new Error("offline");
        },
        fetch,
      }),
    ).resolves.toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses a signed-looking manifest when no keys are built in", async () => {
    expect(uiPublicKeysConfigured()).toBe(false);
    const root = tmp();
    const fetch = vi.fn();
    const result = await checkForUiUpdate({
      ...base(root),
      fetchManifest: async () => ({
        status: 200,
        body: { channel: "early", manifest: "e30=", sig_slhdsa: "AA==", sig_ed25519: "AA==" },
      }),
      fetch,
    });
    expect(result).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});
