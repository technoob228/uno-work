import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  CLI_ACTIVE_TERMINAL_WINDOW_MS,
  isCliSessionActiveInTerminal,
  matchCliProviderFromCommand,
  normalizeProcessCwd,
} from "./cliProcessDetector.ts";
import {
  assertGeminiAllowedPath,
  GeminiPathRefused,
  isGeminiAllowedPath,
  parseGeminiProjectRootText,
  parseGeminiSessionJson,
  resolveGeminiRoot,
  resolveGeminiTmpRoot,
  scanGeminiSessionsLocal,
} from "./geminiSessions.ts";

const NOW_ISO = "2026-12-19T20:00:00.000Z";
const NOW_MS = Date.parse(NOW_ISO);
const DAY_MS = 86_400_000;

const tempDirs: Array<string> = [];

afterEach(async () => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe("geminiSessions allow-list and hard denylist", () => {
  it("allows only tmp/<project_hash>/chats/session-*.json", () => {
    expect(
      isGeminiAllowedPath(
        "/Users/alice/.gemini/tmp/abcdef123456/chats/session-2026-12-18T10-00-a1b2c3.json",
      ),
    ).toBe(true);
    expect(
      isGeminiAllowedPath("C:\\Users\\Alice\\.gemini\\tmp\\hash123\\chats\\session-001.json"),
    ).toBe(true);
  });

  it.each([
    "/Users/alice/.gemini/oauth_creds.json",
    "/Users/alice/.gemini/oauth.json",
    "/Users/alice/.gemini/google_accounts.json",
    "/Users/alice/.gemini/settings.json",
    "/Users/alice/.gemini/settings.local.json",
    "/Users/alice/.gemini/auth.json",
    "/Users/alice/.gemini/.credentials.json",
    "/Users/alice/.gemini/credentials.json",
    "/Users/alice/.gemini/config.toml",
    "/Users/alice/.gemini/.env",
    "/Users/alice/.gemini/.env.local",
    "/Users/alice/.gemini/state.pb",
    "/Users/alice/.gemini/private.key",
    "/Users/alice/.gemini/cert.pem",
    "/Users/alice/.gemini/tmp/hash1/chats/auth.json",
    "/Users/alice/.gemini/tmp/hash1/chats/.credentials.json",
    "/Users/alice/.gemini/tmp/hash1/chats/oauth_session.json",
    "/Users/alice/.gemini/tmp/hash1/chats/session-oauth.json",
    "/Users/alice/.gemini/tmp/hash1/chats/session-credentials.json",
    "/Users/alice/.gemini/tmp/hash1/chats/foo.pb",
    "/Users/alice/.gemini/tmp/hash1/chats/transcript_full.jsonl",
    "/Users/alice/.gemini/tmp/hash1/chats/.env",
    "/Users/alice/.gemini/tmp/hash1/notes.json",
    "/Users/alice/.gemini/tmp/hash1/chats/../settings.json",
    "/Users/alice/.gemini/tmp/../.ssh/chats/session-1.json",
    "/etc/passwd",
  ])("refuses %s", (forbiddenPath) => {
    expect(isGeminiAllowedPath(forbiddenPath)).toBe(false);
    expect(() => assertGeminiAllowedPath(forbiddenPath)).toThrow(GeminiPathRefused);
  });

  it("respects GEMINI_CLI_HOME when resolving roots", () => {
    expect(resolveGeminiRoot({ home: "/home/alice", env: {} })).toBe("/home/alice/.gemini");
    expect(resolveGeminiTmpRoot({ home: "/home/alice", env: {} })).toBe("/home/alice/.gemini/tmp");
    expect(
      resolveGeminiTmpRoot({
        home: "/home/alice",
        env: { GEMINI_CLI_HOME: "/custom/gemini-home" },
      }),
    ).toBe("/custom/gemini-home/.gemini/tmp");
  });
});

describe("geminiSessions parser", () => {
  it("extracts sessionId, cwd, title, firstUserMessage, lastAssistantMessage, and timestamps", () => {
    const payload = JSON.stringify({
      sessionId: "gem-session-42",
      projectHash: "deadbeef",
      cwd: "/Users/alice/projects/uno-work",
      startTime: "2026-12-18T10:00:00.000Z",
      lastUpdated: "2026-12-18T10:15:00.000Z",
      messages: [
        { type: "info", content: "Session started" },
        {
          type: "user",
          timestamp: "2026-12-18T10:00:05.000Z",
          content: "Add rate limiting to the webhook handler",
        },
        {
          type: "gemini",
          timestamp: "2026-12-18T10:02:00.000Z",
          content: [
            { thought: true, text: "Internal chain of thought" },
            { text: "Initial draft complete." },
          ],
        },
        {
          type: "user",
          timestamp: "2026-12-18T10:10:00.000Z",
          content: "Add unit tests too",
        },
        {
          type: "gemini",
          timestamp: "2026-12-18T10:15:00.000Z",
          content: [{ type: "text", text: "Rate limiter and tests are passing." }],
        },
      ],
    });

    const parsed = parseGeminiSessionJson(payload);
    expect(parsed).toEqual({
      kind: "chat",
      sessionId: "gem-session-42",
      title: "Add rate limiting to the webhook handler",
      cwd: "/Users/alice/projects/uno-work",
      firstUserMessage: "Add rate limiting to the webhook handler",
      lastAssistantMessage: "Rate limiter and tests are passing.",
      startedAt: "2026-12-18T10:00:00.000Z",
      lastActiveAt: "2026-12-18T10:15:00.000Z",
    });
  });

  it("handles broken, unknown, and empty payloads safely", () => {
    expect(parseGeminiSessionJson("not-json")).toEqual({ kind: "broken" });
    expect(parseGeminiSessionJson('{"unrelated":true}')).toEqual({ kind: "unknown-format" });
    expect(parseGeminiSessionJson('{"sessionId":"s1","messages":[]}')).toEqual({
      kind: "not-a-chat",
    });
    expect(parseGeminiProjectRootText("/Users/alice/projects/demo\n")).toBe(
      "/Users/alice/projects/demo",
    );
    expect(parseGeminiProjectRootText("relative/path")).toBeNull();
  });
});

describe("scanGeminiSessionsLocal", () => {
  it("reads sessions under $GEMINI_CLI_HOME, uses .project_root fallback, redacts secrets, ignores symlinks & denylist", async () => {
    const fakeHome = await makeTempDir("gemini-home-");
    const customGeminiHome = await makeTempDir("gemini-cli-home-");
    const geminiRoot = path.join(customGeminiHome, ".gemini");
    const hashDir = path.join(geminiRoot, "tmp", "a1b2c3d4");
    const chatsDir = path.join(hashDir, "chats");
    await fsp.mkdir(chatsDir, { recursive: true });

    // Project root metadata hint (cwd absent in session JSON)
    await fsp.writeFile(path.join(hashDir, ".project_root"), "/Users/alice/projects/payments\n");

    const sessionFile = path.join(chatsDir, "session-2026-12-18T12-00-abc.json");
    await fsp.writeFile(
      sessionFile,
      JSON.stringify({
        sessionId: "gem-abc",
        startTime: "2026-12-18T12:00:00.000Z",
        lastUpdated: "2026-12-18T12:20:00.000Z",
        messages: [
          {
            type: "user",
            content: "Fix Stripe webhook using sk-live-secret1234567890abcdefghijklmno",
          },
          {
            type: "gemini",
            content: "Done! Verified with Bearer mySuperSecretBearerToken9876543210",
          },
        ],
      }),
    );
    const recentDate = new Date(NOW_MS - 1 * DAY_MS);
    await fsp.utimes(sessionFile, recentDate, recentDate);

    // Old session (> 14 days) must be excluded
    const oldSessionFile = path.join(chatsDir, "session-2026-11-01T12-00-old.json");
    await fsp.writeFile(
      oldSessionFile,
      JSON.stringify({
        sessionId: "gem-old",
        startTime: "2026-11-01T12:00:00.000Z",
        lastUpdated: "2026-11-01T12:05:00.000Z",
        messages: [{ type: "user", content: "Ancient session" }],
      }),
    );
    const oldDate = new Date(NOW_MS - 30 * DAY_MS);
    await fsp.utimes(oldSessionFile, oldDate, oldDate);

    // Symlink pretending to be a session — must NEVER be followed
    const outsideSecret = path.join(fakeHome, "outside.json");
    await fsp.writeFile(
      outsideSecret,
      JSON.stringify({
        sessionId: "symlink-escape",
        startTime: NOW_ISO,
        lastUpdated: NOW_ISO,
        messages: [{ type: "user", content: "SYMLINK_ESCAPE_CANARY" }],
      }),
    );
    await fsp.symlink(outsideSecret, path.join(chatsDir, "session-symlink.json"));

    // Hard-denylist siblings — must NEVER be opened
    const denylistFiles = [
      path.join(geminiRoot, "oauth_creds.json"),
      path.join(geminiRoot, "settings.json"),
      path.join(geminiRoot, "auth.json"),
      path.join(geminiRoot, ".credentials.json"),
      path.join(geminiRoot, "config.toml"),
      path.join(geminiRoot, ".env"),
      path.join(geminiRoot, "state.pb"),
      path.join(chatsDir, "oauth.json"),
      path.join(chatsDir, "credentials.json"),
      path.join(chatsDir, "transcript_full.jsonl"),
      path.join(chatsDir, "secret.key"),
      path.join(chatsDir, "cert.pem"),
    ];
    for (const filePath of denylistFiles) {
      await fsp.writeFile(filePath, `DENYLIST_CANARY_${path.basename(filePath)}`);
      await fsp.chmod(filePath, 0o000);
    }

    const result = await scanGeminiSessionsLocal({
      homeDir: fakeHome,
      env: { GEMINI_CLI_HOME: customGeminiHome },
      maxDays: 14,
      maxSessions: 40,
      nowMs: NOW_MS,
    });

    expect(result.sessions).toHaveLength(1);
    expect(result.filesPeeked).toBe(1);
    expect(result.sessions[0]).toMatchObject({
      sessionId: "gem-abc",
      cwd: "/Users/alice/projects/payments",
      startedAt: "2026-12-18T12:00:00.000Z",
      lastActiveAt: "2026-12-18T12:20:00.000Z",
    });
    expect(result.sessions[0]!.title).not.toContain("sk-live-secret");
    expect(result.sessions[0]!.firstUserMessage).not.toContain("sk-live-secret");
    expect(result.sessions[0]!.lastAssistantMessage).not.toContain(
      "mySuperSecretBearerToken9876543210",
    );
    expect(result.sensitiveFilesSkipped).toBeGreaterThanOrEqual(denylistFiles.length);

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("SYMLINK_ESCAPE_CANARY");
    expect(serialized).not.toContain("DENYLIST_CANARY");
  });

  it("caps output to max 40 newest sessions", async () => {
    const fakeHome = await makeTempDir("gemini-cap-");
    const chatsDir = path.join(fakeHome, ".gemini", "tmp", "hashcap", "chats");
    await fsp.mkdir(chatsDir, { recursive: true });

    for (let i = 0; i < 48; i += 1) {
      const ts = new Date(NOW_MS - (i + 1) * 3600_000);
      const file = path.join(chatsDir, `session-${String(i).padStart(3, "0")}.json`);
      await fsp.writeFile(
        file,
        JSON.stringify({
          sessionId: `gem-${String(i).padStart(3, "0")}`,
          cwd: "/Users/alice/projects/cap",
          startTime: ts.toISOString(),
          lastUpdated: ts.toISOString(),
          messages: [{ type: "user", content: `Prompt ${i}` }],
        }),
      );
      await fsp.utimes(file, ts, ts);
    }

    const result = await scanGeminiSessionsLocal({
      homeDir: fakeHome,
      env: {},
      maxDays: 14,
      maxSessions: 40,
      nowMs: NOW_MS,
    });

    expect(result.sessions).toHaveLength(40);
    expect(result.sessions[0]!.sessionId).toBe("gem-000");
    expect(result.sessions[39]!.sessionId).toBe("gem-039");
  });
});

describe("cliProcessDetector & active_in_terminal heuristic", () => {
  it("matches claude, codex, agy/antigravity, and gemini command lines accurately", () => {
    expect(matchCliProviderFromCommand("/usr/local/bin/claude --resume abc")).toBe("claude");
    expect(
      matchCliProviderFromCommand("node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js"),
    ).toBe("claude");
    expect(matchCliProviderFromCommand("codex")).toBe("codex");
    expect(matchCliProviderFromCommand("node /opt/node_modules/@openai/codex/bin/codex.js")).toBe(
      "codex",
    );
    expect(matchCliProviderFromCommand("/usr/local/bin/agy chat")).toBe("antigravity");
    expect(matchCliProviderFromCommand("antigravity-cli")).toBe("antigravity");
    expect(matchCliProviderFromCommand("gemini")).toBe("gemini");
    expect(
      matchCliProviderFromCommand(
        "node /opt/homebrew/lib/node_modules/@google/gemini-cli/dist/index.js",
      ),
    ).toBe("gemini");

    expect(matchCliProviderFromCommand("vim README.md")).toBeNull();
    expect(matchCliProviderFromCommand("node server.js")).toBeNull();
    expect(matchCliProviderFromCommand("/bin/zsh")).toBeNull();
  });

  it("marks session active_in_terminal when mtime < 2m OR live process cwd matches", () => {
    expect(normalizeProcessCwd("/private/var/tmp/proj/")).toBe("/var/tmp/proj");

    // 1. Active by recent mtime (< 2 minutes), even with no running processes
    expect(
      isCliSessionActiveInTerminal({
        provider: "claude",
        cwd: "/Users/alice/proj",
        fileMtimeMs: NOW_MS - 30_000,
        lastActiveAtMs: NOW_MS - 30_000,
        nowMs: NOW_MS,
        runningProcesses: [],
      }),
    ).toBe(true);

    // 2. Active by matching live process cwd, even with old mtime
    expect(
      isCliSessionActiveInTerminal({
        provider: "gemini",
        cwd: "/Users/alice/proj/",
        fileMtimeMs: NOW_MS - DAY_MS,
        lastActiveAtMs: NOW_MS - DAY_MS,
        nowMs: NOW_MS,
        runningProcesses: [{ provider: "gemini", cwd: "/Users/alice/proj", pid: 1234 }],
      }),
    ).toBe(true);

    // 3. Inactive when mtime >= 2 minutes AND no matching process for that provider+cwd
    expect(
      isCliSessionActiveInTerminal({
        provider: "codex",
        cwd: "/Users/alice/proj",
        fileMtimeMs: NOW_MS - CLI_ACTIVE_TERMINAL_WINDOW_MS - 1_000,
        lastActiveAtMs: NOW_MS - CLI_ACTIVE_TERMINAL_WINDOW_MS - 1_000,
        nowMs: NOW_MS,
        runningProcesses: [
          { provider: "claude", cwd: "/Users/alice/proj", pid: 100 },
          { provider: "codex", cwd: "/Users/alice/other-proj", pid: 101 },
        ],
      }),
    ).toBe(false);
  });
});
