import type { EnvironmentId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vitest";

import type { EnvironmentState } from "../store";
import { createFluidBotsClient } from "./fluidBotsClient";
import {
  buildLocalMacSyncPayload,
  isLocalCwdAllowedForBotSync,
  mergeProjectChatComputers,
  mergeProjectChats,
  normalizeProjectChat,
  normalizeProjectChatsResponse,
  sanitizeProjectChatSnippet,
} from "./projectChats.logic";
import type { BotProfile } from "./types";

const NOW_MS = Date.parse("2026-12-30T19:00:00Z");

const BOT_UNO: BotProfile = {
  id: "uno",
  name: "Uno",
  emoji: "🟣",
  role: "Ops lead",
  projects: ["uno-work", "fishcode"],
  allowed_computers: ["computer:10", "computer:395"],
  workspace_paths: { "uno-work": "~/uno-project/uno-work-app" },
  model_roles: { voice: "voice", worker: "coder", distill: "distill" },
  engine: "fluid",
  created_at: "2026-12-20T09:00:00Z",
  updated_at: "2026-12-30T18:00:00Z",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("Track 2 Project Chats live contract sync", () => {
  it("parses exact Track 2 GET /v1/bots/{id}/project-chats payload and refresh=1 query", async () => {
    const requestedUrls: string[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedUrls.push(url);
      return jsonResponse({
        bot_id: "uno",
        projects: ["uno-work", "fishcode"],
        synced_at: "2026-12-30T18:59:00Z",
        stale: true,
        chats: [
          {
            id: "10:thr-mac-1",
            thread_id: "thr-mac-1",
            project: "uno-work",
            title: "Ship Track 5 UI OTA",
            status: "waiting_user",
            app: "Claude Code",
            computer_id: "10",
            computer_name: "Mikhails-MacBook-Air",
            is_own_computer: true,
            updated_at: "2026-12-30T18:58:00Z",
            started_at: "2026-12-30T18:10:00Z",
            last_human_ask: "Sync with Track 2 contract",
            last_assistant_snippet: "Ready to push to early channel?",
            ended_note: "last answer asks a question",
            source: "mac_look",
          },
          {
            id: "395:thr-cloud-2",
            thread_id: "thr-cloud-2",
            project: "fishcode",
            title: "Verify Codex MCP disable",
            status: "running",
            app: "Codex",
            computer_id: "395",
            computer_name: "uno-work cloud",
            is_own_computer: false,
            updated_at: "2026-12-30T18:57:00Z",
            last_human_ask: "Run archcheck tests",
            source: "cloud_scan",
            attached_task_id: "task-99",
            attached_bot_id: "uno",
          },
        ],
        computers: [
          {
            computer_id: "10",
            computer_name: "Mikhails-MacBook-Air",
            is_own_computer: true,
            state: "offline",
            synced_at: "2026-12-30T18:40:00Z",
            chats_count: 1,
            note: "asleep or offline",
          },
        ],
        counts: { total: 2, running: 1, waiting_user: 1, done: 0, error: 0 },
      });
    });

    const client = createFluidBotsClient({
      baseUrl: "https://bots.example.test",
      apiKey: "test-key",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const res = await client.getProjectChats!("uno", { refresh: true });
    expect(requestedUrls[0]).toBe("https://bots.example.test/v1/bots/uno/project-chats?refresh=1");
    expect(res.stale).toBe(true);
    expect(res.synced_at).toBe("2026-12-30T18:59:00Z");
    expect(res.counts).toEqual({ total: 2, running: 1, waiting_user: 1, done: 0, error: 0 });
    expect(res.computers).toHaveLength(1);
    expect(res.computers[0]).toMatchObject({
      computer_id: "10",
      computer_name: "Mikhails-MacBook-Air",
      is_own_computer: true,
      state: "offline",
      note: "asleep or offline",
    });
    expect(res.chats[0]).toMatchObject({
      thread_id: "thr-mac-1",
      computer_name: "Mikhails-MacBook-Air",
      computer: "Mikhails-MacBook-Air",
      is_own_computer: true,
      computer_kind: "mac",
      status: "waiting_user",
      app: "Claude Code",
      last_assistant_snippet: "Ready to push to early channel?",
      last_summary: "Ready to push to early channel?",
    });
    expect(res.chats[1]).toMatchObject({
      thread_id: "thr-cloud-2",
      computer_name: "uno-work cloud",
      is_own_computer: false,
      computer_kind: "cloud",
      status: "running",
      app: "Codex",
      last_summary: "Run archcheck tests",
      attached_task_id: "task-99",
    });
  });

  it("keeps backward-compatible fallback for legacy fields (computer, computer_kind, last_summary, waiting)", () => {
    const legacy = normalizeProjectChat({
      thread_id: "thr-legacy",
      project: "bakery",
      title: "Legacy chat",
      computer: "MacBook Pro",
      computer_kind: "mac",
      status: "waiting",
      updated_at: "2026-12-30T17:00:00Z",
      last_summary: "Waiting for approval",
    });
    expect(legacy).toMatchObject({
      thread_id: "thr-legacy",
      computer: "MacBook Pro",
      computer_name: "MacBook Pro",
      computer_kind: "mac",
      is_own_computer: true,
      status: "waiting",
      last_summary: "Waiting for approval",
    });

    const wrappedLegacy = normalizeProjectChatsResponse("scout", {
      project_chats: [legacy],
    });
    expect(wrappedLegacy.chats).toHaveLength(1);
    expect(wrappedLegacy.counts.waiting_user).toBe(1);
  });

  it("requests GET /v1/board?include_project_chats=1 and normalizes project_chats & computers", async () => {
    const requestedUrls: string[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      requestedUrls.push(String(input));
      return jsonResponse({
        updated_at: "2026-12-30T19:00:00Z",
        bots_count: 1,
        active_count: 0,
        waiting_review_count: 0,
        tasks: [],
        bursts: [],
        project_chats_synced_at: "2026-12-30T18:59:30Z",
        project_chats: [
          {
            id: "10:thr-board-1",
            thread_id: "thr-board-1",
            project: "uno-work",
            title: "Board Mac chat",
            status: "waiting_user",
            app: "Uno Work",
            computer_id: "10",
            computer_name: "MacBook Air",
            is_own_computer: true,
            updated_at: "2026-12-30T18:59:00Z",
            last_assistant_snippet: "Pick rollout option",
            source: "daemon_sync",
          },
        ],
        project_chats_computers: [
          {
            computer_id: "10",
            computer_name: "MacBook Air",
            is_own_computer: true,
            state: "ok",
            synced_at: "2026-12-30T18:59:30Z",
            chats_count: 1,
          },
        ],
      });
    });

    const client = createFluidBotsClient({
      baseUrl: "https://bots.example.test",
      apiKey: "test-key",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const board = await client.getSharedBoard!({ include_project_chats: true });
    expect(requestedUrls[0]).toBe("https://bots.example.test/v1/board?include_project_chats=1");
    expect(board.project_chats_synced_at).toBe("2026-12-30T18:59:30Z");
    expect(board.project_chats?.[0]).toMatchObject({
      thread_id: "thr-board-1",
      computer_name: "MacBook Air",
      is_own_computer: true,
      computer_kind: "mac",
      last_summary: "Pick rollout option",
    });
    expect(board.project_chats_computers?.[0]).toMatchObject({
      computer_id: "10",
      state: "ok",
    });
  });

  it("posts sanitized snapshots to POST /v1/project-chats/sync and orders waiting_user ahead of running", async () => {
    const sentBodies: unknown[] = [];
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      sentBodies.push(JSON.parse(String(init?.body ?? "{}")));
      return jsonResponse({
        ok: true,
        computer_id: "10",
        synced_count: 1,
        synced_at: "2026-12-30T19:00:00Z",
      });
    });

    const client = createFluidBotsClient({
      baseUrl: "https://bots.example.test",
      apiKey: "test-key",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const res = await client.syncProjectChats!({
      computer_id: "10",
      computer_name: "Mikhails-MacBook-Air",
      is_own_computer: true,
      replace: true,
      chats: [
        {
          thread_id: "thr-1",
          project: "uno-work",
          title: "Live Mac thread",
          status: "running",
          app: "Uno Work",
          updated_at: "2026-12-30T18:59:00Z",
        },
      ],
    });
    expect(res.ok).toBe(true);
    expect(sentBodies[0]).toMatchObject({
      computer_id: "10",
      is_own_computer: true,
    });

    const merged = mergeProjectChats([
      [
        {
          thread_id: "thr-run",
          project: "uno-work",
          title: "Running",
          computer: "Cloud",
          status: "running",
          updated_at: "2026-12-30T18:59:00Z",
        },
        {
          thread_id: "thr-wait",
          project: "uno-work",
          title: "Waiting user",
          computer: "Mac",
          is_own_computer: true,
          status: "waiting_user",
          updated_at: "2026-12-30T18:50:00Z",
        },
      ],
    ]);
    expect(merged.map((c) => c.thread_id)).toEqual(["thr-wait", "thr-run"]);

    const mergedComputers = mergeProjectChatComputers([
      [
        {
          computer_id: "10",
          computer_name: "MacBook Air",
          is_own_computer: true,
          state: "offline",
          chats_count: 0,
        },
      ],
      [
        {
          computer_id: "10",
          computer_name: "MacBook Air",
          is_own_computer: true,
          state: "ok",
          synced_at: "2026-12-30T19:00:00Z",
          chats_count: 2,
        },
      ],
    ]);
    expect(mergedComputers).toHaveLength(1);
    expect(mergedComputers[0]?.state).toBe("ok");
  });
});

describe("Local Mac desktop project-chats sync builder", () => {
  it("redacts secrets and enforces fail-closed folder rules", () => {
    const clean = sanitizeProjectChatSnippet(
      "Use Bearer eyJhbGciOiJIUzI1NiJ9.secret12345 and sk-ant-api03-abcdefghijklmnop and uno_agt_1234567890ab password=hunter2!",
      240,
    );
    expect(clean).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(clean).not.toContain("sk-ant-api03");
    expect(clean).not.toContain("uno_agt_1234567890ab");
    expect(clean).not.toContain("hunter2!");
    expect(clean).toContain("[redacted]");

    expect(isLocalCwdAllowedForBotSync("/Users/mikhail/uno-project/fishcode", [])).toBe(false);
    expect(isLocalCwdAllowedForBotSync("/Users/mikhail/.ssh/keys", ["~"])).toBe(false);
    expect(
      isLocalCwdAllowedForBotSync("/Users/mikhail/uno-project/fishcode", ["~/uno-project"]),
    ).toBe(true);
    expect(
      isLocalCwdAllowedForBotSync("/Users/mikhail/other/secret", ["~/uno-project"]),
    ).toBe(false);
    // Strictly fail-closed: allowing ~/.claude/projects does NOT grant arbitrary project folders.
    expect(
      isLocalCwdAllowedForBotSync("/Users/mikhail/uno-project/fishcode", ["~/.claude/projects"]),
    ).toBe(false);
  });

  it("builds a clean snapshot skipping archived, helper, subagent, and agentsClosedAt threads", () => {
    const envId = "env-mac-local" as EnvironmentId;
    const projUnoWork = "proj-uno-work" as ProjectId;
    const projOther = "proj-other" as ProjectId;
    const thrLive = "thr-live" as ThreadId;
    const thrClosed = "thr-closed" as ThreadId;
    const thrArchived = "thr-archived" as ThreadId;
    const thrAssistant = "thr-assistant" as ThreadId;
    const thrSubagent = "thr-subagent" as ThreadId;
    const thrUnmatched = "thr-unmatched" as ThreadId;
    const msgUser = "msg-1" as MessageId;
    const msgBot = "msg-2" as MessageId;

    const envState = {
      projectIds: [projUnoWork, projOther],
      projectById: {
        [projUnoWork]: {
          id: projUnoWork,
          environmentId: envId,
          name: "uno-work-app",
          cwd: "/Users/mikhail/uno-project/uno-work-app",
          defaultModelSelection: null,
          scripts: [],
        },
        [projOther]: {
          id: projOther,
          environmentId: envId,
          name: "private-notes",
          cwd: "/Users/mikhail/private-notes",
          defaultModelSelection: null,
          scripts: [],
        },
      },
      threadIds: [thrLive, thrClosed, thrArchived, thrAssistant, thrSubagent, thrUnmatched],
      threadIdsByProjectId: {},
      threadShellById: {
        [thrClosed]: {
          id: thrClosed,
          environmentId: envId,
          projectId: projUnoWork,
          title: "Private thread",
          agentsClosedAt: "2026-12-30T18:00:00Z",
          archivedAt: null,
          createdAt: "2026-12-30T18:00:00Z",
          updatedAt: "2026-12-30T18:50:00Z",
        },
      },
      threadSessionById: {},
      threadTurnStateById: {},
      messageIdsByThreadId: {
        [thrLive]: [msgUser, msgBot],
      },
      messageByThreadId: {
        [thrLive]: {
          [msgUser]: {
            id: msgUser,
            role: "user",
            text: "Deploy with key ghp_abcdefghijklmnopqrstuvwxyz1234",
            createdAt: "2026-12-30T18:55:00Z",
            streaming: false,
          },
          [msgBot]: {
            id: msgBot,
            role: "assistant",
            text: "Ready to deploy to early channel?",
            createdAt: "2026-12-30T18:56:00Z",
            streaming: false,
          },
        },
      },
      activityIdsByThreadId: {},
      activityByThreadId: {},
      proposedPlanIdsByThreadId: {},
      proposedPlanByThreadId: {},
      turnDiffIdsByThreadId: {},
      turnDiffSummaryByThreadId: {},
      sidebarThreadSummaryById: {
        [thrLive]: {
          id: thrLive,
          environmentId: envId,
          projectId: projUnoWork,
          title: "Polish Project Chats OTA",
          interactionMode: "default",
          session: { status: "ready" },
          createdAt: "2026-12-30T18:00:00Z",
          archivedAt: null,
          pinnedAt: null,
          updatedAt: "2026-12-30T18:56:00Z",
          latestTurn: null,
          branch: "feat/fix1230-track5-ui",
          worktreePath: null,
          latestUserMessageAt: "2026-12-30T18:55:00Z",
          hasPendingApprovals: false,
          hasPendingUserInput: true,
          hasActionableProposedPlan: false,
        },
        [thrClosed]: {
          id: thrClosed,
          environmentId: envId,
          projectId: projUnoWork,
          title: "Private thread",
          interactionMode: "default",
          session: { status: "running" },
          createdAt: "2026-12-30T18:00:00Z",
          archivedAt: null,
          pinnedAt: null,
          updatedAt: "2026-12-30T18:50:00Z",
          latestTurn: null,
          branch: null,
          worktreePath: null,
          latestUserMessageAt: null,
          hasPendingApprovals: false,
          hasPendingUserInput: false,
          hasActionableProposedPlan: false,
        },
        [thrArchived]: {
          id: thrArchived,
          environmentId: envId,
          projectId: projUnoWork,
          title: "Archived chat",
          interactionMode: "default",
          session: null,
          createdAt: "2026-12-30T18:00:00Z",
          archivedAt: "2026-12-30T18:30:00Z",
          pinnedAt: null,
          updatedAt: "2026-12-30T18:30:00Z",
          latestTurn: null,
          branch: null,
          worktreePath: null,
          latestUserMessageAt: null,
          hasPendingApprovals: false,
          hasPendingUserInput: false,
          hasActionableProposedPlan: false,
        },
        [thrAssistant]: {
          id: thrAssistant,
          environmentId: envId,
          projectId: projUnoWork,
          title: "Assistant internal",
          assistantRole: "chat",
          interactionMode: "default",
          session: null,
          createdAt: "2026-12-30T18:00:00Z",
          archivedAt: null,
          pinnedAt: null,
          updatedAt: "2026-12-30T18:55:00Z",
          latestTurn: null,
          branch: null,
          worktreePath: null,
          latestUserMessageAt: null,
          hasPendingApprovals: false,
          hasPendingUserInput: false,
          hasActionableProposedPlan: false,
        },
        [thrSubagent]: {
          id: thrSubagent,
          environmentId: envId,
          projectId: projUnoWork,
          title: "Subagent worker",
          spawnKind: "subagent",
          interactionMode: "default",
          session: null,
          createdAt: "2026-12-30T18:00:00Z",
          archivedAt: null,
          pinnedAt: null,
          updatedAt: "2026-12-30T18:55:00Z",
          latestTurn: null,
          branch: null,
          worktreePath: null,
          latestUserMessageAt: null,
          hasPendingApprovals: false,
          hasPendingUserInput: false,
          hasActionableProposedPlan: false,
        },
        [thrUnmatched]: {
          id: thrUnmatched,
          environmentId: envId,
          projectId: projOther,
          title: "Personal taxes",
          interactionMode: "default",
          session: null,
          createdAt: "2026-12-30T18:00:00Z",
          archivedAt: null,
          pinnedAt: null,
          updatedAt: "2026-12-30T18:55:00Z",
          latestTurn: null,
          branch: null,
          worktreePath: null,
          latestUserMessageAt: null,
          hasPendingApprovals: false,
          hasPendingUserInput: false,
          hasActionableProposedPlan: false,
        },
      },
      bootstrapComplete: true,
    } as unknown as EnvironmentState;

    const { payload } = buildLocalMacSyncPayload({
      computerId: "10",
      computerName: "Mikhails-MacBook-Air",
      allowedFolders: ["~/uno-project"],
      bots: [BOT_UNO],
      localEnvState: envState,
      nowMs: NOW_MS,
    });

    expect(payload.computer_id).toBe("10");
    expect(payload.is_own_computer).toBe(true);
    expect(payload.replace).toBe(true);
    expect(payload.chats).toHaveLength(1);
    expect(payload.chats[0]).toMatchObject({
      thread_id: thrLive,
      project: "uno-work",
      title: "Polish Project Chats OTA",
      status: "waiting_user",
      app: "Uno Work",
      last_assistant_snippet: "Ready to deploy to early channel?",
      ended_note: "Waiting for your answer",
    });
    expect(payload.chats[0]?.last_human_ask).toContain("[redacted]");
    expect(payload.chats[0]?.last_human_ask).not.toContain("ghp_");
    // Anti-spoofing guard: cwd basename `uno-work-app` differs from slug `uno-work`, so `cwd` is omitted.
    expect(payload.chats[0]?.cwd).toBeUndefined();

    // Fail-closed per-bot Mac opt-in: a bot with only `"*"` in allowed_computers never gets Mac chats.
    const wildcardOnlyBot: BotProfile = { ...BOT_UNO, allowed_computers: ["*"] };
    const { payload: blocked } = buildLocalMacSyncPayload({
      computerId: "10",
      computerName: "Mikhails-MacBook-Air",
      allowedFolders: ["~/uno-project"],
      bots: [wildcardOnlyBot],
      localEnvState: envState,
      nowMs: NOW_MS,
    });
    expect(blocked.chats).toHaveLength(0);
  });

  it("distinguishes 404 (quiet legacy fallback) from 500 (throws to retain cached chats)", async () => {
    const client404 = createFluidBotsClient({
      baseUrl: "https://bots.example.test",
      apiKey: "test-key",
      fetchImpl: vi.fn(async () => jsonResponse({ error: "not_found" }, 404)) as unknown as typeof fetch,
    });
    const res404 = await client404.getProjectChats!("uno");
    expect(res404.chats).toEqual([]);
    expect(res404.stale).toBe(false);

    const client500 = createFluidBotsClient({
      baseUrl: "https://bots.example.test",
      apiKey: "test-key",
      fetchImpl: vi.fn(async () => jsonResponse({ error: "boom" }, 500)) as unknown as typeof fetch,
    });
    await expect(client500.getProjectChats!("uno")).rejects.toThrow(/HTTP 500/);
  });
});
