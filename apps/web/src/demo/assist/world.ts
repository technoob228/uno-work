/**
 * The assistants base (28.10): the state of the made-up account the demo
 * shows. Every switch of the "what to look at" panel and every Playwright
 * flow picks a world here; the fixtures (fixtures.ts), the fake daemons
 * (daemon.ts) and the assistant's scripted replies (engine.ts) read it.
 *
 * Where it comes from, first wins:
 *   1. the page address: `?world=new&tier=free&mac=asleep&tg=on&mode=asks-first
 *      &gmail=expired&drive=off&notion=on&github=on&platform=desktop
 *      &automations=none&gh=norepo`
 *      (any subset; Playwright uses this), saved for the next reload;
 *   2. what the panel saved in this browser (`demo:assist-world`);
 *   3. the defaults below (the "live" account).
 * A change from the panel saves and reloads: the demo starts from the same
 * state every time, so a flow and a screenshot are repeatable.
 */

export type ConnectorProvider = "gmail" | "google-drive" | "notion" | "github";
/** `expired`: listed as connected (the console doesn't know yet), its tools fail with "sign in again". */
export type ConnectorState = "on" | "off" | "expired";

export interface AssistWorld {
  /** `live`: a month of use; `new`: just signed up — one computer, nothing yet. */
  readonly account: "live" | "new";
  /** The account's plan: Free computers fall asleep, Plus keeps uno-work on. */
  readonly tier: "free" | "plus";
  /**
   * The MacBook (live only): online; asleep (its chats wait); flaky — drops
   * for a few seconds every ~45 s and comes back (Misha 28.10: "computers
   * keep falling off"); offline — not reachable at all (lid closed, no Wi-Fi).
   */
  readonly mac: "online" | "asleep" | "flaky" | "offline";
  /** Multi-computer variants (28.10): uno-work idles, or is busy (CPU ~90 %, disk almost full). */
  readonly load: "normal" | "busy";
  /** Settings → "A separate space for each computer" at the start (off by default). */
  readonly spaces: "off" | "on";
  /** Telegram linked to Uno (the shared bot), or not yet. */
  readonly telegram: "off" | "on";
  /** The two modes (Misha 23.10): does it itself, or asks first (an Allow card). */
  readonly mode: "itself" | "asks-first";
  /** Work in the browser on uno-work, or the desktop app on the Mac. */
  readonly platform: "cloud" | "desktop";
  readonly connectors: Readonly<Record<ConnectorProvider, ConnectorState>>;
  /** Automations (28.10): a few made already, or none yet. */
  readonly automations: "none" | "some";
  /**
   * The Uno GitHub app for automations: sees the repos (`ok`), doesn't see
   * getuno/web (`norepo`), lacks "Pull requests: write" (`noperm`), not installed (`off`).
   */
  readonly gh: "ok" | "norepo" | "noperm" | "off";
  /**
   * The console's assistants update (`assistants_mvp`, gating 28.10): `off` —
   * an account without it, Work looks as 0.0.156.
   */
  readonly assistants?: "on" | "off";
  /**
   * The person's own AI plans (T3 port 30.10): `none` — Uno AI only, as
   * before; `full` — Claude signed in on uno-work (at its 5-hour limit) and
   * on the MacBook (another account, with room) + ChatGPT on the MacBook;
   * `accounts` — the same, and the daemon's newer side: the stopped chat waits
   * for the reset, Settings can add a second account on uno-work; `signin`
   * (13.11, "Move my projects here") — Claude Code and Codex installed on
   * uno-work but not signed in yet: a sign-in finishes by itself in a moment;
   * `both` — Claude and ChatGPT on uno-work; `codex` — only ChatGPT (T41 v4, 14.11);
   * `harnesses` — `full`, and every other harness signed in on uno-work
   * (Antigravity, Cursor, Gemini CLI, Grok, Hermes, a custom one) in AI plan
   * limits (08.12).
   */
  readonly plans?: "none" | "full" | "accounts" | "signin" | "both" | "codex" | "harnesses";
  /** Five more cloud computers, asleep: an account with many (Misha's own, 01.11). */
  readonly fleet?: "off" | "on";
  /** The console's "Connect my computer" for this account (a flag there). */
  readonly pair?: "off" | "on";
  /**
   * Machine class (19.11), `GET /api/v1/account/machine-class` and the launch:
   * `off` — the console doesn't offer it (no choice, as before); `max` — Max,
   * new computers Performance, uno-work is one; `plus` — Standard only,
   * Performance asked anyway → 403 PERFORMANCE_REQUIRES_MAX; `busy` — Max,
   * Performance full, the computer is made Standard with `class_notice`;
   * `full` — Max, Performance full → 503 PERFORMANCE_NO_CAPACITY; `lapsed` —
   * the form read Max with Standard as the account's pick, the plan went down
   * before Create: Performance picked → 403 PERFORMANCE_REQUIRES_MAX.
   */
  readonly perf?: "off" | "max" | "plus" | "busy" | "full" | "lapsed";
  /**
   * Uno's Slack app (20.11): `available` — "Add to Slack"; `installed` —
   * already in the Acme workspace; `unavailable` — not set up on the console
   * (your own Slack app only); `signin` — the desktop app isn't signed in with Uno.
   */
  readonly slack?: "available" | "installed" | "unavailable" | "signin";
  /**
   * Which bot Uno's Telegram groups go through (T57, 20.11): its own bot
   * (`own`, as before); Uno's assistant bot with groups off at the console
   * (`shared-off`: the page offers the own bot) or on (`shared-on`).
   */
  readonly tgbot?: "own" | "shared-off" | "shared-on";
}

export const CONNECTOR_PROVIDERS: ReadonlyArray<ConnectorProvider> = [
  "gmail",
  "google-drive",
  "notion",
  "github",
];

export const LIVE_WORLD: AssistWorld = {
  account: "live",
  tier: "plus",
  mac: "online",
  load: "normal",
  spaces: "off",
  telegram: "on",
  mode: "itself",
  platform: "cloud",
  connectors: { gmail: "on", "google-drive": "on", notion: "off", github: "on" },
  automations: "some",
  gh: "ok",
};

export const NEW_WORLD: AssistWorld = {
  account: "new",
  tier: "free",
  mac: "online",
  load: "normal",
  spaces: "off",
  telegram: "off",
  mode: "itself",
  platform: "cloud",
  connectors: { gmail: "off", "google-drive": "off", notion: "off", github: "off" },
  automations: "none",
  gh: "off",
};

const KEY = "demo:assist-world";

/** Short names in the address for the connectors. */
const CONNECTOR_PARAM: Readonly<Record<string, ConnectorProvider>> = {
  gmail: "gmail",
  calendar: "gmail",
  drive: "google-drive",
  "google-drive": "google-drive",
  notion: "notion",
  github: "github",
};

function pick<T extends string>(value: string | null, allowed: ReadonlyArray<T>): T | undefined {
  return value !== null && (allowed as ReadonlyArray<string>).includes(value)
    ? (value as T)
    : undefined;
}

/** The world the address asks for, over `base` (null: the address asks nothing). */
export function worldFromSearch(search: string, base: AssistWorld): AssistWorld | null {
  const params = new URLSearchParams(search);
  const account = pick(params.get("world"), ["live", "new"] as const);
  const start = account === "new" ? NEW_WORLD : account === "live" ? LIVE_WORLD : base;
  let touched = account !== undefined;
  const take = <T extends string>(name: string, allowed: ReadonlyArray<T>): T | undefined => {
    const value = pick(params.get(name), allowed);
    if (value !== undefined) touched = true;
    return value;
  };
  const connectors = { ...start.connectors };
  for (const [name, provider] of Object.entries(CONNECTOR_PARAM)) {
    const value = take(name, ["on", "off", "expired"] as const);
    if (value) connectors[provider] = value;
  }
  const next: AssistWorld = {
    account: start.account,
    tier: take("tier", ["free", "plus"] as const) ?? start.tier,
    mac: take("mac", ["online", "asleep", "flaky", "offline"] as const) ?? start.mac,
    load: take("load", ["normal", "busy"] as const) ?? start.load,
    spaces: take("spaces", ["off", "on"] as const) ?? start.spaces,
    telegram: take("tg", ["off", "on"] as const) ?? start.telegram,
    mode: take("mode", ["itself", "asks-first"] as const) ?? start.mode,
    platform: take("platform", ["cloud", "desktop"] as const) ?? start.platform,
    connectors,
    automations: take("automations", ["none", "some"] as const) ?? start.automations,
    gh: take("gh", ["ok", "norepo", "noperm", "off"] as const) ?? start.gh,
    assistants: take("assistants", ["on", "off"] as const) ?? start.assistants ?? "on",
    plans:
      take("plans", [
        "none",
        "full",
        "accounts",
        "signin",
        "both",
        "codex",
        "harnesses",
      ] as const) ??
      start.plans ??
      "none",
    fleet: take("fleet", ["off", "on"] as const) ?? start.fleet ?? "off",
    pair: take("pair", ["off", "on"] as const) ?? start.pair ?? "off",
    perf:
      take("perf", ["off", "max", "plus", "busy", "full", "lapsed"] as const) ??
      start.perf ??
      "off",
    slack:
      take("slack", ["available", "installed", "unavailable", "signin"] as const) ??
      start.slack ??
      "available",
    tgbot: take("tgbot", ["own", "shared-off", "shared-on"] as const) ?? start.tgbot ?? "own",
  };
  return touched ? next : null;
}

function readSaved(): AssistWorld {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<AssistWorld> | null;
    if (!saved) return LIVE_WORLD;
    const base = saved.account === "new" ? NEW_WORLD : LIVE_WORLD;
    return { ...base, ...saved, connectors: { ...base.connectors, ...saved.connectors } };
  } catch {
    return LIVE_WORLD;
  }
}

function readWorld(): AssistWorld {
  if (typeof location === "undefined") return LIVE_WORLD;
  const saved = readSaved();
  const asked = worldFromSearch(location.search, saved);
  if (asked) {
    localStorage.setItem(KEY, JSON.stringify(asked));
    return asked;
  }
  return saved;
}

/** Read once at the start: the world doesn't change under a running page. */
export const WORLD: AssistWorld = readWorld();

/** A stamp of the world: the demo's saved chats/tabs are dropped when it changes. */
export function worldStamp(world: AssistWorld): string {
  return JSON.stringify(world);
}

/** The panel's switch: save and start the demo again in that world. */
export function switchWorld(patch: Partial<AssistWorld>) {
  const base =
    patch.account && patch.account !== WORLD.account
      ? patch.account === "new"
        ? NEW_WORLD
        : LIVE_WORLD
      : WORLD;
  const next: AssistWorld = {
    ...base,
    ...patch,
    connectors: { ...base.connectors, ...patch.connectors },
  };
  localStorage.setItem(KEY, JSON.stringify(next));
  // Drop the address' own world, else it would win again after the reload.
  if (location.search) location.replace(`${location.pathname}${location.hash}`);
  else location.reload();
}

export const isLive = (world: AssistWorld = WORLD) => world.account === "live";
/** The MacBook has its chats (it's on, even if its link drops now and then). */
export const macOnline = (world: AssistWorld = WORLD) =>
  world.account === "live" && (world.mac === "online" || world.mac === "flaky");
