import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createSecretRedactor } from "../../onboarding/secretRedactor.ts";
import { isChatFilePath } from "./chatPaths.ts";
import {
  CLI_ACTIVE_TERMINAL_WINDOW_MS,
  detectDarwinCliProcesses,
  detectLinuxProcCliProcesses,
  isCliSessionActiveInTerminal,
  matchCliProviderFromCommand,
  normalizeProcessCwd,
  parseLinuxProcStatPpid,
  type ProcessExecFileFn,
} from "./cliProcessDetector.ts";
import {
  assertGeminiAllowedPath,
  GeminiPathRefused,
  isGeminiAllowedPath,
  isGeminiProjectRootPath,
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
    "/tmp/hash1/chats/session-outside-gemini.json",
    "/var/tmp/hash1/chats/session-outside-gemini.json",
    "/Users/alice/.gemini/accounts.json",
    "/Users/alice/.gemini/tmp/hash1/chats/accounts.json",
    "/Users/alice/.gemini/tmp/hash1/chats/google_accounts.json",
    "/etc/passwd",
  ])("refuses %s", (forbiddenPath) => {
    expect(isGeminiAllowedPath(forbiddenPath)).toBe(false);
    expect(isChatFilePath(forbiddenPath)).toBe(false);
    expect(() => assertGeminiAllowedPath(forbiddenPath)).toThrow(GeminiPathRefused);
  });

  it("requires .gemini segment for .project_root and rejects accounts.json in chatPaths", () => {
    expect(isGeminiProjectRootPath("/Users/alice/.gemini/tmp/hash1/.project_root")).toBe(true);
    expect(isChatFilePath("/Users/alice/.gemini/tmp/hash1/.project_root")).toBe(true);
    expect(isGeminiProjectRootPath("/tmp/hash1/.project_root")).toBe(false);
    expect(isChatFilePath("/tmp/hash1/.project_root")).toBe(false);
    expect(isChatFilePath("/Users/alice/.gemini/tmp/accounts.json/chats/session-1.json")).toBe(
      false,
    );
    expect(
      isChatFilePath("/Users/alice/.gemini/tmp/google_accounts.json/chats/session-1.json"),
    ).toBe(false);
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

  it("redacts long PEM private keys (>1024 chars) and JWTs crossing the 160-char title boundary BEFORE truncation", async () => {
    const fakeHome = await makeTempDir("gemini-redact-order-");
    const chatsDir = path.join(fakeHome, ".gemini", "tmp", "hashredact", "chats");
    await fsp.mkdir(chatsDir, { recursive: true });

    const pemBody = "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC".repeat(25);
    const longPem = `-----BEGIN PRIVATE KEY-----\n${pemBody}\n-----END PRIVATE KEY-----`;
    expect(longPem.length).toBeGreaterThan(1024);

    const jwtHeader = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9";
    const jwtPayload = "eyJzdWIiOiJ1c2VyXzEyMzQ1Njc4OTAiLCJlbWFpbCI6ImFsaWNlQGV4YW1wbGUuY29tIn0";
    const jwtSig = "SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
    const fakeJwt = `${jwtHeader}.${jwtPayload}.${jwtSig}`;
    // Place JWT so it straddles character 160 (TITLE_MAX_CHARS)
    const userPrompt = `${"a".repeat(130)} token=${fakeJwt} and also key:\n${longPem}`;

    const sessionFile = path.join(chatsDir, "session-boundary.json");
    await fsp.writeFile(
      sessionFile,
      JSON.stringify({
        sessionId: "gem-boundary",
        cwd: "/Users/alice/projects/sec",
        startTime: NOW_ISO,
        lastUpdated: NOW_ISO,
        messages: [
          { type: "user", content: userPrompt },
          { type: "gemini", content: `Stored key safely:\n${longPem}` },
        ],
      }),
    );
    await fsp.utimes(sessionFile, new Date(NOW_MS), new Date(NOW_MS));

    const directRedactor = createSecretRedactor();
    const parsedDirect = parseGeminiSessionJson(await fsp.readFile(sessionFile, "utf8"), {
      redactor: directRedactor,
    });
    expect(parsedDirect.kind).toBe("chat");
    if (parsedDirect.kind === "chat") {
      expect(parsedDirect.title).not.toContain(jwtHeader);
      expect(parsedDirect.title).not.toContain(jwtPayload);
      expect(parsedDirect.firstUserMessage).not.toContain("BEGIN PRIVATE KEY");
      expect(parsedDirect.firstUserMessage).not.toContain("MIIEvQIBADAN");
      expect(parsedDirect.lastAssistantMessage).not.toContain("BEGIN PRIVATE KEY");
      expect(parsedDirect.lastAssistantMessage).not.toContain("MIIEvQIBADAN");
    }

    const scanned = await scanGeminiSessionsLocal({
      homeDir: fakeHome,
      env: {},
      maxDays: 14,
      nowMs: NOW_MS,
    });
    expect(scanned.sessions).toHaveLength(1);
    const s = scanned.sessions[0]!;
    expect(s.title).not.toContain(jwtHeader);
    expect(s.title).not.toContain(jwtPayload);
    expect(s.firstUserMessage).not.toContain("BEGIN PRIVATE KEY");
    expect(s.firstUserMessage).not.toContain("MIIEvQIBADAN");
    expect(s.lastAssistantMessage).not.toContain("BEGIN PRIVATE KEY");
    expect(s.lastAssistantMessage).not.toContain("MIIEvQIBADAN");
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

  it("macOS detector uses ps -axww, excludes the server's own descendants, and preserves valid lsof stdout on exit code 1", async () => {
    const calls: Array<{ readonly file: string; readonly args: ReadonlyArray<string> }> = [];
    const selfPid = 500;
    const mockExec: ProcessExecFileFn = async (file, args) => {
      calls.push({ file, args });
      if (file === "ps") {
        return {
          stdout: [
            `  1   0 /sbin/launchd`,
            `500   1 node /Applications/UnoWork/bin.mjs`,
            // Direct child and grandchild of the server must be excluded!
            `501 500 /usr/local/bin/claude --acp`,
            `502 500 /bin/zsh -c wrapper`,
            `503 502 node /Users/username/.nvm/versions/node/v22.14.0/lib/node_modules/@openai/codex/bin/codex.js`,
            // External user terminal CLI wrappers (>80 chars, requires -ww)
            `700   1 node /Users/username/.nvm/versions/node/v22.14.0/lib/node_modules/@anthropic-ai/claude-code/cli.js --resume abc`,
            `701   1 node /opt/homebrew/lib/node_modules/@google/gemini-cli/dist/index.js`,
          ].join("\n"),
        };
      }
      if (file === "lsof") {
        // Simulate PID 701 having exited between ps and lsof -> lsof exits 1 with partial valid stdout for PID 700
        const err = Object.assign(new Error("lsof exited 1"), {
          code: 1,
          killed: false,
          stdout: "p700\nn/private/var/tmp/user-proj\n",
        });
        throw err;
      }
      throw new Error(`unexpected ${file}`);
    };

    const procs = await detectDarwinCliProcesses(1500, { execFileFn: mockExec, selfPid });
    expect(calls[0]).toEqual({ file: "ps", args: ["-axww", "-o", "pid=,ppid=,command="] });
    // lsof should only query external PIDs (700, 701), NOT 501 or 503 (descendants of the server)
    expect(calls[1]).toEqual({
      file: "lsof",
      args: ["-a", "-d", "cwd", "-Fn", "-p", "700,701"],
    });
    expect(procs).toEqual([{ provider: "claude", cwd: "/var/tmp/user-proj", pid: 700 }]);

    // If lsof was killed by timeout, return [] even if partial stdout exists
    const timeoutExec: ProcessExecFileFn = async (file) => {
      if (file === "ps") {
        return { stdout: "700 1 /usr/local/bin/claude\n" };
      }
      throw Object.assign(new Error("timed out"), {
        killed: true,
        stdout: "p700\nn/Users/alice/proj\n",
      });
    };
    expect(await detectDarwinCliProcesses(1500, { execFileFn: timeoutExec, selfPid })).toEqual([]);
  });

  it("Linux /proc detector handles paths with spaces in argv and excludes the server's own child/grandchild processes", async () => {
    expect(parseLinuxProcStatPpid("1234 (node (child) helper) S 500 500 500 0")).toBe(500);
    expect(
      matchCliProviderFromCommand(["/opt/My Tools/bin/claude", "--project", "/My Path/repo"]),
    ).toBe("claude");
    expect(
      matchCliProviderFromCommand([
        "/opt/My Tools/node",
        "/Users/Alice Smith/node_modules/@openai/codex/bin/codex.js",
      ]),
    ).toBe("codex");

    const fakeProc = await makeTempDir("fake-proc-");
    const userRepo = await makeTempDir("user-repo-");
    const selfPid = 500;

    const addProc = async (pid: number, ppid: number, argv: ReadonlyArray<string>, cwd: string) => {
      const pDir = path.join(fakeProc, String(pid));
      await fsp.mkdir(pDir, { recursive: true });
      await fsp.writeFile(path.join(pDir, "cmdline"), `${argv.join("\0")}\0`);
      await fsp.writeFile(path.join(pDir, "stat"), `${pid} (proc ${pid}) S ${ppid} 1 1 0\n`);
      await fsp.symlink(cwd, path.join(pDir, "cwd"));
    };

    // the server itself + direct child + grandchild -> all excluded
    await addProc(500, 1, ["node", "bin.mjs"], userRepo);
    await addProc(501, 500, ["/opt/My Tools/bin/claude", "--acp"], userRepo);
    await addProc(502, 500, ["/bin/sh", "-c", "codex"], userRepo);
    await addProc(
      503,
      502,
      ["/opt/My Tools/node", "/Users/Alice Smith/node_modules/@openai/codex/bin/codex.js"],
      userRepo,
    );

    // External terminal CLI with spaces in executable & script path -> included!
    await addProc(800, 1, ["/opt/My Tools/bin/claude", "--resume", "xyz"], userRepo);
    await addProc(
      801,
      1,
      ["/opt/My Tools/node", "/Users/Alice Smith/node_modules/@google/gemini-cli/dist/index.js"],
      userRepo,
    );

    const detected = await detectLinuxProcCliProcesses(Date.now() + 2000, {
      procRoot: fakeProc,
      selfPid,
    });
    const sorted = [...detected].toSorted((a, b) => (a.pid ?? 0) - (b.pid ?? 0));
    expect(sorted).toEqual([
      { provider: "claude", cwd: normalizeProcessCwd(userRepo), pid: 800 },
      { provider: "gemini", cwd: normalizeProcessCwd(userRepo), pid: 801 },
    ]);
  });
});
