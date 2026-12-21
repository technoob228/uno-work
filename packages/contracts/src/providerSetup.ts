/**
 * Provider setup — installing a harness CLI and signing it in from the UI.
 *
 * Both flows run as background jobs on the daemon that owns the machine:
 * the client starts a job, then polls its status until it settles. Jobs are
 * keyed per driver (one install and one sign-in at a time per driver) so a
 * second click while one is running is rejected rather than queued.
 *
 * Nothing here carries secrets back to the client: the API key travels only
 * in `ProviderAuthStartInput`, and job logs are scrubbed of it server-side.
 *
 * @module providerSetup
 */
import { Schema } from "effect";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import {
  ProviderDriverKind,
  ProviderInstanceEnvironment,
  ProviderInstanceId,
  ProviderInstanceNetworkExitId,
} from "./providerInstance.ts";

export const ProviderSetupJobId = Schema.String.pipe(Schema.brand("ProviderSetupJobId"));
export type ProviderSetupJobId = typeof ProviderSetupJobId.Type;

export const ProviderSetupJobState = Schema.Literals(["queued", "running", "succeeded", "failed"]);
export type ProviderSetupJobState = typeof ProviderSetupJobState.Type;

/** Drivers whose CLI the daemon knows how to install for the current user. */
export const INSTALLABLE_PROVIDER_DRIVERS = [
  "codex",
  "claudeAgent",
  "opencode",
  "hermes",
  "cursor",
  "gemini",
  "grok",
  "antigravity",
] as const;

/** Drivers that support the in-app sign-in flow. */
export const ProviderAuthDriver = Schema.Literals([
  "codex",
  "claudeAgent",
  "gemini",
  "grok",
  "antigravity",
]);
export type ProviderAuthDriver = typeof ProviderAuthDriver.Type;

export const ProviderAuthMethod = Schema.Literals(["apiKey", "oauth"]);
export type ProviderAuthMethod = typeof ProviderAuthMethod.Type;

export class ProviderSetupRpcError extends Schema.TaggedErrorClass<ProviderSetupRpcError>()(
  "ProviderSetupRpcError",
  {
    /**
     * - `conflict`: a job for this driver is already running.
     * - `unsupported`: the driver/method pair has no setup flow here.
     * - `notFound`: unknown job id (jobs are forgotten after a while).
     * - `invalid`: bad input (empty API key, code submitted to a job that is
     *   not waiting for one, ...).
     * - `failed`: the daemon could not start the job at all.
     */
    code: Schema.Literals(["conflict", "unsupported", "notFound", "invalid", "failed"]),
    message: Schema.String,
  },
) {}

/* ------------------------------------------------------------------ *
 * Install
 * ------------------------------------------------------------------ */

export const ProviderInstallStartInput = Schema.Struct({
  driver: ProviderDriverKind,
  /**
   * Install this exact version instead of the newest one — the background
   * auto-updater's rollback after a build that failed its post-install
   * probe (agentAutoUpdate.ts). Nothing in the UI sets this; a person's own
   * "Install" / "Update" click always wants the newest.
   */
  pinVersion: Schema.optional(TrimmedNonEmptyString),
});
export type ProviderInstallStartInput = typeof ProviderInstallStartInput.Type;

export const ProviderInstallStartResult = Schema.Struct({
  jobId: ProviderSetupJobId,
});
export type ProviderInstallStartResult = typeof ProviderInstallStartResult.Type;

export const ProviderInstallStatusInput = Schema.Struct({
  jobId: ProviderSetupJobId,
});
export type ProviderInstallStatusInput = typeof ProviderInstallStatusInput.Type;

/**
 * What the person can do themselves when Install could not finish here (no
 * Node.js and none could be fetched): a plain cause, a command for this
 * machine to copy, and the vendor's install page.
 */
export const ProviderInstallHelp = Schema.Struct({
  /** One plain sentence: what is missing. */
  title: Schema.String,
  /** Why the automatic way did not work, when it was tried. */
  detail: Schema.optional(Schema.String),
  /** Command to paste into Terminal. */
  command: Schema.optional(Schema.String),
  /** What to do with that command. */
  commandNote: Schema.optional(Schema.String),
  /** Node.js download page, when Node has to come first. */
  nodeUrl: Schema.optional(Schema.String),
  docsUrl: Schema.optional(Schema.String),
  docsLabel: Schema.optional(Schema.String),
});
export type ProviderInstallHelp = typeof ProviderInstallHelp.Type;

export const ProviderInstallJobStatus = Schema.Struct({
  jobId: ProviderSetupJobId,
  driver: ProviderDriverKind,
  state: ProviderSetupJobState,
  /** Tail of the combined stdout/stderr of the install command. */
  log: Schema.String,
  /** The command line that was run, for the "show details" affordance. */
  command: Schema.String,
  /** Short human-readable reason when `state === "failed"`. */
  error: Schema.optional(Schema.String),
  /** Set on a failure the person can fix by hand (see ProviderInstallHelp). */
  help: Schema.optional(ProviderInstallHelp),
});
export type ProviderInstallJobStatus = typeof ProviderInstallJobStatus.Type;

/* ------------------------------------------------------------------ *
 * Sign in
 * ------------------------------------------------------------------ */

export const ProviderAuthStartInput = Schema.Struct({
  driver: ProviderAuthDriver,
  method: ProviderAuthMethod,
  /** Required when `method === "apiKey"`. Never echoed back. */
  apiKey: Schema.optional(Schema.String),
  /**
   * A browser sign-in for this harness is already waiting: by default the
   * daemon hands that one back (the page was closed or reloaded, the link and
   * code are still good). True drops it and starts from scratch.
   */
  restart: Schema.optional(Schema.Boolean),
  /** A second account's instance; absent: the harness's default sign-in. */
  instanceId: Schema.optional(ProviderInstanceId),
});
export type ProviderAuthStartInput = typeof ProviderAuthStartInput.Type;

export const ProviderAuthStartResult = Schema.Struct({
  jobId: ProviderSetupJobId,
  /** True when `jobId` is a sign-in that was already waiting, not a new one. */
  resumed: Schema.optional(Schema.Boolean),
});
export type ProviderAuthStartResult = typeof ProviderAuthStartResult.Type;

export const ProviderAuthStatusInput = Schema.Struct({
  jobId: ProviderSetupJobId,
});
export type ProviderAuthStatusInput = typeof ProviderAuthStatusInput.Type;

export const ProviderAuthJobStatus = Schema.Struct({
  jobId: ProviderSetupJobId,
  driver: ProviderAuthDriver,
  method: ProviderAuthMethod,
  state: ProviderSetupJobState,
  /** Tail of the CLI output, with the API key (if any) scrubbed. */
  log: Schema.String,
  /** Where the user must go to finish the browser half of an OAuth flow. */
  verificationUrl: Schema.optional(Schema.String),
  /** One-time device code the user types on the verification page. */
  userCode: Schema.optional(Schema.String),
  /**
   * True once the CLI is waiting for the user to paste the authorization
   * code it got from the browser; `provider.auth.submitCode` delivers it.
   */
  needsCodeInput: Schema.Boolean,
  /**
   * The pasted code, once it went to the CLI: "checking" while the CLI trades
   * it for a sign-in (a few seconds, sometimes ~30), "rejected" when the CLI
   * asked for a code again (that one didn't work). Absent before any code, and
   * from daemons before 0.0.157.
   */
  codeCheck: Schema.optional(Schema.Literals(["checking", "rejected"])),
  error: Schema.optional(Schema.String),
});
export type ProviderAuthJobStatus = typeof ProviderAuthJobStatus.Type;

export const ProviderAuthSubmitCodeInput = Schema.Struct({
  jobId: ProviderSetupJobId,
  code: Schema.String,
});
export type ProviderAuthSubmitCodeInput = typeof ProviderAuthSubmitCodeInput.Type;

/** Stop a sign-in that is waiting for its browser half. */
export const ProviderAuthCancelInput = Schema.Struct({
  driver: ProviderAuthDriver,
  instanceId: Schema.optional(ProviderInstanceId),
});
export type ProviderAuthCancelInput = typeof ProviderAuthCancelInput.Type;

export const ProviderAuthCancelResult = Schema.Struct({
  driver: ProviderAuthDriver,
  /** False when nothing was waiting. */
  cancelled: Schema.Boolean,
});
export type ProviderAuthCancelResult = typeof ProviderAuthCancelResult.Type;

/* ------------------------------------------------------------------ *
 * Sign out
 * ------------------------------------------------------------------ */

/**
 * Sign the CLI out on this machine: `claude auth logout` (plus the stored
 * `ANTHROPIC_API_KEY` of the default Claude instance), `codex logout`. A Uno
 * box then runs Claude Code on Uno AI again, where the plan allows it.
 */
export const ProviderAuthSignOutInput = Schema.Struct({
  driver: ProviderAuthDriver,
  instanceId: Schema.optional(ProviderInstanceId),
});
export type ProviderAuthSignOutInput = typeof ProviderAuthSignOutInput.Type;

export const ProviderAuthSignOutResult = Schema.Struct({
  driver: ProviderAuthDriver,
  /** False when the CLI refused; `error` says why. */
  signedOut: Schema.Boolean,
  error: Schema.optional(Schema.String),
});
export type ProviderAuthSignOutResult = typeof ProviderAuthSignOutResult.Type;

/* ------------------------------------------------------------------ *
 * Additional provider connections / accounts on one computer
 * ------------------------------------------------------------------ */

export const ProviderConnectionAuthPreset = Schema.Literals([
  "oauth",
  "apiKey",
  "bedrock",
  "vertex",
  "customEndpoint",
]);
export type ProviderConnectionAuthPreset = typeof ProviderConnectionAuthPreset.Type;

/**
 * Add a provider connection / account instance (unlimited count per driver for
 * every multi-instance harness: Claude, Codex, Antigravity, Gemini, Grok,
 * Cursor, OpenCode, Hermes, custom harnesses).
 *
 * Supports separate subscriptions (OAuth in an isolated sign-in folder), API
 * keys, AWS Bedrock, Google Vertex, or custom endpoints — each with its own
 * display name, accent color, optional per-connection Network exit, and
 * isolated environment variables (sensitive values go to the secret store).
 */
export const ProviderAccountAddInput = Schema.Struct({
  driver: ProviderDriverKind,
  /** "Personal", "Work", "AWS Bedrock" — the name in the model picker. */
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(48)),
  /** Optional accent color for the connection dot/badge (e.g. "#3b82f6"). */
  accentColor: Schema.optional(TrimmedNonEmptyString),
  /** Optional per-connection Network exit ("inherit" | "direct" | <exitId>). */
  networkExitId: Schema.optional(ProviderInstanceNetworkExitId),
  /**
   * Optional initial environment variables (API keys, Bedrock/Vertex/base URL
   * settings). Sensitive entries are stored in the daemon's secret store.
   */
  environment: Schema.optional(ProviderInstanceEnvironment),
  /** Auth preset hint ("oauth" | "apiKey" | "bedrock" | "vertex" | "customEndpoint"). */
  preset: Schema.optional(ProviderConnectionAuthPreset),
});
export type ProviderAccountAddInput = typeof ProviderAccountAddInput.Type;

export const ProviderAccountAddResult = Schema.Struct({
  instanceId: ProviderInstanceId,
  displayName: TrimmedNonEmptyString,
});
export type ProviderAccountAddResult = typeof ProviderAccountAddResult.Type;

/** Sign the account out, drop its folder and its instance. */
export const ProviderAccountRemoveInput = Schema.Struct({
  instanceId: ProviderInstanceId,
});
export type ProviderAccountRemoveInput = typeof ProviderAccountRemoveInput.Type;

export const ProviderAccountRemoveResult = Schema.Struct({
  instanceId: ProviderInstanceId,
  removed: Schema.Boolean,
  error: Schema.optional(Schema.String),
});
export type ProviderAccountRemoveResult = typeof ProviderAccountRemoveResult.Type;
