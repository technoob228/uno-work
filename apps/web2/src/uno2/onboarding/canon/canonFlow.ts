/**
 * Pure logic of the canonical Work 2.0 first-run setup
 * (UNO_WORK_2_CANONICAL_SCENARIO.md §2): Hello → AI → Computers → Apps →
 * Setup → Bots → Start.
 *
 * Nothing here talks to the network or React: rows, gates, honest read
 * states, this week's project and how it lands in the setup. While the setup
 * runs, the person gets a few questions made from their own work
 * (`canonQuestions`); every one can be skipped.
 *
 * @module uno2/onboarding/canon/canonFlow
 */
import type { AiFamily, YourAiPlan } from "../../aiSetup.logic";
import type { WorkingStyle } from "../magic/importPlan";
import type { SetupAgentId, SetupScanV1 } from "../magic/setupScanTypes";
import {
  aggregateProviderUsage,
  MISSING_SUBSCRIPTION_THRESHOLD_30D,
  type MorningBriefTimeOption,
  type OnboardingProposalV1,
  type OnboardingQuizAnswers,
  type OnboardingScanManifestV1,
  type OnboardingScannedProject,
} from "../onboardingContract";
import { AccountSignInRequiredError } from "../../../account/unoAccount";
import type { OnboardingReviewSelections } from "../onboardingApply";
import {
  existingMainBot,
  type ExistingBotRef,
  joinNames,
  newBotsIn,
  rankProjects,
} from "../teamDesign";

// ── Steps ────────────────────────────────────────────────────────────────────

export type CanonStepId = "hello" | "ai" | "computers" | "connectors" | "setup" | "review" | "start";

export const CANON_STEPS: readonly { readonly id: CanonStepId; readonly label: string }[] = [
  { id: "hello", label: "Hello" },
  { id: "ai", label: "AI" },
  { id: "computers", label: "Computers" },
  { id: "connectors", label: "Apps" },
  { id: "setup", label: "Setup" },
  { id: "review", label: "Bots" },
  { id: "start", label: "Start" },
];

export function canonStepIndex(step: CanonStepId): number {
  return CANON_STEPS.findIndex((s) => s.id === step);
}

export interface CanonGateInput {
  /** At least one working AI source: Uno AI in the plan, a subscription or a key. */
  readonly aiReady: boolean;
  /** Auto-setup produced a proposal to review. */
  readonly proposalReady: boolean;
}

/** Can the person move past `step`? Only AI is mandatory; Review needs a proposal. */
export function canLeaveStep(step: CanonStepId, gate: CanonGateInput): boolean {
  if (step === "ai") return gate.aiReady;
  if (step === "setup" || step === "review") return gate.proposalReady;
  return true;
}

/** Can the person jump to `target` from the stepper (never past a closed gate). */
export function canReachStep(target: CanonStepId, gate: CanonGateInput): boolean {
  const idx = canonStepIndex(target);
  for (const step of CANON_STEPS.slice(0, Math.max(0, idx))) {
    if (!canLeaveStep(step.id, gate)) return false;
  }
  return true;
}

// ── Step 1: AI ───────────────────────────────────────────────────────────────

export type CanonAiFamily = "claude" | "chatgpt" | "gemini";

export const CANON_AI_FAMILIES: readonly {
  readonly family: CanonAiFamily;
  readonly title: string;
  readonly pitch: string;
}[] = [
  { family: "claude", title: "Claude", pitch: "Pro or Max · best for code and writing" },
  { family: "chatgpt", title: "ChatGPT", pitch: "Plus or Pro · Codex and quick reviews" },
  { family: "gemini", title: "Antigravity", pitch: "Google AI · long context and media" },
];

export type CanonAiRowState = "ready" | "local" | "signin" | "resting" | "starting" | "paused" | "missing";

export interface CanonAiSourceRow {
  readonly key: string;
  readonly family: AiFamily | "key";
  readonly title: string;
  readonly account: string | null;
  readonly state: CanonAiRowState;
  readonly line: string;
}

export function canonAiReady(input: {
  readonly unoAiReady: boolean;
  readonly sources: readonly Pick<CanonAiSourceRow, "state">[];
}): boolean {
  return input.unoAiReady || input.sources.some((s) => s.state === "ready");
}

/**
 * What the Uno AI row knows. "Not in your plan" is said only after the account
 * answered: a lost sign-in or a silent account is not a missing plan.
 */
export type UnoAiState =
  | "ready"
  | "checking"
  | "signed-out"
  | "unreachable"
  | "none"
  /** Opened by the computer's own address: the Uno account can't be asked from here. */
  | "no-account";

export function unoAiState(input: {
  /** This address can ask the Uno account at all. */
  readonly reachable: boolean;
  readonly ready: boolean;
  /** The account's plan and balance are still being asked. */
  readonly pending: boolean;
  /** The first error of the two questions, if any. */
  readonly error: unknown;
}): UnoAiState {
  if (!input.reachable) return "no-account";
  if (input.ready) return "ready";
  if (input.error instanceof AccountSignInRequiredError) return "signed-out";
  if (input.error) return "unreachable";
  return input.pending ? "checking" : "none";
}

/** The row's words for every state but `ready`, which has its own hours line. */
export const UNO_AI_STATE_LINE: Readonly<Record<Exclude<UnoAiState, "ready">, string>> = {
  checking: "Checking your plan…",
  "signed-out": "You're signed out of Uno. Reload the page to sign in again.",
  unreachable: "Your Uno account didn't answer.",
  none: "Not in your plan. Connect a subscription or an API key below.",
  "no-account": "Sign in to Uno to use the AI in your plan.",
};

/** Why Continue is closed on the AI step. */
export function aiStepHint(state: UnoAiState, aiReady: boolean): string | null {
  if (aiReady) return null;
  return state === "checking" ? "Checking your plan…" : "Connect one AI to continue";
}

/** Subscription families still missing (the row shows a Connect button). */
export function missingAiFamilies(
  sources: readonly Pick<CanonAiSourceRow, "family" | "state">[],
): readonly CanonAiFamily[] {
  const have = new Set(sources.filter((s) => s.state !== "missing").map((s) => s.family));
  return CANON_AI_FAMILIES.map((f) => f.family).filter((family) => !have.has(family));
}

// ── Step 2: Computers ────────────────────────────────────────────────────────

export interface CanonComputerInput {
  readonly id: string;
  readonly name: string;
  readonly kind: "mac" | "vps" | "cloud_vm" | "device";
  readonly status: "online" | "idle" | "offline";
  readonly environmentId?: string | null | undefined;
  readonly boxId?: number | null | undefined;
  readonly alwaysOn?: boolean | undefined;
  readonly detail?: string | undefined;
}

export interface CanonAccountBoxInput {
  readonly id: number;
  readonly name: string;
  readonly vcpu: number;
  readonly ramMb: number;
  readonly diskGb: number;
  readonly alwaysOn: boolean;
  readonly status: string;
}

export interface CanonComputerRow {
  readonly id: string;
  readonly name: string;
  readonly kind: "mac" | "cloud" | "server";
  readonly state: "online" | "asleep" | "offline";
  /** `4 vCPU · 8 GB · 80 GB disk`, `Mac`, or the daemon's detail. */
  readonly specs: string;
  readonly alwaysOn: boolean;
  /** Setup can read it now (online and reachable). */
  readonly readable: boolean;
  readonly environmentId: string | null;
}

export function formatBoxSpecs(
  box: Pick<CanonAccountBoxInput, "vcpu" | "ramMb" | "diskGb">,
): string {
  const parts: string[] = [];
  if (box.vcpu > 0) parts.push(`${box.vcpu} vCPU`);
  if (box.ramMb > 0) parts.push(`${Math.max(1, Math.round(box.ramMb / 1024))} GB`);
  if (box.diskGb > 0) parts.push(`${box.diskGb} GB disk`);
  return parts.join(" · ");
}

const SLEEPING_BOX = /^(stopped|sleep|sleeping|suspended|paused|hibernated)$/i;

/**
 * The person's computers with their resources: connected computers first
 * (Macs, then cloud), plus account cloud computers not connected yet
 * (asleep). Never invents a computer; the service host is already filtered
 * by `useVisibleComputers`.
 */
export function buildComputerRows(
  computers: readonly CanonComputerInput[],
  boxes: readonly CanonAccountBoxInput[],
): readonly CanonComputerRow[] {
  const boxById = new Map(boxes.map((b) => [b.id, b]));
  const seenBoxIds = new Set<number>();
  const rows: CanonComputerRow[] = [];
  for (const c of computers) {
    if (c.kind === "device") continue;
    const box = typeof c.boxId === "number" ? boxById.get(c.boxId) : undefined;
    if (typeof c.boxId === "number") seenBoxIds.add(c.boxId);
    const kind: CanonComputerRow["kind"] =
      c.kind === "mac" ? "mac" : c.kind === "vps" ? "server" : "cloud";
    const specs = box ? formatBoxSpecs(box) : "";
    rows.push({
      id: c.id,
      name: c.name,
      kind,
      state: c.status === "online" ? "online" : c.status === "idle" ? "asleep" : "offline",
      specs: specs || c.detail?.trim() || (kind === "mac" ? "Mac" : "Uno cloud computer"),
      alwaysOn: c.alwaysOn === true || box?.alwaysOn === true,
      readable: c.status === "online" && Boolean(c.environmentId),
      environmentId: c.environmentId ?? null,
    });
  }
  for (const box of boxes) {
    if (seenBoxIds.has(box.id)) continue;
    rows.push({
      id: `box:${box.id}`,
      name: box.name,
      kind: "cloud",
      state: SLEEPING_BOX.test(box.status) || !box.status ? "asleep" : "offline",
      specs: formatBoxSpecs(box) || "Uno cloud computer",
      alwaysOn: box.alwaysOn,
      readable: false,
      environmentId: null,
    });
  }
  const order = { mac: 0, cloud: 1, server: 2 } as const;
  return rows.toSorted((a, b) => order[a.kind] - order[b.kind]);
}

export interface CanonComputeHours {
  readonly freeHours: number;
  readonly monthlyHours: number;
  readonly reservedHours: number;
  readonly usedHours: number;
  readonly parallel: number;
}

/** One line under "Temporary computers: On". */
export function computeHoursLine(hours: CanonComputeHours | null): string {
  if (!hours) return "Bots start a clean cloud computer for each task and turn it off after.";
  const free = Math.max(0, Math.round(hours.freeHours));
  return `${free} free compute hours left this month · up to ${hours.parallel} at once`;
}

// ── Step 3: Connectors ───────────────────────────────────────────────────────

export type CanonConnectorId = "gmail" | "google-drive" | "notion" | "github" | "microsoft";

export const CANON_CONNECTORS: readonly {
  readonly id: CanonConnectorId;
  readonly title: string;
  readonly pitch: string;
}[] = [
  { id: "gmail", title: "Gmail & Calendar", pitch: "Mail, meetings and reply drafts" },
  { id: "google-drive", title: "Google Drive", pitch: "Docs and sheets" },
  { id: "notion", title: "Notion", pitch: "Notes and wiki" },
  { id: "github", title: "GitHub", pitch: "Repos and pull requests" },
  { id: "microsoft", title: "Microsoft 365", pitch: "Outlook, Teams and OneDrive" },
];

export interface CanonConnectorInput {
  readonly provider: string;
  readonly connected: boolean;
  readonly available?: boolean | undefined;
  readonly account: string | null;
  readonly label?: string | undefined;
}

export interface CanonConnectorRow {
  readonly id: CanonConnectorId;
  readonly title: string;
  readonly pitch: string;
  /** Every connected account (multi-account). */
  readonly accounts: readonly string[];
  readonly connected: boolean;
}

/**
 * Connected first, then the rest in the canonical order. An app the account
 * says it can't connect yet is left out (Settings shows it as Soon): its
 * Connect would only fail. Microsoft shows only when the account offers it.
 */
export function buildConnectorRows(
  connectors: readonly CanonConnectorInput[],
): readonly CanonConnectorRow[] {
  const rows = CANON_CONNECTORS.flatMap((spec): CanonConnectorRow[] => {
    const mine = connectors.filter((c) => c.provider.toLowerCase() === spec.id);
    const connected = mine.filter((c) => c.connected);
    const offered = mine.some((c) => c.available !== false);
    const listed = mine.length > 0 || spec.id === "microsoft";
    if (listed && connected.length === 0 && !offered) return [];
    const accounts = [
      ...new Set(connected.map((c) => (c.account ?? c.label ?? "").trim()).filter(Boolean)),
    ];
    return [
      {
        id: spec.id,
        title: spec.title,
        pitch: spec.pitch,
        accounts,
        connected: connected.length > 0,
      },
    ];
  });
  return rows.toSorted((a, b) => Number(b.connected) - Number(a.connected));
}

// ── Step 4: reading the setup ────────────────────────────────────────────────

/**
 * How one read on one computer went. `unsupported` = its Uno service has no
 * such reader yet (an older cloud computer): skipped quietly, never an error.
 */
export type CanonReadStatus = "reading" | "ok" | "unsupported" | "timeout" | "error";

export interface CanonComputerRead {
  readonly computerId: string;
  readonly label: string;
  /** Agent setup: rules, skills, connections, memory, sign-ins. */
  readonly setup: CanonReadStatus;
  /** Agent history and key project folders. */
  readonly projects: CanonReadStatus;
}

/**
 * A real failure: timeout, network error, a 5xx or a malformed answer. A
 * service that simply has no such reader is not one (founder, 21.12: no
 * error for a computer just because it can't read the setup).
 */
export const isReadFailure = (s: CanonReadStatus): boolean => s === "timeout" || s === "error";

export function readsSettled(reads: readonly CanonComputerRead[]): boolean {
  return reads.every((r) => r.setup !== "reading" && r.projects !== "reading");
}

/** Computers with a real failure in either read (what Try again reads again). */
export function failedReads(reads: readonly CanonComputerRead[]): readonly CanonComputerRead[] {
  return reads.filter((r) => isReadFailure(r.setup) || isReadFailure(r.projects));
}

/** At least one computer answered at least one read. */
export function someReadSucceeded(reads: readonly CanonComputerRead[]): boolean {
  return reads.some((r) => r.setup === "ok" || r.projects === "ok");
}

/**
 * Wait for Try again only when nothing was read and a real failure may be
 * hiding the person's setup. Computers that can't read it yet don't block:
 * with only those, setup starts fresh from the answers and connected apps.
 */
export function readsNeedAttention(reads: readonly CanonComputerRead[]): boolean {
  return !someReadSucceeded(reads) && failedReads(reads).length > 0;
}

/**
 * The honest sentence for a computer whose read really failed. Never
 * "nothing to bring over": a failed read is a failure, shown with Try again.
 * A computer that simply can't read the setup yet gets no sentence.
 */
export function readFailureText(read: CanonComputerRead): string | null {
  const statuses = [read.setup, read.projects].filter(isReadFailure);
  if (statuses.length === 0) return null;
  if (statuses.includes("timeout")) {
    return `Reading ${read.label} took too long.`;
  }
  return `Couldn’t read ${read.label}.`;
}

/** Merges agent setup reads from several computers into one view. */
export function mergeSetupScans(scans: readonly SetupScanV1[]): SetupScanV1 | null {
  if (scans.length === 0) return null;
  if (scans.length === 1) return scans[0]!;
  const agents = new Map<SetupAgentId, SetupScanV1["agents"][number]>();
  for (const scan of scans) {
    for (const a of scan.agents) {
      const prev = agents.get(a.id);
      agents.set(
        a.id,
        prev
          ? {
              ...prev,
              installed: prev.installed || a.installed,
              signed_in: prev.signed_in || a.signed_in,
              sessions_30d: prev.sessions_30d + a.sessions_30d,
            }
          : a,
      );
    }
  }
  const best = scans
    .flatMap((s) => (s.language_hint ? [s.language_hint] : []))
    .toSorted((a, b) => b.sampled * b.confidence - a.sampled * a.confidence)[0];
  return {
    schema_version: 1,
    scanned_at:
      scans
        .map((s) => s.scanned_at)
        .toSorted()
        .at(-1) ?? "",
    duration_ms: Math.max(...scans.map((s) => s.duration_ms)),
    agents: [...agents.values()],
    rules: scans.flatMap((s) => s.rules),
    skills: scans.flatMap((s) => s.skills),
    mcp_servers: scans.flatMap((s) => s.mcp_servers),
    memory: scans.flatMap((s) => s.memory),
    permissions: Object.assign({}, ...scans.map((s) => s.permissions)),
    ...(best ? { language_hint: best } : {}),
    sample_messages: scans.flatMap((s) => s.sample_messages).slice(0, 20),
    audit: {
      files_read: scans.reduce((n, s) => n + s.audit.files_read, 0),
      sensitive_skipped: scans.reduce((n, s) => n + s.audit.sensitive_skipped, 0),
      secrets_redacted: scans.reduce((n, s) => n + s.audit.secrets_redacted, 0),
      payload_bytes: scans.reduce((n, s) => n + s.audit.payload_bytes, 0),
    },
  };
}

const AGENT_NAME: Readonly<Record<SetupAgentId | "codex", string>> = {
  claude: "Claude Code",
  codex: "Codex",
  gemini: "Gemini CLI",
  antigravity: "Antigravity",
};

export interface AgentUsage {
  readonly agent: SetupAgentId;
  readonly name: string;
  readonly sessions30d: number;
}

/** Sessions per agent in the last 30 days, the larger of both reads (they overlap). */
export function agentUsage(
  scan: SetupScanV1 | null,
  manifests: readonly OnboardingScanManifestV1[],
): readonly AgentUsage[] {
  const fromHistory = aggregateProviderUsage(manifests);
  const counts = new Map<SetupAgentId, number>();
  for (const a of scan?.agents ?? []) counts.set(a.id, a.sessions_30d);
  counts.set("claude", Math.max(counts.get("claude") ?? 0, fromHistory.claude));
  counts.set("codex", Math.max(counts.get("codex") ?? 0, fromHistory.codex));
  counts.set("antigravity", Math.max(counts.get("antigravity") ?? 0, fromHistory.antigravity));
  return [...counts.entries()]
    .filter(([, n]) => n > 0)
    .map(([agent, n]) => ({ agent, name: AGENT_NAME[agent], sessions30d: n }))
    .toSorted((a, b) => b.sessions30d - a.sessions30d);
}

const AGENT_FAMILY: Readonly<Record<SetupAgentId, CanonAiFamily>> = {
  claude: "claude",
  codex: "chatgpt",
  gemini: "gemini",
  antigravity: "gemini",
};

export interface SubscriptionNudge {
  readonly family: CanonAiFamily;
  /** The subscription's own name: "ChatGPT". */
  readonly title: string;
  readonly agentName: string;
  readonly sessions30d: number;
}

/**
 * "You use Codex a lot, connect ChatGPT": an agent with real recent use
 * whose subscription isn't connected in Step 1.
 */
export function subscriptionNudges(input: {
  readonly usage: readonly AgentUsage[];
  readonly connected: ReadonlySet<string>;
  readonly dismissed: ReadonlySet<CanonAiFamily>;
}): readonly SubscriptionNudge[] {
  const out = new Map<CanonAiFamily, SubscriptionNudge>();
  for (const u of input.usage) {
    if (u.sessions30d < MISSING_SUBSCRIPTION_THRESHOLD_30D) continue;
    const family = AGENT_FAMILY[u.agent];
    if (input.connected.has(family) || input.dismissed.has(family) || out.has(family)) continue;
    const title = CANON_AI_FAMILIES.find((f) => f.family === family)?.title ?? family;
    out.set(family, {
      family,
      title,
      agentName: u.name,
      sessions30d: u.sessions30d,
    });
  }
  return [...out.values()];
}

/** Projects worth putting first this week: the busiest of the last two weeks, then of the month. */
export function focusCandidates(
  manifests: readonly OnboardingScanManifestV1[],
  max = 3,
): readonly Pick<OnboardingScannedProject, "slug" | "name">[] {
  return rankProjects(manifests)
    .filter((p) => p.session_count_30d > 0)
    .toSorted((a, b) => (b.session_count_14d ?? 0) - (a.session_count_14d ?? 0))
    .slice(0, max)
    .map((p) => ({ slug: p.slug, name: p.name }));
}

// ── Step 4: progress rail ────────────────────────────────────────────────────

export type CanonPhaseState = "waiting" | "running" | "done" | "attention";

export interface CanonPhase {
  readonly id: "history" | "projects" | "bots";
  readonly title: string;
  readonly state: CanonPhaseState;
  readonly detail: string;
}

export interface CanonPhasesInput {
  readonly reads: readonly CanonComputerRead[];
  readonly scan: SetupScanV1 | null;
  readonly manifests: readonly OnboardingScanManifestV1[];
  readonly designing: boolean;
  readonly proposal: OnboardingProposalV1 | null;
  readonly designError: string | null;
  /** No computer could be read at all (none online, or the person has none). */
  readonly nothingToRead: boolean;
  /** The bots the person already has: the rail names only what is new for them. */
  readonly existingBotNames?: readonly string[] | undefined;
}

/**
 * What a setup run is made from: a computer, app or bot that comes or goes
 * needs a new run, the same set keeps the one going. null = the person's bots
 * aren't known yet, so nothing may start: "not known" read as "none" would
 * give them a second team.
 */
export function setupRunKey(input: {
  readonly computerIds: readonly string[];
  readonly connectors: readonly string[];
  readonly botIds: readonly string[] | null;
}): string | null {
  if (!input.botIds) return null;
  return JSON.stringify(
    [input.computerIds, input.connectors, input.botIds].map((ids) => [...new Set(ids)].toSorted()),
  );
}

/**
 * The plan the bots start on hasn't told its models yet (the first moments
 * after a reload): the app knows only older ones by heart, and a run started
 * now would put the bots on one of those for good.
 */
export function plansSettling(input: {
  readonly loading: boolean;
  readonly plans: readonly Pick<YourAiPlan, "state" | "modelsNote">[];
}): boolean {
  if (input.loading) return true;
  return input.plans.find((plan) => plan.state === "ready")?.modelsNote !== undefined;
}

/**
 * The bots are ready and nothing on the setup screen waits for the person, so
 * it moves on by itself. An error stays until they press a button, and a
 * read or a new design still going would change the bots under them.
 */
export function canShowBotsByItself(input: {
  readonly proposalReady: boolean;
  /** A question or a sign-in is still open: the person finishes it or presses the button. */
  readonly asking: boolean;
  readonly reads: readonly CanonComputerRead[];
  readonly designing: boolean;
  readonly designError: string | null;
}): boolean {
  return (
    input.proposalReady &&
    !input.asking &&
    readsSettled(input.reads) &&
    failedReads(input.reads).length === 0 &&
    !input.designing &&
    input.designError === null
  );
}

/** What setup reads and where it goes, said before and after the reading. */
export const WHAT_SETUP_READS =
  "Uno reads project folders, chat titles, the first messages of recent chats, and your agents’ rules, skills and memory. Short parts of them go to Uno to pick and set up your bots. Keys and passwords are taken out first.";

/** Nothing is read until the person's own bots are known, or they'd be offered twice. */
export function phasesBeforeBotsKnown(failed: boolean): readonly CanonPhase[] {
  return [
    {
      id: "history",
      title: "Looking through your chats",
      state: "waiting",
      detail: "Claude Code, Codex and Antigravity",
    },
    {
      id: "projects",
      title: "Finding your projects",
      state: "waiting",
      detail: "Looking only in project folders, never the whole disk",
    },
    {
      id: "bots",
      title: "Picking your bots",
      state: failed ? "attention" : "running",
      detail: "Checking which bots you already have",
    },
  ];
}

/** What the rail says once the bots are picked. */
function pickedBots(proposal: OnboardingProposalV1, existing: readonly string[]): string {
  const made = newBotsIn(proposal.bots, existing).map((bot) => bot.name);
  const extended = (proposal.bot_extensions ?? []).map((one) => one.name);
  if (existing.length === 0) return joinNames(made);
  const parts = [
    made.length > 0 ? `New: ${joinNames(made)}` : null,
    extended.length > 0 ? `More for ${joinNames(extended)}` : null,
  ].filter((part) => part !== null);
  return parts.length > 0 ? parts.join(" · ") : "The bots you have cover it";
}

/** The three lines of the progress rail, each with what was really found. */
export function buildCanonPhases(input: CanonPhasesInput): readonly CanonPhase[] {
  const settled = readsSettled(input.reads);
  const failed = failedReads(input.reads);
  const statusesOf = (parts: readonly ("setup" | "projects")[]) =>
    input.reads.flatMap((r) => parts.map((part) => r[part]));
  const readState = (parts: readonly ("setup" | "projects")[]): CanonPhaseState => {
    if (input.nothingToRead) return "done";
    const statuses = statusesOf(parts);
    if (statuses.includes("reading")) return "running";
    // Attention only for a real failure with nothing read; "can't read yet" is done.
    return !statuses.includes("ok") && statuses.some(isReadFailure) ? "attention" : "done";
  };
  // Settled with nothing read and nothing failed: every computer can't read it yet.
  const startsFresh = (parts: readonly ("setup" | "projects")[]) =>
    settled && failed.length === 0 && !statusesOf(parts).includes("ok");

  const usage = agentUsage(input.scan, input.manifests);
  const historyDetail = input.nothingToRead
    ? "No computer online to read, so setup uses your apps"
    : !settled && usage.length === 0
      ? "Reading recent sessions of Claude Code, Codex and Antigravity"
      : usage.length > 0
        ? usage
            .slice(0, 3)
            .map((u) => `${u.name} · ${u.sessions30d}`)
            .join(", ")
        : failed.length > 0
          ? "Couldn’t read the history yet"
          : startsFresh(["setup", "projects"])
            ? "Setup uses your connected apps"
            : "No agent sessions in the last 30 days";

  const found = rankProjects(input.manifests).map((p) => p.name);
  const projectsDetail = input.nothingToRead
    ? "Add projects later from any computer"
    : found.length > 0
      ? found.length > 3
        ? `${found.slice(0, 2).join(", ")} and ${found.length - 2} more`
        : joinNames(found)
      : !settled
        ? "Looking only in project folders, never the whole disk"
        : failed.length > 0
          ? "Couldn’t read the project folders yet"
          : startsFresh(["projects"])
            ? "Add projects later from any computer"
            : "No project folders found";

  const botsState: CanonPhaseState = input.designError
    ? "attention"
    : input.proposal
      ? "done"
      : input.designing
        ? "running"
        : "waiting";
  const botsDetail = input.designError
    ? input.designError
    : input.proposal
      ? pickedBots(input.proposal, input.existingBotNames ?? [])
      : "From what you work on";

  return [
    {
      id: "history",
      title: "Looking through your chats",
      state: readState(["setup", "projects"]),
      detail: historyDetail,
    },
    {
      id: "projects",
      title: "Finding your projects",
      state: readState(["projects"]),
      detail: projectsDetail,
    },
    { id: "bots", title: "Picking your bots", state: botsState, detail: botsDetail },
  ];
}

// ── What the person answered while the setup ran ─────────────────────────────

/** Every answer is optional: undefined = not asked or skipped, the default stands. */
export interface CanonAnswers {
  /** This week's project (slug). Without an answer it is the busiest one. */
  readonly focus?: string | undefined;
  /** The chat to pick up first in it. */
  readonly first?: string | undefined;
  /** In their own words, when no project was found. */
  readonly goal?: string | undefined;
  readonly morning?: MorningBriefTimeOption | undefined;
  readonly replies?: "brief" | "detailed" | undefined;
}

type FocusProject = Pick<OnboardingScannedProject, "slug" | "name">;

/** The picked project, or the busiest one; null when nothing was found. */
export function focusProject(
  answers: CanonAnswers,
  projects: readonly FocusProject[],
): FocusProject | null {
  return projects.find((p) => p.slug === answers.focus) ?? projects[0] ?? null;
}

/** This week's goal in one line: their words, the chat to pick up, or the project. */
function weeklyGoal(focus: FocusProject | null, answers: CanonAnswers): string | null {
  if (answers.goal) return answers.goal;
  if (focus && answers.first) return `${focus.name}: ${answers.first}`;
  return focus?.name ?? null;
}

/** The setup's defaults with what the person answered, in the shape the service and apply read. */
export function canonQuizAnswers(
  base: OnboardingQuizAnswers,
  focus: FocusProject | null,
  languageCode: string | undefined,
  answers: CanonAnswers = {},
): OnboardingQuizAnswers {
  const { morning, replies } = answers;
  return {
    ...base,
    ...(morning ? { morning_brief_time: morning, enable_morning_brief: morning !== "off" } : {}),
    ...(replies
      ? { communication_style: replies === "detailed" ? "detailed" : "direct_brief" }
      : {}),
    weekly_goal: weeklyGoal(focus, answers) ?? base.weekly_goal ?? "",
    lang: languageCode === "ru" ? "ru" : "en",
  };
}

/** How bots work with the person: always the best default (do the work, ask only at real forks). */
export function canonWorkingStyle(
  focus: FocusProject | null,
  languageName: string,
  answers: CanonAnswers = {},
): WorkingStyle {
  const goal = weeklyGoal(focus, answers);
  return {
    ...(goal ? { focusProject: goal } : {}),
    reach: "here",
    freedom: "forks",
    ...(answers.replies ? { replies: answers.replies } : {}),
    languageName,
  };
}

/**
 * Will a bot of this setup work on the person's own computer? Asked of the bots
 * the person sees, so the last screen never promises what no bot was given.
 */
export function botsUseOwnComputer(input: {
  readonly proposal: OnboardingProposalV1;
  readonly selections: OnboardingReviewSelections;
  readonly existingBots: readonly ExistingBotRef[];
}): boolean {
  const shown = newBotsIn(
    input.proposal.bots,
    input.existingBots.map((bot) => bot.name),
  );
  return shown.some((bot) => {
    const kept = input.selections.bots[bot.temp_id];
    if (!bot.is_main && kept?.included === false) return false;
    return (kept?.allowed_computers ?? bot.allowed_computers).some((hand) =>
      hand.startsWith("computer:"),
    );
  });
}

/** Who has this week's project once setup is done. */
export type FocusBot =
  | { readonly kind: "new"; readonly tempId: string; readonly name: string }
  | { readonly kind: "existing"; readonly botId: string; readonly name: string };

export function focusBot(input: {
  readonly slug: string | undefined;
  readonly proposal: OnboardingProposalV1;
  readonly selections: OnboardingReviewSelections;
  readonly existingBots: readonly ExistingBotRef[];
}): FocusBot | null {
  const { slug, selections } = input;
  if (!slug) return null;
  const made = newBotsIn(
    input.proposal.bots,
    input.existingBots.map((bot) => bot.name),
  ).find((bot) => {
    const kept = selections.bots[bot.temp_id];
    return !bot.is_main && kept?.included !== false && (kept?.projects ?? bot.projects).includes(slug);
  });
  if (made) {
    const name = selections.bots[made.temp_id]?.name ?? made.name;
    return { kind: "new", tempId: made.temp_id, name };
  }
  const given = input.proposal.bot_extensions?.find((one) =>
    (selections.extensions?.[one.bot_id] ?? one.projects).includes(slug),
  );
  const main = existingMainBot(input.existingBots);
  const has = (bot: ExistingBotRef) => bot.projects.includes(slug) || bot.projects.includes("*");
  const owner =
    input.existingBots.find((bot) => bot.id === given?.bot_id) ??
    input.existingBots.find((bot) => bot !== main && has(bot)) ??
    (main && has(main) ? main : undefined);
  return owner ? { kind: "existing", botId: owner.id, name: owner.name } : null;
}
