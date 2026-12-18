/**
 * Demo seed for the local Fluid Bots store: Misha's three real assistants as
 * they move to Uno Work 2.0 (WORK_V2_OVERHAUL.md §1) — Cooper, Uno and
 * Seersite — with one waiting choice card, two schedules on Uno, task traces
 * and memory notes, so local dev and screenshot tests show the real thing.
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

const LAUNCH_PLAN_MD = `# Launch Plan — Uno Work 2.0

The new Work for your account first, everyone else after a calm week.

## Checklist

- [x] Bots answer right away, long work goes to tasks
- [x] Settings in five pages
- [x] Checks green: lint, types, 42 tests
- [ ] Roll out to your account
- [ ] Changelog and docs in the same release
- [ ] Stage channel

## Phases

| Phase | Who | When |
| --- | --- | --- |
| Your account | Misha | Today |
| Stage channel | Early clients | After 3 quiet days |
| Everyone | All clients | Next week |

## Sign-off

Misha approves each phase. Roll back with one switch in the console.
`;

const ROLLOUT_METRICS_CSV = `Day,Active bots,Replies,Tasks done,Errors
Mon,3,128,14,0
Tue,3,142,17,1
Wed,3,156,19,0
Thu,3,171,22,0
Fri,3,164,20,0
`;

const RELEASE_READINESS_HTML = `<!doctype html>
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
  <h1>Release readiness</h1>
  <p>Work 2.0 · your account first</p>
  <ul>
    <li><span>Checks</span><span class="done">Green</span></li>
    <li><span>Docs</span><span class="done">Drafted</span></li>
    <li><span>Rollout</span><span>Waits for your pick</span></li>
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

function seedCooper(): DemoBotRecord {
  return {
    profile: {
      id: "cooper",
      name: "Cooper",
      emoji: "🧭",
      role: "Main Uno orchestrator and dev/ops partner for the whole uno-project.",
      character: "Direct · Brief · Nerdy",
      duties: [
        "Coordinate releases across fishcode, uno-console and Uno Work",
        "Watch production through the ops gate",
        "Keep Misha's product decisions in memory",
      ],
      projects: ["uno-project", "fishcode", "uno-work-app"],
      allowed_computers: ["ephemeral", "spark", "computer:395", "computer:10"],
      default_hand: "computer:395",
      connectors: ["gmail", "google-drive", "notion"],
      routing_rules: [
        { task_type: "UI work", tier: "deep", note: "Careful, high effort" },
        { task_type: "Small fixes", tier: "coder" },
        { task_type: "Quick answers", tier: "voice" },
      ],
      workspace_paths: {
        "uno-project": "~/projects/uno-project",
        fishcode: "~/projects/uno-project/fishcode",
        "uno-work-app": "~/projects/uno-project/uno-work-app",
      },
      model_roles: { voice: "voice", worker: "coder", distill: "distill" },
      telegram: { connected: false, legacy_username: "@cooper_helper_bot", legacy_host: "box-395" },
      engine: "fluid",
      created_at: "2026-12-10T09:00:00Z",
      updated_at: DEMO_NOW,
    },
    messages: [
      {
        seq: 1,
        id: "msg_cooper_1",
        sender: "bot",
        text: "Ночная сводка по проду. Всё спокойно — подробности ниже.",
        route: DEMO_VOICE_ROUTE,
        cards: [
          {
            kind: "report",
            id: "card_cooper_overnight",
            title: "Production overnight",
            summary: "No errors, two deploys went out, all three backups verified.",
            metrics: [
              { label: "Server errors", value: "0", tone: "good" },
              { label: "Deploys", value: "2" },
              { label: "API p95", value: "184 ms" },
            ],
            links: [
              { label: "Open Пульт", url: "https://pult.uno4.me/", open_in: "panel" },
              { label: "Changelog", url: "https://uno.place/changelog/", open_in: "external" },
            ],
            sections: [
              {
                heading: "Backups",
                table: {
                  columns: ["Backup", "Taken", "Size"],
                  rows: [
                    ["Database", "03:00", "2.4 GB"],
                    ["Files", "03:10", "18 GB"],
                    ["Config", "03:12", "4 MB"],
                  ],
                },
              },
            ],
            actions: [
              { label: "Restore drill", prompt: "Run a restore drill on the database backup." },
            ],
          },
        ],
        created_at: "2026-12-10T07:00:00Z",
      },
      {
        seq: 2,
        id: "msg_cooper_2",
        sender: "user",
        text: "Проверь, что Resend подписывает письма ключом DKIM 2048 после ротации.",
        created_at: "2026-12-10T13:40:00Z",
      },
      {
        seq: 3,
        id: "msg_cooper_3",
        sender: "bot",
        text: "Запустил проверку на **uno-work**: читаю DNS-записи `uno4.me` и отправляю тестовое письмо. Отпишусь с результатом.",
        task_ids: ["task_cooper_dkim"],
        route: DEMO_VOICE_ROUTE,
        created_at: "2026-12-10T13:40:03Z",
      },
      {
        seq: 4,
        id: "msg_cooper_4",
        sender: "user",
        text: "И подготовь выкатку Work 2.0 на мой аккаунт.",
        created_at: "2026-12-10T13:52:00Z",
      },
      {
        seq: 5,
        id: "msg_cooper_5",
        sender: "bot",
        text: "Сборка готова, проверки зелёные:\n\n- `bun lint` — 0 предупреждений\n- `bun typecheck` — чисто\n- 42 теста Work 2.0 прошли\n\nОдин вопрос перед выкаткой.",
        task_ids: ["task_cooper_rollout"],
        route: DEMO_VOICE_ROUTE,
        blocks: [
          {
            kind: "board",
            id: "block_cooper_launch_board",
            title: "Work 2.0 launch",
            columns: [
              {
                id: "ready",
                title: "Ready",
                items: [
                  { id: "b1", title: "Bots with live replies" },
                  { id: "b2", title: "Unified Settings", note: "5 pages instead of 12" },
                ],
              },
              {
                id: "in_progress",
                title: "In progress",
                items: [{ id: "b3", title: "Rollout to your account", tag: "Waits for you" }],
              },
              {
                id: "next",
                title: "Next",
                items: [
                  { id: "b4", title: "Changelog and docs" },
                  { id: "b5", title: "Stage channel" },
                ],
              },
            ],
          },
          {
            kind: "artifact",
            id: "block_cooper_launch_plan",
            doc_id: "doc_launch_plan",
            title: "Launch Plan.md",
            doc_kind: "markdown",
            excerpt: "Checklist, rollout phases and who signs off.",
            version: 2,
            action: "updated",
          },
        ],
        cards: [
          {
            kind: "choice",
            id: "card_cooper_rollout",
            question: "Как выкатываем Work 2.0?",
            task_id: "task_cooper_rollout",
            options: [
              {
                label: "Только мой аккаунт",
                description: "Остальные клиенты ничего не заметят",
                recommended: true,
              },
              { label: "Сначала stage", description: "Весь stage-канал, потом твой аккаунт" },
              { label: "Отложить до понедельника" },
            ],
          },
        ],
        created_at: "2026-12-10T13:58:00Z",
      },
    ],
    tasks: [
      {
        id: "task_cooper_dkim",
        bot_id: "cooper",
        title: "Check Resend DKIM",
        project: "uno-project",
        mode: "focused",
        status: "running",
        role_tier: "coder",
        target_hand: "computer:395",
        rules: ["Read-only: don't touch DNS", "Report the key length and signature result"],
        summary: "Sending a test email · 2 of 4 steps",
        steering_queue: [],
        created_at: "2026-12-10T13:40:03Z",
        updated_at: "2026-12-10T13:58:30Z",
      },
      {
        id: "task_cooper_rollout",
        bot_id: "cooper",
        title: "Choose rollout",
        project: "uno-work-app",
        mode: "focused",
        status: "waiting_user",
        role_tier: "deep",
        target_hand: "computer:395",
        rules: ["Production only through the ops gate", "Docs ship in the same release"],
        summary: "Waiting for you: how should Work 2.0 roll out?",
        waiting_question: "Как выкатываем Work 2.0?",
        waiting_options: [
          {
            label: "Только мой аккаунт",
            description: "Остальные клиенты ничего не заметят",
            recommended: true,
          },
          { label: "Сначала stage", description: "Весь stage-канал, потом твой аккаунт" },
          { label: "Отложить до понедельника" },
        ],
        steering_queue: [],
        created_at: "2026-12-10T13:52:02Z",
        updated_at: "2026-12-10T13:58:00Z",
      },
      {
        id: "task_cooper_backups",
        bot_id: "cooper",
        title: "Nightly backup check",
        project: "fishcode",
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
          fact(
            "mem_cooper_1",
            "preference",
            "Отчёты — коротко: итог первым абзацем, без простыней.",
          ),
          fact("mem_cooper_2", "convention", "Никаких цветных полос сбоку у карточек и плашек."),
          fact("mem_cooper_3", "decision", "Решения — квизом: 1–4 вопроса, рекомендуемый первым."),
        ],
      },
      "project:uno-project": {
        updated_at: DEMO_NOW,
        facts: [
          fact("mem_cooper_p1", "decision", "Прод с облака — только через ворота ops-gate."),
          fact("mem_cooper_p2", "fact", "Основное место работы — облако uno-work (box-395)."),
        ],
      },
      "project:fishcode": {
        updated_at: DEMO_NOW,
        facts: [fact("mem_cooper_f1", "convention", "Баланс меняется только через transactions.")],
      },
    },
    schedules: [],
    traces: {
      task_cooper_dkim: [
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
          label: "Read the DKIM record",
          hand: "computer:395",
          hand_label: "uno-work",
          command: "dig +short TXT resend._domainkey.uno4.me",
          exit_code: 0,
          duration_ms: 420,
          output: "v=DKIM1; k=rsa; p=MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA… (2048-bit key)",
          at: "2026-12-10T13:40:06Z",
        },
        {
          step: 3,
          kind: "exec",
          label: "Send a test email",
          hand: "ephemeral",
          command: "node send-test.mjs --to dkim-check@uno4.me",
          exit_code: 0,
          duration_ms: 1_830,
          output: "Sent · message 4f2c9a",
          at: "2026-12-10T13:58:30Z",
        },
      ],
      task_cooper_rollout: [
        {
          step: 1,
          kind: "exec",
          label: "Run the checks",
          hand: "computer:395",
          hand_label: "uno-work",
          command: "bun lint && bun typecheck && bun run test",
          exit_code: 0,
          duration_ms: 214_000,
          output: "0 warnings · types hold · 42 passed",
          at: "2026-12-10T13:56:00Z",
        },
        {
          step: 2,
          kind: "ask",
          label: "Ask how to roll out",
          provider: "gemini",
          at: "2026-12-10T13:58:00Z",
        },
      ],
      task_cooper_backups: [
        {
          step: 1,
          kind: "exec",
          label: "List backups",
          hand: "spark",
          command: "uno backups list --since 24h",
          exit_code: 0,
          duration_ms: 640,
          output: "db 03:00 · files 03:10 · config 03:12",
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
        bot_id: "cooper",
        title: "Launch Plan.md",
        kind: "markdown",
        content: LAUNCH_PLAN_MD,
        version: 2,
        updated_by: "bot",
        created_at: "2026-12-10T13:30:00Z",
        updated_at: "2026-12-10T13:58:00Z",
      },
      {
        id: "doc_rollout_metrics",
        bot_id: "cooper",
        title: "Rollout Metrics.csv",
        kind: "csv",
        content: ROLLOUT_METRICS_CSV,
        version: 1,
        updated_by: "bot",
        created_at: "2026-12-10T13:45:00Z",
        updated_at: "2026-12-10T13:45:00Z",
      },
      {
        id: "doc_status_widget",
        bot_id: "cooper",
        title: "Release Readiness.html",
        kind: "html",
        content: RELEASE_READINESS_HTML,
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
      role: "Personal assistant: daily reminders, the weekly digest and everyday tasks.",
      character: "Warm · Brief",
      duties: ["Morning reminders", "Weekly “What's new in Uno” draft", "Small errands"],
      projects: ["uno-project"],
      allowed_computers: ["ephemeral", "spark", "computer:395", "computer:10"],
      default_hand: "spark",
      connectors: ["gmail", "google-drive", "notion"],
      routing_rules: [
        { task_type: "Writing", tier: "deep" },
        { task_type: "Reminders", tier: "voice" },
      ],
      workspace_paths: { "uno-project": "~/projects/uno-project" },
      model_roles: { voice: "voice", worker: "coder", distill: "distill" },
      telegram: { connected: false, legacy_username: "@get_uno_bot", legacy_host: "box-395" },
      engine: "fluid",
      created_at: "2026-12-10T09:00:00Z",
      updated_at: DEMO_NOW,
    },
    messages: [
      {
        seq: 1,
        id: "msg_uno_1",
        sender: "bot",
        text: "Черновик «Что нового в Uno» за неделю готов — посмотри, когда будет минута.",
        task_ids: ["task_uno_digest"],
        route: DEMO_VOICE_ROUTE,
        cards: [
          {
            kind: "report",
            id: "card_uno_digest",
            title: "Weekly digest draft",
            summary: "Seven notable changes this week, two of them visible to clients.",
            metrics: [
              { label: "Changes", value: "7" },
              { label: "For clients", value: "2", tone: "good" },
            ],
            links: [
              {
                label: "Open draft",
                url: "https://digest.uno4.me/2026-w50",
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
        title: "Weekly digest draft",
        project: "uno-project",
        mode: "focused",
        status: "done",
        role_tier: "deep",
        target_hand: "spark",
        rules: ["Plain words, no jargon", "Two client-facing items first"],
        summary: "Draft ready: 7 changes, 2 for clients.",
        steering_queue: [],
        created_at: "2026-12-05T12:00:00Z",
        updated_at: "2026-12-05T12:04:00Z",
      },
    ],
    memory: {
      bot: {
        updated_at: DEMO_NOW,
        facts: [
          fact("mem_uno_1", "preference", "Напоминания — утром по Москве, не позже 10:00."),
          fact("mem_uno_2", "convention", "Дайджест — черновик на ревью, сам не публикует."),
        ],
      },
    },
    schedules: [
      {
        id: "sch_uno_digest",
        bot_id: "uno",
        name: "Weekly “What's new in Uno” draft",
        cron: "0 12 * * 5",
        timezone: "Europe/Moscow",
        label: "Fridays at 15:00 MSK",
        prompt:
          "Собери черновик «Что нового в Uno» за неделю: changelog, заметные коммиты, фичи для клиентов. Пришли мне на ревью.",
        project: "uno-project",
        target_hand: "spark",
        enabled: true,
        last_run_at: "2026-12-05T12:00:00Z",
        last_task_id: "task_uno_digest",
        created_at: "2026-12-01T09:00:00Z",
        updated_at: "2026-12-05T12:04:00Z",
      },
      {
        id: "sch_uno_dkim",
        bot_id: "uno",
        name: "Resend DKIM 2048 check",
        cron: "0 12 17 12 *",
        timezone: "America/Argentina/Buenos_Aires",
        label: "Dec 17 at 09:00 ART",
        prompt: "Проверь, что Resend подписывает uno4.me ключом DKIM 2048, и напиши результат.",
        project: "uno-project",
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
          label: "Read this week's changelog",
          hand: "spark",
          command: "git log --since=7.days --oneline",
          exit_code: 0,
          duration_ms: 900,
          output: "38 commits across 4 repositories",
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

function seedSeersite(): DemoBotRecord {
  return {
    profile: {
      id: "seersite",
      name: "Seersite",
      emoji: "🔭",
      role: "Seersite project lead: UX reviews, the design system, the Vault tree and release plans for Lars's team.",
      character: "Calm · Precise",
      duties: ["UX reviews", "Design system ratchet", "Release plans"],
      projects: ["seersite"],
      allowed_computers: ["ephemeral", "spark", "computer:10"],
      default_hand: "computer:10",
      connectors: ["google-drive", "notion"],
      routing_rules: [
        { task_type: "UX review", tier: "deep" },
        { task_type: "Copy fixes", tier: "coder" },
      ],
      workspace_paths: { seersite: "~/seersite" },
      model_roles: { voice: "voice", worker: "deep", distill: "distill" },
      engine: "fluid",
      created_at: "2026-12-10T09:00:00Z",
      updated_at: DEMO_NOW,
    },
    messages: [
      {
        seq: 1,
        id: "msg_seer_1",
        sender: "user",
        text: "Review the new Vault tree against the design system.",
        created_at: "2026-12-10T12:30:00Z",
      },
      {
        seq: 2,
        id: "msg_seer_2",
        sender: "bot",
        text: "Started a UX review on your Mac. I'll compare spacing, type and empty states with the design system and send a short list of fixes.",
        task_ids: ["task_seer_vault"],
        route: DEMO_VOICE_ROUTE,
        created_at: "2026-12-10T12:30:04Z",
      },
    ],
    tasks: [
      {
        id: "task_seer_vault",
        bot_id: "seersite",
        title: "Vault tree UX review",
        project: "seersite",
        mode: "focused",
        status: "running",
        role_tier: "deep",
        target_hand: "computer:10",
        rules: ["Read-only", "Max five fixes, most visible first"],
        summary: "Comparing empty states · 3 of 5 screens",
        steering_queue: [],
        created_at: "2026-12-10T12:30:04Z",
        updated_at: "2026-12-10T13:50:00Z",
      },
      {
        id: "task_seer_release",
        bot_id: "seersite",
        title: "Export release plan to Notion",
        project: "seersite",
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
          fact("mem_seer_1", "convention", "Lars's team reviews releases on Tuesdays."),
          fact("mem_seer_2", "preference", "Fix lists: five items at most, most visible first."),
        ],
      },
      "project:seersite": {
        updated_at: DEMO_NOW,
        facts: [fact("mem_seer_p1", "decision", "Experts stay anonymous everywhere in the UI.")],
      },
    },
    schedules: [],
    traces: {
      task_seer_vault: [
        {
          step: 1,
          kind: "exec",
          label: "Open the Vault tree",
          hand: "computer:10",
          hand_label: "Mac",
          command: "bun run storybook --smoke vault-tree",
          exit_code: 0,
          duration_ms: 12_400,
          output: "5 stories rendered",
          at: "2026-12-10T12:31:00Z",
        },
        {
          step: 2,
          kind: "think",
          label: "Compare with the design system",
          provider: "anthropic",
          duration_ms: 38_000,
          at: "2026-12-10T13:50:00Z",
        },
      ],
      task_seer_release: [
        {
          step: 1,
          kind: "error",
          label: "Export to Notion",
          hand: "spark",
          command: "notion export release-plan",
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
  const records = [seedCooper(), seedUno(), seedSeersite()];
  return new Map(records.map((record) => [record.profile.id, record]));
}
