import { Effect } from "effect";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import { EnvironmentId, TrimmedNonEmptyString, TrimmedString } from "./baseSchemas.ts";
import {
  DEFAULT_GIT_TEXT_GENERATION_MODEL,
  DEFAULT_GIT_TEXT_GENERATION_MODEL_BY_PROVIDER,
  UnoModelRoute,
  ProviderOptionSelections,
} from "./model.ts";
import { ProviderDriverKind } from "./providerInstance.ts";
import { DEFAULT_RUNTIME_MODE, ModelSelection, RuntimeMode } from "./orchestration.ts";
import { ProviderInstanceConfig, ProviderInstanceId } from "./providerInstance.ts";

// ── Client Settings (local-only) ───────────────────────────────

export const TimestampFormat = Schema.Literals(["locale", "12-hour", "24-hour"]);
export type TimestampFormat = typeof TimestampFormat.Type;
export const DEFAULT_TIMESTAMP_FORMAT: TimestampFormat = "locale";

export const SidebarProjectSortOrder = Schema.Literals(["updated_at", "created_at", "manual"]);
export type SidebarProjectSortOrder = typeof SidebarProjectSortOrder.Type;
export const DEFAULT_SIDEBAR_PROJECT_SORT_ORDER: SidebarProjectSortOrder = "updated_at";

export const SidebarThreadSortOrder = Schema.Literals(["updated_at", "created_at"]);
export type SidebarThreadSortOrder = typeof SidebarThreadSortOrder.Type;
export const DEFAULT_SIDEBAR_THREAD_SORT_ORDER: SidebarThreadSortOrder = "updated_at";

export const SidebarProjectGroupingMode = Schema.Literals([
  "repository",
  "repository_path",
  "separate",
]);
export type SidebarProjectGroupingMode = typeof SidebarProjectGroupingMode.Type;
// One project across computers: the same repository and the same folder in it
// is one row wherever it is checked out; two folders of one repository stay two.
export const DEFAULT_SIDEBAR_PROJECT_GROUPING_MODE: SidebarProjectGroupingMode = "repository_path";

/** Sidebar D groups chats by these, in this order; none — one list, newest first. */
export const SidebarGroupLevel = Schema.Literals(["computer", "project", "status"]);
export type SidebarGroupLevel = typeof SidebarGroupLevel.Type;

/**
 * Which environments the sidebar draws from.
 *
 * `"active"` keeps the historical behaviour — one environment at a time.
 * `"all"` unions every connected environment and leans on repository-based
 * grouping so the same repo checked out locally and on a server reads as one
 * project rather than two unrelated ones.
 *
 * The standard sidebar (D) reads it directly since 0.0.138 when the Labs
 * "Sidebar view menu" is on — Settings → "Chats from all computers".
 * Otherwise (and in the Labs rail layout) only the `allMachinesSidebar` Labs
 * flag makes it count; without it the sidebar behaves as `active`.
 *
 * `"all"` is the default (Misha 28.10: one space, every computer's chats
 * together; separate spaces are the option, `computerSpaces`). With `"active"`
 * the desktop app always opened on the Mac's own, often empty, list.
 */
export const SidebarEnvironmentScope = Schema.Literals(["active", "all"]);
export type SidebarEnvironmentScope = typeof SidebarEnvironmentScope.Type;
export const DEFAULT_SIDEBAR_ENVIRONMENT_SCOPE: SidebarEnvironmentScope = "all";

/**
 * How the sidebar tree is built out of the two things a chat belongs to: a
 * project and the machine it runs on.
 *
 * `"project"` and `"machine"` are mirrors of one another — the same two-level
 * renderer with the roles swapped. Whichever dimension is *not* the grouping
 * one is carried as a marker on the chat row (a machine chip, or the project
 * name), so it is never lost. The `*_machine` / `*_project` variants spend a
 * third level of nesting to make that dimension a sub-heading instead.
 *
 * Orthogonal to `SidebarProjectGroupingMode`, which decides what counts as one
 * project in the first place; both apply in all four modes.
 */
export const SidebarGroupBy = Schema.Literals([
  "project",
  "machine",
  "project_machine",
  "machine_project",
]);
export type SidebarGroupBy = typeof SidebarGroupBy.Type;
export const DEFAULT_SIDEBAR_GROUP_BY: SidebarGroupBy = "project";

export const SidebarMachineSortOrder = Schema.Literals(["activity", "name", "manual"]);
export type SidebarMachineSortOrder = typeof SidebarMachineSortOrder.Type;
export const DEFAULT_SIDEBAR_MACHINE_SORT_ORDER: SidebarMachineSortOrder = "activity";

/**
 * How many distinct hues machines can be told apart by.
 *
 * Three, because that is what survives validation: a fourth hue puts a pair on
 * screen that readers with the commonest colour-vision deficiencies cannot
 * separate, and violet — the obvious next candidate — is indistinguishable from
 * the blue slot under deuteranopia *and* already carries the app accent. So the
 * monogram is the identity, the hue is reinforcement, and machines past the
 * third get a neutral chip rather than a generated colour.
 */
export const SIDEBAR_MACHINE_COLOR_SLOT_COUNT = 3;

/** `0` is the neutral chip; `1…3` are the validated hues, assigned in order. */
export const SidebarMachineColorSlot = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).check(
  Schema.isLessThanOrEqualTo(SIDEBAR_MACHINE_COLOR_SLOT_COUNT),
);
export type SidebarMachineColorSlot = typeof SidebarMachineColorSlot.Type;

export const SIDEBAR_MACHINE_MONOGRAM_MAX_LENGTH = 3;

/**
 * Per-machine display identity, keyed by environment id.
 *
 * Persisted rather than derived because the colour has to follow the machine,
 * not its position in the current list: recomputing slots when a machine is
 * added or removed would repaint chips the user had already learned. Empty
 * fields mean "keep the derived value" — this record only carries overrides and
 * the pinned slot assignment.
 */
export const SidebarMachineIdentity = Schema.Struct({
  monogram: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  colorSlot: SidebarMachineColorSlot.pipe(Schema.withDecodingDefault(Effect.succeed(0))),
});
export type SidebarMachineIdentity = typeof SidebarMachineIdentity.Type;

// Cookie/session profile used by the built-in browser pane: one shared
// profile for the whole account, or an isolated profile per project.
export const BrowserProfileScope = Schema.Literals(["account", "project"]);
export type BrowserProfileScope = typeof BrowserProfileScope.Type;
export const DEFAULT_BROWSER_PROFILE_SCOPE: BrowserProfileScope = "account";

export const BrowserAutomationLevel = Schema.Literals(["off", "safe", "full"]);
export type BrowserAutomationLevel = typeof BrowserAutomationLevel.Type;
export const DEFAULT_BROWSER_AUTOMATION_LEVEL: BrowserAutomationLevel = "full";

// Who executes browser-bridge commands from harnesses: a connected app client
// (Electron webview) or the server-side headless Chromium. "auto" prefers a
// connected client and falls back to the server when nobody is subscribed —
// the headless/Telegram scenario.
export const BrowserExecutor = Schema.Literals(["auto", "local", "server"]);
export type BrowserExecutor = typeof BrowserExecutor.Type;
export const DEFAULT_BROWSER_EXECUTOR: BrowserExecutor = "auto";

// Where a browser tab the PERSON opens goes (the chip "Opens in" in the
// browser tab's address bar): "app" — the desktop app's own browser in the
// panel; "computer" — the chat computer's browser with live view and Take
// control; "auto" — the computer's browser when the chat's agents browse
// there (a cloud computer), else the app. Per device. Not the agent's
// routing: that is `ServerBrowserSettings.executor` on the daemon.
export const BrowserOpenIn = Schema.Literals(["auto", "app", "computer"]);
export type BrowserOpenIn = typeof BrowserOpenIn.Type;
export const DEFAULT_BROWSER_OPEN_IN: BrowserOpenIn = "auto";

export const ServerBrowserSettings = Schema.Struct({
  executor: BrowserExecutor.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_BROWSER_EXECUTOR)),
  ),
  // Policy gate for the server-side executor. The client-side gate
  // (ClientSettings.browserAutomationLevel) lives in localStorage and never
  // reaches the server, so the headless executor needs its own.
  serverAutomationLevel: BrowserAutomationLevel.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_BROWSER_AUTOMATION_LEVEL)),
  ),
});
export type ServerBrowserSettings = typeof ServerBrowserSettings.Type;

/** What a new chat does when the plan here is at its limit and another computer has room. */
export const PlanLimitSwitch = Schema.Literals(["ask", "auto"]);
export type PlanLimitSwitch = typeof PlanLimitSwitch.Type;

export const ClientSettingsSchema = Schema.Struct({
  // Account computers that connect by themselves (30.11, accountComputers/):
  // the Uno boxes the person removed or disconnected on this device never come
  // back on their own.
  accountComputersDeclined: Schema.Array(Schema.Number).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  // Computers created before this moment are not connected automatically
  // (removals made before 30.11 were not recorded). Null: not decided yet.
  accountComputersSince: Schema.NullOr(Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  autoOpenPlanSidebar: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  browserAutomationLevel: BrowserAutomationLevel.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_BROWSER_AUTOMATION_LEVEL)),
  ),
  browserOpenIn: BrowserOpenIn.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_BROWSER_OPEN_IN)),
  ),
  browserProfileScope: BrowserProfileScope.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_BROWSER_PROFILE_SCOPE)),
  ),
  confirmThreadArchive: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  confirmThreadDelete: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  // The machine the app opens on and offers first (new project, new chat,
  // sidebar switcher). `null` means "not chosen": the app then prefers an
  // online computer of the user's, then the daemon serving the page.
  defaultEnvironmentId: Schema.NullOr(EnvironmentId).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  // The one-time "Choose your default machine" hint in My machines was closed.
  defaultEnvironmentPromptDismissed: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(false)),
  ),
  diffIgnoreWhitespace: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  diffWordWrap: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  // Labs / feature-flag overrides. A sparse map from flag key to the user's
  // on/off choice; absent keys fall back to each flag's declared default in
  // the app-side registry (apps/web/src/featureFlags.ts). Kept as an open
  // string→boolean map on purpose so adding a new flag is a one-line registry
  // entry with no schema change.
  featureFlags: Schema.Record(Schema.String, Schema.Boolean).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  // "New chats start on" (Settings → AI, Misha 15.10): the harness and model
  // every new chat starts on. `null` — the one last picked in any chat.
  newChatModelSelection: Schema.NullOr(ModelSelection).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  onboardingCompleted: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  // Legacy plan mode (upstream 48aa875c0e / 31891a1a0c, Work 29.10). The
  // composer's Build/Plan toggle is gone by default; this brings it back
  // together with /plan, /default and Shift+Tab. Off — every chat builds.
  planModeEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  // When the person's own AI plan (Claude / ChatGPT) on this computer is at
  // its limit and another computer of theirs has room (T3 port 30.10): a new
  // chat asks "Start on <that computer>?" (`ask`), or starts there by itself
  // and says so (`auto`).
  planLimitSwitch: PlanLimitSwitch.pipe(Schema.withDecodingDefault(Effect.succeed("ask" as const))),
  unoLastModelRoute: UnoModelRoute.pipe(
    Schema.withDecodingDefault(Effect.succeed("default" as const)),
  ),
  // Model favorites. Historically keyed by provider kind, now
  // widened to `ProviderInstanceId` so users can favorite a specific model
  // on a custom provider instance (e.g. "Codex Personal · gpt-5") without
  // the UI collapsing it into the same bucket as the default Codex. The
  // widening is backward-compatible by construction: prior provider-kind
  // strings satisfy the `ProviderInstanceId` slug schema, so previously
  // persisted favorites decode unchanged and continue to point at the
  // default instance for their kind (because `defaultInstanceIdForDriver(kind)`
  // uses the same slug). The field name is kept as `provider` for storage
  // stability; new call sites should treat the value as an instance id.
  favorites: Schema.Array(
    Schema.Struct({
      provider: ProviderInstanceId,
      model: TrimmedNonEmptyString,
    }),
  ).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  providerModelPreferences: Schema.Record(
    ProviderInstanceId,
    Schema.Struct({
      hiddenModels: Schema.Array(Schema.String).pipe(
        Schema.withDecodingDefault(Effect.succeed([])),
      ),
      modelOrder: Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
    }),
  ).pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  sidebarEnvironmentScope: SidebarEnvironmentScope.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_SIDEBAR_ENVIRONMENT_SCOPE)),
  ),
  // The sidebar's two modes (Misha 11.10). Off — classic: the projects are
  // always in the sidebar with their chats, then Recents. On — inbox: the
  // chats by status (Needs you, Your turn, Failed, Working, Idle, Snoozed).
  sidebarInboxMode: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  // Status view: no Working section (Misha 30.10: running chats don't need the
  // person). The open chat stays; a chat waiting for the person is not "working".
  sidebarHideWorkingChats: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  // Several computers (Misha 28.10). Off — one space: every computer's chats
  // together, all computers in the top-right chip. On — a space per computer,
  // two universes that don't overlap: chats, apps, Home, Inbox are the active
  // computer's; switched in the rail on the left or the top-right chip.
  computerSpaces: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  // How the sidebar groups chats since 0.0.138 (Misha 16.10): project,
  // status, computer in the order picked; [] — one list, newest first. Null —
  // not chosen yet: by status (T65, Misha 24.11; the web's resolveGroupLevels).
  sidebarGroupLevels: Schema.NullOr(Schema.Array(SidebarGroupLevel)).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  sidebarGroupBy: SidebarGroupBy.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_SIDEBAR_GROUP_BY)),
  ),
  sidebarMachineSortOrder: SidebarMachineSortOrder.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_SIDEBAR_MACHINE_SORT_ORDER)),
  ),
  sidebarMachineIdentity: Schema.Record(TrimmedNonEmptyString, SidebarMachineIdentity).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  sidebarMachineOrder: Schema.Array(TrimmedNonEmptyString).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  // Rows from unreachable machines are dimmed rather than removed by default:
  // a thread that vanishes reads as "that work is gone", which is the opposite
  // of what an offline machine means. Users who want the shorter list opt out.
  sidebarShowUnreachable: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  sidebarProjectGroupingMode: SidebarProjectGroupingMode.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_SIDEBAR_PROJECT_GROUPING_MODE)),
  ),
  sidebarProjectGroupingOverrides: Schema.Record(
    TrimmedNonEmptyString,
    SidebarProjectGroupingMode,
  ).pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  sidebarProjectSortOrder: SidebarProjectSortOrder.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_SIDEBAR_PROJECT_SORT_ORDER)),
  ),
  sidebarThreadSortOrder: SidebarThreadSortOrder.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_SIDEBAR_THREAD_SORT_ORDER)),
  ),
  timestampFormat: TimestampFormat.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_TIMESTAMP_FORMAT)),
  ),
  // The chat list's filters and folds, by storage key, as stored (the web's
  // viewStatePersistence.ts) — kept here so they outlive the page's storage.
  sidebarViewState: Schema.Record(Schema.String, Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
});
export type ClientSettings = typeof ClientSettingsSchema.Type;

export const DEFAULT_CLIENT_SETTINGS: ClientSettings = Schema.decodeSync(ClientSettingsSchema)({});

/**
 * Reads stored client settings field by field: a value this version cannot
 * read (written by a newer or an older one) falls back to its own default and
 * leaves every other choice alone. Null: not a settings object at all.
 */
export function decodeStoredClientSettings(raw: unknown): ClientSettings | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const readable: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(ClientSettingsSchema.fields)) {
    if (!Object.hasOwn(raw, key)) continue;
    const value = (raw as Record<string, unknown>)[key];
    try {
      Schema.decodeUnknownSync(Schema.Struct({ [key]: field as Schema.Codec<unknown> }))({
        [key]: value,
      });
      readable[key] = value;
    } catch {
      // Unreadable: this one setting starts from its default.
    }
  }
  return Schema.decodeUnknownSync(ClientSettingsSchema)(readable);
}

// ── Server Settings (server-authoritative) ────────────────────

export const ThreadEnvMode = Schema.Literals(["local", "worktree"]);
export type ThreadEnvMode = typeof ThreadEnvMode.Type;

const makeBinaryPathSetting = (fallback: string) =>
  TrimmedString.pipe(
    Schema.decodeTo(
      Schema.String,
      SchemaTransformation.transformOrFail({
        decode: (value) => Effect.succeed(value || fallback),
        encode: (value) => Effect.succeed(value),
      }),
    ),
    Schema.withDecodingDefault(Effect.succeed(fallback)),
  );

export type ProviderSettingsFormControl = "text" | "password" | "textarea" | "switch";

export interface ProviderSettingsFormAnnotation {
  readonly control?: ProviderSettingsFormControl | undefined;
  readonly placeholder?: string | undefined;
  readonly hidden?: boolean | undefined;
  readonly clearWhenEmpty?: "omit" | "persist" | undefined;
}

export interface ProviderSettingsFormSchemaAnnotation {
  readonly order?: readonly string[] | undefined;
}

declare module "effect/Schema" {
  namespace Annotations {
    interface Annotations {
      readonly providerSettingsForm?: ProviderSettingsFormAnnotation | undefined;
      readonly providerSettingsFormSchema?: ProviderSettingsFormSchemaAnnotation | undefined;
    }
  }
}

export type ProviderSettingsOrder<Fields extends Schema.Struct.Fields> = readonly Extract<
  keyof Fields,
  string
>[];

export function makeProviderSettingsSchema<const Fields extends Schema.Struct.Fields>(
  fields: Fields,
  options?: {
    readonly order?: ProviderSettingsOrder<Fields> | undefined;
  },
): Schema.Struct<Fields> {
  return Schema.Struct(fields).pipe(
    Schema.annotate({
      providerSettingsFormSchema:
        options?.order === undefined ? undefined : { order: options.order },
    }),
  );
}

export const CodexSettings = makeProviderSettingsSchema(
  {
    enabled: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(true)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    binaryPath: makeBinaryPathSetting("codex").pipe(
      Schema.annotateKey({
        title: "Binary path",
        description: "Path to the Codex binary used by this instance.",
        providerSettingsForm: { placeholder: "codex", clearWhenEmpty: "omit" },
      }),
    ),
    homePath: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "CODEX_HOME path",
        description: "Custom Codex home and config directory.",
        providerSettingsForm: {
          placeholder: "~/.codex",
          clearWhenEmpty: "omit",
        },
      }),
    ),
    shadowHomePath: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Shadow home path",
        description:
          "Account-specific Codex home. Keeps auth.json separate while sharing state from CODEX_HOME.",
        providerSettingsForm: {
          placeholder: "~/.codex-t3/personal",
          clearWhenEmpty: "omit",
        },
      }),
    ),
    customModels: Schema.Array(Schema.String).pipe(
      Schema.withDecodingDefault(Effect.succeed([])),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
  },
  {
    order: ["binaryPath", "homePath", "shadowHomePath"],
  },
);
export type CodexSettings = typeof CodexSettings.Type;

export const ClaudeSettings = makeProviderSettingsSchema(
  {
    enabled: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(true)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    binaryPath: makeBinaryPathSetting("claude").pipe(
      Schema.annotateKey({
        title: "Binary path",
        description: "Path to the Claude binary used by this instance.",
        providerSettingsForm: { placeholder: "claude", clearWhenEmpty: "omit" },
      }),
    ),
    homePath: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Claude HOME path",
        description:
          "Custom HOME used when running this Claude instance. Keeps .claude.json and .claude separate.",
        providerSettingsForm: { placeholder: "~", clearWhenEmpty: "omit" },
      }),
    ),
    customModels: Schema.Array(Schema.String).pipe(
      Schema.withDecodingDefault(Effect.succeed([])),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    launchArgs: Schema.String.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Launch arguments",
        description: "Additional CLI arguments passed on session start.",
        providerSettingsForm: {
          placeholder: "e.g. --chrome",
          clearWhenEmpty: "omit",
        },
      }),
    ),
  },
  {
    order: ["binaryPath", "homePath", "launchArgs"],
  },
);
export type ClaudeSettings = typeof ClaudeSettings.Type;

export const CursorSettings = makeProviderSettingsSchema(
  {
    enabled: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(false)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    binaryPath: makeBinaryPathSetting("agent").pipe(
      Schema.annotateKey({
        title: "Binary path",
        description: "Path to the Cursor agent binary.",
        providerSettingsForm: { placeholder: "agent", clearWhenEmpty: "omit" },
      }),
    ),
    apiEndpoint: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "API endpoint",
        description: "Override the Cursor API endpoint for this instance.",
        providerSettingsForm: {
          placeholder: "https://...",
          clearWhenEmpty: "omit",
        },
      }),
    ),
    customModels: Schema.Array(Schema.String).pipe(
      Schema.withDecodingDefault(Effect.succeed([])),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
  },
  {
    order: ["binaryPath", "apiEndpoint"],
  },
);
export type CursorSettings = typeof CursorSettings.Type;

/**
 * Gemini CLI (`gemini --acp`). On by default: it shows up wherever Claude and
 * Codex do once the CLI is installed and signed in on the machine.
 */
export const GeminiSettings = makeProviderSettingsSchema(
  {
    enabled: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(true)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    binaryPath: makeBinaryPathSetting("gemini").pipe(
      Schema.annotateKey({
        title: "Binary path",
        description: "Path to the Gemini CLI binary.",
        providerSettingsForm: { placeholder: "gemini", clearWhenEmpty: "omit" },
      }),
    ),
    customModels: Schema.Array(Schema.String).pipe(
      Schema.withDecodingDefault(Effect.succeed([])),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
  },
  {
    order: ["binaryPath"],
  },
);
export type GeminiSettings = typeof GeminiSettings.Type;

/**
 * Grok CLI by xAI (`@xai-official/grok`, `grok agent stdio`). On by default,
 * like Gemini CLI: it shows up once the CLI is installed and signed in.
 */
export const GrokSettings = makeProviderSettingsSchema(
  {
    enabled: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(true)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    binaryPath: makeBinaryPathSetting("grok").pipe(
      Schema.annotateKey({
        title: "Binary path",
        description: "Path to the Grok CLI binary.",
        providerSettingsForm: { placeholder: "grok", clearWhenEmpty: "omit" },
      }),
    ),
    customModels: Schema.Array(Schema.String).pipe(
      Schema.withDecodingDefault(Effect.succeed([])),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
  },
  {
    order: ["binaryPath"],
  },
);
export type GrokSettings = typeof GrokSettings.Type;

/**
 * Google Antigravity by its official ACP agent (`agy acp`, the Antigravity
 * CLI) — Gemini's recommended path in Uno Work (upstream T3 Code #9348). On
 * by default: it shows up once `agy` is installed (on this computer or by
 * Settings → AI → Antigravity → Install) and signed in.
 */
export const AntigravitySettings = makeProviderSettingsSchema(
  {
    enabled: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(true)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    binaryPath: Schema.String.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Binary path",
        description:
          "Path to the Antigravity CLI (`agy`). Empty: the one Uno Work installed, else `agy` on this computer.",
        providerSettingsForm: { placeholder: "agy", clearWhenEmpty: "omit" },
      }),
    ),
    customModels: Schema.Array(Schema.String).pipe(
      Schema.withDecodingDefault(Effect.succeed([])),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
  },
  {
    order: ["binaryPath"],
  },
);
export type AntigravitySettings = typeof AntigravitySettings.Type;

export const HermesSettings = makeProviderSettingsSchema(
  {
    // On by default since 0.0.94: Hermes is the default harness of new chats
    // (it always ran the Uno assistant). An explicit `false` saved by the
    // person still hides it from the pickers.
    enabled: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(true)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    binaryPath: makeBinaryPathSetting("hermes").pipe(
      Schema.annotateKey({
        title: "Binary path",
        description: "Path to the Hermes Agent binary (hermes-agent[acp]).",
        providerSettingsForm: { placeholder: "hermes", clearWhenEmpty: "omit" },
      }),
    ),
    customModels: Schema.Array(Schema.String).pipe(
      Schema.withDecodingDefault(Effect.succeed([])),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
  },
  {
    order: ["binaryPath"],
  },
);
export type HermesSettings = typeof HermesSettings.Type;

export const OpenCodeSettings = makeProviderSettingsSchema(
  {
    enabled: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(true)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    binaryPath: makeBinaryPathSetting("opencode").pipe(
      Schema.annotateKey({
        title: "Binary path",
        description: "Path to the OpenCode binary.",
        providerSettingsForm: {
          placeholder: "opencode",
          clearWhenEmpty: "omit",
        },
      }),
    ),
    serverUrl: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Server URL",
        description: "Leave blank to let Uno Work spawn the server when needed.",
        providerSettingsForm: {
          placeholder: "http://127.0.0.1:4096",
          clearWhenEmpty: "omit",
        },
      }),
    ),
    serverPassword: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Server password",
        description: "Stored in plain text on disk.",
        providerSettingsForm: {
          control: "password",
          placeholder: "Optional",
          clearWhenEmpty: "omit",
        },
      }),
    ),
    customModels: Schema.Array(Schema.String).pipe(
      Schema.withDecodingDefault(Effect.succeed([])),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
  },
  {
    order: ["binaryPath", "serverUrl", "serverPassword"],
  },
);
export type OpenCodeSettings = typeof OpenCodeSettings.Type;

export const UnoProviderSettings = makeProviderSettingsSchema(
  {
    enabled: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(true)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    binaryPath: makeBinaryPathSetting("uno-code").pipe(
      Schema.annotateKey({
        title: "Binary path",
        description: "Path to the Uno Code binary.",
        providerSettingsForm: {
          placeholder: "uno-code",
          clearWhenEmpty: "omit",
        },
      }),
    ),
    serverUrl: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Server URL",
        description: "Leave blank to let Uno Work spawn the server when needed.",
        providerSettingsForm: {
          placeholder: "http://127.0.0.1:4096",
          clearWhenEmpty: "omit",
        },
      }),
    ),
    serverPassword: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Server password",
        description: "Stored in plain text on disk.",
        providerSettingsForm: {
          control: "password",
          placeholder: "Optional",
          clearWhenEmpty: "omit",
        },
      }),
    ),
    customModels: Schema.Array(Schema.String).pipe(
      Schema.withDecodingDefault(Effect.succeed([])),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
  },
  {
    order: ["binaryPath", "serverUrl", "serverPassword"],
  },
);
export type UnoProviderSettings = typeof UnoProviderSettings.Type;

export const ObservabilitySettings = Schema.Struct({
  otlpTracesUrl: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  otlpMetricsUrl: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
});
export type ObservabilitySettings = typeof ObservabilitySettings.Type;

export const UNO_GATEWAY_BASE_URL = "https://api.getuno.xyz/v1";

/**
 * Personal AI — модели на личном GPU аккаунта (Uno GPU). OpenAI-совместимый
 * вход — `${UNO_PERSONAL_AI_BASE_URL}/v1`, список/старт/стоп —
 * `${UNO_PERSONAL_AI_BASE_URL}/personal/models`. Ключ — тот же ключ шлюза.
 */
export const UNO_PERSONAL_AI_BASE_URL = "https://gpu.uno4.dev";

/**
 * Уровень доступа агентских сессий к аккаунту Uno. Демон чеканит на боксе
 * scoped-токен этого уровня и кладёт его в env харнесов; "off" выключает
 * выдачу целиком.
 *
 * "purchase" больше не чеканится: агентский ключ не должен уметь заказывать
 * платные продукты — покупка остаётся явным действием человека в UI, которое
 * идёт ключом аккаунта, а не ключом из окружения агента. Литерал оставлен,
 * чтобы уже сохранённые настройки читались; уровень приводится к допустимому
 * через {@link clampUnoAgentAccessLevel}.
 */
export const UnoAgentAccessLevel = Schema.Literals(["off", "read", "manage", "purchase"]);
export type UnoAgentAccessLevel = typeof UnoAgentAccessLevel.Type;

/** Уровни, которые демон вправе чеканить для агентских сессий. */
export const MINTABLE_UNO_AGENT_ACCESS_LEVELS = ["off", "read", "manage"] as const;
export type MintableUnoAgentAccessLevel = (typeof MINTABLE_UNO_AGENT_ACCESS_LEVELS)[number];

/**
 * Приводит сохранённый уровень к тому, что можно выдать агенту. Легаси
 * "purchase" понижается до "manage": scope `infra:purchase` в окружение
 * агента не попадает никогда.
 */
export function clampUnoAgentAccessLevel(level: UnoAgentAccessLevel): MintableUnoAgentAccessLevel {
  return level === "purchase" ? "manage" : level;
}

export const UnoAccountSettings = Schema.Struct({
  apiKey: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  agentAccess: UnoAgentAccessLevel.pipe(
    Schema.withDecodingDefault(Effect.succeed("read" as const satisfies UnoAgentAccessLevel)),
  ),
  /**
   * Хранить сохранённые логины (Credentials) в аккаунте Uno, чтобы они были
   * одни и те же на всех машинах пользователя — на боксе с браузерной версией
   * и на десктопе. Выключено по умолчанию: пароли покидают машину только по
   * явному согласию. Требует `apiKey`.
   */
  credentialsSync: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /**
   * Control-plane image id to launch new work boxes from. `null` means the
   * built-in default (`UNO_WORK_GOLDEN_IMAGE_ID` in `workspace.ts`); set it
   * when an account has its own golden image.
   */
  goldenImageId: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  /**
   * Номер Uno-бокса, на котором живёт демон. Пишет консоль при входе в Work
   * (fishcode `box/work_box_token.go`); вручную не задаётся.
   */
  boxId: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  /**
   * Узкий токен `uno_agt_` на СВОЙ бокс (чтение, питание, порты — без
   * удаления, покупок и аккаунта). Пишет консоль рядом с ключом ИИ; им ходит
   * экран «This computer», когда в `apiKey` лежит ключ ИИ `unollm_`, который
   * консоль не принимает. Клиенту не отдаётся (`redactServerSettingsForClient`).
   */
  boxToken: Schema.optionalKey(Schema.String),
});
export type UnoAccountSettings = typeof UnoAccountSettings.Type;

/**
 * A sidebar pin: an app, a file, a folder or a link, one click away in every
 * sidebar mode. Chats are pinned on the chat itself (`pinnedAt`), not here.
 * Kept on the machine (like `machineOnboarded`): the same computer is opened
 * from app.uno4.work, its own address, the desktop app and a phone.
 */
export const UnoPinKind = Schema.Literals(["app", "file", "folder", "link"]);
export type UnoPinKind = typeof UnoPinKind.Type;

export const UnoPin = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)),
  kind: UnoPinKind,
  title: Schema.String.check(Schema.isMaxLength(200)),
  /** App or link: its web address. File or folder: an absolute path. */
  target: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
  /** App icon (an emoji or a letter), when the app has one. */
  icon: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(64)))),
});
export type UnoPin = typeof UnoPin.Type;

export const MAX_UNO_PINS = 50;

/**
 * "Set up your computer" (the guided setup after the welcome screen). Kept on
 * the machine, like `machineOnboarded`: the sidebar's "Set up N/8" row and
 * the answers survive opening the same computer from another address.
 * Step ids are plain strings so a newer client's steps round-trip through an
 * older daemon. Whatever the setup did for real (the default AI, the project,
 * AGENTS.md, skills, channels) lives in its own place; this is only progress.
 */
export const UnoSetupProject = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  path: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
  name: Schema.String.check(Schema.isMaxLength(200)),
  /** What kind of work: website, bot, data, docs, other. */
  kind: Schema.String.check(Schema.isMaxLength(32)),
});
export type UnoSetupProject = typeof UnoSetupProject.Type;

export const UnoSetupProgress = Schema.Struct({
  /** Picked on the welcome screen: "simple" = just a computer, "ai" = with AI. */
  mode: Schema.NullOr(Schema.Literals(["simple", "ai"])).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  /**
   * Which way through the AI setup (13.11). "dev" = "Move my projects here":
   * sign in to Claude Code / Codex, import projects from the laptop, open a
   * chat in one (three steps, "Set up N/3"); missing = the eight steps.
   * Set together with `mode: "ai"`. A plain string, not a new `mode` literal:
   * an older daemon can't decode a literal it doesn't know, and a settings
   * file that doesn't decode is replaced by the defaults — a rollback would
   * wipe the computer's settings (the `UnoPinKind` lesson). An older daemon
   * drops this key and sees the AI path.
   */
  flow: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
  visited: Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  skipped: Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  /** Reached the last step (or skipped the whole setup). */
  finished: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** The sidebar row was hidden by hand. */
  dismissed: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  project: Schema.NullOr(UnoSetupProject).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  /** AGENTS.md interview answers, by question id. */
  answers: Schema.Record(Schema.String, Schema.String.check(Schema.isMaxLength(2000))).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
});
export type UnoSetupProgress = typeof UnoSetupProgress.Type;

/**
 * A remote MCP server the owner added by address ("Your own tool"). Every
 * agent on the machine gets it in new chats: Claude and Codex through their
 * launch options, OpenCode and Uno through their inline config.
 */
export const UNO_MCP_SERVER_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/;
export const UnoMcpServer = Schema.Struct({
  name: Schema.String.check(Schema.isPattern(UNO_MCP_SERVER_NAME_PATTERN)),
  url: Schema.String.check(Schema.isMinLength(8), Schema.isMaxLength(2048)),
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
});
export type UnoMcpServer = typeof UnoMcpServer.Type;

export const MAX_UNO_MCP_SERVERS = 20;

/**
 * Settings → Apps → "AI for apps": what an app gets from the App SDK when it
 * does not name a model or a harness (docs/app-sdk.md).
 */
export const AppsAiSettings = Schema.Struct({
  /** Gateway model for `/v1/chat/completions` with model "default"; "" = built-in default. */
  chatModel: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  /** Harness + model for app tasks; absent/null = the machine's default harness. */
  taskModelSelection: Schema.optionalKey(Schema.NullOr(ModelSelection)),
});
export type AppsAiSettings = typeof AppsAiSettings.Type;

/** Days before an idle chat's copy goes; null = never. */
export const WorktreeRetentionDays = Schema.NullOr(
  Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3650 })),
);
/** Days after Done / archive; 0 = right away, null = never. */
export const SettledWorktreeRetentionDays = Schema.NullOr(
  Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3650 })),
);

/**
 * Settings → Computer → Advanced: automatic cleanup of chat copies (the git
 * worktrees under `<baseDir>/worktrees`). On by default — a Uno cloud disk is
 * about 10 GB and every copy can carry its own node_modules. Uncommitted work
 * is saved before a copy goes and comes back with it on the next message
 * (UNO_FORK.md, "Worktree cleanup"). Field names follow upstream T3 Code's
 * `storageCleanup` where the meaning matches.
 */
export const StorageCleanupSettings = Schema.Struct({
  /** Remove the copy when its chat is deleted. */
  worktreeOnDelete: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** Done (by hand or idle 3 days) or archived chats, after this many days. */
  worktreeSettledAfterDays: SettledWorktreeRetentionDays.pipe(
    Schema.withDecodingDefault(Effect.succeed(3)),
  ),
  /** Any chat idle this many days. */
  worktreeAfterDays: WorktreeRetentionDays.pipe(Schema.withDecodingDefault(Effect.succeed(14))),
  /** Disk nearly full: Done/archived/deleted right away, idle after 3 days. */
  worktreeLowDisk: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** Save uncommitted changes and `.env*` files, then remove. Off = keep copies with changes. */
  worktreeSaveChanges: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
});
export type StorageCleanupSettings = typeof StorageCleanupSettings.Type;

export const StorageCleanupReportEntry = Schema.Struct({
  kind: Schema.Literal("worktree"),
  outcome: Schema.Literals(["removed", "kept", "failed"]),
  reason: Schema.String,
  path: Schema.NullOr(Schema.String),
  projectPath: Schema.NullOr(Schema.String),
  threadId: Schema.NullOr(Schema.String),
  threadTitle: Schema.NullOr(Schema.String),
  bytes: Schema.NullOr(Schema.Number),
  /** Uncommitted work was saved and comes back on the next message. */
  saved: Schema.Boolean,
});
export type StorageCleanupReportEntry = typeof StorageCleanupReportEntry.Type;

export const StorageCleanupReport = Schema.Struct({
  trigger: Schema.Literals(["automatic", "manual"]),
  startedAt: Schema.String,
  finishedAt: Schema.String,
  /** Disk was nearly full, so the short limits applied. */
  lowDisk: Schema.Boolean,
  entries: Schema.Array(StorageCleanupReportEntry),
  counts: Schema.Struct({
    removed: Schema.Number,
    kept: Schema.Number,
    failed: Schema.Number,
  }),
  omittedCount: Schema.Number,
  bytesFreed: Schema.Number,
});
export type StorageCleanupReport = typeof StorageCleanupReport.Type;

/** `uno.computer.worktreeCleanup*`: the last report plus what is on disk now. */
export const StorageCleanupStatus = Schema.Struct({
  report: Schema.NullOr(StorageCleanupReport),
  /** `<baseDir>/worktrees` — where chat copies live. */
  worktreesDir: Schema.String,
  running: Schema.Boolean,
});
export type StorageCleanupStatus = typeof StorageCleanupStatus.Type;

/** How commit messages and PR text are written (Dev mode, Settings → Source Control). */
export const SourceControlWritingStyleMode = Schema.Literals([
  "repo_conventions",
  "conventional_commits",
  "custom",
]);
export type SourceControlWritingStyleMode = typeof SourceControlWritingStyleMode.Type;

export const SourceControlWritingStyleSettings = Schema.Struct({
  mode: SourceControlWritingStyleMode.pipe(
    Schema.withDecodingDefault(Effect.succeed("repo_conventions" as const)),
  ),
  customInstructions: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
});
export type SourceControlWritingStyleSettings = typeof SourceControlWritingStyleSettings.Type;

/** How a chat's worktree branch gets its name (Dev mode, Settings → Worktrees). */
export const BranchNamingMode = Schema.Literals(["static", "semantic", "custom"]);
export type BranchNamingMode = typeof BranchNamingMode.Type;

export interface BranchNamingOptions {
  readonly mode: BranchNamingMode;
  readonly prefix: string;
  readonly instructions: string;
}

/** Same as WORKTREE_BRANCH_PREFIX: an untouched setting names branches as before. */
export const DEFAULT_BRANCH_NAME_PREFIX = "t3code";

/**
 * The model set Uno applied by itself on this computer (T41 v4, Misha 14.11:
 * "apply the suggested set when the first subscription is connected, but
 * never over a choice the person made"). Each role holds what Uno set; a
 * role left out was the person's own and is never touched. `sources`: the
 * plans connected then (`uno`, `claude`, `codex`) — once one of the
 * person's own plans was there, later changes wait for "Use these".
 */
export const ModelRolesPreset = Schema.Struct({
  sources: Schema.Array(Schema.String),
  /** Default model; null: Uno left it on Auto. */
  complex: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  /** The "Simple tasks" row of the assistants' ROUTING.md. */
  simple: Schema.optionalKey(ModelSelection),
  /** The assistant's own replies. */
  replies: Schema.optionalKey(Schema.Struct({ provider: Schema.String, model: Schema.String })),
  appliedAt: Schema.String,
});
export type ModelRolesPreset = typeof ModelRolesPreset.Type;

/**
 * The settings a person can set for one project (Settings → the "Applying
 * settings for" sentence). Same names as the computer-wide settings, so one
 * lookup answers both. Saved on each computer, by that computer's project id.
 */
export const PROJECT_SCOPED_SERVER_SETTING_KEYS = [
  "defaultModelSelection",
  "defaultRuntimeMode",
  "defaultThreadEnvMode",
  "branchNamingMode",
  "branchNamePrefix",
  "branchNameInstructions",
  "sidebarAutoSettleOnMerge",
  "removeAgentCreditsOnMerge",
  "defaultAutoPull",
] as const;
export type ProjectScopedServerSettingKey = (typeof PROJECT_SCOPED_SERVER_SETTING_KEYS)[number];

/** Absent keys inherit from the computer. Each present key replaces the whole setting. */
export const ProjectSettingsOverrides = Schema.Struct({
  defaultModelSelection: Schema.optionalKey(ModelSelection),
  defaultRuntimeMode: Schema.optionalKey(RuntimeMode),
  defaultThreadEnvMode: Schema.optionalKey(ThreadEnvMode),
  branchNamingMode: Schema.optionalKey(BranchNamingMode),
  branchNamePrefix: Schema.optionalKey(TrimmedString),
  branchNameInstructions: Schema.optionalKey(TrimmedString),
  sidebarAutoSettleOnMerge: Schema.optionalKey(Schema.Boolean),
  removeAgentCreditsOnMerge: Schema.optionalKey(Schema.Boolean),
  defaultAutoPull: Schema.optionalKey(Schema.Boolean),
} satisfies Record<ProjectScopedServerSettingKey, unknown>);
export type ProjectSettingsOverrides = typeof ProjectSettingsOverrides.Type;

/**
 * Parallel chats in one project (apps/server/src/parallelChats/): a chat that
 * starts while another one works in the project folder gets its own copy, and
 * its work joins the folder when its turn ends. "off": as before, no copies.
 * "nogit": projects synced without git of their own (`.uno-git`). "all" is
 * reserved for projects with their own git (not done yet: same as "nogit").
 * Not in the UI; `UNO_WORK_PARALLEL_CHATS` overrides it.
 */
export const ParallelChatsMode = Schema.Literals(["off", "nogit", "all"]);
export type ParallelChatsMode = typeof ParallelChatsMode.Type;

/**
 * Claude Code and Codex keep themselves at the newest version (Misha, 21.12);
 * on by default. Which versions are on this computer, and what failed, is not
 * a setting: apps/server agentCli/agentCliStore.ts keeps it beside the copies.
 */
export const AgentAutoUpdateSettings = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
});
export type AgentAutoUpdateSettings = typeof AgentAutoUpdateSettings.Type;

/**
 * What an agent does outside its own work, by kind: what a "Cautious"
 * assistant asks before, and what the person can switch on for every chat
 * (`askBefore`). The tools of each kind: `asksFirstCategory` in
 * `@t3tools/shared/assistantPreset`.
 */
export const AskBeforeCategory = Schema.Literals([
  "email",
  "sites",
  "internet",
  "share",
  "delete",
  "create",
  "connected-apps",
  "my-computer",
]);
export type AskBeforeCategory = typeof AskBeforeCategory.Type;

export const ServerSettings = Schema.Struct({
  parallelChats: ParallelChatsMode.pipe(Schema.withDecodingDefault(Effect.succeed("off" as const))),
  enableAssistantStreaming: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  // The first-run setup was finished or skipped on this machine. Kept on the
  // machine, not in the browser: one computer is opened from app.uno4.work,
  // its own address and a phone, and each has its own localStorage.
  machineOnboarded: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  // Dev mode (Settings → Developer). Kept on every computer of the person, the
  // newest change wins (apps/web/src/devMode.logic.ts): turning it on once is
  // enough for all of them, and the daemon knows it may spend GitHub's limits.
  devMode: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  devModeChangedAt: Schema.NullOr(Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  // Dev mode: a chat settles by itself when its PR merges after the person's
  // last message. Field name as upstream T3 Code; a closed PR settles anyway.
  sidebarAutoSettleOnMerge: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  // Dev mode: agent co-author and "generated with" lines stay out of the merge
  // commit made from Work. Name as upstream; off by default, as upstream.
  removeAgentCreditsOnMerge: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  // Dev mode: a project's default-branch checkout follows its upstream (only a
  // clean fast-forward). Name as upstream; off by default, as upstream.
  defaultAutoPull: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  branchNamingMode: BranchNamingMode.pipe(
    Schema.withDecodingDefault(Effect.succeed("static" as const)),
  ),
  branchNamePrefix: TrimmedString.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_BRANCH_NAME_PREFIX)),
  ),
  branchNameInstructions: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  sourceControlWritingStyle: SourceControlWritingStyleSettings.pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  // Sidebar pins (apps, files, folders, links) — see `UnoPin`.
  pins: Schema.Array(UnoPin).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  // Guided setup progress — see `UnoSetupProgress`.
  setup: UnoSetupProgress.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  // Remote MCP servers every agent gets — see `UnoMcpServer`.
  mcpServers: Schema.Array(UnoMcpServer).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  // Where a chat's agent may spawn threads through the bridge
  // (`POST /api/threads`): only its own project, or any project.
  agentThreadsScope: Schema.Literals(["own-project", "any-project"]).pipe(
    Schema.withDecodingDefault(Effect.succeed("own-project" as const)),
  ),
  defaultThreadEnvMode: ThreadEnvMode.pipe(
    Schema.withDecodingDefault(Effect.succeed("local" as const satisfies ThreadEnvMode)),
  ),
  // The model and access new chats start with on this computer. Null model:
  // not set here, the app's "New chats start on" and the last pick decide.
  defaultModelSelection: Schema.NullOr(ModelSelection).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  defaultRuntimeMode: RuntimeMode.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_RUNTIME_MODE)),
  ),
  // Per project, by project id on this computer — see `ProjectSettingsOverrides`.
  projectSettingsOverrides: Schema.Record(Schema.String, ProjectSettingsOverrides).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  addProjectBaseDirectory: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  // A chat stopped by the limit of the person's own AI plan goes on by itself
  // once the plan resets (Settings → AI → "Resume automatically").
  resumeAfterPlanLimit: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  // What the person wants to be asked before, in every chat of this computer
  // (Settings → AI → "Ask me first"). Empty by default (22.12): only deleting
  // for good and a chat with a stranger's text ask on their own.
  askBefore: Schema.Array(AskBeforeCategory).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  // More than one Claude / ChatGPT account on this computer (Settings → AI →
  // "Use more than one account"). Off by default: a provider may limit an
  // account for it. Switching between them is always by a button.
  multipleAccounts: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** Beta: Claude and Codex predict the next prompt after completed turns. Codex follows a change at once; open Claude threads after they restart. */
  promptSuggestionsEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  // Harnesses (by driver kind) the person allowed to run on the account's Uno
  // credits on this machine when they have no sign-in of their own — Claude
  // Code on Uno AI. Absent = not decided yet: chats ask first and nothing is
  // sent through Uno AI until the person picks (see UNO_CREDITS_CHOICE_*).
  harnessUnoCredits: Schema.Record(Schema.String, Schema.Boolean).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  // One-time upgrade (28.10), per harness: a machine where it already ran on
  // Uno credits before the question existed gets `harnessUnoCredits` on, so
  // nothing changes for it. Set once checked — never re-run, so a choice
  // turned off in Settings stays off.
  harnessUnoCreditsMigrated: Schema.Record(Schema.String, Schema.Boolean).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  // The model set Uno applied by itself for the plans connected here (T41
  // v4, Misha 14.11). Absent: never applied. See ModelRolesPreset.
  modelRolesPreset: Schema.optionalKey(ModelRolesPreset),
  textGenerationModelSelection: ModelSelection.pipe(
    Schema.withDecodingDefault(
      Effect.succeed({
        instanceId: ProviderInstanceId.make("uno"),
        model:
          DEFAULT_GIT_TEXT_GENERATION_MODEL_BY_PROVIDER[ProviderDriverKind.make("uno")] ??
          DEFAULT_GIT_TEXT_GENERATION_MODEL,
      }),
    ),
  ),

  // Legacy single-instance-per-driver settings. Continues to be the source
  // of truth until `providerInstances` (below) lands per-driver migration
  // shims and the server starts hydrating instances from it. Driver-specific
  // schemas live here for the duration of the migration; once each driver
  // owns its config in its own package, this struct shrinks to nothing and
  // is removed entirely.
  providers: Schema.Struct({
    codex: CodexSettings.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
    claudeAgent: ClaudeSettings.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
    cursor: CursorSettings.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
    gemini: GeminiSettings.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
    grok: GrokSettings.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
    antigravity: AntigravitySettings.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
    hermes: HermesSettings.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
    opencode: OpenCodeSettings.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
    uno: UnoProviderSettings.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  }).pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  // New driver-agnostic instance map. Keyed by `ProviderInstanceId`; values
  // are `ProviderInstanceConfig` envelopes. The driver-specific config blob
  // is `Schema.Unknown` at this layer so envelopes with unknown drivers
  // (forks, downgrades, in-flight PR branches) round-trip without loss.
  // See providerInstance.ts for the forward/backward compatibility invariant.
  providerInstances: Schema.Record(ProviderInstanceId, ProviderInstanceConfig).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  observability: ObservabilitySettings.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  browser: ServerBrowserSettings.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  agentAutoUpdate: AgentAutoUpdateSettings.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  uno: UnoAccountSettings.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  appsAi: AppsAiSettings.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  storageCleanup: StorageCleanupSettings.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
});
export type ServerSettings = typeof ServerSettings.Type;

/**
 * A harness without a sign-in of its own (Claude Code) would run on the
 * account's Uno credits, and the person hasn't allowed that on this machine
 * yet: the turn is refused with this text. It is what a Telegram / Slack chat
 * or a calling agent reads, so it says what to do; the Uno Work composer
 * recognises it by {@link isUnoCreditsChoiceRequiredText} and shows the
 * "Sign in / Use Uno credits" choice instead of an error.
 */
export const UNO_CREDITS_CHOICE_REQUIRED_MARKER = "isn't signed in on this computer";
export function unoCreditsChoiceRequiredText(harnessLabel: string): string {
  return `${harnessLabel} ${UNO_CREDITS_CHOICE_REQUIRED_MARKER}, so nothing was sent. Open Uno Work and sign in to ${harnessLabel}, or allow it to use your Uno credits.`;
}
export function isUnoCreditsChoiceRequiredText(text: string | null | undefined): boolean {
  return (
    typeof text === "string" &&
    text.includes(UNO_CREDITS_CHOICE_REQUIRED_MARKER) &&
    text.includes("Uno credits")
  );
}

export const DEFAULT_SERVER_SETTINGS: ServerSettings = Schema.decodeSync(ServerSettings)({});

export class ServerSettingsError extends Schema.TaggedErrorClass<ServerSettingsError>()(
  "ServerSettingsError",
  {
    settingsPath: Schema.String,
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect),
  },
) {
  override get message(): string {
    return `Server settings error at ${this.settingsPath}: ${this.detail}`;
  }
}

// ── Unified type ─────────────────────────────────────────────────────

export type UnifiedSettings = ServerSettings & ClientSettings;
export const DEFAULT_UNIFIED_SETTINGS: UnifiedSettings = {
  ...DEFAULT_SERVER_SETTINGS,
  ...DEFAULT_CLIENT_SETTINGS,
};

// ── Server Settings Patch (replace with a Schema.deepPartial if available) ──────────────────────────────────────────

const ModelSelectionPatch = Schema.Struct({
  instanceId: Schema.optionalKey(ProviderInstanceId),
  model: Schema.optionalKey(TrimmedNonEmptyString),
  options: Schema.optionalKey(ProviderOptionSelections),
});

const CodexSettingsPatch = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  binaryPath: Schema.optionalKey(Schema.String),
  homePath: Schema.optionalKey(Schema.String),
  shadowHomePath: Schema.optionalKey(Schema.String),
  customModels: Schema.optionalKey(Schema.Array(Schema.String)),
});

const ClaudeSettingsPatch = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  binaryPath: Schema.optionalKey(Schema.String),
  homePath: Schema.optionalKey(Schema.String),
  customModels: Schema.optionalKey(Schema.Array(Schema.String)),
  launchArgs: Schema.optionalKey(Schema.String),
});

const CursorSettingsPatch = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  binaryPath: Schema.optionalKey(Schema.String),
  apiEndpoint: Schema.optionalKey(Schema.String),
  customModels: Schema.optionalKey(Schema.Array(Schema.String)),
});

const GeminiSettingsPatch = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  binaryPath: Schema.optionalKey(Schema.String),
  customModels: Schema.optionalKey(Schema.Array(Schema.String)),
});

const GrokSettingsPatch = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  binaryPath: Schema.optionalKey(Schema.String),
  customModels: Schema.optionalKey(Schema.Array(Schema.String)),
});

const AntigravitySettingsPatch = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  binaryPath: Schema.optionalKey(Schema.String),
  customModels: Schema.optionalKey(Schema.Array(Schema.String)),
});

const HermesSettingsPatch = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  binaryPath: Schema.optionalKey(Schema.String),
  customModels: Schema.optionalKey(Schema.Array(Schema.String)),
});

const OpenCodeSettingsPatch = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  binaryPath: Schema.optionalKey(Schema.String),
  serverUrl: Schema.optionalKey(Schema.String),
  serverPassword: Schema.optionalKey(Schema.String),
  customModels: Schema.optionalKey(Schema.Array(Schema.String)),
});

export const ServerSettingsPatch = Schema.Struct({
  // Server settings
  enableAssistantStreaming: Schema.optionalKey(Schema.Boolean),
  machineOnboarded: Schema.optionalKey(Schema.Boolean),
  devMode: Schema.optionalKey(Schema.Boolean),
  devModeChangedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  sidebarAutoSettleOnMerge: Schema.optionalKey(Schema.Boolean),
  removeAgentCreditsOnMerge: Schema.optionalKey(Schema.Boolean),
  defaultAutoPull: Schema.optionalKey(Schema.Boolean),
  branchNamingMode: Schema.optionalKey(BranchNamingMode),
  branchNamePrefix: Schema.optionalKey(TrimmedString),
  branchNameInstructions: Schema.optionalKey(TrimmedString),
  sourceControlWritingStyle: Schema.optionalKey(
    Schema.Struct({
      mode: Schema.optionalKey(SourceControlWritingStyleMode),
      customInstructions: Schema.optionalKey(TrimmedString),
    }),
  ),
  pins: Schema.optionalKey(Schema.Array(UnoPin)),
  // Both replaced whole (see applyServerSettingsPatch).
  setup: Schema.optionalKey(UnoSetupProgress),
  mcpServers: Schema.optionalKey(Schema.Array(UnoMcpServer)),
  agentThreadsScope: Schema.optionalKey(Schema.Literals(["own-project", "any-project"])),
  defaultThreadEnvMode: Schema.optionalKey(ThreadEnvMode),
  defaultModelSelection: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  defaultRuntimeMode: Schema.optionalKey(RuntimeMode),
  // By project id; null drops that project's overrides. An entry replaces the old one.
  projectSettingsOverrides: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.NullOr(ProjectSettingsOverrides)),
  ),
  addProjectBaseDirectory: Schema.optionalKey(Schema.String),
  resumeAfterPlanLimit: Schema.optionalKey(Schema.Boolean),
  // Replaced whole.
  askBefore: Schema.optionalKey(Schema.Array(AskBeforeCategory)),
  multipleAccounts: Schema.optionalKey(Schema.Boolean),
  promptSuggestionsEnabled: Schema.optionalKey(Schema.Boolean),
  harnessUnoCredits: Schema.optionalKey(Schema.Record(Schema.String, Schema.Boolean)),
  harnessUnoCreditsMigrated: Schema.optionalKey(Schema.Record(Schema.String, Schema.Boolean)),
  // Replaced whole (see applyServerSettingsPatch).
  modelRolesPreset: Schema.optionalKey(ModelRolesPreset),
  textGenerationModelSelection: Schema.optionalKey(ModelSelectionPatch),
  observability: Schema.optionalKey(
    Schema.Struct({
      otlpTracesUrl: Schema.optionalKey(Schema.String),
      otlpMetricsUrl: Schema.optionalKey(Schema.String),
    }),
  ),
  browser: Schema.optionalKey(
    Schema.Struct({
      executor: Schema.optionalKey(BrowserExecutor),
      serverAutomationLevel: Schema.optionalKey(BrowserAutomationLevel),
    }),
  ),
  appsAi: Schema.optionalKey(
    Schema.Struct({
      chatModel: Schema.optionalKey(Schema.String),
      taskModelSelection: Schema.optionalKey(Schema.NullOr(ModelSelection)),
    }),
  ),
  storageCleanup: Schema.optionalKey(
    Schema.Struct({
      worktreeOnDelete: Schema.optionalKey(Schema.Boolean),
      worktreeSettledAfterDays: Schema.optionalKey(SettledWorktreeRetentionDays),
      worktreeAfterDays: Schema.optionalKey(WorktreeRetentionDays),
      worktreeLowDisk: Schema.optionalKey(Schema.Boolean),
      worktreeSaveChanges: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  uno: Schema.optionalKey(
    Schema.Struct({
      apiKey: Schema.optionalKey(Schema.String),
      agentAccess: Schema.optionalKey(UnoAgentAccessLevel),
      credentialsSync: Schema.optionalKey(Schema.Boolean),
      goldenImageId: Schema.optionalKey(Schema.NullOr(Schema.Number)),
    }),
  ),
  providers: Schema.optionalKey(
    Schema.Struct({
      codex: Schema.optionalKey(CodexSettingsPatch),
      claudeAgent: Schema.optionalKey(ClaudeSettingsPatch),
      cursor: Schema.optionalKey(CursorSettingsPatch),
      gemini: Schema.optionalKey(GeminiSettingsPatch),
      grok: Schema.optionalKey(GrokSettingsPatch),
      antigravity: Schema.optionalKey(AntigravitySettingsPatch),
      hermes: Schema.optionalKey(HermesSettingsPatch),
      opencode: Schema.optionalKey(OpenCodeSettingsPatch),
      uno: Schema.optionalKey(OpenCodeSettingsPatch),
    }),
  ),
  // Whole-map replacement for the new instance config. Patching individual
  // entries is intentionally out of scope: the map is small, and partial
  // patches risk leaving driver-specific config in a half-merged state.
  // The web UI sends a fully-formed map every time it edits this field.
  providerInstances: Schema.optionalKey(Schema.Record(ProviderInstanceId, ProviderInstanceConfig)),
  agentAutoUpdate: Schema.optionalKey(
    Schema.Struct({ enabled: Schema.optionalKey(Schema.Boolean) }),
  ),
});
export type ServerSettingsPatch = typeof ServerSettingsPatch.Type;

export const ClientSettingsPatch = Schema.Struct({
  accountComputersDeclined: Schema.optionalKey(Schema.Array(Schema.Number)),
  accountComputersSince: Schema.optionalKey(Schema.NullOr(Schema.String)),
  autoOpenPlanSidebar: Schema.optionalKey(Schema.Boolean),
  browserAutomationLevel: Schema.optionalKey(BrowserAutomationLevel),
  browserOpenIn: Schema.optionalKey(BrowserOpenIn),
  browserProfileScope: Schema.optionalKey(BrowserProfileScope),
  confirmThreadArchive: Schema.optionalKey(Schema.Boolean),
  confirmThreadDelete: Schema.optionalKey(Schema.Boolean),
  defaultEnvironmentId: Schema.optionalKey(Schema.NullOr(EnvironmentId)),
  defaultEnvironmentPromptDismissed: Schema.optionalKey(Schema.Boolean),
  diffIgnoreWhitespace: Schema.optionalKey(Schema.Boolean),
  diffWordWrap: Schema.optionalKey(Schema.Boolean),
  featureFlags: Schema.optionalKey(Schema.Record(Schema.String, Schema.Boolean)),
  newChatModelSelection: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  planModeEnabled: Schema.optionalKey(Schema.Boolean),
  planLimitSwitch: Schema.optionalKey(PlanLimitSwitch),
  parallelChats: Schema.optionalKey(ParallelChatsMode),
  unoLastModelRoute: Schema.optionalKey(UnoModelRoute),
  favorites: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        provider: ProviderInstanceId,
        model: TrimmedNonEmptyString,
      }),
    ),
  ),
  providerModelPreferences: Schema.optionalKey(
    Schema.Record(
      ProviderInstanceId,
      Schema.Struct({
        hiddenModels: Schema.Array(Schema.String).pipe(
          Schema.withDecodingDefault(Effect.succeed([])),
        ),
        modelOrder: Schema.Array(Schema.String).pipe(
          Schema.withDecodingDefault(Effect.succeed([])),
        ),
      }),
    ),
  ),
  sidebarEnvironmentScope: Schema.optionalKey(SidebarEnvironmentScope),
  sidebarHideWorkingChats: Schema.optionalKey(Schema.Boolean),
  sidebarGroupLevels: Schema.optionalKey(Schema.NullOr(Schema.Array(SidebarGroupLevel))),
  sidebarGroupBy: Schema.optionalKey(SidebarGroupBy),
  sidebarMachineSortOrder: Schema.optionalKey(SidebarMachineSortOrder),
  sidebarMachineIdentity: Schema.optionalKey(
    Schema.Record(TrimmedNonEmptyString, SidebarMachineIdentity),
  ),
  sidebarMachineOrder: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  sidebarShowUnreachable: Schema.optionalKey(Schema.Boolean),
  sidebarProjectGroupingMode: Schema.optionalKey(SidebarProjectGroupingMode),
  sidebarProjectGroupingOverrides: Schema.optionalKey(
    Schema.Record(TrimmedNonEmptyString, SidebarProjectGroupingMode),
  ),
  sidebarProjectSortOrder: Schema.optionalKey(SidebarProjectSortOrder),
  sidebarThreadSortOrder: Schema.optionalKey(SidebarThreadSortOrder),
  timestampFormat: Schema.optionalKey(TimestampFormat),
  sidebarViewState: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});
export type ClientSettingsPatch = typeof ClientSettingsPatch.Type;
