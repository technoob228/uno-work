import "../../../index.css";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { page } from "vitest/browser";
import { afterEach, describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";

import type { FluidBotsClient } from "../../../uno2/fluidBotsApi";
import type { ApplyHandoverPlanResult } from "../../../uno2/onboarding/handoverApply";
import type {
  HandoverBotProposal,
  HandoverDeal,
  HandoverInventoryResponse,
  HandoverPlan,
} from "../../../uno2/onboarding/handoverTypes";
import type {
  OnboardingProfileV1,
  SetupScanV1,
} from "../../../uno2/onboarding/magic/setupScanTypes";
import type { BotProfile } from "../../../uno2/types";
import { botKeyLabel, MagicOnboardingView } from "./MagicOnboardingView";
import { type MagicOnboardingIo, useMagicOnboarding } from "./useMagicOnboarding";

/**
 * The whole Work 2.0 onboarding in a real browser, on the real state machine,
 * with the network replaced by realistic answers that arrive over time.
 *
 * VITE_MAGIC_ONB_SHOTS=<dir> writes a screenshot of every step, light and dark.
 */
const shotDir = import.meta.env.VITE_MAGIC_ONB_SHOTS as string | undefined;

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

const SCAN: SetupScanV1 = {
  schema_version: 1,
  scanned_at: "2026-12-21T00:00:00Z",
  duration_ms: 840,
  agents: [
    { id: "claude", installed: true, signed_in: true, sessions_30d: 212 },
    { id: "codex", installed: true, signed_in: true, sessions_30d: 37 },
    { id: "gemini", installed: true, signed_in: false, sessions_30d: 0 },
    { id: "antigravity", installed: false, signed_in: false, sessions_30d: 0 },
  ],
  rules: [
    {
      source: "claude",
      scope: "global",
      path: "~/.claude/CLAUDE.md",
      bytes: 6000,
      excerpt: "- Answer with the result first.\n- Never push to main.",
    },
    { source: "codex", scope: "global", path: "~/.codex/AGENTS.md", bytes: 900, excerpt: "- Tests first." },
    { source: "claude", scope: "project", path: "~/projects/uno-work-app/CLAUDE.md", project: "uno-work-app", bytes: 900, excerpt: "x" },
  ],
  skills: Array.from({ length: 23 }, (_, i) => ({
    source: "claude" as const,
    scope: "global" as const,
    name: `skill-${i}`,
    description: "A skill",
    path: `~/.claude/skills/skill-${i}`,
    body_excerpt: "",
    files: 2,
  })),
  mcp_servers: [
    { source: "claude", scope: "global", name: "github", transport: "stdio", command: "npx", env_keys: ["GITHUB_TOKEN"], header_keys: [], known_connector: "github" },
    { source: "claude", scope: "global", name: "notion", transport: "http", url_origin: "https://mcp.notion.com", env_keys: [], header_keys: [], known_connector: "notion" },
    { source: "codex", scope: "global", name: "linear", transport: "http", url_origin: "https://mcp.linear.app", env_keys: [], header_keys: ["Authorization"], known_connector: "linear" },
  ],
  memory: [{ source: "claude", scope: "project", path: "~/.claude/projects/x/memory", entries: 48, excerpt: "notes" }],
  permissions: { claude_default_mode: "bypassPermissions" },
  language_hint: { code: "ru", confidence: 0.92, sampled: 20 },
  sample_messages: ["сделай новый онбординг"],
  audit: { files_read: 61, sensitive_skipped: 4, secrets_redacted: 3, payload_bytes: 52000 },
};

const PROFILE: OnboardingProfileV1 = {
  schema_version: 1,
  language: "ru",
  facts: [
    "Сначала итог, потом детали — коротко и по-человечески",
    "Прод — только через ворота, в main не пушить",
    "Никаких цветных полос сбоку. Нигде",
  ],
  bot_instruction: "Answer with the result first. Never push to main.",
  memory_facts: ["Миша — PM-фаундер Uno"],
  generated_by: "model",
};

function deal(id: string, project: string, title: string, state: HandoverDeal["state"], bot: string): HandoverDeal {
  return {
    deal_id: id,
    source_kind: "uno_thread",
    computer_name: "uno-work",
    thread_id: id,
    project_canonical_id: project,
    project_name: project,
    title,
    goal: title,
    state,
    last_result: "",
    ...(state === "waiting_human" ? { waiting_for: "Waiting for your answer" } : {}),
    turn_count: 8,
    compacted: false,
    agents_closed: false,
    recommended_mode: "takeover",
    recommended_reason: "",
    assigned_bot_key: bot,
  };
}

const DEALS: HandoverDeal[] = [
  deal("t1", "uno-work-app", "Release 0.0.216 check", "waiting_human", "proj:uno-work-app"),
  deal("t2", "uno-work-app", "Onboarding screens", "active", "proj:uno-work-app"),
  deal("t3", "uno-work-app", "Quick Bar voice", "active", "proj:uno-work-app"),
  deal("t4", "fishcode", "Ticket #71 reply", "waiting_human", "proj:fishcode"),
  deal("t5", "fishcode", "Backup disk space", "active", "proj:fishcode"),
  deal("t6", "fishcode", "AI gateway cache", "idle_unfinished", "proj:fishcode"),
  deal("t7", "uno-console", "Pricing page copy", "active", "main"),
  deal("t8", "uno-console", "Share by people", "active", "main"),
  deal("t9", "notes", "Morning plan", "active", "main"),
];

function botProposal(key: string, name: string, isMain: boolean, projects: string[]): HandoverBotProposal {
  const ids = DEALS.filter((d) => d.assigned_bot_key === key).map((d) => d.deal_id);
  return {
    bot_key: key,
    is_existing: false,
    is_main: isMain,
    name,
    role_summary: "",
    projects,
    workspace_paths: {},
    allowed_computers: [],
    default_hand: "ephemeral",
    deal_ids: ids,
    active_count: ids.length,
    waiting_count: 1,
    recent_memory_count: 0,
    top_highlights: [],
    ...(isMain ? { migrate_automation_ids: ["11", "12", "13"], inherit_assistant_memory: true } : {}),
  };
}

const PLAN: HandoverPlan = {
  schema_version: 1,
  generated_at: "2026-12-21T00:00:00Z",
  fallback_used: false,
  summary: {
    total_deals: 9,
    to_handover: 9,
    to_ignore: 0,
    waiting_human: 2,
    active: 6,
    projects_count: 4,
    offline_computers: [],
    skipped_history_count: 0,
  },
  projects: ["uno-work-app", "fishcode", "uno-console", "notes"].map((p) => ({
    canonical_id: p,
    name: p,
    locations: [],
    auto_sync_eligible: true,
  })),
  deals: DEALS,
  bots: [
    botProposal("main", "Uno", true, ["notes", "uno-console"]),
    botProposal("proj:uno-work-app", "Work app", false, ["uno-work-app"]),
    botProposal("proj:fishcode", "Backend", false, ["fishcode"]),
  ],
};

const INVENTORY = {
  schema_version: 1,
  collected_at: "",
  computer: { id: "c1", name: "uno-work" },
  projects: PLAN.projects.map((p) => ({ id: p.canonical_id, name: p.name, path: `~/projects/${p.name}`, is_uno_project: true })),
  threads: [
    ...Array.from({ length: 41 }, (_, i) => ({ project_id: "uno-work-app", title: `a${i}` })),
    ...Array.from({ length: 18 }, (_, i) => ({ project_id: "fishcode", title: `b${i}` })),
    ...Array.from({ length: 6 }, (_, i) => ({ project_id: "uno-console", title: `c${i}` })),
  ],
  assistant: { present: true, telegram_connected: true },
  automations: [{ id: "11" }, { id: "12" }, { id: "13" }],
  apps: [],
  audit: {},
} as unknown as HandoverInventoryResponse;

function fakeBots(): FluidBotsClient {
  const bots = new Map<string, BotProfile>();
  let seq = 0;
  const client = {
    listBots: async () => [...bots.values()],
    updateBot: async (id: string, patch: Partial<BotProfile>) => {
      const next = { ...bots.get(id)!, ...patch } as BotProfile;
      bots.set(id, next);
      return next;
    },
    addMemoryFact: async (_b: string, input: { text: string; kind: string }) => ({ id: `f${++seq}`, ...input, updated_at: "" }),
    deleteMemoryFact: async () => undefined,
    createDoc: async () => ({ id: `d${++seq}` }),
    deleteDoc: async () => undefined,
    getWorkspaceUI: async () => ({ bot_order: [] }),
    patchWorkspaceUI: async (patch: { bot_order?: string[] }) => ({ bot_order: patch.bot_order ?? [] }),
    requestEndpoint: async () => ({}),
    recordMessages: async () => ({ messages: [] }),
    __seed(id: string, name: string) {
      bots.set(id, { id, name, instruction: "", projects: [], allowed_computers: [] } as unknown as BotProfile);
    },
  };
  return client as unknown as FluidBotsClient;
}

function makeIo(): Partial<MagicOnboardingIo> {
  return {
    fetchSetupScan: async () => {
      await delay(500);
      return SCAN;
    },
    fetchOnboardingProfile: async () => {
      await delay(700);
      return PROFILE;
    },
    collectHandoverInventories: async (opts) => {
      await delay(300);
      opts?.onProgress?.({ phase: "collecting", completedComputers: 0, totalComputers: 1, foundThreads: 40, foundProjects: 3, offlineCount: 0 });
      await delay(300);
      return {
        inventories: [INVENTORY],
        offline_computers: [],
        stats: { foundThreads: 65, foundProjects: 4 },
      } as never;
    },
    requestHandoverPlan: async () => {
      await delay(1200);
      return PLAN;
    },
    applyHandoverPlan: async ({ deps }) => {
      const client = deps?.botsClient as unknown as { __seed: (id: string, name: string) => void };
      client.__seed("bot-uno", "Uno");
      client.__seed("bot-app", "Work app");
      client.__seed("bot-back", "Backend");
      await delay(900);
      return {
        completed: true,
        mainBotId: "bot-uno",
        createdBotIds: ["bot-uno", "bot-app", "bot-back"],
        existingBotIds: [],
        botIdByKey: { main: "bot-uno", "proj:uno-work-app": "bot-app", "proj:fishcode": "bot-back" },
        handedOverDealsCount: 9,
        restartedDealsCount: 0,
        ignoredDealsCount: 0,
        importedAssistantMemory: true,
        migratedAutomationsCount: 3,
        warnings: [],
        journal: {} as never,
      } satisfies ApplyHandoverPlanResult;
    },
  };
}

let finishedWith: string | null = null;

function Harness() {
  const [io] = useState(makeIo);
  const [botsClient] = useState(fakeBots);
  const flow = useMagicOnboarding({
    computers: [],
    existingBots: [],
    primaryEnvironmentId: null,
    connectedFamilies: new Set(["chatgpt"]),
    connectedAiSources: ["uno-ai"],
    connectedProviders: new Set(),
    personName: "Миша",
    includeCliHistory: true,
    showSummonLesson: true,
    botsClient,
    io,
  });
  const [summonShown, setSummonShown] = useState(false);
  const [lit, setLit] = useState<number | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (flow.step === "key_summon" && e.code === "AltRight") setSummonShown(true);
      if (flow.step === "key_bots" && e.ctrlKey && /^[1-9]$/.test(e.key)) setLit(Number(e.key) - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [flow.step]);
  useEffect(() => {
    if (!summonShown) return;
    const t = setTimeout(() => flow.summonLearned(), 900);
    return () => clearTimeout(t);
  }, [flow, summonShown]);
  useEffect(() => {
    if (lit !== null && flow.applied) finishedWith = flow.applied.bots[lit]?.id ?? null;
  }, [flow.applied, lit]);
  const bots = (flow.applied?.bots ?? PLAN.bots.map((b) => ({ id: `pending:${b.bot_key}`, name: b.name }))).map(
    (b, i) => ({ ...b, keyLabel: botKeyLabel(i, true) }),
  );
  return (
    <MagicOnboardingView
      step={flow.step}
      feed={flow.feed}
      progress={flow.progress}
      question={flow.next.kind === "ask" ? flow.next.question : null}
      pickDeals={flow.pickList}
      facts={flow.facts}
      rows={flow.rows}
      enabledRows={flow.enabledRows}
      summaryReady={flow.summaryReady}
      summon={{ keyLabel: "Right ⌥", needsPermission: false, shown: summonShown }}
      bots={bots}
      litBotId={lit !== null ? (bots[lit]?.id ?? null) : null}
      applying={flow.applying}
      applyError={flow.applyError}
      onStart={flow.start}
      onSkip={() => undefined}
      onSkipQuestions={flow.skipQuestions}
      onAnswer={flow.answer}
      onToggleDeal={flow.toggleDeal}
      onDonePicking={flow.finishPicking}
      onToggleRow={flow.toggleRow}
      onConnect={() => undefined}
      onKeepNothing={flow.keepNothing}
      onConfirm={flow.confirm}
      onSummonLater={flow.summonLearned}
      onOpenKeyPermission={() => undefined}
      onPickBot={(id) => setLit(bots.findIndex((b) => b.id === id))}
      onRetryApply={() => void flow.retryApply()}
    />
  );
}

async function shot(theme: string, name: string) {
  await delay(450); // let the entrance motion settle
  if (shotDir) await page.screenshot({ path: `${shotDir}/${theme}-${name}.png` });
}

afterEach(() => {
  document.documentElement.classList.remove("dark");
  finishedWith = null;
});

describe.each(["light", "dark"] as const)("Work 2.0 onboarding (%s)", (theme) => {
  it("walks hello → questions → summary → keys → main bot", async () => {
    await page.viewport(1280, 800);
    if (theme === "dark") document.documentElement.classList.add("dark");
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Harness />
      </QueryClientProvider>,
    );

    await expect.element(page.getByTestId("magic-hello")).toBeVisible();
    await shot(theme, "01-hello");
    await page.getByTestId("magic-start").click();

    // A calm moment while the first things land, then questions built from them.
    await expect.element(page.getByTestId("magic-waiting")).toBeVisible();
    await delay(250);
    if (shotDir) await page.screenshot({ path: `${shotDir}/${theme}-02-warmup.png` });

    const current = () =>
      document.querySelector<HTMLElement>(
        '[data-testid^="magic-question-"], [data-testid="magic-pick"], [data-testid="magic-summary"]',
      )?.dataset.testid ?? null;
    await expect.poll(current, { timeout: 5_000 }).toMatch(/^magic-question-/);
    const first = current();
    await delay(1200);
    // Data kept landing; the shown question did not change under the cursor.
    expect(current()).toBe(first);

    const PREFERRED: Record<string, string> = {
      focus: "project:uno-work-app",
      ai: "uno",
      reach: "here_and_telegram",
      freedom: "forks",
      handover: "pick",
    };
    const asked: string[] = [];
    let n = 3;
    while (true) {
      await expect.poll(current, { timeout: 8_000 }).not.toBeNull();
      const id = current()!;
      if (!id.startsWith("magic-question-")) break;
      const q = id.slice("magic-question-".length);
      if (asked.at(-1) !== q) {
        asked.push(q);
        await shot(theme, `${String(n++).padStart(2, "0")}-${q}`);
        await page.getByTestId(`magic-option-${PREFERRED[q]}`).click();
      }
      await delay(150);
    }
    expect(asked.toSorted()).toEqual(["ai", "focus", "freedom", "handover", "reach"]);

    await expect.element(page.getByTestId("magic-pick")).toBeVisible();
    await shot(theme, "20-pick");
    await page.getByTestId("magic-pick-done").click();

    await expect.element(page.getByTestId("magic-summary")).toBeVisible();
    await expect.element(page.getByTestId("magic-facts")).toBeVisible();
    await expect.element(page.getByTestId("magic-row-work")).toBeVisible();
    await expect.element(page.getByTestId("magic-confirm")).toBeEnabled();
    await shot(theme, "21-summary");
    await page.getByTestId("magic-confirm").click();

    await expect.element(page.getByTestId("magic-key-summon")).toBeVisible();
    await shot(theme, "22-summon");
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "AltRight", key: "Alt" }));
    await expect.element(page.getByText("That’s Uno — one key away, from any app.")).toBeVisible();
    await shot(theme, "23-summon-pressed");

    await expect.element(page.getByTestId("magic-key-bots")).toBeVisible();
    await expect.element(page.getByTestId("magic-bot-bot-uno")).toBeVisible();
    await shot(theme, "24-bots");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "1", code: "Digit1", ctrlKey: true }));
    await expect.element(page.getByTestId("magic-bot-bot-uno")).toHaveAttribute("data-lit", "true");
    await shot(theme, "25-bots-pressed");
    expect(finishedWith).toBe("bot-uno");
  });
});
