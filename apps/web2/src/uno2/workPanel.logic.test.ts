import { describe, expect, it } from "vitest";

import { shouldAutoFocusAgentTab } from "../components/uno2/botPanelAutoOpen";
import { groupTasks, summarizeWorkCounts, taskPillLabel } from "./taskApp.logic";
import type { BotProfile, BotTask } from "./types";
import {
  activeModelOf,
  askingTaskOf,
  effectiveNeedsYou,
  formatRunModel,
  formatUsageCost,
  groupActiveModel,
  groupByWorkstream,
  groupNeedsYou,
  isSafeDeliverableUrl,
  OTHER_WORKSTREAM_ID,
  resolveDeliverables,
  resolveTaskReport,
  resultWords,
  summarizeRuns,
  workTaskStatusLabel,
} from "./workPanel.logic";

const bot = { id: "scout", name: "Scout", emoji: "🧭" } as BotProfile;
const task = (id: string, extra: Partial<BotTask> = {}): BotTask => ({
  id,
  bot_id: "scout",
  title: `Task ${id}`,
  mode: "focused",
  status: "running",
  role_tier: "coder",
  rules: [],
  summary: "",
  created_at: "2026-12-24T18:00:00Z",
  updated_at: "2026-12-24T18:10:00Z",
  ...extra,
});

describe("workPanel.logic", () => {
  it("groups 8 tasks sharing needs_you.id into ONE cluster and excludes waiting tasks", () => {
    const sharedNeed = {
      id: "access-a_7f",
      kind: "access" as const,
      text: "Allow running commands on demo-work",
      detail: "Commands run on demo-work.",
      since: "2026-12-24T19:00:00Z",
      action: {
        type: "press_card" as const,
        card_id: "access-a_7f",
        label: "Allow",
        value: "allow_access",
      },
    };
    const tasks = [
      ...Array.from({ length: 8 }, (_, i) =>
        task(`t${i}`, { status: "waiting_user", needs_you: sharedNeed }),
      ),
      task("limit", {
        status: "running",
        waiting: { reason: "limit", text: "Claude limit, resumes at 18:00" },
      }),
    ];
    const groups = groupTasks([bot], { scout: tasks });
    const clusters = groupNeedsYou(groups);
    expect(clusters).toHaveLength(1);
    expect(clusters[0]!.count).toBe(8);
    expect(clusters[0]!.needsYou.detail).toBe("Commands run on demo-work.");
  });

  it("groups by stable workstream.id and places tasks without workstream into Other last", () => {
    const groups = groupTasks([bot], {
      scout: [
        task("no_ws", { status: "running" }),
        task("shop_1", { workstream: { id: "ws:shop", title: "Shop" }, status: "running" }),
        task("shop_2", { workstream: { id: "ws:shop", title: "Shop renamed" }, status: "done", result: "Live: https://example.com" }),
        task("infra_1", { workstream: { id: "ws:infra", title: "Infra" }, status: "done", closed_at: "2026-12-24T18:10:00Z" }),
      ],
    });
    const sections = groupByWorkstream(groups);
    expect(sections.map((s) => s.id)).toEqual(["ws:shop", "ws:infra", OTHER_WORKSTREAM_ID]);
    expect(sections[0]!.groups).toHaveLength(2);
    expect(sections.at(-1)!.title).toBe("Other");
  });

  it("picks the running model from runs[] and never formats $0 cost", () => {
    const t = task("m", {
      runs: [
        {
          id: "r1",
          status: "done",
          model: "gemini-3-pro",
          started_at: "2026-12-24T18:00:00Z",
          ended_at: "2026-12-24T18:05:00Z",
          usage: { tokens_in: 10000, tokens_out: 1000, cost_usd: 0 },
        },
        {
          id: "r2",
          status: "running",
          model: "claude-opus-5-6",
          subscription: { id: "s1", label: "Claude Max" },
          started_at: "2026-12-24T18:06:00Z",
        },
      ],
    });
    expect(activeModelOf(t)).toBe("Opus 5.6");
    expect(formatUsageCost(0)).toBeNull();
    expect(formatUsageCost(null)).toBeNull();
    expect(formatUsageCost(0.42)).toBe("$0.42");
    const summary = summarizeRuns(t.runs);
    expect(summary.models).toEqual(["Gemini 3 Pro", "Opus 5.6"]);
    expect(summary.computers).toEqual([]);
    expect(summary.totalCostUsd).toBeNull();
    expect(summary.usedSubscription).toBe(true);
  });

  it("validates deliverable URLs strictly (https: or /v1/ only) and resolves reports in doc_id -> url -> text order", () => {
    expect(isSafeDeliverableUrl("https://github.com/org/repo/pull/1")).toBe(true);
    expect(isSafeDeliverableUrl("/v1/artifacts/scout/report.md")).toBe(true);
    expect(isSafeDeliverableUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeDeliverableUrl("http://insecure.example/x")).toBe(false);

    const [group] = groupTasks([bot], {
      scout: [
        task("d", {
          status: "done",
          deliverables: [
            { id: "d1", kind: "pr", title: "PR #12", url: "https://github.com/a/b/pull/12" },
            { id: "d2", kind: "file", title: "Spec", doc_id: "doc_1", url: "https://example.com/spec" },
            { id: "d3", kind: "site", title: "Bad", url: "javascript:void(0)" },
          ],
        }),
      ],
    });
    const delivs = resolveDeliverables(group!);
    expect(delivs[0]!.external).toBe(true);
    expect(delivs[1]!.docId).toBe("doc_1");
    expect(delivs[1]!.external).toBe(false);
    expect(delivs[2]!.url).toBeUndefined();

    expect(
      resolveTaskReport({
        title: "R",
        doc_id: "doc_9",
        url: "https://example.com/r",
        text: "# hi",
        updated_at: "2026-12-24T18:00:00Z",
      })?.target,
    ).toEqual({ mode: "doc", docId: "doc_9" });
    expect(
      resolveTaskReport({
        title: "R",
        url: "https://example.com/r",
        text: "# hi",
        updated_at: "2026-12-24T18:00:00Z",
      })?.target,
    ).toEqual({ mode: "url", url: "https://example.com/r" });
    expect(
      resolveTaskReport({
        title: "R",
        text: "# hi",
        updated_at: "2026-12-24T18:00:00Z",
      })?.target,
    ).toEqual({ mode: "markdown", text: "# hi" });
    expect(resolveTaskReport(undefined)).toBeNull();
  });

  it("never steals focus when the person is typing or viewing another tab", () => {
    expect(
      shouldAutoFocusAgentTab({
        panelOpen: true,
        activeView: "tasks",
        userTypingInPanel: false,
        hasDirtyActiveEditor: false,
      }),
    ).toBe(true);
    expect(
      shouldAutoFocusAgentTab({
        panelOpen: true,
        activeView: "tab",
        userTypingInPanel: false,
        hasDirtyActiveEditor: false,
      }),
    ).toBe(false);
    expect(
      shouldAutoFocusAgentTab({
        panelOpen: true,
        activeView: "tasks",
        userTypingInPanel: true,
        hasDirtyActiveEditor: false,
      }),
    ).toBe(false);
  });

  it("detects running burst workers and sorts live/ready workstreams ahead of permission-only ones", () => {
    const sharedNeed = {
      id: "acc-1",
      kind: "access" as const,
      text: "Allow studio",
      since: "2026-12-24T18:10:00Z",
    };
    const groups = groupTasks([bot], {
      scout: [
        task("blocked", {
          status: "waiting_user",
          needs_you: sharedNeed,
          workstream: { id: "ws:infra", title: "Infra" },
          updated_at: "2026-12-24T18:20:00Z",
        }),
        task("b1", {
          status: "done",
          burst_id: "b_audit",
          burst_title: "Storefront audit",
          burst_index: 1,
          workstream: { id: "ws:orders", title: "Orders" },
          updated_at: "2026-12-24T18:05:00Z",
        }),
        task("b2", {
          status: "running",
          burst_id: "b_audit",
          burst_title: "Storefront audit",
          burst_index: 2,
          workstream: { id: "ws:orders", title: "Orders" },
          runs: [{ id: "rb2", status: "running", model: "claude-opus-5-6", started_at: "2026-12-24T18:06:00Z" }],
          updated_at: "2026-12-24T18:06:00Z",
        }),
      ],
    });
    const sections = groupByWorkstream(groups);
    expect(sections.map((s) => s.id)).toEqual(["ws:orders", "ws:infra"]);
    const burstGroup = sections[0]!.groups[0]!;
    expect(workTaskStatusLabel(burstGroup).tone).toBe("working");
    expect(groupActiveModel(burstGroup)).toBe("Opus 5.6");
  });

  it("never loses a user question alongside a shared access blocker or inside a burst", () => {
    const sharedAccess = {
      id: "access-studio-7f",
      kind: "access" as const,
      text: "Allow running commands on studio",
      since: "2026-12-24T18:10:00Z",
    };
    const tasks: BotTask[] = [
      ...Array.from({ length: 8 }, (_, i) =>
        task(`acc_${i}`, { status: "waiting_user", needs_you: sharedAccess }),
      ),
      task("question_1", {
        status: "waiting_user",
        title: "Choose the opening day",
        waiting_question: "When do we open pre-orders?",
        waiting_options: [{ label: "Friday", recommended: true }, { label: "Monday" }],
      }),
      task("burst_done", {
        status: "done",
        burst_id: "b_q",
        burst_title: "Rollout",
        burst_index: 1,
      }),
      task("burst_asks", {
        status: "waiting_user",
        burst_id: "b_q",
        burst_title: "Rollout",
        burst_index: 2,
        waiting_question: "Confirm DNS cutover?",
      }),
    ];
    const groups = groupTasks([bot], { scout: tasks });
    const clusters = groupNeedsYou(groups);
    expect(clusters).toHaveLength(3);
    expect(clusters.map((c) => c.needsYou.text)).toEqual(
      expect.arrayContaining([
        "Allow running commands on studio",
        "When do we open pre-orders?",
        "Confirm DNS cutover?",
      ]),
    );
  });

  it("single source of truth for working and for-you counts across header pill and panel", () => {
    const sharedAccess = {
      id: "access-studio-7f",
      kind: "access" as const,
      text: "Allow running commands on studio",
      since: "2026-12-24T18:10:00Z",
    };
    const tasks: BotTask[] = [
      // 8 tasks sharing 1 permission -> 1 for you
      ...Array.from({ length: 8 }, (_, i) =>
        task(`acc_${i}`, { status: "waiting_user", needs_you: sharedAccess }),
      ),
      // 1 user question -> +1 for you (total 2 for you)
      task("preorders", {
        status: "waiting_user",
        title: "Choose the opening day",
        waiting_question: "When do we open pre-orders?",
      }),
      // 1 running task -> 1 working
      task("email", { status: "running" }),
      // 1 running burst (2 parts, 1 done + 1 running) -> +1 working (total 2 working)
      task("b1", { status: "done", burst_id: "b_audit", burst_title: "Audit", burst_index: 1 }),
      task("b2", { status: "running", burst_id: "b_audit", burst_title: "Audit", burst_index: 2 }),
      // 1 waiting on rate limit -> NOT working, NOT for you
      task("seo", {
        status: "running",
        waiting: { reason: "limit", text: "Claude limit reached" },
      }),
      // 1 finished deliverable -> NOT for you
      task("pricing", {
        status: "done",
        deliverables: [{ id: "d1", kind: "pr", title: "PR #12", url: "https://github.com/a/b/pull/12" }],
      }),
    ];
    const groups = groupTasks([bot], { scout: tasks });
    const counts = summarizeWorkCounts(groups);
    expect(counts).toEqual({ working: 2, needsYou: 2 });
    expect(taskPillLabel(groups)).toBe("2 working · 2 for you");
    expect(groupNeedsYou(groups)).toHaveLength(counts.needsYou);
  });

  it("answers go to the part of a parallel job that asked, and every such part counts", () => {
    const need = {
      id: "q",
      kind: "answer" as const,
      text: "Which payment methods?",
      since: "2026-12-24T19:00:00Z",
      action: { type: "answer" as const, question_id: "card_2" },
    };
    const part = (n: number, extra: Partial<BotTask>) =>
      task(`p${n}`, { burst_id: "b", burst_index: n, burst_total: 3, ...extra });
    const groups = groupTasks([bot], {
      scout: [
        part(1, { status: "done", result: "Live: https://example.com" }),
        part(2, { status: "waiting_user", needs_you: need }),
        part(3, { status: "waiting_user", needs_you: need }),
      ],
    });
    const [cluster] = groupNeedsYou(groups);
    expect(cluster!.tasks.map((t) => t.id)).toEqual(["p2", "p3"]);
    expect(cluster!.count).toBe(2);
    expect(askingTaskOf(groups[0]!)!.id).toBe("p2");
    expect(workTaskStatusLabel(groups[0]!).label).toBe("Needs you");
    expect(groupByWorkstream(groups)[0]!.needsYouCount).toBe(1);
  });

  it("a parallel job shows what all its parts made", () => {
    const made = (n: number) =>
      task(`p${n}`, {
        status: "done",
        burst_id: "b",
        burst_index: n,
        deliverables: [{ id: "d", kind: "file", title: `File ${n}`, doc_id: `doc${n}` }],
      });
    const [group] = groupTasks([bot], { scout: [made(1), made(2)] });
    const items = resolveDeliverables(group!);
    expect(items.map((item) => item.title)).toEqual(["File 1", "File 2"]);
    expect(new Set(items.map((item) => item.id)).size).toBe(2);
  });

  it("the next question of the same task is another need; a closed task needs nothing", () => {
    const asking = (question_id: string) =>
      effectiveNeedsYou(task("t", { status: "waiting_user", waiting_question: "?", question_id }));
    expect(asking("card_1")!.id).not.toBe(asking("card_2")!.id);
    const need = { id: "n", kind: "access" as const, text: "Allow", since: "2026-12-24T19:00:00Z" };
    const closed = task("c", { needs_you: need, closed_at: "2026-12-24T19:01:00Z" });
    expect(effectiveNeedsYou(closed)).toBeNull();
  });

  it("the headline goes first and doesn't hide the rest of the result", () => {
    const done = task("d", { status: "done", headline: "The page is ready." });
    const result = "The page is ready.\n\nRegulars pay 12, the box is 29.";
    expect(resultWords({ ...done, result })).toEqual({
      lead: "The page is ready.",
      rest: "Regulars pay 12, the box is 29.",
    });
    expect(resultWords({ ...done, result: "Regulars pay 12." }).rest).toBe("Regulars pay 12.");
    expect(resultWords({ ...done, result: "The page is ready." }).rest).toBe("");
    expect(resultWords(task("r", { headline: "Counting bags" })).rest).toBe("");
  });

  it("names Gemini models the way people know them", () => {
    expect(formatRunModel("gemini-4-neon-xhigh")).toBe("Gemini 4 Neon");
    expect(formatRunModel("google/gemini-3-flash")).toBe("Gemini 3 Flash");
  });
});
