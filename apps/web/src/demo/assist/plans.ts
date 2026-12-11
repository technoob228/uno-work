/**
 * `plans=full` (T3 port 30.10): the person's own AI plans across computers.
 * uno-work (the page's computer) is signed in to Claude Max 5x — at its
 * 5-hour limit; the MacBook to another Claude account (Pro, with room) and to
 * ChatGPT Plus. One chat on uno-work stopped at the limit (Claude Code's own
 * stop line as its last reply). Data goes through the daemon's real route
 * (`uno.computer.planLimits`) and provider snapshots, like on a real computer.
 */
import type {
  ModelCapabilities,
  PlanLimits,
  PlanLimitsAccount,
  PlanLimitsHarness,
} from "@t3tools/contracts";
import {
  PLAN_RESUME_ENDED_ACTIVITY,
  PLAN_RESUME_SCHEDULED_ACTIVITY,
} from "@t3tools/shared/planLimitRules";

import { WORLD } from "./world";

/** `plans=accounts`: the daemon that waits for the reset and takes a second account. */

/** What a real Claude model offers, so the demo's box shows it too. */
const CLAUDE_TRAITS: ModelCapabilities = {
  optionDescriptors: [
    {
      id: "effort",
      label: "Reasoning",
      type: "select",
      currentValue: "high",
      options: [
        { id: "low", label: "Low" },
        { id: "medium", label: "Medium" },
        { id: "high", label: "High", isDefault: true },
        { id: "xhigh", label: "Extra High" },
        { id: "max", label: "Max" },
        { id: "ultracode", label: "Ultracode" },
        { id: "ultrathink", label: "Ultrathink" },
      ],
      promptInjectedValues: ["ultrathink"],
    },
    { id: "fastMode", label: "Fast Mode", type: "boolean" },
    {
      id: "contextWindow",
      label: "Context Window",
      type: "select",
      currentValue: "1m",
      options: [
        { id: "200k", label: "200k" },
        { id: "1m", label: "1M", isDefault: true },
      ],
    },
  ],
};

export const DEMO_ACCOUNTS = WORLD.plans === "accounts";
/** `plans=harnesses`: `full`, and the other harnesses signed in on uno-work (08.12). */
export const DEMO_HARNESSES = WORLD.plans === "harnesses";
export const DEMO_PLANS =
  WORLD.plans === "full" ||
  WORLD.plans === "both" ||
  WORLD.plans === "codex" ||
  DEMO_ACCOUNTS ||
  DEMO_HARNESSES;
/** `plans=signin`: Claude Code and Codex on uno-work, not signed in until the person does. */
export const DEMO_SIGN_IN = WORLD.plans === "signin";
/** Which of them the person signed in to (the demo's sign-in finishes by itself). */
const signedInHere = new Set<string>();

/** Claude Code or Codex runs on the person's own plan on uno-work (Uno's "I build software" card). */
export function demoOwnAgentSignedIn(): boolean {
  return DEMO_SIGN_IN ? signedInHere.size > 0 : DEMO_PLANS;
}

const NOW = Date.now();
const later = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

/** Machines with a plan of their own (by demo machine key). */
export function hasPlans(machineKey: string): boolean {
  return DEMO_PLANS && (machineKey === "work" || machineKey === "mac");
}

// ── plans=accounts: what a real daemon keeps in settings and sign-in folders ──

interface DemoSecondAccount {
  readonly instanceId: string;
  readonly driver: "claudeAgent" | "codex";
  readonly displayName: string;
  signedIn: boolean;
}

const secondAccounts: DemoSecondAccount[] = [];
const demoSettings = { multipleAccounts: false, resumeAfterPlanLimit: true };
let demoProviderInstances: Record<string, unknown> = {};
let accountCounter = 0;

export const demoPlanSettings = () =>
  DEMO_ACCOUNTS ? { ...demoSettings, providerInstances: demoProviderInstances } : {};

export function applyDemoPlanSettings(patch: Record<string, unknown>) {
  if (typeof patch.multipleAccounts === "boolean") {
    demoSettings.multipleAccounts = patch.multipleAccounts;
  }
  if (typeof patch.resumeAfterPlanLimit === "boolean") {
    demoSettings.resumeAfterPlanLimit = patch.resumeAfterPlanLimit;
  }
  if (patch.providerInstances && typeof patch.providerInstances === "object") {
    demoProviderInstances = patch.providerInstances as Record<string, unknown>;
  }
}

export function addDemoAccount(driver: "claudeAgent" | "codex", name: string) {
  accountCounter += 1;
  const instanceId = `${driver}_account_demo${accountCounter}`;
  const displayName = `${driver === "codex" ? "ChatGPT" : "Claude"} · ${name}`;
  secondAccounts.push({ instanceId, driver, displayName, signedIn: false });
  demoProviderInstances = {
    ...demoProviderInstances,
    [instanceId]: { driver, displayName, enabled: true },
  };
  return { instanceId, displayName };
}

export function removeDemoAccount(instanceId: string) {
  const index = secondAccounts.findIndex((account) => account.instanceId === instanceId);
  if (index >= 0) secondAccounts.splice(index, 1);
  const { [instanceId]: _gone, ...rest } = demoProviderInstances;
  demoProviderInstances = rest;
  return { instanceId, removed: index >= 0 };
}

/** A sign-in the demo finishes by itself on the second look: no browser here. */
const demoAuthJobs = new Map<
  string,
  { instanceId: string | null; driver: string; polls: number }
>();

export function startDemoAuth(input: {
  readonly driver: string;
  readonly instanceId?: string;
}): string {
  const jobId = `demo-auth-${demoAuthJobs.size + 1}`;
  demoAuthJobs.set(jobId, {
    instanceId: input.instanceId ?? null,
    driver: input.driver,
    polls: 0,
  });
  return jobId;
}

/** `done`: this poll is the one that signed the account in. */
export function pollDemoAuth(jobId: string) {
  const job = demoAuthJobs.get(jobId);
  const base = {
    jobId,
    driver: job?.driver ?? "claudeAgent",
    method: "oauth",
    log: "",
    needsCodeInput: false,
  };
  if (!job) return { status: { ...base, state: "failed", error: "Unknown job" }, done: false };
  job.polls += 1;
  if (job.polls < 3) {
    return {
      status: {
        ...base,
        state: "running",
        verificationUrl:
          job.driver === "gemini" || job.driver === "antigravity"
            ? "https://accounts.google.com/o/oauth2/v2/auth?demo"
            : job.driver === "grok"
              ? "https://accounts.x.ai/oauth2/device?user_code=DEMO-GROK"
              : "https://claude.ai/oauth/authorize?demo",
        // Gemini CLI and Antigravity show a code on Google's page to paste back here.
        ...(job.driver === "gemini" || job.driver === "antigravity"
          ? { needsCodeInput: true }
          : {}),
        // Grok shows a device code here to confirm on xAI's page; nothing comes back.
        ...(job.driver === "grok" ? { userCode: "DEMO-GROK" } : {}),
      },
      done: false,
    };
  }
  const account = secondAccounts.find((entry) => entry.instanceId === job.instanceId);
  if (DEMO_SIGN_IN && account === undefined && !signedInHere.has(job.driver)) {
    signedInHere.add(job.driver);
    return { status: { ...base, state: "succeeded" }, done: true };
  }
  const done = account !== undefined && !account.signedIn;
  if (account) account.signedIn = true;
  return { status: { ...base, state: "succeeded" }, done };
}

const secondAccountRows = (): PlanLimitsAccount[] =>
  secondAccounts
    .filter((account) => account.signedIn)
    .map((account) => ({
      id: `${account.driver === "codex" ? "chatgpt" : "claude"}:personal@getuno.xyz`,
      instanceId: account.instanceId,
      provider: account.driver === "codex" ? "chatgpt" : "claude",
      plan: "Pro",
      email: "personal@getuno.xyz",
      checkedAt: ago(1),
      windows: [
        {
          id: "five_hour",
          kind: "session",
          label: "5-hour",
          usedPercent: 18,
          resetsAt: later(210),
          windowDurationMins: 300,
        },
      ],
    }));

export function secondAccountProviders(machineKey: string, base: Record<string, unknown>) {
  if (!DEMO_ACCOUNTS || machineKey !== "work") return [];
  return secondAccounts
    .filter((account) => {
      const instance = demoProviderInstances[account.instanceId] as
        | { readonly enabled?: boolean }
        | undefined;
      return instance?.enabled !== false;
    })
    .map((account) => ({
      ...base,
      driver: account.driver,
      instanceId: account.instanceId,
      displayName: account.displayName,
      continuation: { groupKey: `claude:config:${account.instanceId}` },
      auth: account.signedIn
        ? {
            status: "authenticated",
            type: "claude.ai",
            label: "Pro",
            email: "personal@getuno.xyz",
          }
        : { status: "unauthenticated" },
    }));
}

/** The stopped chat waits for the plan: what the daemon appends when the turn ends. */
export const planResumeActivity = () => ({
  id: "plan-limit-signup-resume",
  tone: "info",
  kind: PLAN_RESUME_SCHEDULED_ACTIVITY,
  summary: "Resumes after the plan's limit",
  payload: { resumeAt: later(135), source: "plan" },
  turnId: null,
  createdAt: ago(5),
});

export const planResumeEndedActivity = () => ({
  id: `plan-limit-signup-resume-ended-${Date.now()}`,
  tone: "info",
  kind: PLAN_RESUME_ENDED_ACTIVITY,
  summary: "Won't resume by itself",
  payload: { reason: "person-cancelled" },
  turnId: null,
  createdAt: new Date().toISOString(),
});

/** uno-work's other harnesses, as their drivers read them (plans=harnesses). */
function demoHarnessRows(): PlanLimitsHarness[] {
  const checkedAt = ago(2);
  return [
    {
      instanceId: "antigravity",
      driver: "antigravity",
      name: "Antigravity",
      account: "misha@getuno.xyz",
      checkedAt,
      windows: [
        {
          id: "g5",
          kind: "session",
          label: "Gemini · 5-hour",
          usedPercent: 72,
          resetsAt: later(95),
          windowDurationMins: 300,
        },
        {
          id: "c5",
          kind: "session",
          label: "Claude/GPT · 5-hour",
          usedPercent: 18,
          resetsAt: later(95),
          windowDurationMins: 300,
        },
        {
          id: "gw",
          kind: "weekly",
          label: "Gemini · Weekly",
          usedPercent: 41,
          resetsAt: later(60 * 24 * 4),
          windowDurationMins: 10080,
        },
      ],
    },
    {
      instanceId: "cursor",
      driver: "cursor",
      name: "Cursor",
      plan: "Pro",
      account: "misha@getuno.xyz",
      checkedAt,
      windows: [
        {
          id: "billing_cycle",
          kind: "monthly",
          label: "Monthly",
          usedPercent: 58,
          resetsAt: later(60 * 24 * 23),
        },
      ],
    },
    {
      instanceId: "gemini",
      driver: "gemini",
      name: "Gemini CLI",
      plan: "Standard",
      account: "misha@getuno.xyz",
      checkedAt,
      windows: [
        {
          id: "gemini-2.5-pro",
          kind: "other",
          label: "Daily · gemini-2.5-pro",
          usedPercent: 91,
          resetsAt: later(60 * 7),
          windowDurationMins: 1440,
        },
        {
          id: "gemini-2.5-flash",
          kind: "other",
          label: "Daily · gemini-2.5-flash",
          usedPercent: 12,
          resetsAt: later(60 * 7),
          windowDurationMins: 1440,
        },
      ],
    },
    {
      instanceId: "grok",
      driver: "grok",
      name: "Grok",
      plan: "SuperGrok",
      checkedAt,
      windows: [
        {
          id: "credits",
          kind: "weekly",
          label: "Weekly",
          usedPercent: 37,
          resetsAt: later(60 * 24 * 2 + 300),
          windowDurationMins: 10080,
        },
      ],
    },
    {
      instanceId: "custom-kimi",
      driver: "acp",
      name: "Kimi",
      iconText: "🌙",
      plan: "Moderato",
      checkedAt,
      windows: [
        { id: "w", kind: "weekly", label: "Weekly", usedPercent: 26, resetsAt: later(60 * 24 * 6) },
      ],
    },
    {
      instanceId: "hermes",
      driver: "hermes",
      name: "Hermes",
      checkedAt,
      windows: [],
      unavailable: "unsupported",
    },
    {
      instanceId: "opencode",
      driver: "opencode",
      name: "OpenCode",
      checkedAt,
      windows: [],
      unavailable: "unsupported",
    },
  ];
}

export function planLimitsFor(machineKey: string): PlanLimits {
  if (!DEMO_PLANS) return { accounts: [] };
  if (machineKey === "work") {
    return {
      accounts: [
        ...secondAccountRows(),
        {
          id: "claude:misha@getuno.xyz",
          provider: "claude",
          plan: "Max 5x",
          email: "misha@getuno.xyz",
          checkedAt: ago(1),
          windows: [
            {
              id: "five_hour",
              kind: "session",
              label: "5-hour",
              usedPercent: 100,
              resetsAt: later(134),
              windowDurationMins: 300,
            },
            {
              id: "seven_day",
              kind: "weekly",
              label: "Weekly",
              usedPercent: 64,
              resetsAt: later(60 * 24 * 3 + 40),
            },
          ],
        },
      ],
      ...(DEMO_HARNESSES ? { harnesses: demoHarnessRows() } : {}),
    };
  }
  if (machineKey === "mac") {
    return {
      accounts: [
        {
          id: "claude:misha.work@studio.io",
          provider: "claude",
          plan: "Pro",
          email: "misha.work@studio.io",
          checkedAt: ago(3),
          windows: [
            {
              id: "five_hour",
              kind: "session",
              label: "5-hour",
              usedPercent: 35,
              resetsAt: later(200),
              windowDurationMins: 300,
            },
            {
              id: "seven_day",
              kind: "weekly",
              label: "Weekly",
              usedPercent: 22,
              resetsAt: later(60 * 24 * 5),
            },
          ],
        },
        {
          id: "chatgpt:misha@getuno.xyz",
          provider: "chatgpt",
          plan: "Plus",
          email: "misha@getuno.xyz",
          checkedAt: ago(3),
          windows: [
            {
              id: "primary",
              kind: "session",
              label: "5-hour",
              usedPercent: 12,
              resetsAt: later(260),
              windowDurationMins: 300,
            },
          ],
        },
      ],
    };
  }
  return { accounts: [] };
}

/** `plans=signin`: the two agents on uno-work, each signed in once the person did. */
function signInProvidersFor(machineKey: string, checkedAt: string, version: string) {
  if (machineKey !== "work") return [];
  const agent = (driver: "claudeAgent" | "codex") => ({
    driver,
    instanceId: driver,
    displayName: driver === "codex" ? "Codex" : "Claude",
    enabled: true,
    installed: true,
    version,
    status: "ready",
    auth: signedInHere.has(driver)
      ? driver === "codex"
        ? { status: "authenticated", type: "chatgpt", label: "Plus", email: "misha@getuno.xyz" }
        : { status: "authenticated", type: "claude.ai", label: "Max 5x", email: "misha@getuno.xyz" }
      : { status: "unauthenticated" },
    checkedAt,
    models:
      driver === "codex"
        ? [{ slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, capabilities: null }]
        : [
            { slug: "claude-opus-5", name: "Opus 5", isCustom: false, capabilities: CLAUDE_TRAITS },
            {
              slug: "claude-sonnet-5",
              name: "Sonnet 5",
              isCustom: false,
              capabilities: CLAUDE_TRAITS,
            },
          ],
    slashCommands: [],
    skills: [],
  });
  // Gemini CLI (T58, 20.11): installed, signs in with a Google account.
  const gemini = {
    ...agent("claudeAgent"),
    driver: "gemini",
    instanceId: "gemini",
    displayName: "Gemini CLI",
    auth: signedInHere.has("gemini")
      ? {
          status: "authenticated",
          type: "oauth-personal",
          label: "Google account",
          email: "misha@getuno.xyz",
        }
      : { status: "unauthenticated" },
    models: [
      { slug: "auto", name: "Auto", isCustom: false, capabilities: null, isDefault: true },
      {
        slug: "gemini-3.1-pro-preview-customtools",
        name: "Gemini 3.1 Pro Preview",
        isCustom: false,
        capabilities: null,
      },
      {
        slug: "gemini-3-flash-preview",
        name: "Gemini 3 Flash Preview",
        isCustom: false,
        capabilities: null,
      },
      { slug: "gemini-2.5-pro", name: "Gemini 2.5 Pro", isCustom: false, capabilities: null },
    ],
  };
  // Grok CLI (T59, 23.11): installed, signs in with an xAI account.
  const grok = {
    ...agent("claudeAgent"),
    driver: "grok",
    instanceId: "grok",
    displayName: "Grok",
    auth: signedInHere.has("grok")
      ? { status: "authenticated", type: "xai-account", label: "xAI account" }
      : { status: "unauthenticated" },
    models: [
      { slug: "grok-4.6", name: "Grok 4.6", isCustom: false, capabilities: null, isDefault: true },
      { slug: "grok-4.5", name: "Grok 4.5", isCustom: false, capabilities: null },
    ],
  };
  // Antigravity (T66, 24.11): Gemini's recommended path, signs in with a Google account.
  const antigravity = {
    ...agent("claudeAgent"),
    driver: "antigravity",
    instanceId: "antigravity",
    displayName: "Antigravity",
    version: "1.5.16",
    auth: signedInHere.has("antigravity")
      ? { status: "authenticated", type: "google-file", label: "Google account" }
      : { status: "unauthenticated" },
    models: [
      {
        slug: "antigravity-default",
        name: "Antigravity default",
        isCustom: false,
        capabilities: null,
        isDefault: true,
      },
      { slug: "gemini-3.5-pro", name: "Gemini 3.5 Pro", isCustom: false, capabilities: null },
      { slug: "gemini-3.5-flash", name: "Gemini 3.5 Flash", isCustom: false, capabilities: null },
    ],
  };
  return [agent("claudeAgent"), agent("codex"), antigravity, gemini, grok];
}

/** Claude Code (and Codex on the MacBook) signed in with the person's own accounts. */
export function planProvidersFor(machineKey: string, checkedAt: string, version: string) {
  if (DEMO_SIGN_IN) return signInProvidersFor(machineKey, checkedAt, version);
  if (!hasPlans(machineKey)) return [];
  const claude = {
    driver: "claudeAgent",
    instanceId: "claudeAgent",
    displayName: "Claude",
    enabled: true,
    installed: true,
    version,
    status: "ready",
    auth: {
      status: "authenticated",
      type: "claude.ai",
      label: machineKey === "work" ? "Max 5x" : "Pro",
      email: machineKey === "work" ? "misha@getuno.xyz" : "misha.work@studio.io",
    },
    checkedAt,
    // What Claude Code 2.1.321 lists (14.11): it recommends Opus 5.5.
    models: [
      {
        slug: "claude-opus-5-5",
        name: "Opus 5.5",
        isCustom: false,
        capabilities: CLAUDE_TRAITS,
        isDefault: true,
      },
      { slug: "claude-fable-5-2", name: "Fable 5.2", isCustom: false, capabilities: CLAUDE_TRAITS },
      {
        slug: "claude-sonnet-5-5",
        name: "Sonnet 5.5",
        isCustom: false,
        capabilities: CLAUDE_TRAITS,
      },
      { slug: "claude-haiku-4-5", name: "Haiku 4.5", isCustom: false, capabilities: CLAUDE_TRAITS },
    ],
    slashCommands: [],
    skills: [],
  };
  const codex = {
    ...claude,
    driver: "codex",
    instanceId: "codex",
    displayName: "Codex",
    auth: { status: "authenticated", type: "chatgpt", label: "Plus", email: "misha@getuno.xyz" },
    // Codex `model/list` on a ChatGPT plan (14.11): Terra is its default.
    models: [
      {
        slug: "gpt-5.6-terra",
        name: "GPT-5.6 Terra",
        isCustom: false,
        capabilities: null,
        isDefault: true,
      },
      { slug: "gpt-5.6-sol", name: "GPT-5.6 Sol", isCustom: false, capabilities: null },
      { slug: "gpt-5.6-luna", name: "GPT-5.6 Luna", isCustom: false, capabilities: null },
    ],
  };
  // plans=codex: only ChatGPT here; plans=both: Claude and ChatGPT on uno-work too.
  if (WORLD.plans === "codex") return [codex];
  if (machineKey !== "mac" && WORLD.plans !== "both") {
    return [claude, ...secondAccountProviders(machineKey, claude)];
  }
  return [claude, codex];
}

/** The chat that stopped at the limit (uno-work, landing project's home). */
export const PLAN_LIMIT_CHAT = {
  id: "plan-limit-signup",
  machine: "work",
  title: "Fix the signup form on the landing",
  minutesAgo: 6,
  state: "unread",
  role: "solo",
  harness: "claude",
  messages: [
    ["user", "The signup form on the landing doesn't send the email field. Fix it and redeploy."],
    [
      "assistant",
      "Found it: the form posts `mail` but the handler reads `email`. Renaming the field now.",
    ],
    ["assistant", "You've hit your limit · resets 3pm (Europe/Moscow)"],
  ],
} as const;
