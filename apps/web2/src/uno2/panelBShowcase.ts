/**
 * Demo-only showcase datasets for verifying every new `CONTRACT.md` field in
 * the right panel (`?showcase=panel-b`, `panel-b-stress`, `panel-b-empty`,
 * `panel-b-offline`). Never active in production builds (`!DEMO`).
 *
 * All data is fictional (bakery/storefront theme).
 *
 * @module uno2/panelBShowcase
 */
import { DEMO } from "../demo/demoFlag";
import type { BotTask } from "./types";

export type PanelBShowcaseMode = "panel-b" | "panel-b-stress" | "panel-b-empty" | "panel-b-offline";

export function activePanelBShowcase(): PanelBShowcaseMode | null {
  if (!DEMO || typeof window === "undefined") return null;
  try {
    const raw = new URLSearchParams(window.location.search).get("showcase");
    if (
      raw === "panel-b" ||
      raw === "panel-b-stress" ||
      raw === "panel-b-empty" ||
      raw === "panel-b-offline"
    ) {
      return raw;
    }
  } catch {
    // ignore URL parse issues
  }
  return null;
}

const PRICING_REPORT_MD = `# Pricing Page: What Changed

Updated the storefront pricing page for holiday pre-orders and seasonal boxes.

## Summary of Changes

- Replaced the three-tier grid with two clear choices (**Regulars** and **Seasonal Box**)
- Added mobile sticky summary bar with delivery day preview
- Checked contrast in both Light and Dark themes

## Verification

| Check | Result | Notes |
| --- | --- | --- |
| Mobile 375px layout | Passed | Zero horizontal overflow |
| Checkout handoff | Passed | Test order confirmed |
| Page load time | 0.7s | Down from 1.4s |

## Next Steps

1. Review PR #12 and merge when ready
2. Open Friday early access for newsletter readers
`;

const CHECKOUT_REPORT_MD = `# Checkout Audit Report

Ran a full pass across payment webhooks, email receipts, and pickup slots.

- **Payments:** 0 failures across 142 test transactions
- **Receipts:** SPF and DKIM verified, landed in primary inbox
- **Pickup slots:** Added capacity guard so Saturday 10:00 never oversells
`;

function makeAccessWaitingTask(id: string, title: string, wsId: string, wsTitle: string, minsAgo: number): BotTask {
  const ts = new Date(Date.now() - minsAgo * 60_000).toISOString();
  return {
    id,
    bot_id: "scout",
    title,
    headline: "Waiting for permission to run commands on studio",
    workstream: { id: wsId, title: wsTitle },
    mode: "focused",
    status: "waiting_user",
    role_tier: "coder",
    rules: [],
    summary: "Waiting for permission to run commands on studio",
    needs_you: {
      id: "access-studio-7f",
      kind: "access",
      text: "Allow running commands on “studio”",
      detail:
        "The bot runs on your subscription in the cloud and executes commands and file edits on this computer.",
      since: ts,
      action: {
        type: "press_card",
        card_id: "access-studio-7f",
        label: "Allow",
        value: "allow_access",
        decline: { label: "Not now", value: "deny_access" },
      },
    },
    runs_total: 1,
    runs: [
      {
        id: `run_${id}`,
        status: "waiting",
        model: "claude-opus-5-6",
        subscription: { id: "aisrc_claude", label: "Claude Max" },
        computer: { id: "142", name: "studio", kind: "cloud" },
        started_at: ts,
      },
    ],
    created_at: ts,
    updated_at: ts,
  };
}

export function buildShowcaseTasks(mode: PanelBShowcaseMode, resolvedIds: Readonly<Record<string, boolean>>): readonly BotTask[] {
  if (mode === "panel-b-empty" || mode === "panel-b-offline") return [];

  const now = Date.now();
  const ago = (m: number) => new Date(now - m * 60_000).toISOString();
  const accessAllowed = Boolean(resolvedIds["scout:access-studio-7f"]);
  const preordersAnswered = Boolean(resolvedIds["scout:question-preorders"]);

  const preordersTask: BotTask = preordersAnswered
    ? {
        id: "task_scout_preorders",
        bot_id: "scout",
        title: "Choose the opening day",
        headline: "Opening pre-orders for regulars on Friday morning.",
        workstream: { id: "project:shop", title: "Shop" },
        mode: "focused",
        status: "running",
        role_tier: "deep",
        target_hand: "computer:142",
        rules: ["Nothing goes live without a yes"],
        summary: "Opening pre-orders for regulars on Friday morning.",
        runs_total: 1,
        runs: [
          {
            id: "run_preorders_live",
            status: "running",
            model: "claude-opus-5-6",
            subscription: { id: "aisrc_claude", label: "Claude Max" },
            computer: { id: "142", name: "studio", kind: "cloud" },
            started_at: ago(0),
          },
        ],
        created_at: ago(18),
        updated_at: ago(0),
      }
    : {
        id: "task_scout_preorders",
        bot_id: "scout",
        title: "Choose the opening day",
        headline: "When do we open pre-orders?",
        workstream: { id: "project:shop", title: "Shop" },
        mode: "focused",
        status: "waiting_user",
        role_tier: "deep",
        target_hand: "computer:142",
        rules: ["Nothing goes live without a yes"],
        summary: "Waiting for you: when do pre-orders open?",
        waiting_question: "When do we open pre-orders?",
        waiting_options: [
          {
            label: "Regulars first, on Friday",
            description: "Newsletter readers get the link a day early",
            recommended: true,
          },
          { label: "Everyone at once", description: "The link goes on the main page today" },
          { label: "Wait until Monday" },
        ],
        needs_you: {
          id: "question-preorders",
          kind: "answer",
          text: "When do we open pre-orders?",
          detail: "The order form and menu are verified. Pick who gets access first.",
          since: ago(5),
          action: {
            type: "answer",
            options: [
              {
                label: "Regulars first, on Friday",
                description: "Newsletter readers get the link a day early",
                recommended: true,
              },
              { label: "Everyone at once", description: "The link goes on the main page today" },
              { label: "Wait until Monday" },
            ],
          },
        },
        created_at: ago(18),
        updated_at: ago(5),
      };

  const accessTasks = [
    makeAccessWaitingTask("tsk_acc_1", "Verify storefront build", "project:shop", "Shop", 6),
    makeAccessWaitingTask("tsk_acc_2", "Sync seasonal bread photos", "project:shop", "Shop", 7),
    makeAccessWaitingTask("tsk_acc_3", "Update pickup window rules", "project:shop", "Shop", 8),
    makeAccessWaitingTask("tsk_acc_4", "Run checkout smoke checks", "project:orders", "Orders", 9),
    makeAccessWaitingTask("tsk_acc_5", "Refresh invoice PDF template", "project:orders", "Orders", 10),
    makeAccessWaitingTask("tsk_acc_6", "Rotate staging webhook secret", "project:infra", "Infrastructure", 11),
    makeAccessWaitingTask("tsk_acc_7", "Prune stale preview deploys", "project:infra", "Infrastructure", 12),
    makeAccessWaitingTask("tsk_acc_8", "Export bakery catalog backup", "project:infra", "Infrastructure", 14),
  ].map((task): BotTask => {
    if (!accessAllowed) return task;
    const { needs_you: _cleared, ...rest } = task;
    return {
      ...rest,
      status: "running",
      headline: "Resumed on studio after your approval",
      runs: [
        {
          id: `run_live_${task.id}`,
          status: "running",
          model: "claude-opus-5-6",
          subscription: { id: "aisrc_claude", label: "Claude Max" },
          computer: { id: "142", name: "studio", kind: "cloud" },
          started_at: ago(0),
        },
      ],
    };
  });

  const core: BotTask[] = [
    preordersTask,
    // 1. Done task with rich deliverables, report.text, and multi-run resource breakdown
    {
      id: "tsk_pricing_page",
      bot_id: "scout",
      title: "Holiday pricing page",
      headline: "Two-tier pricing page is ready, mobile layout verified, PR opened.",
      workstream: { id: "project:shop", title: "Shop" },
      wish: "Simplify the holiday pre-order pricing page to two options and verify it on a phone.",
      mode: "focused",
      status: "done",
      role_tier: "deep",
      rules: [],
      summary: "Pricing page updated with two tiers, mobile bar verified, PR #12 ready.",
      runs_total: 2,
      runs: [
        {
          id: "run_price_1",
          status: "done",
          model: "gemini-3-pro",
          subscription: { id: "aisrc_gem", label: "Gemini AI Ultra" },
          part: "Part 1: Copy & layout audit",
          started_at: ago(48),
          ended_at: ago(38),
          usage: { tokens_in: 64000, tokens_out: 4100 },
        },
        {
          id: "run_price_2",
          status: "done",
          model: "claude-opus-5-6",
          subscription: { id: "aisrc_claude", label: "Claude Max" },
          computer: { id: "142", name: "studio", kind: "cloud" },
          part: "Part 2: Implementation & checks",
          started_at: ago(37),
          ended_at: ago(16),
          usage: { tokens_in: 182000, tokens_out: 9400 },
        },
      ],
      usage_summary: { tokens_in: 246000, tokens_out: 13500, cost_usd: null },
      deliverables: [
        {
          id: "del_pr_12",
          kind: "pr",
          title: "PR #12: Holiday two-tier pricing page",
          url: "https://github.com/example/shop/pull/12",
          created_at: ago(16),
        },
        {
          id: "del_doc_plan",
          kind: "file",
          title: "Launch Plan.md",
          doc_id: "doc_launch_plan",
          created_at: ago(18),
        },
        {
          id: "del_site_prev",
          kind: "site",
          title: "Live pricing preview",
          url: "https://example.com/pricing",
          created_at: ago(17),
        },
      ],
      report: {
        title: "Holiday pricing report",
        text: PRICING_REPORT_MD,
        updated_at: ago(16),
      },
      created_at: ago(50),
      updated_at: ago(16),
    },
    // 2. Active running task with live model badge
    {
      id: "tsk_email_dkim",
      bot_id: "scout",
      title: "Check order email deliverability",
      headline: "Verifying DKIM signature and inbox placement across major providers.",
      workstream: { id: "project:orders", title: "Orders" },
      wish: "Check that order emails reach people and don't land in spam.",
      mode: "focused",
      status: "running",
      role_tier: "coder",
      rules: [],
      summary: "Verifying DKIM signature and inbox placement.",
      runs_total: 1,
      runs: [
        {
          id: "run_email_1",
          status: "running",
          model: "claude-sonnet-4-6",
          computer: { id: "10", name: "Mac", kind: "own" },
          part: "DNS & inbox check",
          started_at: ago(4),
          usage: { tokens_in: 41200, tokens_out: 2800, cost_usd: 0.18 },
        },
      ],
      created_at: ago(5),
      updated_at: ago(1),
    },
    // 3. Calm waiting task (rate limit — NOT in Needs you!)
    {
      id: "tsk_seo_audit",
      bot_id: "scout",
      title: "Rewrite product descriptions for search",
      headline: "Paused on plan limit",
      workstream: { id: "project:shop", title: "Shop" },
      mode: "focused",
      status: "running",
      role_tier: "deep",
      rules: [],
      summary: "Waiting for plan reset",
      waiting: {
        reason: "limit",
        text: "Claude limit reached · resumes automatically at 19:00",
        until: new Date(now + 42 * 60_000).toISOString(),
      },
      runs_total: 1,
      runs: [
        {
          id: "run_seo_1",
          status: "waiting",
          model: "claude-opus-5-6",
          subscription: { id: "aisrc_claude", label: "Claude Max" },
          started_at: ago(22),
          note: "Hit plan quota after 8 of 12 breads; queued for automatic resume.",
        },
      ],
      created_at: ago(25),
      updated_at: ago(3),
    },
    // 4. Parallel burst (3 workers in one orchestrator card!)
    {
      id: "tsk_burst_1",
      bot_id: "scout",
      title: "Mobile checkout audit",
      headline: "All 3 payment methods pass on iOS Safari",
      workstream: { id: "project:orders", title: "Orders" },
      mode: "focused",
      status: "done",
      role_tier: "coder",
      rules: [],
      summary: "All 3 payment methods pass on iOS Safari",
      burst_id: "burst_store_audit",
      burst_title: "Pre-launch storefront audit",
      burst_index: 1,
      burst_total: 3,
      runs: [
        {
          id: "run_b1",
          status: "done",
          model: "gemini-3-flash",
          computer: { id: "142", name: "studio", kind: "cloud" },
          part: "Mobile checkout",
          started_at: ago(14),
          ended_at: ago(9),
          usage: { tokens_in: 38000, tokens_out: 2100, cost_usd: 0.04 },
        },
      ],
      report: {
        title: "Checkout Audit Report",
        text: CHECKOUT_REPORT_MD,
        updated_at: ago(9),
      },
      created_at: ago(15),
      updated_at: ago(9),
    },
    {
      id: "tsk_burst_2",
      bot_id: "scout",
      title: "Accessibility & keyboard check",
      headline: "Checking contrast and focus order across order form",
      workstream: { id: "project:orders", title: "Orders" },
      mode: "focused",
      status: "running",
      role_tier: "deep",
      rules: [],
      summary: "Checking contrast and focus order",
      burst_id: "burst_store_audit",
      burst_title: "Pre-launch storefront audit",
      burst_index: 2,
      burst_total: 3,
      runs: [
        {
          id: "run_b2",
          status: "running",
          model: "claude-opus-5-6",
          subscription: { id: "aisrc_claude", label: "Claude Max" },
          computer: { id: "142", name: "studio", kind: "cloud" },
          part: "Accessibility",
          started_at: ago(12),
        },
      ],
      created_at: ago(15),
      updated_at: ago(2),
    },
    {
      id: "tsk_burst_3",
      bot_id: "scout",
      title: "Image compression & CDN headers",
      headline: "Saved 1.8 MB across 12 bread photos",
      workstream: { id: "project:orders", title: "Orders" },
      mode: "focused",
      status: "done",
      role_tier: "coder",
      rules: [],
      summary: "Saved 1.8 MB across 12 bread photos",
      burst_id: "burst_store_audit",
      burst_title: "Pre-launch storefront audit",
      burst_index: 3,
      burst_total: 3,
      runs: [
        {
          id: "run_b3",
          status: "done",
          model: "gpt-5.4",
          computer: { id: "tmp_1", name: "Temporary sandbox", kind: "temporary" },
          part: "Image CDN",
          started_at: ago(13),
          ended_at: ago(8),
          usage: { tokens_in: 29000, tokens_out: 1400, cost_usd: 0.09 },
        },
      ],
      created_at: ago(15),
      updated_at: ago(8),
    },
    // 5. Done task in "Other" (no workstream) with doc_id report
    {
      id: "tsk_other_checklist",
      bot_id: "scout",
      title: "Opening day checklist",
      headline: "Checklist updated with Friday morning sequence.",
      mode: "micro",
      status: "done",
      role_tier: "voice",
      rules: [],
      summary: "Checklist updated with Friday morning sequence.",
      closed_at: ago(40),
      runs: [
        {
          id: "run_chk_1",
          status: "done",
          model: "gemini-3-flash",
          started_at: ago(45),
          ended_at: ago(43),
        },
      ],
      deliverables: [
        {
          id: "del_chk_html",
          kind: "report",
          title: "Opening Checklist.html",
          doc_id: "doc_status_widget",
        },
      ],
      report: {
        title: "Opening Checklist",
        doc_id: "doc_status_widget",
        updated_at: ago(43),
      },
      created_at: ago(46),
      updated_at: ago(40),
    },
    ...accessTasks,
  ];

  if (mode === "panel-b-stress") {
    const extra: BotTask[] = [];
    const streams = [
      { id: "project:shop", title: "Shop" },
      { id: "project:orders", title: "Orders" },
      { id: "project:infra", title: "Infrastructure" },
      undefined,
    ];
    for (let i = 1; i <= 20; i += 1) {
      const ws = streams[i % streams.length];
      const isRunning = i % 5 === 0;
      extra.push({
        id: `tsk_stress_${i}`,
        bot_id: "scout",
        title:
          i % 4 === 0
            ? `Very long storefront task title #${i} verifying clean truncation without breaking the right panel layout`
            : `Storefront follow-up check #${i}`,
        headline: isRunning
          ? "Running responsive visual diff across breakpoints."
          : i % 3 === 0
            ? "Checked responsive spacing, delivery cutoffs, and webhook retries across all regions."
            : "Completed cleanly with no regressions.",
        ...(ws ? { workstream: ws } : {}),
        mode: "focused",
        status: isRunning ? "running" : "done",
        role_tier: i % 2 === 0 ? "deep" : "coder",
        rules: [],
        summary: isRunning ? "Running responsive visual diff" : "Completed cleanly",
        ...(!isRunning ? { closed_at: ago(60 + i * 5) } : {}),
        runs: [
          {
            id: `run_s_${i}`,
            status: isRunning ? "running" : "done",
            model: i % 2 === 0 ? "claude-opus-5-6" : "gemini-3-pro",
            started_at: ago(70 + i * 5),
            ...(!isRunning ? { ended_at: ago(65 + i * 5) } : {}),
          },
        ],
        created_at: ago(80 + i * 5),
        updated_at: ago(60 + i * 5),
      });
    }
    return [...core, ...extra];
  }

  return core;
}
