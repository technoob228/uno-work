/**
 * Work 2.0 onboarding interview: 3–5 one-tap questions built from what Uno
 * found, never from a template. Pure — no React, no IO.
 *
 * A question is asked only when its answer changes the setup and Uno can't
 * decide it alone. Questions whose material isn't ready yet wait; the person is
 * never blocked on a spinner while another question is answerable.
 *
 * @module uno2/onboarding/magic/interview
 */
import type { HandoverInventoryResponse, HandoverPlan } from "../handoverTypes";
import type { SetupAgentId, SetupScanV1 } from "./setupScanTypes";

export type InterviewQuestionId = "focus" | "ai" | "reach" | "freedom" | "handover";

export type AiFamily = "claude" | "chatgpt" | "gemini";

export interface FoundProject {
  /** Canonical project id from the handover plan, or a slug from the setup scan. */
  readonly id: string;
  readonly name: string;
  /** Recent chats + agent sessions, for ordering and the hint. */
  readonly recentChats: number;
}

export interface InterviewFindings {
  /** null while the background reading is still running. */
  readonly projects: readonly FoundProject[] | null;
  /** null while the setup scan is running; [] when it finished empty or is unsupported (web). */
  readonly signedInAgents: readonly SetupAgentId[] | null;
  readonly connectedFamilies: ReadonlySet<AiFamily>;
  /** null while unknown — the question waits a moment for it. */
  readonly telegramLinked: boolean | null;
  /** null while unknown — the question waits a moment for it. */
  readonly skipsPermissionPrompts: boolean | null;
  /** null while the handover plan is being built. */
  readonly inProgress: { readonly total: number; readonly waiting: number } | null;
}

export interface InterviewOption {
  readonly id: string;
  readonly label: string;
  readonly hint?: string | undefined;
  readonly recommended?: boolean | undefined;
  /** "text": tapping opens a one-line text field (Something else…). */
  readonly kind?: "text" | undefined;
}

export interface InterviewQuestion {
  readonly id: InterviewQuestionId;
  readonly prompt: string;
  readonly options: readonly InterviewOption[];
  /** One quiet line saying what Uno saw that made it recommend the first option. */
  readonly evidence?: string | undefined;
}

export interface InterviewAnswer {
  readonly optionId: string;
  readonly text?: string | undefined;
}

export type InterviewAnswers = Partial<Record<InterviewQuestionId, InterviewAnswer>>;

/** The order questions are asked in when everything is ready. */
export const INTERVIEW_ORDER: readonly InterviewQuestionId[] = [
  "focus",
  "ai",
  "reach",
  "freedom",
  "handover",
];

const AGENT_FAMILY: Readonly<Record<SetupAgentId, AiFamily>> = {
  claude: "claude",
  codex: "chatgpt",
  gemini: "gemini",
  antigravity: "gemini",
};

const FAMILY_LABEL: Readonly<Record<AiFamily, string>> = {
  claude: "Claude",
  chatgpt: "ChatGPT",
  gemini: "Gemini",
};

const AGENT_LABEL: Readonly<Record<SetupAgentId, string>> = {
  claude: "Claude Code",
  codex: "Codex",
  gemini: "Gemini CLI",
  antigravity: "Antigravity",
};

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Families the person already uses in a CLI but hasn't connected to Uno. */
export function unconnectedFamilies(findings: InterviewFindings): readonly {
  readonly family: AiFamily;
  readonly agent: SetupAgentId;
}[] {
  if (!findings.signedInAgents) return [];
  const out: { family: AiFamily; agent: SetupAgentId }[] = [];
  const seen = new Set<AiFamily>();
  for (const agent of findings.signedInAgents) {
    const family = AGENT_FAMILY[agent];
    if (seen.has(family) || findings.connectedFamilies.has(family)) continue;
    seen.add(family);
    out.push({ family, agent });
  }
  return out;
}

/**
 * Builds one question, or returns:
 * - `"pending"` — its material is still being read; ask something else first;
 * - `null` — nothing to ask (Uno decides alone).
 */
export function buildQuestion(
  id: InterviewQuestionId,
  findings: InterviewFindings,
): InterviewQuestion | "pending" | null {
  switch (id) {
    case "focus": {
      if (!findings.projects) return "pending";
      const top = findings.projects
        .toSorted((a, b) => b.recentChats - a.recentChats || a.name.localeCompare(b.name))
        .slice(0, 3);
      if (top.length < 2) return null;
      return {
        id,
        prompt: "Which one matters most this week?",
        options: [
          ...top.map((p, i) => ({
            id: `project:${p.id}`,
            label: p.name,
            ...(p.recentChats > 0 ? { hint: plural(p.recentChats, "chat", "chats") } : {}),
            ...(i === 0 ? { recommended: true } : {}),
          })),
          { id: "other", label: "Something else…", kind: "text" as const },
        ],
      };
    }
    case "ai": {
      if (!findings.signedInAgents) return "pending";
      const missing = unconnectedFamilies(findings);
      if (missing.length === 0) return null;
      const first = missing[0]!;
      const agents = missing.map((m) => AGENT_LABEL[m.agent]);
      return {
        id,
        prompt:
          missing.length === 1
            ? `You use ${AGENT_LABEL[first.agent]}. Let your bots use your ${FAMILY_LABEL[first.family]} plan too?`
            : `You use ${agents.join(" and ")}. Let your bots use those plans too?`,
        options: [
          ...missing.map((m, i) => ({
            id: `plan:${m.family}`,
            label: `Use my ${FAMILY_LABEL[m.family]} plan`,
            hint: "sign in once",
            ...(i === 0 ? { recommended: true } : {}),
          })),
          { id: "uno", label: "Use Uno AI for now" },
        ],
      };
    }
    case "reach": {
      if (findings.telegramLinked === null) return "pending";
      return findings.telegramLinked
        ? {
            id,
            prompt: "When a bot needs you, where should it find you?",
            options: [
              { id: "here_and_telegram", label: "Here and in Telegram", recommended: true },
              { id: "here", label: "Only here" },
            ],
            evidence: "Your Telegram is already linked to Uno",
          }
        : {
            id,
            prompt: "When a bot needs you, where should it find you?",
            options: [
              { id: "here", label: "Here, in Uno", recommended: true },
              { id: "add_telegram", label: "Here and in Telegram", hint: "set up later" },
            ],
          };
    }
    case "freedom": {
      if (findings.skipsPermissionPrompts === null) return "pending";
      return {
        id,
        prompt: "How much can bots do on their own?",
        options: [
          { id: "forks", label: "Go ahead, ask me at forks", recommended: true },
          { id: "ask_first", label: "Ask before changing anything" },
        ],
        ...(findings.skipsPermissionPrompts
          ? { evidence: "You usually skip permission prompts in your coding agents" }
          : {}),
      };
    }
    case "handover": {
      if (!findings.inProgress) return "pending";
      const { total, waiting } = findings.inProgress;
      if (total === 0) return null;
      return {
        id,
        prompt:
          total === 1
            ? "One thing is still in progress. Should a bot carry it on?"
            : `${total} things are still in progress. Should bots carry them on?`,
        options: [
          {
            id: "carry_on",
            label: "Yes, carry on",
            recommended: true,
            ...(waiting > 0
              ? { hint: waiting === 1 ? "1 waits for you" : `${waiting} wait for you` }
              : {}),
          },
          { id: "pick", label: "Let me pick" },
          { id: "not_now", label: "Not now" },
        ],
      };
    }
  }
}

export type NextQuestion =
  | { readonly kind: "ask"; readonly question: InterviewQuestion }
  | { readonly kind: "waiting" }
  | { readonly kind: "done" };

/**
 * Picks what to show next: the first unanswered question that is ready; if the
 * only unanswered ones are still pending, `"waiting"`; else `"done"`.
 */
export function nextQuestion(findings: InterviewFindings, answers: InterviewAnswers): NextQuestion {
  let pending = false;
  for (const id of INTERVIEW_ORDER) {
    if (answers[id]) continue;
    const q = buildQuestion(id, findings);
    if (q === null) continue;
    if (q === "pending") {
      pending = true;
      continue;
    }
    return { kind: "ask", question: q };
  }
  return pending ? { kind: "waiting" } : { kind: "done" };
}

/** How many dots to draw: answered + still askable (pending counts as one). */
export function interviewProgress(
  findings: InterviewFindings,
  answers: InterviewAnswers,
): { readonly done: number; readonly total: number } {
  let total = 0;
  let done = 0;
  for (const id of INTERVIEW_ORDER) {
    if (answers[id]) {
      total += 1;
      done += 1;
      continue;
    }
    const q = buildQuestion(id, findings);
    if (q !== null) total += 1;
  }
  return { done, total: Math.max(total, 1) };
}

// ── Findings from what was read ─────────────────────────────────────────────

export function skipsPermissionPrompts(scan: SetupScanV1 | null): boolean {
  if (!scan) return false;
  const p = scan.permissions;
  return (
    p.claude_default_mode === "bypassPermissions" ||
    p.claude_skips_permission_prompt === true ||
    p.codex_approval_policy === "never" ||
    p.codex_sandbox_mode === "danger-full-access"
  );
}

export function projectKey(name: string): string {
  return name.trim().toLowerCase();
}

function basename(path: string): string {
  const parts = path.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] ?? path;
}

/**
 * Projects with how much recent work each has. The handover plan (merged across
 * computers) wins; before it lands, the raw chat lists already give the answer.
 * Ids are name keys so an answer given early still matches the plan later.
 */
export function foundProjectsFrom(input: {
  readonly plan: HandoverPlan | null;
  readonly inventories: readonly HandoverInventoryResponse[] | null;
}): readonly FoundProject[] | null {
  const counts = new Map<string, { name: string; chats: number }>();
  const bump = (name: string | undefined, by: number) => {
    const clean = name?.trim();
    if (!clean) return;
    const key = projectKey(clean);
    const cur = counts.get(key);
    if (cur) cur.chats += by;
    else counts.set(key, { name: clean, chats: by });
  };
  if (!input.plan && !input.inventories) return null;
  // All recent chats count (the chat lists), not only unfinished work (the plan).
  for (const inv of input.inventories ?? []) {
    const nameById = new Map(inv.projects.map((p) => [p.id ?? p.path, p.name]));
    for (const p of inv.projects) bump(p.name, 0);
    for (const t of inv.threads) bump(t.project_name ?? nameById.get(t.project_id ?? ""), 1);
    for (const c of inv.cli_sessions ?? []) bump(basename(c.cwd), 1);
  }
  if (input.plan) {
    for (const p of input.plan.projects) bump(p.name, 0);
    if (!input.inventories) {
      const nameById = new Map(input.plan.projects.map((p) => [p.canonical_id, p.name]));
      for (const deal of input.plan.deals) {
        bump(deal.project_name ?? nameById.get(deal.project_canonical_id ?? ""), 1);
      }
    }
  }
  return [...counts.entries()].map(([id, v]) => ({ id, name: v.name, recentChats: v.chats }));
}
