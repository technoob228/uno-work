/**
 * The few questions the person gets while their space is being set up. They
 * are made from what setup has just read (projects, chat titles, agents in
 * use); when there is nothing to read, from the basics that really change how
 * bots work. One at a time, every one can be skipped, and every answer lands
 * somewhere: the plan, the morning summary, the bots' own instructions.
 *
 * Never asked: how much bots may do, which mode to use, anything that could
 * only make the setup worse (founder, 21.12 and 23.12).
 *
 * @module uno2/onboarding/canon/canonQuestions
 */
import {
  morningBriefToUtcCron,
  type MorningBriefTimeOption,
  type OnboardingProposalV1,
  type OnboardingProposedMemoryFact,
  type OnboardingProposedSchedule,
  type OnboardingScanManifestV1,
} from "../onboardingContract";
import { rankProjects } from "../teamDesign";
import type {
  CanonAiFamily,
  CanonAnswers,
  CanonPhase,
  SubscriptionNudge,
} from "./canonFlow";

export type CanonQuestionId =
  | "focus"
  | "first"
  | "goal"
  | "morning"
  | "replies"
  | `connect:${CanonAiFamily}`;

export interface CanonQuestionOption {
  readonly id: string;
  readonly label: string;
  /** Quiet words on the right: how much of their work it is. */
  readonly hint?: string | undefined;
}

export interface CanonQuestion {
  readonly id: CanonQuestionId;
  readonly prompt: string;
  /** What it is based on, or what the answer gives. */
  readonly why: string | null;
  readonly options: readonly CanonQuestionOption[];
  /** The answer is typed instead of picked. */
  readonly text?: { readonly placeholder: string } | undefined;
}

const CONNECT = "connect";
export const SKIP = "skip";
const MAX_TITLE = 72;
const MAX_GOAL = 120;

const oneLine = (text: string, max: number): string => {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).replace(/\s+\S*$/, "")}…`;
};

/** Titles that name a piece of work: no commands, tags, bare links or one-word leftovers. */
export function workTitles(titles: readonly string[], max = 3): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of titles) {
    const title = oneLine(raw, MAX_TITLE);
    const key = title.toLowerCase();
    if (title.length < 8 || !title.includes(" ") || seen.has(key)) continue;
    if (/^[</#[{(@~$]|^https?:|^(new|untitled) (chat|session|thread)/i.test(title)) continue;
    seen.add(key);
    out.push(title);
    if (out.length === max) break;
  }
  return out;
}

const chats = (n: number): string => `${n} ${n === 1 ? "chat" : "chats"}`;

export interface CanonQuestionsInput {
  readonly answers: CanonAnswers;
  /** Asked and answered or skipped: never asked twice. */
  readonly asked: ReadonlySet<CanonQuestionId>;
  readonly manifests: readonly OnboardingScanManifestV1[];
  /** The busiest projects, the first one is the default. */
  readonly projects: readonly { readonly slug: string; readonly name: string }[];
  /** Every computer answered: "no projects" is a fact, not "not yet". */
  readonly readingDone: boolean;
  readonly nudges: readonly SubscriptionNudge[];
  /** The person already has bots: theirs keep their plan, summary and style. */
  readonly hadBots: boolean;
}

const MORNING_TIMES: readonly MorningBriefTimeOption[] = ["08:00", "09:00", "10:00"];

/** What is still worth asking, in order. Their own work first, the basics after it. */
export function canonQuestions(input: CanonQuestionsInput): readonly CanonQuestion[] {
  const { answers, projects } = input;
  const found = new Map(rankProjects(input.manifests).map((p) => [p.slug, p] as const));
  const all: CanonQuestion[] = [];

  // Their projects are asked about once all of them are known: a list that
  // grows under the person's hand would make them pick again.
  if (input.readingDone && projects.length > 1) {
    all.push({
      id: "focus",
      prompt: "What comes first this week?",
      why: "Your busiest projects lately.",
      options: projects.map((project) => {
        const count = found.get(project.slug)?.session_count_30d ?? 0;
        return {
          id: project.slug,
          label: project.name,
          ...(count > 0 ? { hint: chats(count) } : {}),
        };
      }),
    });
  }

  // Which project it is about has to be settled first.
  const focusSettled = projects.length === 1 || input.asked.has("focus");
  const focus = projects.find((p) => p.slug === answers.focus) ?? projects[0];
  if (input.readingDone && focus && focusSettled && !input.hadBots) {
    const titles = workTitles(found.get(focus.slug)?.recent_titles ?? []);
    if (titles.length > 1) {
      all.push({
        id: "first",
        prompt: `Where should Uno pick up in ${focus.name}?`,
        why: "From your latest chats.",
        options: titles.map((title) => ({ id: title, label: title })),
      });
    }
  }

  for (const nudge of input.nudges) {
    all.push({
      id: `connect:${nudge.family}`,
      prompt: `Let your bots use ${nudge.title} too.`,
      why: `You ran ${nudge.agentName} ${nudge.sessions30d} times this month.`,
      options: [{ id: CONNECT, label: `Connect ${nudge.title}` }],
    });
  }

  if (!input.hadBots) {
    if (input.readingDone && projects.length === 0) {
      all.push({
        id: "goal",
        prompt: "What would you like off your plate this week?",
        why: "Uno starts your plan with it.",
        options: [],
        text: { placeholder: "In a few words" },
      });
    }
    all.push(
      {
        id: "morning",
        prompt: "When do you want your morning summary?",
        why: "What got done overnight and what waits for you.",
        options: [
          ...MORNING_TIMES.map((time) => ({ id: time, label: time.replace(/^0/, "") })),
          { id: "off", label: "No summary" },
        ],
      },
      {
        id: "replies",
        prompt: "How should your bots answer you?",
        why: null,
        options: [
          { id: "brief", label: "Short, the answer first" },
          { id: "detailed", label: "In detail, with the reasons" },
        ],
      },
    );
  }
  return all.filter((question) => !input.asked.has(question.id));
}

/** The answers with one more in them. A skip leaves the default. */
export function withAnswer(
  answers: CanonAnswers,
  question: CanonQuestionId,
  value: string,
): CanonAnswers {
  const text = value.trim();
  if (value === SKIP || !text) return answers;
  switch (question) {
    case "focus":
      // A chat picked in another project is no longer what comes first.
      return { ...answers, focus: text, first: undefined };
    case "first":
      return { ...answers, first: oneLine(text, MAX_TITLE) };
    case "goal":
      return { ...answers, goal: oneLine(text, MAX_GOAL) };
    case "morning":
      return text === "off" || MORNING_TIMES.some((time) => time === text)
        ? { ...answers, morning: text as MorningBriefTimeOption }
        : answers;
    case "replies":
      return text === "brief" || text === "detailed" ? { ...answers, replies: text } : answers;
    default:
      return answers;
  }
}

/** The answer asks to connect a subscription: which one. */
export function familyToConnect(question: CanonQuestionId, value: string): CanonAiFamily | null {
  return question.startsWith("connect:") && value === CONNECT
    ? (question.slice("connect:".length) as CanonAiFamily)
    : null;
}

// ── The answers in the bots ──────────────────────────────────────────────────

const MORNING_NAME = /morning|daily (brief|summary)|утр|сводк/i;
const REPLY_LENGTH = /\b(short|brief|concise|detailed|to-the-point)\b|кратк|коротк|подробн/i;

function morningSchedule(
  current: OnboardingProposedSchedule | undefined,
  time: MorningBriefTimeOption,
  timezone: string,
): OnboardingProposedSchedule {
  return {
    name: current?.name ?? "Morning Brief",
    cron: morningBriefToUtcCron(time),
    timezone,
    label: `Daily at ${time}`,
    prompt:
      current?.prompt ??
      "Write a short morning summary: what got done overnight, what is waiting for a decision in Review, and the top priorities for today. If there is no news, stay silent.",
    quiet_when_empty: current?.quiet_when_empty ?? true,
    enabled: true,
  };
}

/**
 * The bots are drawn while the person is still answering: an answer that came
 * later is put into the draft here, so the screens and the launch never show
 * or do something the person has just decided otherwise.
 */
export function withAnswersInBots(
  proposal: OnboardingProposalV1,
  answers: Pick<CanonAnswers, "morning" | "replies">,
  timezone: string,
): OnboardingProposalV1 {
  const { morning, replies } = answers;
  if (!morning && !replies) return proposal;
  return {
    ...proposal,
    bots: proposal.bots.map((bot) => {
      if (!bot.is_main) return bot;
      const mine = bot.starter_schedules.find((one) => MORNING_NAME.test(one.name));
      const others = bot.starter_schedules.filter((one) => one !== mine);
      const replyFact: OnboardingProposedMemoryFact | null = replies
        ? {
            scope: "bot",
            kind: "preference",
            text:
              replies === "detailed"
                ? "Prefers detailed breakdowns with reasoning."
                : "Prefers short, to-the-point answers: the result first, details on request.",
          }
        : null;
      return {
        ...bot,
        ...(morning
          ? {
              starter_schedules:
                morning === "off" ? others : [morningSchedule(mine, morning, timezone), ...others],
            }
          : {}),
        ...(replyFact
          ? {
              initial_memory_facts: [
                ...bot.initial_memory_facts.filter(
                  (fact) => fact.kind !== "preference" || !REPLY_LENGTH.test(fact.text),
                ),
                replyFact,
              ],
            }
          : {}),
      };
    }),
  };
}

// ── What is on the screen while the space is set up ──────────────────────────

/** Read the first screen in peace: nothing is asked sooner. */
export const INTRO_MS = 2_800;
/** The first question waits this long for one made from their own work. */
export const INTRO_MAX_MS = 7_000;
/** "Your space is ready." stays this long before the bots come. */
export const READY_MS = 1_500;

export type SetupScreen =
  | { readonly kind: "problem" }
  | { readonly kind: "intro" }
  | { readonly kind: "question"; readonly question: CanonQuestion }
  | { readonly kind: "waiting" }
  | { readonly kind: "ready" };

export function setupScreen(input: {
  /** Nothing goes on without the person: Try again or Continue without it. */
  readonly blocked: boolean;
  readonly introDone: boolean;
  readonly question: CanonQuestion | null;
  readonly ready: boolean;
}): SetupScreen {
  if (input.blocked) return { kind: "problem" };
  if (!input.introDone) return { kind: "intro" };
  if (input.question) return { kind: "question", question: input.question };
  return { kind: input.ready ? "ready" : "waiting" };
}

// ── The quiet line at the bottom ─────────────────────────────────────────────

export interface SetupFinds {
  /** What was really found so far: "214 chats", "4 projects". */
  readonly found: readonly string[];
  /** What is going on right now; null once the bots are ready or a problem is on the screen. */
  readonly now: string | null;
}

export function setupFinds(input: {
  readonly manifests: readonly OnboardingScanManifestV1[];
  readonly phases: readonly CanonPhase[];
}): SetupFinds {
  // The same count the next screen names (`teamLead`), so the number never changes its mind.
  const ranked = rankProjects(input.manifests);
  const read = ranked.reduce((sum, one) => sum + one.session_count_30d, 0);
  const projects = ranked.length;
  const running = input.phases.find((phase) => phase.state === "running");
  return {
    found: [
      ...(read > 0 ? [chats(read)] : []),
      ...(projects > 0 ? [`${projects} ${projects === 1 ? "project" : "projects"}`] : []),
    ],
    now: running?.title ?? null,
  };
}
