/**
 * The one typed list of what can be done to Uno Work itself (spec
 * `CHAT_CANVAS_VOICE_SPEC.md` §4.8). Three sides read it:
 * - the bot's brain: `appCommandToolSpecs()` — a schema per command;
 * - the instant layer: `commandGrammar.ts` turns an exact phrase (RU/EN) into
 *   a command, without a model;
 * - `⌘K`: `paletteAppCommands()` — what a person can run from the keyboard.
 *
 * What a command does lives in its handler (`apps/web/src/appCommands/commandBus.ts`), registered by the
 * part of the app that owns it (the router, the panel, an open document). A
 * command with no handler on screen is simply unavailable — never pretended.
 *
 * @module @t3tools/shared/appCommands
 */

export type AppCommandId =
  | "doc.new"
  | "doc.open"
  | "doc.dictate"
  | "doc.new_paragraph"
  | "doc.heading"
  | "doc.delete_last"
  | "doc.insert"
  | "doc.replace_block"
  | "doc.mark_version"
  | "app.undo"
  | "app.redo"
  | "app.stop"
  | "nav.bot"
  | "nav.open"
  | "panel.open"
  | "panel.close"
  | "block.add"
  | "block.patch"
  | "board.add_card"
  | "board.move_card"
  | "form.ask"
  | "image.generate"
  | "task.dispatch"
  | "task.steer"
  | "task.stop"
  | "browser.open"
  | "mac.run"
  | "mac.screen_task"
  | "site.publish";

/**
 * - `ready`: runs here and now (instant layer, `⌘K`, brain).
 * - `brain`: runs, but only the brain decides the arguments (no exact phrase).
 * - `not-built`: registered so the brain's schema is complete; running it
 *   answers "not built yet" — no stand-in pretends to do it.
 */
export type AppCommandState = "ready" | "brain" | "not-built";

export interface AppCommandParam {
  readonly type: "string" | "number" | "boolean" | "array" | "object";
  readonly description?: string;
  readonly enum?: readonly string[];
  readonly items?: { readonly type: string };
}

export interface AppCommandSpec {
  readonly id: AppCommandId;
  /** English, as `⌘K` and the "Done: …" toast say it. */
  readonly title: string;
  /** For the brain: when to use it. */
  readonly description: string;
  readonly params: Readonly<Record<string, AppCommandParam>>;
  readonly required?: readonly string[];
  readonly state: AppCommandState;
  /** Why it is not here yet (only for `not-built`). */
  readonly notBuiltReason?: string;
  /** Has a way back (`app.undo`). */
  readonly undoable: boolean;
  /** Listed in `⌘K` (only argument-free or prompt-free commands). */
  readonly palette?: { readonly terms: readonly string[] };
  /**
   * The words also go to the bot after the command ran (with a note that it is
   * done): "make a doc about the launch" opens the doc AND the bot proposes
   * sections. Pure editing ("new paragraph") stays out of the conversation.
   */
  readonly alsoToBrain?: boolean;
}

/** The places `nav.open` goes to; `⌘K` lists each of them. */
export interface NavPlace {
  readonly id: string;
  readonly title: string;
  /** Route path; `board` opens the review board over the current bot. */
  readonly path: string;
  readonly terms: readonly string[];
}

export const NAV_PLACES: readonly NavPlace[] = [
  { id: "home", title: "Home", path: "/", terms: ["home", "needs you", "waiting"] },
  { id: "board", title: "Board", path: "/bots", terms: ["board", "review", "tasks", "доска"] },
  {
    id: "bots",
    title: "Bots",
    path: "/bots",
    terms: ["bots", "uno", "assistant", "cooper", "ask"],
  },
  { id: "apps", title: "Apps", path: "/apps", terms: ["apps", "sites", "store"] },
  { id: "files", title: "Files", path: "/files", terms: ["files", "drive", "folders"] },
  {
    id: "settings",
    title: "Account",
    path: "/settings/account",
    terms: ["account", "plan", "balance", "settings"],
  },
  {
    id: "settings-ai",
    title: "AI settings",
    path: "/settings/ai",
    terms: ["ai", "models", "accounts", "keys", "subscriptions"],
  },
  {
    id: "settings-computers",
    title: "Computers",
    path: "/settings/computers",
    terms: ["computers", "machines", "servers", "mac", "connect"],
  },
  {
    id: "settings-network",
    title: "Network",
    path: "/settings/network",
    terms: ["network", "proxy", "clean ip", "exit", "vpn", "settings"],
  },
  {
    id: "settings-connectors",
    title: "Connectors",
    path: "/settings/connectors",
    terms: ["connectors", "gmail", "drive", "notion", "github", "mcp"],
  },
  {
    id: "settings-app",
    title: "App settings",
    path: "/settings/app/general",
    terms: ["app", "general", "keyboard", "browser", "settings"],
  },
];

export function navPlace(id: string): NavPlace | null {
  return NAV_PLACES.find((place) => place.id === id) ?? null;
}

const OBJECT_REF: AppCommandParam = {
  type: "string",
  description: "Doc id, file path or https:// address",
};

export const APP_COMMANDS: readonly AppCommandSpec[] = [
  {
    id: "doc.new",
    title: "New document",
    description:
      "Create a new document in the current bot's workspace and open it beside the chat. Use the person's topic as the title.",
    params: { title: { type: "string" }, project: { type: "string" } },
    state: "ready",
    undoable: false,
    palette: { terms: ["new", "document", "doc", "write", "note", "документ"] },
    alsoToBrain: true,
  },
  {
    id: "doc.open",
    title: "Open document",
    description: "Open one of the bot's documents by id or by its exact name.",
    params: { doc: { type: "string", description: "Doc id or name" } },
    required: ["doc"],
    state: "ready",
    undoable: false,
  },
  {
    id: "doc.dictate",
    title: "Dictate into document",
    description: "Start or stop dictation into the open document (words go in at the cursor).",
    params: { on: { type: "boolean" } },
    state: "ready",
    undoable: false,
    palette: { terms: ["dictate", "dictation", "voice", "speak", "диктовка"] },
  },
  {
    id: "doc.new_paragraph",
    title: "New paragraph",
    description: "Start a new paragraph after the cursor in the open document.",
    params: {},
    state: "ready",
    undoable: true,
    palette: { terms: ["paragraph", "new line", "абзац"] },
  },
  {
    id: "doc.heading",
    title: "Heading",
    description:
      "Make a heading at the cursor in the open document; inside a heading it renames that heading.",
    params: {
      text: { type: "string" },
      level: { type: "number", description: "1–3, default 2" },
    },
    required: ["text"],
    state: "ready",
    undoable: true,
  },
  {
    id: "doc.delete_last",
    title: "Delete last",
    description: "Delete the last word, sentence or paragraph before the cursor.",
    params: { unit: { type: "string", enum: ["word", "sentence", "paragraph"] } },
    required: ["unit"],
    state: "ready",
    undoable: true,
  },
  {
    id: "doc.insert",
    title: "Insert into document",
    description:
      "Insert markdown after a block of the open document (block index from the document context; -1 = at the end).",
    params: {
      after_block: { type: "number" },
      content: { type: "string", description: "Markdown" },
      base_revision: { type: "number", description: "Revision the edit was made from" },
    },
    required: ["content"],
    state: "brain",
    undoable: true,
  },
  {
    id: "doc.replace_block",
    title: "Replace block",
    description: "Replace one block (paragraph, heading, list) of the open document with markdown.",
    params: {
      block: { type: "number" },
      content: { type: "string", description: "Markdown" },
      base_revision: { type: "number" },
    },
    required: ["block", "content"],
    state: "brain",
    undoable: true,
  },
  {
    id: "doc.mark_version",
    title: "Save document",
    description: "Save the open document now (a version the person can come back to).",
    params: { name: { type: "string" } },
    state: "ready",
    undoable: false,
    palette: { terms: ["save", "version", "сохрани"] },
  },
  {
    id: "app.undo",
    title: "Undo",
    description: "Undo the last command.",
    params: {},
    state: "ready",
    undoable: false,
  },
  {
    id: "app.redo",
    title: "Redo",
    description: "Redo the last undone command.",
    params: {},
    state: "ready",
    undoable: false,
  },
  {
    id: "app.stop",
    title: "Stop",
    description: "Stop what is running: dictation, speech, hands on the Mac.",
    params: {},
    state: "ready",
    undoable: false,
  },
  {
    id: "nav.bot",
    title: "Go to bot",
    description: "Open a bot's conversation.",
    params: { bot: { type: "string", description: "Bot id or name" } },
    required: ["bot"],
    state: "ready",
    undoable: true,
  },
  {
    id: "nav.open",
    title: "Go to",
    description: "Open a place of the app.",
    params: {
      place: { type: "string", enum: NAV_PLACES.map((place) => place.id) },
    },
    required: ["place"],
    state: "ready",
    undoable: true,
  },
  {
    id: "panel.open",
    title: "Open in panel",
    description: "Open a document, file or web address in the panel beside the chat.",
    params: { object: OBJECT_REF },
    state: "ready",
    undoable: true,
  },
  {
    id: "panel.close",
    title: "Close panel",
    description: "Close the panel beside the chat.",
    params: {},
    state: "ready",
    undoable: true,
    palette: { terms: ["close", "panel", "hide", "панель"] },
  },
  {
    id: "block.add",
    title: "Add block",
    description: "Add a block (diagram, board, form, table, html) to the conversation.",
    params: {
      kind: { type: "string", enum: ["diagram", "board", "form", "table", "html", "image"] },
      spec: { type: "object" },
    },
    required: ["kind"],
    state: "not-built",
    notBuiltReason: "Blocks are sent whole by the bot today; streamed blocks are stage 2.",
    undoable: true,
  },
  {
    id: "block.patch",
    title: "Change block",
    description: "Change a block in place.",
    params: { block: { type: "string" }, ops: { type: "array", items: { type: "object" } } },
    required: ["block", "ops"],
    state: "not-built",
    notBuiltReason: "Block operations are stage 2.",
    undoable: true,
  },
  {
    id: "board.add_card",
    title: "Add card",
    description: "Add a card to the task board.",
    params: { title: { type: "string" }, column: { type: "string" } },
    required: ["title"],
    state: "not-built",
    notBuiltReason: "The board moves only with bots' tasks; cards by hand are stage 3.",
    undoable: true,
  },
  {
    id: "board.move_card",
    title: "Move card",
    description: "Move a card on the task board.",
    params: { card: { type: "string" }, column: { type: "string" } },
    required: ["card", "column"],
    state: "not-built",
    notBuiltReason: "Dragging cards is stage 3.",
    undoable: true,
  },
  {
    id: "form.ask",
    title: "Ask with options",
    description: "Ask the person to choose, recommended option first.",
    params: {
      question: { type: "string" },
      options: { type: "array", items: { type: "string" } },
      recommended: { type: "number" },
    },
    required: ["question", "options"],
    state: "not-built",
    notBuiltReason: "Forms are bot blocks today; a form from the app's command line is stage 2.",
    undoable: false,
  },
  {
    id: "image.generate",
    title: "Draw a picture",
    description: "Draw a picture, optionally into the open document.",
    params: {
      prompt: { type: "string" },
      aspect: { type: "string", enum: ["1:1", "16:9", "9:16", "4:3"] },
      into: { type: "string" },
    },
    required: ["prompt"],
    state: "not-built",
    notBuiltReason:
      "Pictures are drawn by the quick bar's show_visual; a picture into a doc is stage 4.",
    undoable: true,
  },
  {
    id: "task.dispatch",
    title: "Hand work to a bot",
    description: "Hand long or background work to a bot.",
    params: {
      bot: { type: "string" },
      hand: { type: "string" },
      assignment: { type: "string" },
    },
    required: ["assignment"],
    state: "not-built",
    notBuiltReason: "Hands are dispatched by the bot's brain (start_microthread in the quick bar).",
    undoable: false,
  },
  {
    id: "task.steer",
    title: "Steer a task",
    description: "Correct a running task.",
    params: { task: { type: "string" }, text: { type: "string" } },
    required: ["task", "text"],
    state: "not-built",
    notBuiltReason: "The bot steers its tasks itself; from the app — stage 3.",
    undoable: false,
  },
  {
    id: "task.stop",
    title: "Stop a task",
    description: "Stop a running task.",
    params: { task: { type: "string" } },
    required: ["task"],
    state: "not-built",
    notBuiltReason: "Stage 3.",
    undoable: false,
  },
  {
    id: "browser.open",
    title: "Open web address",
    description: "Open a web address in Uno's browser, in the panel.",
    params: { url: { type: "string", description: "https://…" } },
    required: ["url"],
    state: "ready",
    undoable: true,
  },
  {
    id: "mac.run",
    title: "Run on the Mac",
    description: "Run a background program on the Mac; risky ones ask first.",
    params: { command: { type: "string" } },
    required: ["command"],
    state: "not-built",
    notBuiltReason: "The quick bar runs it as run_shell; from the app's command line — stage 3.",
    undoable: false,
  },
  {
    id: "mac.screen_task",
    title: "Do it with the mouse",
    description: "A task that needs the mouse and screen on the Mac.",
    params: { assignment: { type: "string" } },
    required: ["assignment"],
    state: "not-built",
    notBuiltReason:
      "The mouse lock and its queue are stage 3; the quick bar acts on the Mac today.",
    undoable: false,
  },
  {
    id: "site.publish",
    title: "Publish as a site",
    description: "Publish a document or report on Uno Sites, optionally with a password.",
    params: { object: OBJECT_REF, password: { type: "boolean" } },
    required: ["object"],
    state: "not-built",
    notBuiltReason: "Stage 4.",
    undoable: false,
  },
];

const BY_ID = new Map<AppCommandId, AppCommandSpec>(APP_COMMANDS.map((spec) => [spec.id, spec]));

export function appCommandSpec(id: AppCommandId): AppCommandSpec {
  const spec = BY_ID.get(id);
  if (!spec) throw new Error(`Unknown app command: ${id}`);
  return spec;
}

export function isAppCommandId(value: string): value is AppCommandId {
  return BY_ID.has(value as AppCommandId);
}

/** OpenAI-style function schemas for the brain; `not-built` ones say so in the description. */
export function appCommandToolSpecs(options?: {
  readonly includeNotBuilt?: boolean;
}): ReadonlyArray<{
  readonly type: "function";
  readonly function: {
    readonly name: string;
    readonly description: string;
    readonly parameters: {
      readonly type: "object";
      readonly properties: Readonly<Record<string, AppCommandParam>>;
      readonly required: readonly string[];
    };
  };
}> {
  return APP_COMMANDS.filter((spec) => options?.includeNotBuilt || spec.state !== "not-built").map(
    (spec) => ({
      type: "function" as const,
      function: {
        // Tool names allow [a-zA-Z0-9_-]: `doc.new` → `app_doc_new`.
        name: appCommandToolName(spec.id),
        description:
          spec.state === "not-built"
            ? `${spec.description} NOT BUILT YET — do not call; say it is not available.`
            : spec.description,
        parameters: {
          type: "object" as const,
          properties: spec.params,
          required: spec.required ?? [],
        },
      },
    }),
  );
}

export function appCommandToolName(id: AppCommandId): string {
  return `app_${id.replace(/\./g, "_")}`;
}

export function appCommandIdFromToolName(name: string): AppCommandId | null {
  if (!name.startsWith("app_")) return null;
  const rest = name.slice(4);
  for (const spec of APP_COMMANDS) {
    if (spec.id.replace(/\./g, "_") === rest) return spec.id;
  }
  return null;
}

/** Commands `⌘K` lists (argument-free ones). */
export function paletteAppCommands(): readonly AppCommandSpec[] {
  return APP_COMMANDS.filter((spec) => spec.palette !== undefined && spec.state === "ready");
}
