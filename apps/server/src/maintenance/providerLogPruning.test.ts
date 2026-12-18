import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { listCleanableProviderLogs, pruneProviderLogs } from "./providerLogPruning.ts";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "uno-provider-logs-"));
  dirs.push(dir);
  return dir;
}

function writeAgedFile(dir: string, name: string, bytes: number, mtimeMs: number): string {
  const filePath = path.join(dir, name);
  writeFileSync(filePath, Buffer.alloc(bytes, "a"));
  const date = new Date(mtimeMs);
  utimesSync(filePath, date, date);
  return filePath;
}

describe("providerLogPruning", () => {
  const NOW = Date.parse("2026-12-18T12:00:00.000Z");
  const HOUR = 60 * 60 * 1000;
  const DAY = 24 * HOUR;

  it("deletes files older than maxAgeMs and trims oldest files above maxTotalBytes", async () => {
    const dir = makeDir();
    const expired = writeAgedFile(dir, "old-thread.log", 1_000, NOW - 8 * DAY);
    const oldestWithinAge = writeAgedFile(dir, "mid-thread.log.1", 4_000, NOW - 3 * DAY);
    const newerWithinAge = writeAgedFile(dir, "mid-thread.log", 4_000, NOW - 1 * DAY);
    const active = writeAgedFile(dir, "active-thread.log", 3_000, NOW - 30_000);
    const nonLog = writeAgedFile(dir, "notes.txt", 9_000, NOW - 30 * DAY);

    const result = await pruneProviderLogs(dir, {
      now: NOW,
      maxAgeMs: 7 * DAY,
      maxTotalBytes: 8_000,
      activeGraceMs: 5 * 60 * 1000,
    });

    expect(result).toEqual({ removedFiles: 2, freedBytes: 5_000 });
    expect(existsSync(expired)).toBe(false);
    expect(existsSync(oldestWithinAge)).toBe(false);
    expect(existsSync(newerWithinAge)).toBe(true);
    expect(existsSync(active)).toBe(true);
    expect(existsSync(nonLog)).toBe(true);
  });

  it("never deletes an active current .log file even when over maxTotalBytes", async () => {
    const dir = makeDir();
    const active = writeAgedFile(dir, "active.log", 10_000, NOW - 10_000);
    const rotatedActive = writeAgedFile(dir, "active.log.1", 10_000, NOW - 10_000);

    const result = await pruneProviderLogs(dir, {
      now: NOW,
      maxTotalBytes: 5_000,
      activeGraceMs: 5 * 60 * 1000,
    });

    expect(result).toEqual({ removedFiles: 1, freedBytes: 10_000 });
    expect(existsSync(active)).toBe(true);
    expect(existsSync(rotatedActive)).toBe(false);
  });

  it("listCleanableProviderLogs selects rotated archives and logs older than 24h", async () => {
    const dir = makeDir();
    const rotated = writeAgedFile(dir, "a.log.1", 100, NOW - 1_000);
    const stale = writeAgedFile(dir, "b.log", 100, NOW - 25 * HOUR);
    const recent = writeAgedFile(dir, "c.log", 100, NOW - 2 * HOUR);

    const cleanable = await listCleanableProviderLogs(dir, { now: NOW });

    expect(cleanable.toSorted()).toEqual([rotated, stale].toSorted());
    expect(cleanable).not.toContain(recent);
  });
});
