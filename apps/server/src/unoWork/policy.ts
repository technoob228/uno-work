/**
 * When a `uno-work` tool asks the person first.
 *
 * Every tool declares how much it touches:
 * - `safe`      — reads, or only shows/tells the person something (notify,
 *                 open in the panel, ask for a secret). Always runs.
 * - `change`    — changes this computer or starts work (start/stop an app,
 *                 write a manifest, start a chat, send a letter from the
 *                 agent's own mailbox, a file or Uno Drive link, an app on the
 *                 internet). Follows the chat's mode
 *                 like any other tool: in Ask mode ("approval-required") the
 *                 person allows it first; in the other modes it runs.
 * - `command`   — runs a command on the person's own computer. Like a shell
 *                 in the chat: only full access runs it; in Ask mode and in
 *                 "Edits run freely; commands ask" the person allows it first.
 * - `sensitive` — deletes for good: a site off the internet, a Spark, an app
 *                 with its code; on the person's own computer the `always`
 *                 tier (`myComputer/trust/`). Always asks, whatever the mode.
 *
 * Only that asks on its own (decision 22.12): what the person said in the chat
 * is the answer, a second question per call isn't. How something is shared (a
 * teammate, a company domain, a list of people, a password on or off) is
 * `safe`; links, an app on the internet, a database, a form's address, a
 * webhook, Telegram groups are a `change`. What else asks:
 * - a chat holding a stranger's text (`outsideTextAsks`), always;
 * - a chat whose agent read someone's letter: what goes out of it
 *   (`letterAsks`, Misha 23.12), nothing else;
 * - the kinds of calls the person switched on in Settings → AI → "Ask me
 *   first" (`askBefore`, none by default);
 * - a "Cautious" assistant.
 *
 * Creating a computer is `safe`, permanent ones too (Misha 19.12 and 22.12):
 * the plan and its cloud hours are the limit, not a question per machine.
 *
 * Publishing a plain static site is `safe` (decision 02.10): it goes up
 * without an Allow, and Unpublish is one click in Apps & sites. Setting a
 * site's password and sending form answers to email or Telegram are `safe`
 * too. Reading the agent's own mailbox and saving an attachment into
 * `~/Downloads/mail/` are `safe`; sending (`mail_send`) is a `change`
 * (spec 20.10: asks in Ask mode).
 *
 * An assistant in "Cautious" mode (Misha 23.10) adds one rule on top:
 * every call that acts outward (`asksFirstCategory` in
 * `@t3tools/shared/assistantPreset`: email out, sites, putting things on the
 * internet, share links, deleting, creating databases / computers /
 * assistants, writes to connected apps, commands and writes on the person's
 * own computer) asks, whatever the level and mode.
 *
 * The gate lives in the daemon, not in each harness, so Claude, Codex,
 * OpenCode, Uno, Cursor, Hermes and any custom ACP harness behave the same.
 */
import type { RuntimeMode } from "@t3tools/contracts";
import { asksFirstCategory, type AsksFirstCategory } from "@t3tools/shared/assistantPreset";

export type UnoWorkToolLevel = "safe" | "change" | "command" | "sensitive";

export type UnoWorkGateDecision = "run" | "ask";

export function decideUnoWorkGate(
  level: UnoWorkToolLevel,
  runtimeMode: RuntimeMode,
  /** The call acts outward and the chat's assistant is in "Cautious" mode. */
  asksFirstOutward = false,
): UnoWorkGateDecision {
  if (asksFirstOutward) return "ask";
  switch (level) {
    case "safe":
      return "run";
    case "change":
      return runtimeMode === "approval-required" ? "ask" : "run";
    case "command":
      return runtimeMode === "full-access" ? "run" : "ask";
    case "sensitive":
      return "ask";
  }
}

/**
 * A chat holding a stranger's text (`automations/outsideThreads.ts`): these
 * tools still run on their level; every other tool asks first. Only what reads
 * this computer's state or speaks to the person: a stranger who steers the
 * agent gets nothing out through them. Left out on purpose: `open_in_panel`
 * (opens any URL), `site_publish`, `project_keys`, `request_secret`,
 * `messenger_send` (a link in Telegram is fetched without a click, a button's
 * value comes back as the person's words), `chat_status` and `app_logs` (other
 * chats' text, an app's output).
 */
const OUTSIDE_TEXT_FREE_TOOLS: ReadonlySet<string> = new Set([
  "computer_status",
  "apps_list",
  "files_list",
  "cloud_list",
  "drive_find",
  "file_open",
  "chats_list",
  "chat_call_person",
  "chat_person_not_needed",
  "notify",
  "sites_list",
  "site_forms_get",
  "db_list",
  "account_overview",
  "computer_create_status",
  "settings_read",
  "automations_list",
  "uno_guide",
]);

export function outsideTextAsks(
  tool: string,
  args: Readonly<Record<string, unknown>> = {},
): boolean {
  // Only the Inbox line runs free: its button can open any URL, and its copy
  // to the messenger is the path `messenger_send` asks for.
  if (tool === "notify" && (args["open"] !== undefined || args["alsoMessenger"] === true)) {
    return true;
  }
  return !OUTSIDE_TEXT_FREE_TOOLS.has(tool);
}

/** Whether chat_create's / a computer tool's `computerId` means another computer. */
export function namesAnotherComputer(raw: unknown): boolean {
  if (raw === undefined || raw === null) return false;
  if (typeof raw === "number") return true;
  return (
    typeof raw === "string" &&
    !["", "this", "self", "local", "here"].includes(raw.trim().toLowerCase())
  );
}

/** Of the kinds a "Cautious" assistant asks before, those that reach other people. */
const LETTER_ASKS_CATEGORIES: ReadonlySet<AsksFirstCategory> = new Set([
  "email",
  "sites",
  "internet",
  "share",
]);

/**
 * A chat whose agent read someone's letter (`OutsideThreads.hasLetters`): the
 * calls that send, publish or share something with others, plus the ones that
 * hand work to a chat this daemon can't mark (on another computer, or a new
 * one per automation run). Everything else keeps to the chat's mode: a second
 * question per step is what the person doesn't want (22.12).
 *
 * Not here on purpose: `messenger_send` and `notify` (they reach the person,
 * not others), `browser_command` (a sign-up is a letter's code typed into a
 * page), commands on the person's own computer (`myComputer/trust/` judges
 * them), and chats started here, which take the mark along (`carryLetters`).
 * A message into a chat of another computer and an automation set up from an
 * assistant's own conversation ask too; they need a lookup (`lettersAsk`,
 * `tools.ts`).
 */
export function letterAsks(tool: string, args: Readonly<Record<string, unknown>>): boolean {
  switch (tool) {
    // A password that goes on closes the page; only taking it off opens it.
    case "site_set_password":
      return args["remove"] === true;
    // With only `slug` it shows who opens the page.
    case "site_set_access":
      return Object.keys(args).some((key) => key !== "slug");
    // To a colleague; public or in a shared repository.
    case "team_request":
    case "github_pr_comment":
      return true;
    case "chat_create":
      return namesAnotherComputer(args["computerId"]);
    // A mail program or a messenger is one click away there.
    case "screen_open_app":
    case "screen_act":
      return true;
    case "automation_create":
      if (args["runIn"] === "new_chat") return true;
      break;
    case "automation_update":
      if (args["instruction"] !== undefined) return true;
      break;
  }
  const category = asksFirstCategory(tool, args);
  return category !== null && LETTER_ASKS_CATEGORIES.has(category);
}

/** Connector writes that stay in the person's own account: a draft, a document, a page. */
const OWN_ACCOUNT_WRITES: ReadonlySet<string> = new Set([
  "gdrive_create",
  "gdrive_append",
  "gdrive_update",
  "gmail_create_draft",
  "notion_append",
  "notion_create_page",
]);

/** {@link letterAsks} for a connected app: a write that isn't known to stay in asks. */
export const letterAsksConnector = (tool: string, level: UnoWorkToolLevel): boolean =>
  level !== "safe" && !OWN_ACCOUNT_WRITES.has(tool);

/** A connected app's tool that returns letters (gmail_search, gmail_read, …). */
export const readsLetters = (tool: string, level: UnoWorkToolLevel): boolean =>
  level === "safe" && /(^|_)(gmail|mail|email|inbox)(_|$)/.test(tool);

/** Said on the approval card when that is why it asks. */
export const LETTER_NOTE =
  "This chat read a letter someone sent, so it asks before anything goes out.";

/** Said on the approval card when that is why it asks. */
export const OUTSIDE_TEXT_NOTE = "Text from outside Uno is in this chat, so it asks first.";

/** Said there when the person's own switch is why it asks (`askBefore`). */
export const ASKED_FOR_NOTE = "You asked to be asked first (Settings → AI).";

/** What the model reads when the person didn't allow a call. */
export function refusalMessage(outcome: "denied" | "timeout", title: string): string {
  switch (outcome) {
    case "denied":
      return `The person declined: "${title}". Don't retry it and don't work around it (no shell or curl equivalent); ask them what they'd like instead.`;
    case "timeout":
      return `Nobody answered the approval for "${title}" in time. Tell the person what you wanted to do and that it needs their Allow; don't retry in a loop.`;
  }
}
