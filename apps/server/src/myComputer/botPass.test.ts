import { chmodSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { makeBotPasses, PASS, PASS_TTL_MS } from "./botPass.ts";

let stateDir: string;

beforeEach(() => {
  stateDir = mkdtempSync(path.join(os.tmpdir(), "bot-pass-test-"));
});

afterEach(async () => {
  await rm(stateDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
});

describe("botPass", () => {
  it("issues a random unomac_ pass, stores only its hash (0600), and survives restart", async () => {
    let now = 1_000_000;
    const passes = makeBotPasses(stateDir, () => now);
    const { pass, expiresAt } = await passes.make({
      botId: "helper",
      botName: "Helper",
      computerId: "7",
      folders: ["~/projects"],
    });
    expect(PASS.test(pass)).toBe(true);
    expect(expiresAt).toBe(now + PASS_TTL_MS);

    const file = path.join(stateDir, "my-computer", "bot-passes.json");
    const raw = readFileSync(file, "utf8");
    // Plaintext pass is never written to disk; only its hash is kept.
    expect(raw).not.toContain(pass);
    expect(raw).not.toContain("unomac_");
    if (process.platform !== "win32") {
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
    }

    const reloaded = makeBotPasses(stateDir, () => now);
    const found = await reloaded.read(pass);
    expect(found).toMatchObject({
      botId: "helper",
      botName: "Helper",
      computerId: "7",
      folders: ["~/projects"],
      expiresAt,
    });
    expect(typeof found?.id).toBe("string");
  });

  it("refuses forged, malformed, wrong, and expired passes", async () => {
    let now = 10_000;
    const passes = makeBotPasses(stateDir, () => now);
    const { pass } = await passes.make({
      botId: "bot-a",
      botName: "Bot A",
      computerId: "7",
      folders: ["~/projects"],
    });

    // Forged / malformed
    expect(await passes.read("")).toBeNull();
    expect(await passes.read("not-a-pass")).toBeNull();
    expect(await passes.read(`unomac_${"a".repeat(43)}`)).toBeNull();
    expect(await passes.read(`${pass}x`)).toBeNull();
    expect(await passes.read(pass.slice(0, -1))).toBeNull();

    // Valid before TTL
    now += PASS_TTL_MS - 1;
    expect(await passes.read(pass)).not.toBeNull();

    // Expired at TTL
    now += 1;
    expect(await passes.read(pass)).toBeNull();
  });

  it("gives distinct ids to passes of different bots", async () => {
    const passes = makeBotPasses(stateDir);
    const a = await passes.make({
      botId: "bot-a",
      botName: "Bot A",
      computerId: "7",
      folders: ["~/projects"],
    });
    const b = await passes.make({
      botId: "bot-b",
      botName: "Bot B",
      computerId: "7",
      folders: ["~/projects"],
    });
    expect(a.pass).not.toBe(b.pass);
    const readA = await passes.read(a.pass);
    const readB = await passes.read(b.pass);
    expect(readA?.id).not.toBe(readB?.id);
    expect(readA?.botId).toBe("bot-a");
    expect(readB?.botId).toBe("bot-b");
  });

  it("recovers safely from corrupted bot-passes.json contents", async () => {
    const dir = path.join(stateDir, "my-computer");
    const file = path.join(dir, "bot-passes.json");
    mkdirSync(dir, { recursive: true, mode: 0o700 });

    for (const bad of ["{not-json", "null", "[]", '"str"', "123", '{"k":{"id":1}}']) {
      writeFileSync(file, bad, { mode: 0o600 });
      const passes = makeBotPasses(stateDir);
      expect(await passes.read(`unomac_${"a".repeat(43)}`)).toBeNull();
      const issued = await passes.make({
        botId: "bot-ok",
        botName: "Bot OK",
        computerId: "7",
        folders: ["~/projects"],
      });
      expect((await passes.read(issued.pass))?.botId).toBe("bot-ok");
    }
  });

  it("preserves all passes issued concurrently and enforces 0600 permissions", async () => {
    const dir = path.join(stateDir, "my-computer");
    const file = path.join(dir, "bot-passes.json");
    mkdirSync(dir, { recursive: true, mode: 0o755 });
    writeFileSync(file, "{}\n", { mode: 0o644 });
    writeFileSync(`${file}.tmp`, "stale", { mode: 0o644 });
    if (process.platform !== "win32") {
      chmodSync(dir, 0o755);
      chmodSync(file, 0o644);
      chmodSync(`${file}.tmp`, 0o644);
    }

    const passes = makeBotPasses(stateDir);
    const issued = await Promise.all(
      Array.from({ length: 8 }, (_, idx) =>
        passes.make({
          botId: `bot-${idx}`,
          botName: `Bot ${idx}`,
          computerId: "7",
          folders: ["~/projects"],
        }),
      ),
    );

    if (process.platform !== "win32") {
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(dir).mode & 0o777).toBe(0o700);
    }

    const reloaded = makeBotPasses(stateDir);
    for (let idx = 0; idx < issued.length; idx += 1) {
      const found = await reloaded.read(issued[idx]!.pass);
      expect(found?.botId).toBe(`bot-${idx}`);
    }
  });
});
