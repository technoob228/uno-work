/**
 * Pure logic of the canonical Work 2.0 first-run setup
 * (UNO_WORK_2_CANONICAL_SCENARIO.md §2): five screens, AI → Computers →
 * Connectors → Auto-setup (with a live quiz) → Review.
 *
 * Nothing here talks to the network or React: rows, gates, honest read
 * states, the personal quiz and how its answers land in the setup.
 *
 * @module uno2/onboarding/canon/canonFlow
 */
import type { AiFamily } from "../../aiSetup.logic";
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
import { joinNames, rankProjects } from "../teamDesign";

// ── Steps ────────────────────────────────────────────────────────────────────

export type CanonStepId = "ai" | "computers" | "connectors" | "setup" | "review";

export const CANON_STEPS: readonly { readonly id: CanonStepId; readonly label: string }[] = [
  { id: "ai", label: "AI" },
  { id: "computers", label: "Computers" },
  { id: "connectors", label: "Apps" },
  { id: "setup", label: "Setup" },
  { id: "review", label: "Bots" },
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
  if (step === "setup") return gate.proposalReady;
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
export type UnoAiState = "ready" | "checking" | "signed-out" | "unreachable" | "none";

export function unoAiState(input: {
  readonly ready: boolean;
  /** The account's plan and balance are still being asked. */
  readonly pending: boolean;
  /** The first error of the two questions, if any. */
  readonly error: unknown;
}): UnoAiState {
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
  readonly agentName: string;
  readonly sessions30d: number;
  readonly text: string;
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
      agentName: u.name,
      sessions30d: u.sessions30d,
      text: `You ran ${u.name} ${u.sessions30d} times this month. Connect ${title} so your bots can use it too.`,
    });
  }
  return [...out.values()];
}

/** Projects worth suggesting as this week's focus, most active first. */
export function focusCandidates(
  manifests: readonly OnboardingScanManifestV1[],
  max = 3,
): readonly Pick<OnboardingScannedProject, "slug" | "name">[] {
  const bySlug = new Map<string, OnboardingScannedProject>();
  for (const m of manifests) {
    for (const p of m.projects) {
      const prev = bySlug.get(p.slug);
      if (!prev || p.session_count_30d > prev.session_count_30d) bySlug.set(p.slug, p);
    }
  }
  return [...bySlug.values()]
    .toSorted((a, b) => b.session_count_30d - a.session_count_30d)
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
}

/** The three lines of the progress rail, each with what was really found. */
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
 * The bots are ready and nothing on the setup screen waits for the person, so
 * it can move on by itself. An error stays until they press a button, and a
 * read or a new design still going would change the bots under them.
 */
export function canShowBotsByItself(input: {
  readonly proposalReady: boolean;
  readonly questionOpen: boolean;
  readonly nudges: number;
  readonly reads: readonly CanonComputerRead[];
  readonly designing: boolean;
  readonly designError: string | null;
}): boolean {
  return (
    input.proposalReady &&
    !input.questionOpen &&
    input.nudges === 0 &&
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
    ? "No computer online to read, so setup uses your answers"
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
            ? "Setup uses your answers and connected apps"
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
      ? joinNames(input.proposal.bots.map((b) => b.name))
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

// ── Step 4: the personal quiz ────────────────────────────────────────────────

/**
 * One question while setup runs: what matters this week (founder, 21.12: "no
 * dumb questions, let it all be automatic"). Everything else has a default the
 * person can change on the team screen or later.
 */
export type CanonQuizId = "focus";

export interface CanonQuizAnswers {
  readonly focus?: { readonly slug?: string | undefined; readonly text?: string | undefined };
  /** Not asked: "off" when the person takes the morning brief off the main bot's card. */
  readonly day?: MorningBriefTimeOption;
}

export interface CanonQuizOption {
  readonly id: string;
  readonly label: string;
  readonly hint?: string | undefined;
}

export interface CanonQuizQuestion {
  readonly id: CanonQuizId;
  readonly title: string;
  readonly options: readonly CanonQuizOption[];
  /** Free text in addition to the options. */
  readonly allowText: boolean;
}

export const CANON_QUIZ_ORDER: readonly CanonQuizId[] = ["focus"];

export function buildQuizQuestion(
  id: CanonQuizId,
  projects: readonly Pick<OnboardingScannedProject, "slug" | "name">[],
): CanonQuizQuestion {
  return {
    id,
    title: "What matters most this week?",
    options: projects.map((p) => ({ id: `project:${p.slug}`, label: p.name })),
    allowText: true,
  };
}

export function quizAnswered(id: CanonQuizId, answers: CanonQuizAnswers): boolean {
  return id === "focus" && Boolean(answers.focus?.slug || answers.focus?.text?.trim());
}

export function nextQuizQuestion(answers: CanonQuizAnswers): CanonQuizId | null {
  return CANON_QUIZ_ORDER.find((id) => !quizAnswered(id, answers)) ?? null;
}

export function applyQuizAnswer(
  answers: CanonQuizAnswers,
  id: CanonQuizId,
  optionId: string | null,
  text?: string,
): CanonQuizAnswers {
  if (id !== "focus") return answers;
  const slug = optionId?.startsWith("project:") ? optionId.slice("project:".length) : undefined;
  const clean = text?.trim();
  return { ...answers, focus: { ...(slug ? { slug } : {}), ...(clean ? { text: clean } : {}) } };
}

export function focusName(
  answers: CanonQuizAnswers,
  projects: readonly Pick<OnboardingScannedProject, "slug" | "name">[],
): string | undefined {
  if (answers.focus?.slug) {
    return projects.find((p) => p.slug === answers.focus?.slug)?.name ?? answers.focus.slug;
  }
  return answers.focus?.text?.trim() || undefined;
}

/** The quiz in the shape the setup service and apply already read. */
export function quizToOnboardingAnswers(
  base: OnboardingQuizAnswers,
  answers: CanonQuizAnswers,
  projects: readonly Pick<OnboardingScannedProject, "slug" | "name">[],
  languageCode: string | undefined,
): OnboardingQuizAnswers {
  const day = answers.day ?? base.morning_brief_time;
  const goal = focusName(answers, projects);
  return {
    ...base,
    morning_brief_time: day,
    enable_morning_brief: day !== "off",
    weekly_goal: goal ?? base.weekly_goal ?? "",
    lang: languageCode === "ru" ? "ru" : "en",
  };
}

/** How bots work with the person: always the best default (do the work, ask only at real forks). */
export function canonWorkingStyle(
  answers: CanonQuizAnswers,
  projects: readonly Pick<OnboardingScannedProject, "slug" | "name">[],
  languageName: string,
): WorkingStyle {
  const focus = focusName(answers, projects);
  return {
    ...(focus ? { focusProject: focus } : {}),
    reach: "here",
    freedom: "forks",
    languageName,
  };
}

/** The bot whose projects include the focus project: it goes right after the main bot. */
export function focusBotTempId(
  proposal: OnboardingProposalV1,
  answers: CanonQuizAnswers,
): string | undefined {
  const slug = answers.focus?.slug;
  if (!slug) return undefined;
  return proposal.bots.find((b) => !b.is_main && b.projects.includes(slug))?.temp_id;
}

// ── Step 4: small view models ────────────────────────────────────────────────

export type CanonReadChipState = "reading" | "read" | "skipped" | "failed";

/**
 * One chip under the progress rail: still reading, read, really failed, or
 * skipped (its service can't read the setup yet; shown calm, no warning).
 */
export function readChipState(read: CanonComputerRead): CanonReadChipState {
  if (read.setup === "reading" || read.projects === "reading") return "reading";
  if (isReadFailure(read.setup) || isReadFailure(read.projects)) return "failed";
  return read.setup === "ok" || read.projects === "ok" ? "read" : "skipped";
}

/** The option already picked for this question (so it shows selected after Change). */
export function quizPicked(id: CanonQuizId, answers: CanonQuizAnswers): string | null {
  return id === "focus" && answers.focus?.slug ? `project:${answers.focus.slug}` : null;
}
