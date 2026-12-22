import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createSecretRedactor } from "../../onboarding/secretRedactor.ts";
import {
  AntigravityPathRefused,
  assertAntigravityAllowedPath,
  isAntigravityAllowedPath,
  isSensitiveAntigravityEntry,
  parseAntigravityHistoryTail,
  parseAntigravitySummaryRows,
  parseWorkspaceUri,
  parseWorkspaceUrisField,
  peekAntigravityTranscript,
  scanAntigravitySessionsLocal,
} from "./antigravitySessions.ts";

const tempDirs: Array<string> = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

describe("antigravitySessions allow-list", () => {
  it("allows only transcript.jsonl, conversation_summaries.db, and history.jsonl", () => {
    const uuid = "11111111-2222-4333-8444-555555555555";
    expect(
      isAntigravityAllowedPath(
        `/Users/alice/.gemini/antigravity-cli/brain/${uuid}/.system_generated/logs/transcript.jsonl`,
      ),
    ).toBe(true);
    expect(
      isAntigravityAllowedPath("/Users/alice/.gemini/antigravity-cli/conversation_summaries.db"),
    ).toBe(true);
    expect(isAntigravityAllowedPath("/Users/alice/.gemini/antigravity-cli/history.jsonl")).toBe(
      true,
    );
  });

  it("refuses sensitive files, full transcripts, protobufs, and path traversal", () => {
    const uuid = "11111111-2222-4333-8444-555555555555";
    const forbidden = [
      "/Users/alice/.gemini/antigravity-cli/installation_id",
      "/Users/alice/.gemini/antigravity-cli/oauth_creds.json",
      "/Users/alice/.gemini/antigravity-cli/credentials.json",
      "/Users/alice/.gemini/antigravity-cli/state.pb",
      "/Users/alice/.gemini/antigravity-cli/state.pbtxt",
      `/Users/alice/.gemini/antigravity-cli/brain/${uuid}/.system_generated/logs/transcript_full.jsonl`,
      "/Users/alice/.gemini/antigravity-cli/config/settings.json",
      "/Users/alice/.gemini/antigravity-cli/.user_uploaded/secret.png",
      `/Users/alice/.gemini/antigravity-cli/brain/../.ssh/id_ed25519`,
      "/etc/passwd",
    ];
    for (const p of forbidden) {
      expect(isAntigravityAllowedPath(p)).toBe(false);
      expect(() => assertAntigravityAllowedPath(p)).toThrow(AntigravityPathRefused);
    }
  });
});

describe("antigravitySessions parsers", () => {
  it("parses file:// workspace URIs and prefers non-temp workspace paths", () => {
    expect(parseWorkspaceUri("file:///Users/alice/my%20projects/uno-app/")).toBe(
      "/Users/alice/my projects/uno-app",
    );
    expect(
      parseWorkspaceUrisField(
        JSON.stringify(["file:///var/folders/xx/tmp", "file:///Users/alice/projects/seersite"]),
      ),
    ).toBe("/Users/alice/projects/seersite");
  });

  it("extracts title, workspace, and timestamps from transcript.jsonl peek", () => {
    const head = [
      JSON.stringify({
        step_index: 0,
        type: "USER_INPUT",
        created_at: "2026-12-15T10:00:00Z",
        workspace_uri: "file:///Users/alice/projects/uno-project",
        content: "<USER_REQUEST>Build canonical onboarding scanner</USER_REQUEST>",
      }),
      JSON.stringify({
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-15T10:02:00Z",
        content: "Working on it",
      }),
    ].join("\n");

    const result = peekAntigravityTranscript({ head, tail: null, headCut: false });
    expect(result).toEqual({
      kind: "chat",
      title: "Build canonical onboarding scanner",
      cwd: "/Users/alice/projects/uno-project",
      startedAt: "2026-12-15T10:00:00.000Z",
      lastActiveAt: "2026-12-15T10:02:00.000Z",
    });
  });

  it("treats subagent SYSTEM_MESSAGE-only transcripts as not-a-chat", () => {
    const head = [
      JSON.stringify({
        step_index: 0,
        type: "SYSTEM_MESSAGE",
        created_at: "2026-12-15T10:00:00Z",
        content: "[Message] timestamp=2026-12-15T10:00:00Z sender=parent content=Subtask",
      }),
      JSON.stringify({
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-15T10:01:00Z",
      }),
    ].join("\n");

    expect(peekAntigravityTranscript({ head, tail: null, headCut: false })).toEqual({
      kind: "not-a-chat",
    });
  });

  it("parses history.jsonl tail and conversation_summaries rows while skipping subagents and epoch-0 dates", () => {
    const history = [
      JSON.stringify({
        display: "Fix login redirect on uno.place",
        timestamp: Date.parse("2026-12-14T12:00:00Z"),
        workspace: "/Users/alice/projects/uno-console",
      }),
    ].join("\n");
    const parsedHistory = parseAntigravityHistoryTail(history, 50);
    expect(parsedHistory).toHaveLength(1);
    expect(parsedHistory[0]?.title).toBe("Fix login redirect on uno.place");
    expect(parsedHistory[0]?.cwd).toBe("/Users/alice/projects/uno-console");

    const summaryRows = parseAntigravitySummaryRows([
      {
        conversation_id: "conv-1",
        title: "Design onboarding flow",
        workspace_uris: '["file:///Users/alice/projects/uno-project"]',
        last_modified_time: "2026-12-16T09:00:00Z",
        last_user_input_time: "2026-12-16T08:55:00Z",
        parent_conversation_id: "",
      },
      {
        conversation_id: "conv-subagent",
        title: "Nested helper",
        workspace_uris: '["file:///Users/alice/projects/uno-project"]',
        last_modified_time: "2026-12-16T09:00:00Z",
        last_user_input_time: "2026-12-16T08:55:00Z",
        parent_conversation_id: "conv-1",
      },
      {
        conversation_id: "conv-zero",
        title: "Invalid date",
        workspace_uris: '["file:///Users/alice/projects/uno-project"]',
        last_modified_time: "0001-01-01T00:00:00Z",
        last_user_input_time: "0001-01-01T00:00:00Z",
        parent_conversation_id: "",
      },
    ]);
    expect(summaryRows).toHaveLength(1);
    expect(summaryRows[0]?.sessionId).toBe("conv-1");
    expect(summaryRows[0]?.cwd).toBe("/Users/alice/projects/uno-project");
  });
});

describe("scanAntigravitySessionsLocal", () => {
  it("scans brain transcripts & history, counts skipped sensitive files, and ignores symlinks", async () => {
    const tmpHome = await fsp.mkdtemp(path.join(os.tmpdir(), "ag-scan-test-"));
    tempDirs.push(tmpHome);

    const agRoot = path.join(tmpHome, ".gemini", "antigravity-cli");
    const uuid = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    const logsDir = path.join(agRoot, "brain", uuid, ".system_generated", "logs");
    await fsp.mkdir(logsDir, { recursive: true });

    await fsp.writeFile(
      path.join(logsDir, "transcript.jsonl"),
      `${JSON.stringify({
        step_index: 0,
        type: "USER_INPUT",
        created_at: "2026-12-15T15:00:00Z",
        workspace: "/Users/alice/projects/luckyip",
        content: "Review proxy rotation metrics",
      })}\n`,
    );
    // Sensitive siblings that must be skipped and counted
    await fsp.writeFile(path.join(agRoot, "installation_id"), "secret-install-id");
    await fsp.writeFile(path.join(agRoot, "oauth_credentials.json"), '{"token":"secret"}');
    await fsp.writeFile(path.join(agRoot, "state.pb"), "binary-pb");
    await fsp.writeFile(path.join(logsDir, "transcript_full.jsonl"), "MUST_NEVER_BE_READ");
    await fsp.writeFile(
      path.join(agRoot, "history.jsonl"),
      `${JSON.stringify({
        display: "Ship Wave 2 API",
        timestamp: Date.parse("2026-12-16T10:00:00Z"),
        workspace: "/Users/alice/projects/fishcode",
      })}\n`,
    );

    const result = await scanAntigravitySessionsLocal({
      homeDir: tmpHome,
      nowMs: Date.parse("2026-12-16T12:00:00Z"),
      maxDays: 60,
      skipSqlite: true,
    });

    expect(result.filesPeeked).toBe(2);
    expect(result.sensitiveFilesSkipped).toBe(3);
    expect(result.sessions).toHaveLength(2);
    expect(result.sessions.map((s) => s.title)).toEqual([
      "Ship Wave 2 API",
      "Review proxy rotation metrics",
    ]);
  });

  it("rejects symlinked intermediate .system_generated/logs directories, flags accounts.json, and redacts JWT titles before truncation", async () => {
    expect(isSensitiveAntigravityEntry("accounts.json")).toBe(true);
    expect(isSensitiveAntigravityEntry("google_accounts.json")).toBe(true);

    const tmpHome = await fsp.mkdtemp(path.join(os.tmpdir(), "ag-symlink-dir-"));
    const outsideDir = await fsp.mkdtemp(path.join(os.tmpdir(), "ag-outside-"));
    tempDirs.push(tmpHome, outsideDir);

    const agRoot = path.join(tmpHome, ".gemini", "antigravity-cli");
    const symlinkUuid = "33333333-4444-4555-8666-777777777777";
    const safeUuid = "44444444-5555-4666-8777-888888888888";

    // Create an outside logs dir and symlink `.system_generated/logs` to it
    await fsp.writeFile(
      path.join(outsideDir, "transcript.jsonl"),
      `${JSON.stringify({
        step_index: 0,
        type: "USER_INPUT",
        created_at: "2026-12-16T10:00:00Z",
        content: "SYMLINK_INTERMEDIATE_DIR_CANARY",
      })}\n`,
    );
    const symlinkSysGen = path.join(agRoot, "brain", symlinkUuid, ".system_generated");
    await fsp.mkdir(symlinkSysGen, { recursive: true });
    await fsp.symlink(outsideDir, path.join(symlinkSysGen, "logs"));

    // Create a valid transcript with a JWT crossing the 160-char title boundary
    const jwtHeader = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9";
    const jwtPayload = "eyJzdWIiOiJ1c2VyXzEyMzQ1Njc4OTAiLCJyb2xlIjoiYWRtaW4ifQ";
    const jwtSig = "SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
    const fakeJwt = `${jwtHeader}.${jwtPayload}.${jwtSig}`;
    const safeLogs = path.join(agRoot, "brain", safeUuid, ".system_generated", "logs");
    await fsp.mkdir(safeLogs, { recursive: true });
    await fsp.writeFile(
      path.join(safeLogs, "transcript.jsonl"),
      `${JSON.stringify({
        step_index: 0,
        type: "USER_INPUT",
        created_at: "2026-12-16T10:00:00Z",
        content: `${"x".repeat(135)} jwt=${fakeJwt} tail`,
      })}\n`,
    );

    const result = await scanAntigravitySessionsLocal({
      homeDir: tmpHome,
      nowMs: Date.parse("2026-12-16T12:00:00Z"),
      maxDays: 60,
      skipSqlite: true,
      redactor: createSecretRedactor(),
    });

    expect(result.sessions).toHaveLength(1);
    expect(result.sessions[0]!.sessionId).toBe(safeUuid);
    expect(result.sessions[0]!.title).not.toContain(jwtHeader);
    expect(result.sessions[0]!.title).not.toContain(jwtPayload);
    expect(JSON.stringify(result)).not.toContain("SYMLINK_INTERMEDIATE_DIR_CANARY");
  });
});
