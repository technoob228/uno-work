import type { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vitest";

import {
  EnvironmentHttpError,
  EnvironmentUnavailableError,
} from "../../environments/http/target";
import {
  CONSOLE_PROJECT_ID_RE,
  HandoverPlanError,
  collectHandoverInventories,
  mergeProjectsAcrossInventories,
  normalizeGitRemote,
  parseHandoverPlanSseChunk,
  requestHandoverPlan,
  sanitizeHandoverPlan,
  toCanonicalProjectId,
  type HandoverEnvFetchRequest,
} from "./handoverInventoryClient";
import type {
  HandoverCollectionProgress,
  HandoverInventoryRequest,
  HandoverInventoryResponse,
  HandoverPlan,
  HandoverPlanProgressEvent,
} from "./handoverTypes";

function makeInventory(
  overrides: Partial<HandoverInventoryResponse> & {
    readonly computer: HandoverInventoryResponse["computer"];
  },
): HandoverInventoryResponse {
  return {
    schema_version: 1,
    collected_at: "2026-12-19T20:00:00Z",
    projects: [],
    threads: [],
    assistant: { present: false },
    automations: [],
    apps: [],
    audit: {
      total_threads: 0,
      active_or_waiting: 0,
      recent_idle: 0,
      deep_parsed: 0,
      titles_only: 0,
      skipped_archived: 0,
      skipped_agents_closed: 0,
      skipped_old_or_empty: 0,
      secrets_redacted_count: 0,
      cli_sessions_count: 0,
      duration_ms: 42,
    },
    ...overrides,
  };
}

function makeSamplePlan(overrides: Partial<HandoverPlan> = {}): HandoverPlan {
  return {
    schema_version: 1,
    generated_at: "2026-12-19T20:05:00Z",
    fallback_used: false,
    model_used: "uno/deep",
    summary: {
      total_deals: 2,
      to_handover: 2,
      to_ignore: 0,
      waiting_human: 1,
      active: 1,
      projects_count: 1,
      offline_computers: [],
      skipped_history_count: 10,
    },
    projects: [
      {
        canonical_id: "app",
        name: "app",
        git_remote: "github.com/org/app",
        locations: [
          {
            computer_id: "computer:mac-1",
            environment_id: "env-mac",
            computer_name: "Misha Mac",
            path: "/Users/misha/projects/app",
          },
        ],
        auto_sync_eligible: true,
      },
    ],
    deals: [
      {
        deal_id: "thread:env-mac:t-1",
        source_kind: "uno_thread",
        computer_id: "computer:mac-1",
        environment_id: "env-mac",
        computer_name: "Misha Mac",
        thread_id: "t-1",
        project_canonical_id: "app",
        project_name: "app",
        title: "Fix checkout webhook",
        goal: "Ship retry handling for payment webhooks",
        state: "active",
        last_result: "Tests running on cloud box",
        turn_count: 8,
        compacted: false,
        agents_closed: false,
        recommended_mode: "takeover",
        recommended_reason: "Active thread with fresh context",
        assigned_bot_key: "proj:app",
      },
      {
        deal_id: "thread:env-cloud:t-2",
        source_kind: "uno_thread",
        computer_id: "computer:395",
        environment_id: "env-cloud",
        computer_name: "uno-work",
        box_id: 395,
        thread_id: "t-2",
        project_canonical_id: "app",
        project_name: "app",
        title: "Private notes",
        goal: "Personal draft",
        state: "waiting_human",
        last_result: "Waiting for owner",
        turn_count: 2,
        compacted: false,
        agents_closed: true,
        recommended_mode: "takeover",
        recommended_reason: "LLM mistakenly tried to take over",
        assigned_bot_key: "main",
      },
    ],
    bots: [
      {
        bot_key: "main",
        is_existing: false,
        is_main: true,
        name: "Uno",
        role_summary: "Main coordinator",
        projects: ["*", "app", "app"],
        workspace_paths: { app: "/Users/misha/projects/app" },
        allowed_computers: ["*", "computer:395", "ephemeral"],
        default_hand: "ephemeral",
        deal_ids: ["thread:env-cloud:t-2"],
        active_count: 0,
        waiting_count: 1,
        recent_memory_count: 0,
        top_highlights: ["Coordinates workspace"],
        inherit_assistant_memory: true,
      },
      {
        bot_key: "proj:app",
        is_existing: false,
        is_main: false,
        name: "App Bot",
        role_summary: "Owns org/app",
        projects: ["app", "*"],
        workspace_paths: { app: "/home/unowork/projects/app" },
        allowed_computers: ["computer:395"],
        default_hand: "computer:395",
        deal_ids: ["thread:env-mac:t-1"],
        active_count: 1,
        waiting_count: 0,
        recent_memory_count: 2,
        top_highlights: ["Fix checkout webhook"],
      },
    ],
    ...overrides,
  };
}

function makeSseStreamResponse(chunks: readonly string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream; charset=utf-8" },
  });
}

describe("normalizeGitRemote & mergeProjectsAcrossInventories", () => {
  it("normalizes SSH, HTTPS, SCP, credentialed and bare git remotes into host/org/repo", () => {
    expect(normalizeGitRemote("git@github.com:org/repo.git")).toBe("github.com/org/repo");
    expect(normalizeGitRemote("https://github.com/org/repo.git")).toBe("github.com/org/repo");
    expect(normalizeGitRemote("ssh://git@github.com/org/repo")).toBe("github.com/org/repo");
    expect(normalizeGitRemote("ssh://git@github.com:22/Org/Repo.GIT/")).toBe(
      "github.com/org/repo",
    );
    expect(normalizeGitRemote("https://x-access-token:secret@github.com/org/repo.git/")).toBe(
      "github.com/org/repo",
    );
    expect(normalizeGitRemote("git@gitlab.com:group/sub/service.git")).toBe(
      "gitlab.com/group/sub/service",
    );
    expect(normalizeGitRemote("   ")).toBeUndefined();
    expect(normalizeGitRemote(undefined)).toBeUndefined();
  });

  it("generates valid console canonical_id slugs matching ^[a-z0-9][a-z0-9._-]{0,63}$", () => {
    const samples = [
      "Uno Work App",
      "---My_Repo.v2---",
      "Мой Проект 2026!",
      "A".repeat(90),
      "!!!",
    ];
    for (const sample of samples) {
      const id = toCanonicalProjectId(sample);
      expect(id).toMatch(CONSOLE_PROJECT_ID_RE);
    }
    expect(toCanonicalProjectId("Мой Проект")).toBe("moy-proekt");
  });

  it("merges the same git_remote across computers and keeps distinct remotes separate", () => {
    const macInv = makeInventory({
      computer: {
        environment_id: "env-mac",
        computer_id: "computer:mac",
        name: "Misha Mac",
        platform: "darwin",
        is_local_mac: true,
      },
      projects: [
        {
          name: "app",
          path: "/Users/misha/code/app",
          git_remote: "git@github.com:org/app.git",
          is_uno_project: true,
        },
        {
          name: "app",
          path: "/Users/misha/code/other-app",
          git_remote: "git@github.com:other-org/app.git",
          is_uno_project: false,
        },
      ],
    });
    const cloudInv = makeInventory({
      computer: {
        environment_id: "env-395",
        computer_id: "computer:395",
        box_id: 395,
        name: "uno-work",
        platform: "linux",
      },
      projects: [
        {
          name: "app",
          path: "/home/unowork/projects/app",
          git_remote: "https://github.com/org/app",
          is_uno_project: true,
        },
      ],
    });

    const merged = mergeProjectsAcrossInventories([macInv, cloudInv]);
    expect(merged).toHaveLength(2);

    const orgApp = merged.find((p) => p.git_remote === "github.com/org/app");
    expect(orgApp).toBeDefined();
    expect(orgApp?.canonical_id).toMatch(CONSOLE_PROJECT_ID_RE);
    expect(orgApp?.locations).toEqual([
      {
        computer_id: "computer:mac",
        environment_id: "env-mac",
        computer_name: "Misha Mac",
        path: "/Users/misha/code/app",
      },
      {
        computer_id: "computer:395",
        environment_id: "env-395",
        computer_name: "uno-work",
        path: "/home/unowork/projects/app",
      },
    ]);

    const otherApp = merged.find((p) => p.git_remote === "github.com/other-org/app");
    expect(otherApp).toBeDefined();
    expect(otherApp?.canonical_id).not.toBe(orgApp?.canonical_id);
    expect(otherApp?.canonical_id).toMatch(CONSOLE_PROJECT_ID_RE);
  });
});

describe("collectHandoverInventories", () => {
  it("collects 2 online environments in parallel, merges git_remote projects, and puts a timed-out 3rd machine in offline_computers[]", async () => {
    const progressEvents: HandoverCollectionProgress[] = [];

    const fetchEnvJson = vi.fn(async (req: HandoverEnvFetchRequest): Promise<unknown> => {
      if (req.environmentId === ("env-mac" as EnvironmentId)) {
        return makeInventory({
          computer: {
            environment_id: "env-mac",
            computer_id: "computer:mac-1",
            name: "Misha Mac",
            platform: "darwin",
            is_local_mac: true,
          },
          projects: [
            {
              name: "app",
              path: "/Users/misha/app",
              git_remote: "git@github.com:org/app.git",
              is_uno_project: true,
            },
          ],
          threads: [
            {
              thread_id: "t-mac-1",
              title: "Refactor checkout",
              project_name: "app",
              workspace_root: "/Users/misha/app",
              git_remote: "git@github.com:org/app.git",
              status: "running",
              pending_approval_count: 0,
              pending_user_input_count: 0,
              has_actionable_plan: false,
              pending_for_you: false,
              pinned: false,
              archived: false,
              agents_closed: false,
              turn_count: 5,
              compacted: false,
              created_at: "2026-12-19T18:00:00Z",
              updated_at: "2026-12-19T19:50:00Z",
              last_active_at: "2026-12-19T19:50:00Z",
              excerpt_bytes: 320,
              deep_included: true,
            },
          ],
        });
      }

      if (req.environmentId === ("env-cloud" as EnvironmentId)) {
        return makeInventory({
          computer: {
            environment_id: "env-cloud",
            computer_id: "computer:395",
            box_id: 395,
            name: "uno-work",
            platform: "linux",
          },
          projects: [
            {
              name: "app",
              path: "/home/unowork/projects/app",
              git_remote: "https://github.com/org/app",
              is_uno_project: true,
            },
          ],
          threads: [
            {
              thread_id: "t-cloud-1",
              title: "Deploy billing fix",
              project_name: "app",
              workspace_root: "/home/unowork/projects/app",
              git_remote: "https://github.com/org/app",
              status: "waiting",
              pending_approval_count: 0,
              pending_user_input_count: 1,
              has_actionable_plan: false,
              pending_for_you: true,
              pinned: false,
              archived: false,
              agents_closed: false,
              turn_count: 3,
              compacted: false,
              created_at: "2026-12-19T17:00:00Z",
              updated_at: "2026-12-19T19:55:00Z",
              last_active_at: "2026-12-19T19:55:00Z",
              excerpt_bytes: 400,
              deep_included: true,
            },
          ],
        });
      }

      // 3rd environment hangs until aborted / timed out.
      return await new Promise<unknown>((_resolve, reject) => {
        req.signal?.addEventListener("abort", () => {
          reject(req.signal?.reason ?? new DOMException("Timed out", "TimeoutError"));
        });
      });
    });

    const result = await collectHandoverInventories({
      targets: [
        {
          environmentId: "env-mac" as EnvironmentId,
          computerId: "computer:mac-1",
          name: "Misha Mac",
          isLocalMachine: true,
        },
        {
          environmentId: "env-cloud" as EnvironmentId,
          computerId: "computer:395",
          boxId: 395,
          name: "uno-work",
          isLocalMachine: false,
        },
        {
          environmentId: "env-slow" as EnvironmentId,
          computerId: "computer:777",
          boxId: 777,
          name: "sleeping-box",
          isLocalMachine: false,
        },
      ],
      perComputerTimeoutMs: 40,
      fetchEnvJson,
      onProgress: (ev) => progressEvents.push(ev),
    });

    expect(result.inventories).toHaveLength(2);
    expect(result.offline_computers).toHaveLength(1);
    expect(result.offline_computers[0]).toMatchObject({
      environment_id: "env-slow",
      computer_id: "computer:777",
      name: "sleeping-box",
      reason: "timeout",
    });

    // Projects from both online machines were merged into 1 project with 2 locations.
    expect(result.merged_projects).toHaveLength(1);
    expect(result.merged_projects[0]?.git_remote).toBe("github.com/org/app");
    expect(result.merged_projects[0]?.locations).toHaveLength(2);

    // Live progress started at 0 and finished at 3/3 with 2 threads, 1 deduplicated project, 1 offline.
    expect(progressEvents[0]).toEqual({
      phase: "collecting",
      completedComputers: 0,
      totalComputers: 3,
      foundThreads: 0,
      foundProjects: 0,
      offlineCount: 0,
    });
    expect(progressEvents.at(-1)).toEqual({
      phase: "collecting",
      completedComputers: 3,
      totalComputers: 3,
      foundThreads: 2,
      foundProjects: 1,
      offlineCount: 1,
    });
  });

  it("classifies offline, unauthorized, unsupported_version (404), and 5xx errors into offline_computers[] without swallowing", async () => {
    const fetchEnvJson = vi.fn(async (req: HandoverEnvFetchRequest): Promise<unknown> => {
      switch (req.environmentId) {
        case "env-404" as EnvironmentId:
          throw new EnvironmentHttpError(404, "Not Found", req.environmentId);
        case "env-401" as EnvironmentId:
          throw new EnvironmentHttpError(401, "Unauthorized", req.environmentId);
        case "env-503" as EnvironmentId:
          throw new EnvironmentHttpError(503, "Service Unavailable", req.environmentId);
        case "env-500" as EnvironmentId:
          throw new EnvironmentHttpError(500, "Internal Server Error", req.environmentId);
        case "env-net" as EnvironmentId:
          throw new EnvironmentUnavailableError(req.environmentId, "Could not reach daemon");
        default:
          throw new Error("unexpected");
      }
    });

    const result = await collectHandoverInventories({
      targets: [
        { environmentId: "env-404" as EnvironmentId, name: "Legacy Box" },
        { environmentId: "env-401" as EnvironmentId, name: "Expired Session Box" },
        { environmentId: "env-503" as EnvironmentId, name: "Waking Box" },
        { environmentId: "env-500" as EnvironmentId, name: "Broken Box" },
        { environmentId: "env-net" as EnvironmentId, name: "Unreachable Mac" },
        { name: "Sleeping Laptop", status: "offline", computerId: "computer:mac-off" },
      ],
      fetchEnvJson,
    });

    expect(result.inventories).toHaveLength(0);
    expect(result.offline_computers).toHaveLength(6);

    const reasonByName = Object.fromEntries(
      result.offline_computers.map((c) => [c.name, c.reason]),
    );
    expect(reasonByName).toEqual({
      "Legacy Box": "unsupported_version",
      "Expired Session Box": "unauthorized",
      "Waking Box": "offline",
      "Broken Box": "error",
      "Unreachable Mac": "offline",
      "Sleeping Laptop": "offline",
    });
  });

  it("keeps include_cli_history false by default and sends true ONLY to the local machine when opted in", async () => {
    const recordedBodies = new Map<string, HandoverInventoryRequest>();
    const fetchEnvJson = vi.fn(async (req: HandoverEnvFetchRequest): Promise<unknown> => {
      recordedBodies.set(req.environmentId, req.body as HandoverInventoryRequest);
      return makeInventory({
        computer: {
          environment_id: req.environmentId,
          name: req.environmentId,
          platform: req.environmentId === ("env-mac" as EnvironmentId) ? "darwin" : "linux",
        },
      });
    });

    const targets = [
      { environmentId: "env-mac" as EnvironmentId, name: "Local Mac", isLocalMachine: true },
      { environmentId: "env-cloud" as EnvironmentId, name: "Cloud Box", isLocalMachine: false },
    ];

    // Default (includeCliHistory omitted): false everywhere
    await collectHandoverInventories({ targets, fetchEnvJson });
    expect(recordedBodies.get("env-mac")).toMatchObject({
      include_uno_chats: true,
      include_cli_history: false,
      read_cli_history: false,
      idle_days: 14,
      max_deep_chats: 150,
    });
    expect(recordedBodies.get("env-cloud")).toMatchObject({
      include_uno_chats: true,
      include_cli_history: false,
      read_cli_history: false,
    });

    // Opt-in includeCliHistory: true → ONLY local machine gets true; cloud stays false
    recordedBodies.clear();
    await collectHandoverInventories({
      targets,
      includeCliHistory: true,
      idleDays: 21,
      maxDeepChats: 100,
      fetchEnvJson,
    });
    expect(recordedBodies.get("env-mac")).toMatchObject({
      include_cli_history: true,
      read_cli_history: true,
      idle_days: 21,
      max_deep_chats: 100,
    });
    expect(recordedBodies.get("env-cloud")).toMatchObject({
      include_cli_history: false,
      read_cli_history: false,
    });
  });
});

describe("requestHandoverPlan & sanitizeHandoverPlan", () => {
  it("streams SSE progress events and returns a sanitized HandoverPlan", async () => {
    const rawPlan = makeSamplePlan();
    const sseBody = [
      'event: progress\ndata: {"phase":"classifying","processed":5,"total":20,"projects_count":1,"active_count":1,"message":"Разбираем дела…"}',
      '\n\nevent: progress\ndata: {"phase":"synthesizing","processed":20,"total":20,"projects_count":1,"active_count":1,"message":"Собираем команду ботов…"}',
      `\n\nevent: result\ndata: ${JSON.stringify({ plan: rawPlan })}\n\n`,
    ];
    // Split mid-frame to verify chunked SSE reassembly.
    const full = sseBody.join("");
    const chunks = [full.slice(0, 60), full.slice(60, 170), full.slice(170)];

    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      expect(headers.get("accept")).toContain("text/event-stream");
      expect(init?.method).toBe("POST");
      return makeSseStreamResponse(chunks);
    }) as unknown as typeof fetch;

    const progress: HandoverPlanProgressEvent[] = [];
    const plan = await requestHandoverPlan({
      inventories: [],
      offline_computers: [{ environment_id: "env-slow", name: "Mac", reason: "timeout" }],
      existing_bots: [
        { id: "bot-existing-main", name: "Uno", is_main: true, projects: ["app"] },
      ],
      connected_ai_sources: ["uno-ai"],
      include_cli_sessions: false,
      fetchImpl,
      onProgress: (ev) => progress.push(ev),
    });

    expect(progress).toHaveLength(2);
    expect(progress[0]?.phase).toBe("classifying");
    expect(progress[0]?.processed).toBe(5);
    expect(progress[1]?.phase).toBe("synthesizing");

    // Sanitizer guarantees:
    // 1. No bot contains "*" in projects or allowed_computers.
    for (const bot of plan.bots) {
      expect(bot.projects).not.toContain("*");
      expect(bot.allowed_computers).not.toContain("*");
    }

    // 2. Existing main bot is marked is_existing: true with existing_bot_id preserved.
    const mainBot = plan.bots.find((b) => b.is_main);
    expect(mainBot?.is_existing).toBe(true);
    expect(mainBot?.existing_bot_id).toBe("bot-existing-main");

    // 3. agents_closed deal is forced to recommended_mode: "ignore".
    const closedDeal = plan.deals.find((d) => d.deal_id === "thread:env-cloud:t-2");
    expect(closedDeal?.agents_closed).toBe(true);
    expect(closedDeal?.recommended_mode).toBe("ignore");

    // 4. Summary counts and offline_computers are consistent after sanitization.
    expect(plan.summary.to_handover).toBe(1);
    expect(plan.summary.to_ignore).toBe(1);
    expect(plan.summary.offline_computers).toEqual([
      { environment_id: "env-slow", name: "Mac", reason: "timeout" },
    ]);
  });

  it("supports plain application/json responses and surfaces SSE error events clearly", async () => {
    const sample = makeSamplePlan();
    const jsonFetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ plan: sample }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    ) as unknown as typeof fetch;

    const jsonPlan = await requestHandoverPlan({
      inventories: [],
      offline_computers: [],
      existing_bots: [],
      connected_ai_sources: ["uno-ai"],
      include_cli_sessions: false,
      fetchImpl: jsonFetch,
    });
    expect(jsonPlan.schema_version).toBe(1);
    expect(jsonPlan.bots.every((b) => !b.projects.includes("*"))).toBe(true);
    expect(jsonPlan.deals.find((d) => d.agents_closed)?.recommended_mode).toBe("ignore");

    // SSE error event throws HandoverPlanError
    const errFetch = vi.fn(async () =>
      makeSseStreamResponse(['event: error\ndata: {"error":"Quota exceeded","code":"quota"}\n\n']),
    ) as unknown as typeof fetch;

    await expect(
      requestHandoverPlan({
        inventories: [],
        offline_computers: [],
        existing_bots: [],
        connected_ai_sources: [],
        include_cli_sessions: false,
        fetchImpl: errFetch,
      }),
    ).rejects.toThrowError(HandoverPlanError);
  });

  it("forces agents_closed from source inventories even if LLM omitted agents_closed on the deal", () => {
    const inventoryWithClosedThread = makeInventory({
      computer: {
        environment_id: "env-mac",
        computer_id: "computer:mac-1",
        name: "Misha Mac",
        platform: "darwin",
      },
      threads: [
        {
          thread_id: "t-1",
          title: "Secret HR chat",
          status: "waiting",
          pending_approval_count: 0,
          pending_user_input_count: 0,
          has_actionable_plan: false,
          pending_for_you: true,
          pinned: false,
          archived: false,
          agents_closed: true,
          turn_count: 4,
          compacted: false,
          created_at: "2026-12-19T10:00:00Z",
          updated_at: "2026-12-19T12:00:00Z",
          last_active_at: "2026-12-19T12:00:00Z",
          excerpt_bytes: 0,
          deep_included: false,
        },
      ],
    });

    const rawPlan = makeSamplePlan();
    const sanitized = sanitizeHandoverPlan(rawPlan, {
      inventories: [inventoryWithClosedThread],
      existingBots: [{ id: "bot-app-42", name: "App Bot", projects: ["app"] }],
    });

    // t-1 had agents_closed: false in LLM output, but true in inventory -> forced ignore
    const t1 = sanitized.deals.find((d) => d.thread_id === "t-1");
    expect(t1?.agents_closed).toBe(true);
    expect(t1?.recommended_mode).toBe("ignore");

    // App Bot matched by name against existing_bots -> marked is_existing: true
    const appBot = sanitized.bots.find((b) => b.bot_key === "proj:app");
    expect(appBot?.is_existing).toBe(true);
    expect(appBot?.existing_bot_id).toBe("bot-app-42");
    expect(appBot?.projects).toEqual(["app"]);
  });

  it("parses SSE chunks with comments, CRLF, and malformed data gracefully", () => {
    const chunk =
      ": heartbeat\r\n\r\nevent: progress\r\ndata: {\"phase\":\"collecting\",\"processed\":1,\"total\":3,\"projects_count\":2,\"active_count\":1,\"message\":\"Scanning\"}\r\n\r\ndata: not-json\r\n\r\ndata: [DONE]\r\n\r\n";
    const parsed = parseHandoverPlanSseChunk(chunk);
    expect(parsed.frames).toHaveLength(1);
    expect(parsed.frames[0]?.event).toBe("progress");
    expect(parsed.rest).toBe("");
  });
});
