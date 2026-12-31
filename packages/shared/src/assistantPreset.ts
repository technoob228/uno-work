/**
 * Assistant presets — Full / Helper / Observer (decision 21.10: real, enforced
 * by the daemon, not the prompt). One table of what each preset may do, shared
 * by the daemon (which enforces it on every call) and the UI (which explains
 * it), so the two can't drift.
 *
 * The person sees two modes (Misha 23.10, "keep it simple"): "Autonomous"
 * (Full) and "Cautious" (Helper; an Observer from before reads as "Cautious"
 *  too and keeps its read-only rules). "Cautious" is enforced by the
 * daemon: every outward-acting tool call of its chats waits for the person's
 * Allow (`asksFirstCategory`, `unoWork/tools.ts`, `assistant_create`).
 *
 * The daemon stores an assistant's access as its capability token's
 * `scopes` / `projectAllowlist` / `autoApprove`; the preset is what those
 * scopes say (`presetOfScopes`), and a preset change rewrites them
 * (`presetTokenAccess`).
 *
 * On a shared computer every assistant runs as the same system user: this is
 * protection against accidents (a tricked or confused assistant), not a wall.
 * A real boundary is an assistant on its own computer.
 *
 * Pure: no I/O, no Effect.
 */
import type {
  AskBeforeCategory,
  AssistantAppLevel,
  AssistantPreset,
  ManagerProjectAllowlist,
  ManagerScope,
  ProjectId,
  RuntimeMode,
} from "@t3tools/contracts";

export const ASSISTANT_PRESETS: ReadonlyArray<AssistantPreset> = ["full", "helper", "observer"];

/** Uno and every assistant made before presets existed (no behaviour change). */
export const DEFAULT_ASSISTANT_PRESET: AssistantPreset = "full";

/** What an assistant tries to do; each preset allows a subset. */
export type AssistantAction =
  /** list / status / read / wait for chats in its projects */
  | "read-chats"
  /** create_thread, chat_create */
  | "start-chat"
  /** send_turn, chat_message */
  | "write-chat"
  /** interrupt_turn — stopping is always safer than running */
  | "stop-chat"
  /** respond_to_request: approve or deny another chat's tool request */
  | "answer-requests"
  /** resolve_proposal: approve a pending manager action */
  | "resolve-proposals"
  /** reminders to the person's own messenger */
  | "remind"
  /** uno-work tools that change something (deploy, save to Drive, …) */
  | "change-things"
  /** assistant_create: set up a helper (never wider than itself, checked separately) */
  | "create-assistant"
  /** the keys of its projects (Uno vault → the project's .env): Full and Helper, never Observer */
  | "read-project-keys";

const ALLOWED: Readonly<Record<AssistantPreset, ReadonlySet<AssistantAction>>> = {
  full: new Set<AssistantAction>([
    "read-chats",
    "start-chat",
    "write-chat",
    "stop-chat",
    "answer-requests",
    "resolve-proposals",
    "remind",
    "change-things",
    "create-assistant",
    "read-project-keys",
  ]),
  helper: new Set<AssistantAction>([
    "read-chats",
    "start-chat",
    "write-chat",
    "stop-chat",
    "remind",
    "change-things",
    "create-assistant",
    "read-project-keys",
  ]),
  observer: new Set<AssistantAction>(["read-chats", "remind"]),
};

/** The one decision: may an assistant with this preset do this? */
export function assistantPresetAllows(preset: AssistantPreset, action: AssistantAction): boolean {
  return ALLOWED[preset].has(action);
}

/**
 * The widest runtime mode a chat started or steered by this assistant may
 * run in. Helper ("Cautious", 23.10): the chats it starts edit files
 * without asking but ask before commands (`auto-accept-edits`) — it works on
 * files without nagging; what goes out asks anyway (`asksFirstCategory`). It
 * may not steer a chat that runs wider. Observer: `approval-required`.
 * Null = no ceiling beyond the caller's own mode.
 */
export function presetRuntimeCeiling(preset: AssistantPreset): RuntimeMode | null {
  switch (preset) {
    case "full":
      return null;
    case "helper":
      return "auto-accept-edits";
    case "observer":
      return "approval-required";
  }
}

const RUNTIME_RANK: Readonly<Record<RuntimeMode, number>> = {
  "approval-required": 0,
  "auto-accept-edits": 1,
  "full-access": 2,
};

/** `mode` narrowed to the preset's ceiling. */
export function capRuntimeToPreset(mode: RuntimeMode, preset: AssistantPreset): RuntimeMode {
  const ceiling = presetRuntimeCeiling(preset);
  return ceiling !== null && RUNTIME_RANK[mode] > RUNTIME_RANK[ceiling] ? ceiling : mode;
}

/**
 * The mode the assistant's OWN chats run in (its conversations, its Telegram /
 * Slack chats, scheduled turns): the ceiling of its preset. "Autonomous"
 * runs full-access; "Cautious" (Helper) edits files but asks before
 * commands; an Observer asks before everything. Enforced by the daemon when it
 * creates or realigns those threads — not by the prompt (Misha 23.10).
 */
export function assistantOwnRuntimeMode(preset: AssistantPreset): RuntimeMode {
  return capRuntimeToPreset("full-access", preset);
}

/**
 * An app's level when the person never set one: full ("write", decision
 * 02.10), except read-only connectors. Outlook & Teams calendar is
 * Calendars.Read only, so "write" would promise what it can't do; the
 * console's templates give it "read" too (29.10).
 */
export function defaultAppLevel(provider: string): AssistantAppLevel {
  return provider === "microsoft" ? "read" : "write";
}

/** The highest app (connector) level the preset allows: Observer only reads. */
export function presetConnectorCeiling(preset: AssistantPreset): AssistantAppLevel {
  return preset === "observer" ? "read" : "write";
}

const LEVEL_RANK: Readonly<Record<AssistantAppLevel, number>> = { none: 0, read: 1, write: 2 };

/** A connector level as the preset lets it be (what the person picked, at most the ceiling). */
export function capAppLevel(level: AssistantAppLevel, preset: AssistantPreset): AssistantAppLevel {
  const ceiling = presetConnectorCeiling(preset);
  return LEVEL_RANK[level] > LEVEL_RANK[ceiling] ? ceiling : level;
}

const FULL_SCOPES: ReadonlyArray<ManagerScope> = [
  "threads:read",
  "threads:write",
  "threads:approve",
];

export interface AssistantTokenAccess {
  readonly scopes: ReadonlyArray<ManagerScope>;
  readonly projectAllowlist: ManagerProjectAllowlist;
  readonly autoApprove: boolean;
}

/**
 * "Only these projects" never locks an assistant out of its own workspace
 * (its conversations, notes and skills live there).
 */
export function withOwnWorkspace(
  projects: ManagerProjectAllowlist,
  ownProjectId: string,
): ManagerProjectAllowlist {
  if (projects === "all") return "all";
  return [...new Set<string>([ownProjectId, ...projects])] as unknown as ReadonlyArray<ProjectId>;
}

/**
 * The token a preset stands for. Helper keeps `autoApprove` so the chats it
 * starts begin at once (they ask the person themselves), but has no
 * `threads:approve`: it can't answer other chats' requests.
 */
export function presetTokenAccess(
  preset: AssistantPreset,
  projects: ManagerProjectAllowlist,
  ownProjectId: string,
): AssistantTokenAccess {
  const projectAllowlist = withOwnWorkspace(projects, ownProjectId);
  switch (preset) {
    case "full":
      return { scopes: FULL_SCOPES, projectAllowlist, autoApprove: true };
    case "helper":
      return { scopes: ["threads:read", "threads:write"], projectAllowlist, autoApprove: true };
    case "observer":
      return { scopes: ["threads:read"], projectAllowlist, autoApprove: false };
  }
}

/**
 * The preset a token's scopes say. Approve → Full (also a Full that the
 * technical page set to "ask first"); write without approve → Helper; read
 * only → Observer.
 */
export function presetOfScopes(scopes: ReadonlyArray<ManagerScope>): AssistantPreset {
  if (scopes.includes("threads:write")) {
    return scopes.includes("threads:approve") ? "full" : "helper";
  }
  return "observer";
}

/** The project is one the allowlist (plus its own workspace) reaches. */
export function allowlistReaches(
  allowlist: ManagerProjectAllowlist,
  projectId: string,
  ownProjectId: string,
): boolean {
  return (
    projectId === ownProjectId ||
    allowlist === "all" ||
    (allowlist as ReadonlyArray<string>).includes(projectId)
  );
}

// ── The two modes the person sees (Misha 23.10) ──────────────────────────

export type AssistantMode = "itself" | "asks-first";

export const ASSISTANT_MODES: ReadonlyArray<AssistantMode> = ["itself", "asks-first"];

/** Full → "Autonomous"; Helper and Observer → "Cautious". */
export function assistantModeOf(preset: AssistantPreset): AssistantMode {
  return preset === "full" ? "itself" : "asks-first";
}

/**
 * The preset a mode stands for. "Cautious" is Helper; an Observer set up
 * before the two modes stays an Observer (it only reads) until the person
 * picks "Autonomous".
 */
export function presetForMode(mode: AssistantMode, current: AssistantPreset): AssistantPreset {
  if (mode === "itself") return "full";
  return current === "observer" ? "observer" : "helper";
}

/** Its outward-acting calls wait for the person's Allow (enforced by the daemon). */
export function presetAsksFirst(preset: AssistantPreset): boolean {
  return preset !== "full";
}

/** What an "Cautious" assistant asks before — exactly what the daemon checks. */
export type AsksFirstCategory = AskBeforeCategory;

export const ASKS_FIRST_CATEGORY_LABEL: Readonly<Record<AsksFirstCategory, string>> = {
  email: "Sending email",
  sites: "Publishing, changing or taking down a site",
  internet: "Putting an app, a Spark or a webhook on the internet",
  share: "Sharing a file or an app, or letting others write to an assistant",
  delete: "Deleting apps or Sparks, or cleaning up files",
  create: "Creating databases, computers or assistants",
  "connected-apps": "Changing things in your connected apps (Gmail, Drive, Notion, GitHub)",
  "my-computer": "Running commands or changing files on your own computer",
};

export const ASKS_FIRST_CATEGORIES: ReadonlyArray<AsksFirstCategory> = [
  "email",
  "sites",
  "internet",
  "share",
  "delete",
  "create",
  "connected-apps",
  "my-computer",
];

/**
 * What the person can switch on for every chat (Settings → AI → "Ask me
 * first"). Without `delete`: what can't be undone always asks anyway.
 */
export const ASK_BEFORE_CHOICES: ReadonlyArray<AsksFirstCategory> = ASKS_FIRST_CATEGORIES.filter(
  (category) => category !== "delete",
);

/** `uno-work` tools (and `assistant_create`) that act outward, by category. */
const OUTWARD_TOOLS: Readonly<Record<string, AsksFirstCategory>> = {
  mail_send: "email",
  site_publish: "sites",
  report_publish: "sites",
  site_open_link: "sites",
  site_unpublish: "sites",
  site_set_password: "sites",
  site_set_access: "sites",
  site_forms_set: "sites",
  app_deploy: "internet",
  app_show_on_internet: "internet",
  app_share: "share",
  spark_deploy: "internet",
  file_share_link: "share",
  drive_share_link: "share",
  app_remove: "delete",
  spark_delete: "delete",
  computer_delete: "delete",
  db_create: "create",
  computer_create: "create",
  assistant_create: "create",
  assistant_move: "create",
  github_pr_comment: "connected-apps",
  my_computer_run: "my-computer",
  my_computer_write_file: "my-computer",
  screen_open_app: "my-computer",
  screen_act: "my-computer",
};

/**
 * The category an "Cautious" assistant asks before for this call, or null
 * when it runs on its own. `computer_cleanup` deletes only with `apply`.
 * Connector tools are judged by the caller (`connected-apps` for any that
 * changes something).
 */
export function asksFirstCategory(
  tool: string,
  args: Readonly<Record<string, unknown>>,
): AsksFirstCategory | null {
  if (tool === "computer_cleanup") return args.apply === true ? "delete" : null;
  // Looking at the groups is free; who the assistant answers there isn't.
  if (tool === "assistant_groups") {
    return Object.keys(args).some((key) => key !== "group") ? "share" : null;
  }
  // A public address that starts work here.
  if (tool === "automation_create" || tool === "automation_update") {
    const trigger = args.trigger as { readonly kind?: unknown } | null | undefined;
    return trigger?.kind === "webhook" ? "internet" : null;
  }
  return OUTWARD_TOOLS[tool] ?? null;
}

/** What the person reads about a mode: a name, one line, and the details. */
export const ASSISTANT_MODE_COPY: Readonly<
  Record<
    AssistantMode,
    { readonly name: string; readonly line: string; readonly details: ReadonlyArray<string> }
  >
> = {
  itself: {
    name: "Full access",
    line: "Works without asking for permission.",
    details: [
      "Starts and writes in chats; they run like your own.",
      "Can approve what those chats ask for.",
      "Sends email, publishes sites and deploys without asking.",
      "Still asks, like any chat: deleting a Spark, an app with its code, or taking a site down.",
      "Asks before it sends, publishes or shares from a chat where it read someone's letter.",
    ],
  },
  "asks-first": {
    name: "Cautious",
    line: "Asks before it sends, publishes, shares or deletes anything.",
    details: [
      ...ASKS_FIRST_CATEGORIES.map((category) => ASKS_FIRST_CATEGORY_LABEL[category]),
      "Chats it starts edit files freely and ask before running commands.",
      "Doesn't approve anything for you.",
    ],
  },
};

/** What the person reads: a name and one plain line per preset. */
export const ASSISTANT_PRESET_COPY: Readonly<
  Record<
    AssistantPreset,
    { readonly name: string; readonly line: string; readonly details: ReadonlyArray<string> }
  >
> = {
  full: ASSISTANT_MODE_COPY.itself,
  helper: ASSISTANT_MODE_COPY["asks-first"],
  // Set up before the two modes: it keeps its read-only rules until the
  // person picks a mode.
  observer: {
    name: "Reads only",
    line: "Only reads chats in its projects and tells you what it sees. Changes nothing.",
    details: [
      "Reads chats and their status in the projects you pick.",
      "Doesn't start, write in, stop or approve chats.",
      "Apps: reading only, whatever level you set.",
      "Doesn't get your projects' keys.",
      "Its own schedule and reminders still work.",
    ],
  },
};

/** The honest line under every mode picker (decision 16.10, 21.10). */
export const ASSISTANT_PRESET_BOUNDARY_LINE =
  "On this computer: protection against accidents, not a wall. For a real boundary — its own computer.";

/** The same line where the computer holds an assistant to its projects (the sandbox). */
export const ASSISTANT_PRESET_SANDBOX_LINE =
  "On this computer, Only selected projects is a real boundary: your other projects, SSH keys and Uno settings don't exist for it. It still signs in to its AI with your login.";
