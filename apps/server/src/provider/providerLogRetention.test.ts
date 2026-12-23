import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  providerLogsToDelete,
  PROVIDER_LOGS_MAX_AGE_MS,
  sweepProviderLogs,
} from "./providerLogRetention.ts";

const HOUR = 3_600_000;
const NOW = 100 * 24 * HOUR;
const file = (name: string, bytes: number, ageHours: number) => ({
  name,
  bytes,
  modifiedAtMs: NOW - ageHours * HOUR,
});
const limits = { maxBytes: 100, maxAgeMs: PROVIDER_LOGS_MAX_AGE_MS };

describe("providerLogsToDelete", () => {
  it("keeps everything while the folder is small and recent", () => {
    expect(
      providerLogsToDelete([file("a.log", 50, 2), file("b.log.1", 50, 5)], NOW, limits),
    ).toEqual([]);
  });

  it("drops the oldest first, only as many as needed", () => {
    const files = [file("new.log", 60, 2), file("old.log.2", 60, 9), file("mid.log.1", 40, 5)];
    expect(providerLogsToDelete(files, NOW, limits)).toEqual(["old.log.2"]);
  });

  it("drops what is too old even in a small folder", () => {
    expect(providerLogsToDelete([file("a.log", 1, 15 * 24)], NOW, limits)).toEqual(["a.log"]);
  });

  it("keeps the older parts of a log in use: they are being renamed", () => {
    const files = [file("live.log", 60, 0.5), file("live.log.1", 60, 20 * 24), file("b.log", 9, 3)];
    expect(providerLogsToDelete(files, NOW, limits)).toEqual(["b.log"]);
  });

  it("never touches a log in use or a file that is not a log", () => {
    const files = [file("live.log", 500, 0.5), file("notes.txt", 500, 99 * 24)];
    expect(providerLogsToDelete(files, NOW, limits)).toEqual([]);
  });
});

describe("sweepProviderLogs", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "uno-provider-logs-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("removes old logs from disk and leaves the rest", async () => {
    for (const name of ["old.log.3", "live.log", "notes.txt"]) {
      fs.writeFileSync(path.join(dir, name), "x");
    }
    const old = new Date(Date.now() - PROVIDER_LOGS_MAX_AGE_MS - HOUR);
    fs.utimesSync(path.join(dir, "old.log.3"), old, old);
    fs.utimesSync(path.join(dir, "notes.txt"), old, old);
    expect(await sweepProviderLogs(dir)).toBe(1);
    expect(fs.readdirSync(dir).toSorted()).toEqual(["live.log", "notes.txt"]);
  });

  it("is quiet when the folder is not there", async () => {
    expect(await sweepProviderLogs(path.join(dir, "nope"))).toBe(0);
  });
});
