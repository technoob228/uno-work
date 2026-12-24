import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildTar, buildZip } from "./botHandsArchive.testkit.ts";
import {
  BOT_PUT_CLEANUP_MARKER,
  BOT_PUT_COMMIT_MARKER,
  closedBotFilePath,
  makeBotHandsFiles,
} from "./botHandsFiles.ts";
import type { BotPass } from "./botPass.ts";
import { MAX_DATA_CHUNK_BYTES } from "./channel.ts";
import {
  answerTrustCheck,
  computerRow,
  isTrustCheck,
  startFakeConsole,
  type FakeConsole,
  type Frame,
} from "./fakeConsole.testkit.ts";
import { macSideOf } from "./macSideOf.ts";
import { createMyComputerCore, MAX_FILE_BYTES } from "./myComputerCore.ts";
import { myComputerShape, type MyComputerShape } from "./MyComputerService.ts";

let fake: FakeConsole;
let stateDir: string;
let fakeHome: string;
let localDir: string;
let shape: MyComputerShape;
let nowMs: number;
let macLogs: Array<string>;
let statOverride: ((p: string) => Frame | null) | null;
let onReadChunk: ((p: string, offset: number) => Promise<void> | void) | null;
let onWriteChunk: ((p: string, append: boolean) => Promise<void> | void) | null;

const inner = (frame: Frame): Frame =>
  frame["v"] === 2 ? (JSON.parse(String(frame["p"])) as Frame) : frame;

const makePass = (overrides: Partial<BotPass> = {}): BotPass => ({
  id: "pass-files-1234",
  botId: "bot-a",
  botName: "Помощник",
  computerId: "7",
  folders: ["~/Downloads", "~/projects"],
  expiresAt: nowMs + 3_600_000,
  ...overrides,
});

const openComputer = (overrides: Frame = {}) => {
  fake.listing = {
    status: 200,
    body: {
      enabled: true,
      computers: [
        computerRow({
          id: 7,
          name: "Work Mac",
          os: "darwin",
          signedFrames: true,
          trustsThisBox: true,
          botExecEnabled: true,
          botAllowedFolders: ["~/Downloads", "~/projects"],
          ...overrides,
        }),
      ],
    },
  };
};

const hostState = (allow: boolean, stoppedAt?: string) =>
  JSON.stringify({
    v: 1,
    allow,
    active: 0,
    limit: 3,
    seenAt: "2026-12-24T00:00:00.000Z",
    app: "uno-work",
    ...(stoppedAt ? { stoppedAt } : {}),
  });

beforeEach(async () => {
  nowMs = 1_700_000_000_000;
  fake = await startFakeConsole();
  stateDir = mkdtempSync(path.join(os.tmpdir(), "bot-hands-files-state-"));
  fakeHome = realpathSync(mkdtempSync(path.join(os.tmpdir(), "bot-hands-files-home-")));
  localDir = mkdtempSync(path.join(os.tmpdir(), "bot-hands-files-local-"));

  mkdirSync(path.join(fakeHome, "Downloads"), { recursive: true });
  mkdirSync(path.join(fakeHome, "Documents"), { recursive: true });
  mkdirSync(path.join(fakeHome, "projects", "a", ".git", "hooks"), { recursive: true });
  mkdirSync(path.join(fakeHome, ".ssh"), { recursive: true });
  mkdirSync(path.join(fakeHome, "Library", "LaunchAgents"), { recursive: true });

  writeFileSync(path.join(fakeHome, ".ssh", "id_rsa"), "PRIVATE KEY");
  writeFileSync(path.join(fakeHome, "projects", "a", ".env"), "SECRET=1");
  writeFileSync(
    path.join(fakeHome, "Documents", "private.pdf"),
    Buffer.from([0x25, 0x50, 0x44, 0x46]),
  );
  symlinkSync(
    path.join(fakeHome, "Documents", "private.pdf"),
    path.join(fakeHome, "Downloads", "link-outside.pdf"),
  );
  symlinkSync(
    path.join(fakeHome, ".ssh", "id_rsa"),
    path.join(fakeHome, "Downloads", "link-key.bin"),
  );
  symlinkSync(path.join(fakeHome, ".zshrc"), path.join(fakeHome, "Downloads", "link-zshrc.txt"));

  macLogs = [];
  statOverride = null;
  onReadChunk = null;
  onWriteChunk = null;
  openComputer();

  fake.helper = (raw, reply) => {
    const frame = inner(raw);
    const op = frame["op"];
    if (op === "read" && String(frame["path"]).endsWith("chat-requests/state.json")) {
      if (fake.macState === null) {
        return reply({
          type: "error",
          code: "not_found",
          message: `No such file or folder: ${String(frame["path"])}`,
        });
      }
      const data = Buffer.from(fake.macState, "utf8");
      const offset = Number(frame["offset"] ?? 0);
      return reply({ type: "result", data: data.subarray(offset).toString("base64"), eof: true });
    }
    if (op === "write" && String(frame["path"]).endsWith("chat-requests/commands.jsonl")) {
      macLogs.push(Buffer.from(String(frame["data"] ?? ""), "base64").toString("utf8"));
      return reply({ type: "result" });
    }
    if (op === "info") return reply({ type: "result", os: "darwin", home: fakeHome });
    if (op === "exec" && isTrustCheck(frame)) {
      answerTrustCheck(frame, reply, fakeHome);
      return;
    }
    if (
      op === "exec" &&
      typeof frame["cmd"] === "string" &&
      (frame["cmd"].includes(BOT_PUT_COMMIT_MARKER) ||
        frame["cmd"].includes(BOT_PUT_CLEANUP_MARKER))
    ) {
      const res = spawnSync("/bin/sh", ["-c", frame["cmd"]], {
        env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: fakeHome },
      });
      reply({ type: "started" });
      if (res.stdout?.length)
        reply({ type: "out", stream: 1, data: res.stdout.toString("base64") });
      reply({ type: "exit", code: res.status ?? 1 });
      return;
    }
    if (op === "stat") {
      const target = String(frame["path"]);
      const custom = statOverride?.(target);
      if (custom) return reply(custom);
      try {
        const st = statSync(target);
        const kind = st.isFile() ? "file" : st.isDirectory() ? "dir" : "other";
        return reply({
          type: "result",
          exists: true,
          kind,
          size: st.size,
          mtime: st.mtime.toISOString(),
        });
      } catch {
        return reply({ type: "result", exists: false, kind: null, size: 0, mtime: null });
      }
    }
    if (op === "read") {
      const target = String(frame["path"]);
      const offset = Number(frame["offset"] ?? 0);
      const length = Number(frame["length"] ?? MAX_DATA_CHUNK_BYTES);
      void Promise.resolve(onReadChunk?.(target, offset)).then(() => {
        try {
          const all = readFileSync(target);
          const slice = all.subarray(offset, offset + length);
          reply({
            type: "result",
            data: slice.toString("base64"),
            eof: offset + slice.length >= all.length,
          });
        } catch (err) {
          reply({ type: "error", code: "not_found", message: String(err) });
        }
      });
      return;
    }
    if (op === "write") {
      const target = String(frame["path"]);
      const chunk = Buffer.from(String(frame["data"] ?? ""), "base64");
      const append = frame["append"] === true;
      void Promise.resolve(onWriteChunk?.(target, append)).then(() => {
        try {
          if (frame["mkdirs"] === true) {
            mkdirSync(path.dirname(target), { recursive: true });
          }
          if (append) {
            const prev = readFileSync(target);
            writeFileSync(target, Buffer.concat([prev, chunk]));
          } else {
            writeFileSync(target, chunk);
          }
          reply({ type: "result" });
        } catch (err) {
          reply({ type: "error", code: "io_error", message: String(err) });
        }
      });
      return;
    }
    reply({ type: "error", code: "unknown_op", message: `unexpected ${String(op)}` });
  };

  shape = myComputerShape(
    createMyComputerCore({
      token: async () => fake.token,
      boxId: async () => 42,
      baseUrl: () => fake.baseUrl,
      stateDir,
    }),
  );
});

afterEach(async () => {
  shape.core.closeAll();
  await fake.close();
  await rm(stateDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
  await rm(fakeHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
  await rm(localDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
});

const makeFiles = (accessCheckMs?: number) =>
  makeBotHandsFiles({
    api: shape,
    macSide: macSideOf(shape),
    now: () => nowMs,
    ...(accessCheckMs === undefined ? {} : { accessCheckMs }),
  });

describe("closedBotFilePath", () => {
  it("closes keys, .env, shell startup, git config/hooks, and launch agents in both directions", () => {
    const home = "/Users/misha";
    for (const closed of [
      "/Users/misha/.ssh/id_rsa",
      "/Users/misha/.ssh/authorized_keys",
      "/Users/misha/projects/a/.env",
      "/Users/misha/projects/a/.env.local",
      "/Users/misha/projects/a/server.pem",
      "/Users/misha/Library/LaunchAgents/com.evil.plist",
      "/Users/misha/.zshrc",
      "/Users/misha/.zshenv",
      "/Users/misha/.bashrc",
      "/Users/misha/.profile",
      "/Users/misha/.gitconfig",
      "/Users/misha/.config/git/config",
      "/Users/misha/.config/fish/config.fish",
      "/Users/misha/projects/a/.git/hooks/pre-commit",
      "/Users/misha/projects/a/.husky/pre-commit",
      "/Users/misha/projects/a/.vscode/tasks.json",
      "/dev/null",
      "/dev/zero",
    ]) {
      expect(closedBotFilePath(closed, home), closed).not.toBeNull();
    }

    for (const open of [
      "/Users/misha/Downloads/plan.pdf",
      "/Users/misha/Downloads/отчёт 2026.docx",
      "/Users/misha/Downloads/photo.png",
      "/Users/misha/projects/a/.env.example",
      "/Users/misha/projects/a/src/index.ts",
    ]) {
      expect(closedBotFilePath(open, home), open).toBeNull();
    }
  });
});

describe("botHandsFiles: get and put", () => {
  it("copies multi-chunk binary files byte-for-byte in both directions and logs to journal and Mac log", async () => {
    fake.macState = hostState(true);
    const files = makeFiles();
    const pass = makePass();

    // Multi-chunk binary (~450 KiB) with NULs and invalid UTF-8 bytes
    const binary = Buffer.concat([
      Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff, 0xfe, 0x80]),
      randomBytes(MAX_DATA_CHUNK_BYTES * 2 + 17_321),
    ]);
    const remoteGet = path.join(fakeHome, "Downloads", "план стратегии 2026.pdf");
    writeFileSync(remoteGet, binary);

    const got = await files.get(pass, { path: "~/Downloads/план стратегии 2026.pdf" });
    expect(got.state).toBe("done");
    if (got.state !== "done") return;
    try {
      expect(got.bytes).toBe(binary.length);
      expect(got.redacted).toBe(false);
      expect(readFileSync(got.tempFile).equals(binary)).toBe(true);
    } finally {
      await got.cleanup();
    }

    // Put the same binary back under a Cyrillic name with spaces
    const localSrc = path.join(localDir, "out.pdf");
    writeFileSync(localSrc, binary);
    const put = await files.put(pass, {
      path: "~/Downloads/итог стратегии 2026.pdf",
      localFile: localSrc,
      size: binary.length,
      force: false,
    });
    expect(put).toEqual({
      state: "done",
      path: "~/Downloads/итог стратегии 2026.pdf",
      bytes: binary.length,
    });
    expect(
      readFileSync(path.join(fakeHome, "Downloads", "итог стратегии 2026.pdf")).equals(binary),
    ).toBe(true);

    // Journal entries on cloud daemon + Mac log
    const activity = await shape.core.activity("7", 10);
    expect(
      activity.some(
        (e) =>
          e.kind === "read" &&
          e.threadTitle === "Bot “Помощник”" &&
          e.summary.includes("план стратегии 2026.pdf"),
      ),
    ).toBe(true);
    expect(
      activity.some(
        (e) =>
          e.kind === "write" &&
          e.threadTitle === "Bot “Помощник”" &&
          e.summary.includes("итог стратегии 2026.pdf"),
      ),
    ).toBe(true);
    const parsedMacLogs = macLogs.map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(
      parsedMacLogs.some((e) => e["kind"] === "read" && e["threadTitle"] === "Bot “Помощник”"),
    ).toBe(true);
    expect(
      parsedMacLogs.some((e) => e["kind"] === "write" && e["threadTitle"] === "Bot “Помощник”"),
    ).toBe(true);
  });

  it("handles 0-byte files in both directions", async () => {
    const files = makeFiles();
    const pass = makePass();
    writeFileSync(path.join(fakeHome, "Downloads", "empty.bin"), Buffer.alloc(0));

    const got = await files.get(pass, { path: "~/Downloads/empty.bin" });
    expect(got.state).toBe("done");
    if (got.state === "done") {
      expect(got.bytes).toBe(0);
      expect(readFileSync(got.tempFile).length).toBe(0);
      await got.cleanup();
    }

    const localEmpty = path.join(localDir, "empty-put.bin");
    writeFileSync(localEmpty, Buffer.alloc(0));
    const put = await files.put(pass, {
      path: "~/Downloads/empty-out.bin",
      localFile: localEmpty,
      size: 0,
      force: false,
    });
    expect(put).toEqual({ state: "done", path: "~/Downloads/empty-out.bin", bytes: 0 });
    expect(readFileSync(path.join(fakeHome, "Downloads", "empty-out.bin")).length).toBe(0);
  });

  it("redacts secrets in UTF-8 text files on get while leaving clean text untouched", async () => {
    const files = makeFiles();
    const pass = makePass();
    const apiKey = `sk-ant-api03-${"Ab12".repeat(12)}`;
    writeFileSync(
      path.join(fakeHome, "Downloads", "notes.txt"),
      `Plan notes\nkey=${apiKey}\nAll done here.\n`,
    );

    const got = await files.get(pass, { path: "~/Downloads/notes.txt" });
    expect(got.state).toBe("done");
    if (got.state === "done") {
      try {
        expect(got.redacted).toBe(true);
        const text = readFileSync(got.tempFile, "utf8");
        expect(text).toContain("Plan notes");
        expect(text).toContain("All done here.");
        expect(text).not.toContain(apiKey);
      } finally {
        await got.cleanup();
      }
    }

    // Clean UTF-8 text without secrets passes untouched
    const cleanText = "Привет, мир!\nСтрока 2.\n";
    writeFileSync(path.join(fakeHome, "Downloads", "clean.txt"), cleanText, "utf8");
    const gotClean = await files.get(pass, { path: "~/Downloads/clean.txt" });
    expect(gotClean.state).toBe("done");
    if (gotClean.state === "done") {
      try {
        expect(gotClean.redacted).toBe(false);
        expect(readFileSync(gotClean.tempFile, "utf8")).toBe(cleanText);
      } finally {
        await gotClean.cleanup();
      }
    }
  });

  it("refuses files over MAX_FILE_BYTES (50 MiB) on both get and put", async () => {
    const files = makeFiles();
    const pass = makePass();
    statOverride = () => ({ type: "result", exists: true, kind: "file", size: MAX_FILE_BYTES + 1 });

    const got = await files.get(pass, { path: "~/Downloads/huge.bin" });
    expect(got).toMatchObject({ state: "refused", status: 413 });

    const localTiny = path.join(localDir, "tiny.bin");
    writeFileSync(localTiny, "x");
    const put = await files.put(pass, {
      path: "~/Downloads/huge-out.bin",
      localFile: localTiny,
      size: MAX_FILE_BYTES + 1,
      force: false,
    });
    expect(put).toMatchObject({ state: "refused", status: 413 });
  });

  it("refuses symlinks outside open folders, symlinks to keys/startup files, and direct closed paths", async () => {
    // Open whole home to prove closed paths still block keys and startup files
    openComputer({ botAllowedFolders: ["~"] });
    const wholePass = makePass({ folders: ["~"] });
    const scopedPass = makePass({ folders: ["~/Downloads"] });
    const files = makeFiles();
    const localSrc = path.join(localDir, "payload.txt");
    writeFileSync(localSrc, "hello");

    // Outside open folders via symlink
    const outLink = await files.get(scopedPass, { path: "~/Downloads/link-outside.pdf" });
    expect(outLink).toMatchObject({ state: "refused", status: 403 });

    // Direct path outside open folders
    const directOut = await files.get(scopedPass, { path: "~/Documents/private.pdf" });
    expect(directOut).toMatchObject({ state: "refused", status: 403 });

    // Symlink to ~/.ssh/id_rsa
    const keyLink = await files.get(wholePass, { path: "~/Downloads/link-key.bin" });
    expect(keyLink).toMatchObject({ state: "refused", status: 403 });

    // Symlink to ~/.zshrc on put
    const zshLink = await files.put(wholePass, {
      path: "~/Downloads/link-zshrc.txt",
      localFile: localSrc,
      size: 5,
      force: true,
    });
    expect(zshLink).toMatchObject({ state: "refused", status: 403 });

    // Direct closed paths in both directions
    for (const closed of [
      "~/.ssh/authorized_keys",
      "~/projects/a/.env",
      "~/Library/LaunchAgents/com.test.plist",
      "~/.zshrc",
      "~/.gitconfig",
      "~/projects/a/.git/hooks/pre-commit",
    ]) {
      const putRes = await files.put(wholePass, {
        path: closed,
        localFile: localSrc,
        size: 5,
        force: true,
      });
      expect(putRes, `put ${closed}`).toMatchObject({ state: "refused", status: 403 });
    }
  });

  it("refuses folders and special files (device/socket) and prevents overwrite without force", async () => {
    const files = makeFiles();
    const pass = makePass();
    mkdirSync(path.join(fakeHome, "Downloads", "subdir"), { recursive: true });
    writeFileSync(path.join(fakeHome, "Downloads", "existing.txt"), "old");
    const localSrc = path.join(localDir, "new.txt");
    writeFileSync(localSrc, "new");

    // Folder instead of file
    expect(await files.get(pass, { path: "~/Downloads/subdir" })).toMatchObject({
      state: "refused",
      status: 403,
    });
    expect(
      await files.put(pass, {
        path: "~/Downloads/subdir",
        localFile: localSrc,
        size: 3,
        force: true,
      }),
    ).toMatchObject({ state: "refused", status: 403 });

    // Socket / device reported by helper stat
    statOverride = () => ({ type: "result", exists: true, kind: "other", size: 0 });
    expect(await files.get(pass, { path: "~/Downloads/sock" })).toMatchObject({
      state: "refused",
      status: 403,
    });
    statOverride = null;

    // Overwrite refused without --force, allowed with --force
    const noForce = await files.put(pass, {
      path: "~/Downloads/existing.txt",
      localFile: localSrc,
      size: 3,
      force: false,
    });
    expect(noForce).toMatchObject({ state: "refused", status: 409 });
    expect(readFileSync(path.join(fakeHome, "Downloads", "existing.txt"), "utf8")).toBe("old");

    const withForce = await files.put(pass, {
      path: "~/Downloads/existing.txt",
      localFile: localSrc,
      size: 3,
      force: true,
    });
    expect(withForce).toMatchObject({ state: "done", bytes: 3 });
    expect(readFileSync(path.join(fakeHome, "Downloads", "existing.txt"), "utf8")).toBe("new");
  });

  it("refuses expired pass and stops mid-transfer when the owner closes access", async () => {
    const files = makeFiles(15);
    const expired = makePass({ expiresAt: nowMs - 1 });
    writeFileSync(
      path.join(fakeHome, "Downloads", "a.bin"),
      randomBytes(MAX_DATA_CHUNK_BYTES * 2 + 10),
    );

    expect(await files.get(expired, { path: "~/Downloads/a.bin" })).toMatchObject({
      state: "refused",
      status: 403,
    });

    // Mid-transfer revocation on get: close computer to bots during chunk 1
    const pass = makePass();
    onReadChunk = async (_p, offset) => {
      if (offset === 0) {
        openComputer({ botExecEnabled: false });
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
    };
    const abortedGet = await files.get(pass, { path: "~/Downloads/a.bin" });
    expect(abortedGet).toMatchObject({ state: "refused", status: 403 });
    if (abortedGet.state === "refused") {
      expect(abortedGet.message).toMatch(/closed this computer to bots/i);
    }

    // Mid-transfer revocation on put: re-open, then close during chunk 1
    onReadChunk = null;
    openComputer({ botExecEnabled: true });
    const bigLocal = path.join(localDir, "big.bin");
    const bigData = randomBytes(MAX_DATA_CHUNK_BYTES * 2 + 10);
    writeFileSync(bigLocal, bigData);
    onWriteChunk = async (_p, append) => {
      if (!append) {
        openComputer({ botExecEnabled: false });
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
    };
    const abortedPut = await files.put(pass, {
      path: "~/Downloads/big-out.bin",
      localFile: bigLocal,
      size: bigData.length,
      force: true,
    });
    expect(abortedPut).toMatchObject({ state: "refused", status: 403 });
    if (abortedPut.state === "refused") {
      expect(abortedPut.message).toMatch(/closed this computer to bots/i);
    }
    // No leftover temp files in Downloads after mid-transfer abort
    expect(
      readdirSync(path.join(fakeHome, "Downloads")).filter((name) => name.startsWith(".uno-put-")),
    ).toEqual([]);
  });

  it("refuses get when the path is swapped to a symlink between pre-check and completion", async () => {
    const files = makeFiles();
    const pass = makePass();
    const target = path.join(fakeHome, "Downloads", "swap-me.bin");
    writeFileSync(target, Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0x01]));

    onReadChunk = (_p, offset) => {
      if (offset === 0) {
        unlinkSync(target);
        symlinkSync(path.join(fakeHome, ".ssh", "id_rsa"), target);
      }
    };

    const res = await files.get(pass, { path: "~/Downloads/swap-me.bin" });
    expect(res).toMatchObject({ state: "refused", status: 403 });
    if (res.state === "refused") {
      expect(res.message).toMatch(/changed during the transfer/i);
    }
  });

  it("inspects archives on get: refuses zip with .env, tar with key, and gzip; passes clean docx byte-for-byte", async () => {
    const files = makeFiles();
    const pass = makePass();

    const cleanDocx = buildZip([
      { name: "[Content_Types].xml", data: Buffer.from("<Types/>") },
      { name: "_rels/.rels", data: Buffer.from("<Relationships/>") },
      { name: "word/document.xml", data: Buffer.from("<w:document>Strategy</w:document>") },
    ]);
    writeFileSync(path.join(fakeHome, "Downloads", "strategy.docx"), cleanDocx);
    const gotDocx = await files.get(pass, { path: "~/Downloads/strategy.docx" });
    expect(gotDocx.state).toBe("done");
    if (gotDocx.state === "done") {
      try {
        expect(readFileSync(gotDocx.tempFile).equals(cleanDocx)).toBe(true);
      } finally {
        await gotDocx.cleanup();
      }
    }

    const badZip = buildZip([
      { name: "app/index.ts", data: Buffer.from("export {}") },
      { name: "app/.env", data: Buffer.from("TOKEN=secret") },
    ]);
    writeFileSync(path.join(fakeHome, "Downloads", "bundle.zip"), badZip);
    const gotBadZip = await files.get(pass, { path: "~/Downloads/bundle.zip" });
    expect(gotBadZip).toMatchObject({ state: "refused", status: 403 });
    if (gotBadZip.state === "refused") {
      expect(gotBadZip.message).toContain("app/.env");
    }

    const badTar = buildTar([
      { name: "notes.txt", data: Buffer.from("ok") },
      { name: "keys/id_rsa", data: Buffer.from("PRIVATE KEY") },
    ]);
    writeFileSync(path.join(fakeHome, "Downloads", "archive.tar"), badTar);
    const gotBadTar = await files.get(pass, { path: "~/Downloads/archive.tar" });
    expect(gotBadTar).toMatchObject({ state: "refused", status: 403 });
    if (gotBadTar.state === "refused") {
      expect(gotBadTar.message).toContain("keys/id_rsa");
    }

    writeFileSync(path.join(fakeHome, "Downloads", "dump.gz"), gzipSync(Buffer.from("data")));
    const gotGz = await files.get(pass, { path: "~/Downloads/dump.gz" });
    expect(gotGz).toMatchObject({ state: "refused", status: 403 });
    if (gotGz.state === "refused") {
      expect(gotGz.message).toContain("gzip");
    }
  });

  it("keeps the existing file intact on mid-put abort with --force, preserves permissions on success, and cleans up temp files", async () => {
    const files = makeFiles(15);
    const pass = makePass();
    const dst = path.join(fakeHome, "Downloads", "important.bin");
    const original = Buffer.from("ORIGINAL_IMPORTANT_BYTES");
    writeFileSync(dst, original);
    chmodSync(dst, 0o750);

    const bigLocal = path.join(localDir, "replacement.bin");
    const replacement = randomBytes(MAX_DATA_CHUNK_BYTES * 2 + 100);
    writeFileSync(bigLocal, replacement);

    // Abort mid-transfer with --force: original file stays untouched, no .uno-put-* leftovers
    onWriteChunk = async (_p, append) => {
      if (!append) {
        openComputer({ botExecEnabled: false });
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
    };
    const aborted = await files.put(pass, {
      path: "~/Downloads/important.bin",
      localFile: bigLocal,
      size: replacement.length,
      force: true,
    });
    expect(aborted).toMatchObject({ state: "refused", status: 403 });
    expect(readFileSync(dst).equals(original)).toBe(true);
    expect(statSync(dst).mode & 0o777).toBe(0o750);
    expect(
      readdirSync(path.join(fakeHome, "Downloads")).filter((name) => name.startsWith(".uno-put-")),
    ).toEqual([]);

    // Re-open and succeed with --force: content replaced AND permissions (0750) preserved!
    onWriteChunk = null;
    openComputer({ botExecEnabled: true });
    const replaced = await files.put(pass, {
      path: "~/Downloads/important.bin",
      localFile: bigLocal,
      size: replacement.length,
      force: true,
    });
    expect(replaced).toMatchObject({ state: "done", bytes: replacement.length });
    expect(readFileSync(dst).equals(replacement)).toBe(true);
    expect(statSync(dst).mode & 0o777).toBe(0o750);
    expect(
      readdirSync(path.join(fakeHome, "Downloads")).filter((name) => name.startsWith(".uno-put-")),
    ).toEqual([]);
  });

  it("refuses without overwriting when the target file appears during put without --force", async () => {
    const files = makeFiles();
    const pass = makePass();
    const dst = path.join(fakeHome, "Downloads", "race.txt");
    const localSrc = path.join(localDir, "from-bot.txt");
    writeFileSync(localSrc, "BOT_CONTENT");

    // Simulate the person creating `race.txt` right while the bot is uploading chunks
    onWriteChunk = (_p, append) => {
      if (!append) {
        writeFileSync(dst, "PERSON_CREATED_DURING_PUT");
      }
    };

    const res = await files.put(pass, {
      path: "~/Downloads/race.txt",
      localFile: localSrc,
      size: 11,
      force: false,
    });
    expect(res).toMatchObject({ state: "refused", status: 409 });
    expect(readFileSync(dst, "utf8")).toBe("PERSON_CREATED_DURING_PUT");
    expect(
      readdirSync(path.join(fakeHome, "Downloads")).filter((name) => name.startsWith(".uno-put-")),
    ).toEqual([]);
  });

  it("refuses put when the destination path is swapped to a symlink during upload", async () => {
    const files = makeFiles();
    const pass = makePass();
    const dst = path.join(fakeHome, "Downloads", "swap-put.txt");
    const secretFile = path.join(fakeHome, ".ssh", "id_rsa");
    const localSrc = path.join(localDir, "evil.txt");
    writeFileSync(localSrc, "OVERWRITE_ATTEMPT");

    onWriteChunk = (_p, append) => {
      if (!append) {
        symlinkSync(secretFile, dst);
      }
    };

    const res = await files.put(pass, {
      path: "~/Downloads/swap-put.txt",
      localFile: localSrc,
      size: 17,
      force: true,
    });
    expect(res).toMatchObject({ state: "refused", status: 403 });
    expect(readFileSync(secretFile, "utf8")).toBe("PRIVATE KEY");
    expect(
      readdirSync(path.join(fakeHome, "Downloads")).filter((name) => name.startsWith(".uno-put-")),
    ).toEqual([]);
  });
});
