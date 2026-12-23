/**
 * Sample data for the local Fluid Bots store: three assistants of an invented
 * neighbourhood bakery (Scout, Uno and Juniper) with one waiting choice card,
 * two schedules on Uno, task traces and memory notes, so local dev and
 * screenshot tests show a full screen.
 *
 * Everything here is made up, and stays that way: this repository is public,
 * so no real person, project, address or conversation belongs in it.
 *
 * @module uno2/fluidBotsDemoSeed
 */
import type {
  BotDoc,
  BotMessage,
  BotMessageRoute,
  BotProfile,
  BotSchedule,
  BotTask,
  MemoryFact,
  TaskTraceEntry,
} from "./types";

export interface DemoBotRecord {
  profile: BotProfile;
  messages: BotMessage[];
  tasks: BotTask[];
  memory: Record<string, { updated_at: string; facts: MemoryFact[] }>;
  schedules: BotSchedule[];
  traces: Record<string, TaskTraceEntry[]>;
  /** Collaborative cloud docs the person and the bot co-edit. */
  docs: BotDoc[];
}

export const DEMO_NOW = "2026-12-10T14:00:00Z";

export const DEMO_VOICE_ROUTE: BotMessageRoute = {
  source_id: "aisrc_gemini_personal",
  provider: "gemini",
  model: "gemini-3-flash",
  role: "voice",
};

const LAUNCH_PLAN_MD = `# Launch Plan: holiday pre-orders

Regulars first, everyone else after a calm weekend.

## Checklist

- [x] Order form works on a phone
- [x] Menu has photos and prices
- [x] Test order: paid, confirmed, printed
- [ ] Open pre-orders
- [ ] Post in the shop window and online
- [ ] Pickup list for the counter

## Phases

| Phase | Who | When |
| --- | --- | --- |
| Regulars | Newsletter readers | Friday morning |
| Neighbours | Shop visitors | After the weekend |
| Everyone | The whole site | Next week |

## Sign-off

Maya approves each phase. Pre-orders close with one switch in the shop.
`;

const ORDER_NUMBERS_CSV = `Day,Visitors,Orders,Loaves,Refunds
Mon,128,14,31,0
Tue,142,17,38,1
Wed,156,19,42,0
Thu,171,22,47,0
Fri,164,20,45,0
`;

const OPENING_CHECKLIST_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  body { font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 0; padding: 20px; color: #1a1a1a; background: #fff; }
  h1 { font-size: 16px; font-weight: 600; margin: 0 0 4px; }
  p { margin: 0 0 16px; color: #666; }
  ul { list-style: none; margin: 0; padding: 0; border: 1px solid #e5e5e5; border-radius: 10px; }
  li { display: flex; justify-content: space-between; padding: 10px 14px; border-top: 1px solid #e5e5e5; }
  li:first-child { border-top: 0; }
  .done { color: #666; }
  @media (prefers-color-scheme: dark) {
    body { background: #111; color: #eee; }
    ul, li { border-color: #2a2a2a; }
    p, .done { color: #999; }
  }
</style>
</head>
<body>
  <h1>Opening checklist</h1>
  <p>Holiday pre-orders</p>
  <ul>
    <li><span>Order form</span><span class="done">Works</span></li>
    <li><span>Menu</span><span class="done">Ready</span></li>
    <li><span>Opening day</span><span>Waits for your pick</span></li>
  </ul>
</body>
</html>
`;

const fact = (
  id: string,
  kind: MemoryFact["kind"],
  text: string,
  updated_at = DEMO_NOW,
): MemoryFact => ({ id, kind, text, updated_at });

function seedScout(): DemoBotRecord {
  return {
    profile: {
      id: "scout",
      name: "Scout",
      emoji: "🧭",
      role: "Runs the bakery's online side: orders, the website and what needs an answer.",
      character: "Direct · Brief · Curious",
      duties: [
        "Keep the website and the order form working",
        "Check payments and order emails every night",
        "Remember what the bakery decided and why",
      ],
      projects: ["bakery", "orders", "shop-site"],
      allowed_computers: ["ephemeral", "spark", "computer:142", "computer:10"],
      default_hand: "computer:142",
      connectors: ["gmail", "google-drive", "notion"],
      routing_rules: [
        { task_type: "UI work", tier: "deep", note: "Careful, high effort" },
        { task_type: "Small fixes", tier: "coder" },
        { task_type: "Quick answers", tier: "voice" },
      ],
      workspace_paths: {
        bakery: "~/projects/bakery",
        orders: "~/projects/bakery/orders",
        "shop-site": "~/projects/bakery/shop-site",
      },
      model_roles: { voice: "voice", worker: "coder", distill: "distill" },
      telegram: { connected: false, legacy_username: "@scout_helper_bot", legacy_host: "box-142" },
      engine: "fluid",
      created_at: "2026-12-10T09:00:00Z",
      updated_at: DEMO_NOW,
    },
    messages: [
      {
        seq: 1,
        id: "msg_scout_1",
        sender: "bot",
        text: "Last night at the shop: all quiet. Details below.",
        route: DEMO_VOICE_ROUTE,
        cards: [
          {
            kind: "report",
            id: "card_scout_overnight",
            title: "The shop overnight",
            summary: "No failed payments, 6 orders came in, all three backups verified.",
            metrics: [
              { label: "Failed payments", value: "0", tone: "good" },
              { label: "Orders", value: "6" },
              { label: "Page loads in", value: "0.8 s" },
            ],
            links: [
              { label: "Open the report", url: "https://shop.example/report", open_in: "panel" },
              { label: "Shop site", url: "https://shop.example/", open_in: "external" },
            ],
            sections: [
              {
                heading: "Backups",
                table: {
                  columns: ["Backup", "Taken", "Size"],
                  rows: [
                    ["Orders", "03:00", "2.4 GB"],
                    ["Photos", "03:10", "18 GB"],
                    ["Settings", "03:12", "4 MB"],
                  ],
                },
              },
            ],
            actions: [
              { label: "Restore drill", prompt: "Run a restore drill on the orders backup." },
            ],
          },
        ],
        created_at: "2026-12-10T07:00:00Z",
      },
      {
        seq: 2,
        id: "msg_scout_2",
        sender: "user",
        text: "Check that order emails reach people and don't land in spam.",
        created_at: "2026-12-10T13:40:00Z",
      },
      {
        seq: 3,
        id: "msg_scout_3",
        sender: "bot",
        text: "Started a check on **studio**: reading the mail settings of shop.example and sending a test letter. I'll write when it's done.",
        task_ids: ["task_scout_email"],
        route: DEMO_VOICE_ROUTE,
        created_at: "2026-12-10T13:40:03Z",
      },
      {
        seq: 4,
        id: "msg_scout_4",
        sender: "user",
        text: "And get the holiday pre-orders ready.",
        created_at: "2026-12-10T13:52:00Z",
      },
      {
        seq: 5,
        id: "msg_scout_5",
        sender: "bot",
        text: "The order page is ready:\n\n- The form works on a phone\n- The test order was paid and confirmed\n- All 12 breads have a photo and a price\n\nOne question before we open.",
        task_ids: ["task_scout_preorders"],
        route: DEMO_VOICE_ROUTE,
        blocks: [
          {
            kind: "board",
            id: "block_scout_launch_board",
            title: "Holiday pre-orders",
            columns: [
              {
                id: "ready",
                title: "Ready",
                items: [
                  { id: "b1", title: "Order form" },
                  { id: "b2", title: "Menu with photos", note: "12 breads" },
                ],
              },
              {
                id: "in_progress",
                title: "In progress",
                items: [{ id: "b3", title: "Opening day", tag: "Waits for you" }],
              },
              {
                id: "next",
                title: "Next",
                items: [
                  { id: "b4", title: "Shop window poster" },
                  { id: "b5", title: "Pickup list" },
                ],
              },
            ],
          },
          {
            kind: "artifact",
            id: "block_scout_launch_plan",
            doc_id: "doc_launch_plan",
            title: "Launch Plan.md",
            doc_kind: "markdown",
            excerpt: "Checklist, phases and who signs off.",
            version: 2,
            action: "updated",
          },
        ],
        cards: [
          {
            kind: "choice",
            id: "card_scout_preorders",
            question: "When do we open pre-orders?",
            task_id: "task_scout_preorders",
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
        ],
        created_at: "2026-12-10T13:58:00Z",
      },
    ],
    tasks: [
      {
        id: "task_scout_email",
        bot_id: "scout",
        title: "Check the order emails",
        project: "bakery",
        mode: "focused",
        status: "running",
        role_tier: "coder",
        target_hand: "computer:142",
        rules: ["Read-only: don't change the mail settings", "Say where the test letter landed"],
        summary: "Sending a test letter · 2 of 4 steps",
        steering_queue: [],
        created_at: "2026-12-10T13:40:03Z",
        updated_at: "2026-12-10T13:58:30Z",
      },
      {
        id: "task_scout_preorders",
        bot_id: "scout",
        title: "Choose the opening day",
        project: "shop-site",
        mode: "focused",
        status: "waiting_user",
        role_tier: "deep",
        target_hand: "computer:142",
        rules: ["Nothing goes live without a yes", "Prices come from the price list"],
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
        steering_queue: [],
        created_at: "2026-12-10T13:52:02Z",
        updated_at: "2026-12-10T13:58:00Z",
      },
      {
        id: "task_scout_backups",
        bot_id: "scout",
        title: "Nightly backup check",
        project: "orders",
        mode: "micro",
        status: "done",
        role_tier: "voice",
        target_hand: "spark",
        rules: ["Read-only"],
        summary: "All three backups are fresh and restorable.",
        steering_queue: [],
        created_at: "2026-12-10T06:55:00Z",
        updated_at: "2026-12-10T07:00:00Z",
      },
    ],
    memory: {
      bot: {
        updated_at: DEMO_NOW,
        facts: [
          fact("mem_scout_1", "preference", "Short reports: the result first, details below."),
          fact("mem_scout_2", "convention", "Prices are always shown with tax."),
          fact(
            "mem_scout_3",
            "decision",
            "Questions come with options, the recommended one first.",
          ),
        ],
      },
      "project:bakery": {
        updated_at: DEMO_NOW,
        facts: [
          fact("mem_scout_p1", "decision", "The site changes only before 7:00 or after closing."),
          fact("mem_scout_p2", "fact", "The shop site is built on the studio computer."),
        ],
      },
      "project:orders": {
        updated_at: DEMO_NOW,
        facts: [fact("mem_scout_f1", "convention", "A refund always gets a note with the reason.")],
      },
    },
    schedules: [],
    traces: {
      task_scout_email: [
        {
          step: 1,
          kind: "think",
          label: "Plan the check",
          provider: "gemini",
          model: "gemini-3-flash",
          duration_ms: 1_200,
          at: "2026-12-10T13:40:04Z",
        },
        {
          step: 2,
          kind: "exec",
          label: "Read the mail settings",
          hand: "computer:142",
          hand_label: "studio",
          command: "dig +short TXT shop.example",
          exit_code: 0,
          duration_ms: 420,
          output: "v=spf1 include:mail.example ~all",
          at: "2026-12-10T13:40:06Z",
        },
        {
          step: 3,
          kind: "exec",
          label: "Send a test letter",
          hand: "ephemeral",
          command: "node send-test.mjs --to hello@shop.example",
          exit_code: 0,
          duration_ms: 1_830,
          output: "Sent · message 4f2c9a",
          at: "2026-12-10T13:58:30Z",
        },
      ],
      task_scout_preorders: [
        {
          step: 1,
          kind: "exec",
          label: "Run the checks",
          hand: "computer:142",
          hand_label: "studio",
          command: "npm run check-orders",
          exit_code: 0,
          duration_ms: 214_000,
          output: "form ok · payment ok · 12 breads ok",
          at: "2026-12-10T13:56:00Z",
        },
        {
          step: 2,
          kind: "ask",
          label: "Ask about the opening day",
          provider: "gemini",
          at: "2026-12-10T13:58:00Z",
        },
      ],
      task_scout_backups: [
        {
          step: 1,
          kind: "exec",
          label: "List backups",
          hand: "spark",
          command: "uno backups list --since 24h",
          exit_code: 0,
          duration_ms: 640,
          output: "orders 03:00 · photos 03:10 · settings 03:12",
          at: "2026-12-10T06:56:00Z",
        },
        {
          step: 2,
          kind: "result",
          label: "All three backups are fresh",
          at: "2026-12-10T07:00:00Z",
        },
      ],
    },
    docs: [
      {
        id: "doc_launch_plan",
        bot_id: "scout",
        title: "Launch Plan.md",
        kind: "markdown",
        content: LAUNCH_PLAN_MD,
        version: 2,
        updated_by: "bot",
        created_at: "2026-12-10T13:30:00Z",
        updated_at: "2026-12-10T13:58:00Z",
      },
      {
        id: "doc_order_numbers",
        bot_id: "scout",
        title: "Order Numbers.csv",
        kind: "csv",
        content: ORDER_NUMBERS_CSV,
        version: 1,
        updated_by: "bot",
        created_at: "2026-12-10T13:45:00Z",
        updated_at: "2026-12-10T13:45:00Z",
      },
      {
        id: "doc_status_widget",
        bot_id: "scout",
        title: "Opening Checklist.html",
        kind: "html",
        content: OPENING_CHECKLIST_HTML,
        version: 1,
        updated_by: "bot",
        created_at: "2026-12-10T13:50:00Z",
        updated_at: "2026-12-10T13:50:00Z",
      },
    ],
  };
}

function seedUno(): DemoBotRecord {
  return {
    profile: {
      id: "uno",
      name: "Uno",
      emoji: "🟣",
      role: "Personal assistant: daily reminders, the weekly newsletter and small errands.",
      character: "Warm · Brief",
      duties: ["Morning reminders", "Weekly “Fresh this week” draft", "Small errands"],
      projects: ["bakery"],
      allowed_computers: ["ephemeral", "spark", "computer:142", "computer:10"],
      default_hand: "spark",
      connectors: ["gmail", "google-drive", "notion"],
      routing_rules: [
        { task_type: "Writing", tier: "deep" },
        { task_type: "Reminders", tier: "voice" },
      ],
      workspace_paths: { bakery: "~/projects/bakery" },
      model_roles: { voice: "voice", worker: "coder", distill: "distill" },
      telegram: {
        connected: false,
        legacy_username: "@everyday_helper_bot",
        legacy_host: "box-142",
      },
      engine: "fluid",
      created_at: "2026-12-10T09:00:00Z",
      updated_at: DEMO_NOW,
    },
    messages: [
      {
        seq: 1,
        id: "msg_uno_1",
        sender: "bot",
        text: "The draft of “Fresh this week” is ready. Have a look when you have a minute.",
        task_ids: ["task_uno_digest"],
        route: DEMO_VOICE_ROUTE,
        cards: [
          {
            kind: "report",
            id: "card_uno_digest",
            title: "Weekly newsletter draft",
            summary: "Seven bits of news this week, two of them new breads.",
            metrics: [
              { label: "News", value: "7" },
              { label: "New breads", value: "2", tone: "good" },
            ],
            links: [
              {
                label: "Open draft",
                url: "https://shop.example/news/2026-w50",
                open_in: "panel",
              },
            ],
          },
        ],
        created_at: "2026-12-05T12:04:00Z",
      },
    ],
    tasks: [
      {
        id: "task_uno_digest",
        bot_id: "uno",
        title: "Weekly newsletter draft",
        project: "bakery",
        mode: "focused",
        status: "done",
        role_tier: "deep",
        target_hand: "spark",
        rules: ["Plain words, no jargon", "New breads first"],
        summary: "Draft ready: 7 bits of news, 2 new breads.",
        steering_queue: [],
        created_at: "2026-12-05T12:00:00Z",
        updated_at: "2026-12-05T12:04:00Z",
      },
    ],
    memory: {
      bot: {
        updated_at: DEMO_NOW,
        facts: [
          fact("mem_uno_1", "preference", "Reminders come in the morning, 10:00 at the latest."),
          fact(
            "mem_uno_2",
            "convention",
            "The newsletter is a draft: it goes out only after a yes.",
          ),
        ],
      },
    },
    schedules: [
      {
        id: "sch_uno_digest",
        bot_id: "uno",
        name: "Weekly “Fresh this week” draft",
        cron: "0 12 * * 5",
        timezone: "Europe/Lisbon",
        label: "Fridays at 12:00",
        prompt:
          "Draft the “Fresh this week” letter: new breads, opening hours and one photo. Send it to me first.",
        project: "bakery",
        target_hand: "spark",
        enabled: true,
        last_run_at: "2026-12-05T12:00:00Z",
        last_task_id: "task_uno_digest",
        created_at: "2026-12-01T09:00:00Z",
        updated_at: "2026-12-05T12:04:00Z",
      },
      {
        id: "sch_uno_flour",
        bot_id: "uno",
        name: "Holiday flour order",
        cron: "0 12 17 12 *",
        timezone: "Europe/Lisbon",
        label: "Dec 17 at 12:00",
        prompt: "Count the pre-orders and tell me how much flour to order for the holidays.",
        project: "bakery",
        target_hand: "ephemeral",
        enabled: true,
        created_at: "2026-12-09T18:00:00Z",
        updated_at: "2026-12-09T18:00:00Z",
      },
    ],
    traces: {
      task_uno_digest: [
        {
          step: 1,
          kind: "exec",
          label: "Read this week's notes",
          hand: "spark",
          command: "ls notes/2026-w50",
          exit_code: 0,
          duration_ms: 900,
          output: "7 notes, 4 photos",
          at: "2026-12-05T12:01:00Z",
        },
        {
          step: 2,
          kind: "think",
          label: "Write the draft",
          provider: "anthropic",
          duration_ms: 41_000,
          at: "2026-12-05T12:03:00Z",
        },
        {
          step: 3,
          kind: "result",
          label: "Draft saved to Uno Drive",
          at: "2026-12-05T12:04:00Z",
        },
      ],
    },
    docs: [],
  };
}

function seedJuniper(): DemoBotRecord {
  return {
    profile: {
      id: "juniper",
      name: "Juniper",
      emoji: "🌿",
      role: "Looks after the menu: page design, photos and the price list.",
      character: "Calm · Precise",
      duties: ["Design reviews", "Menu photos", "Price list"],
      projects: ["menu"],
      allowed_computers: ["ephemeral", "spark", "computer:10"],
      default_hand: "computer:10",
      connectors: ["google-drive", "notion"],
      routing_rules: [
        { task_type: "Design review", tier: "deep" },
        { task_type: "Copy fixes", tier: "coder" },
      ],
      workspace_paths: { menu: "~/projects/menu" },
      model_roles: { voice: "voice", worker: "deep", distill: "distill" },
      engine: "fluid",
      created_at: "2026-12-10T09:00:00Z",
      updated_at: DEMO_NOW,
    },
    messages: [
      {
        seq: 1,
        id: "msg_juniper_1",
        sender: "user",
        text: "Review the new menu page before it goes to print.",
        created_at: "2026-12-10T12:30:00Z",
      },
      {
        seq: 2,
        id: "msg_juniper_2",
        sender: "bot",
        text: "Started a design review on your Mac. I'll check spacing, type and photos and send a short list of fixes.",
        task_ids: ["task_juniper_menu"],
        route: DEMO_VOICE_ROUTE,
        created_at: "2026-12-10T12:30:04Z",
      },
    ],
    tasks: [
      {
        id: "task_juniper_menu",
        bot_id: "juniper",
        title: "Menu page design review",
        project: "menu",
        mode: "focused",
        status: "running",
        role_tier: "deep",
        target_hand: "computer:10",
        rules: ["Read-only", "Max five fixes, most visible first"],
        summary: "Checking the photos · 3 of 5 pages",
        steering_queue: [],
        created_at: "2026-12-10T12:30:04Z",
        updated_at: "2026-12-10T13:50:00Z",
      },
      {
        id: "task_juniper_prices",
        bot_id: "juniper",
        title: "Export the price list to Notion",
        project: "menu",
        mode: "micro",
        status: "failed",
        role_tier: "coder",
        target_hand: "spark",
        rules: [],
        summary: "Notion didn't answer in time. Try again later.",
        steering_queue: [],
        created_at: "2026-12-10T10:10:00Z",
        updated_at: "2026-12-10T10:12:00Z",
      },
    ],
    memory: {
      bot: {
        updated_at: DEMO_NOW,
        facts: [
          fact("mem_juniper_1", "convention", "The menu changes on Tuesdays."),
          fact("mem_juniper_2", "preference", "Fix lists: five items at most, most visible first."),
        ],
      },
      "project:menu": {
        updated_at: DEMO_NOW,
        facts: [fact("mem_juniper_p1", "decision", "Every bread lists what is in it.")],
      },
    },
    schedules: [],
    traces: {
      task_juniper_menu: [
        {
          step: 1,
          kind: "exec",
          label: "Open the menu page",
          hand: "computer:10",
          hand_label: "Mac",
          command: "npm run preview -- menu",
          exit_code: 0,
          duration_ms: 12_400,
          output: "5 pages rendered",
          at: "2026-12-10T12:31:00Z",
        },
        {
          step: 2,
          kind: "think",
          label: "Compare with the old menu",
          provider: "anthropic",
          duration_ms: 38_000,
          at: "2026-12-10T13:50:00Z",
        },
      ],
      task_juniper_prices: [
        {
          step: 1,
          kind: "error",
          label: "Export to Notion",
          hand: "spark",
          command: "notion export price-list",
          exit_code: 1,
          duration_ms: 120_000,
          output: "Timed out after 120 s",
          at: "2026-12-10T10:12:00Z",
        },
      ],
    },
    docs: [],
  };
}

export function seedDemoBots(): Map<string, DemoBotRecord> {
  const records = [seedScout(), seedUno(), seedJuniper()];
  return new Map(records.map((record) => [record.profile.id, record]));
}
