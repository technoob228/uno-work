import { describe, expect, it } from "vitest";

import {
  buildFallbackOnboardingProposal,
  createDefaultQuizAnswers,
  type OnboardingScanManifestV1,
} from "../onboardingContract";
import type { SubscriptionNudge } from "./canonFlow";
import {
  type CanonQuestionId,
  canonQuestions,
  type CanonQuestionsInput,
  familyToConnect,
  setupFinds,
  setupScreen,
  SKIP,
  withAnswer,
  withAnswersInBots,
  workTitles,
} from "./canonQuestions";

const manifest = (
  projects: readonly { slug: string; sessions: number; titles?: readonly string[] }[],
): OnboardingScanManifestV1 => ({
  schema_version: 1,
  environment_id: "mac",
  environment_label: "Mac",
  environment_kind: "mac",
  home_dir: "/Users/alex",
  scanned_at: "2026-12-23T10:00:00Z",
  duration_ms: 10,
  provider_usage: [],
  recent_sessions: [],
  projects: projects.map((one) => ({
    slug: one.slug,
    name: one.slug,
    path: `~/projects/${one.slug}`,
    auto_sync_eligible: true,
    session_count_30d: one.sessions,
    session_count_14d: one.sessions,
    recent_titles: [...(one.titles ?? [])],
    git_remote: null,
    stack_hints: [],
    recent_commits: [],
    readme_excerpt: null,
  })),
  scan_audit: {
    roots_checked: [],
    session_files_peeked: 0,
    project_dirs_inspected: 0,
    sensitive_files_skipped: 0,
    secrets_redacted_count: 0,
    payload_bytes: 0,
  },
});

const MANIFESTS = [
  manifest([
    { slug: "shop", sessions: 41, titles: ["Finish the checkout page", "Speed up search"] },
    { slug: "billing", sessions: 23, titles: ["Retry failed invoices", "Add yearly plans"] },
  ]),
];

const codex: SubscriptionNudge = {
  family: "chatgpt",
  title: "ChatGPT",
  agentName: "Codex",
  sessions30d: 38,
};

const ask = (patch: Partial<CanonQuestionsInput> = {}) =>
  canonQuestions({
    answers: {},
    asked: new Set(),
    manifests: MANIFESTS,
    projects: [
      { slug: "shop", name: "shop" },
      { slug: "billing", name: "billing" },
    ],
    readingDone: true,
    nudges: [],
    hadBots: false,
    ...patch,
  });
const ids = (patch?: Partial<CanonQuestionsInput>) => ask(patch).map((one) => one.id);

describe("questions while the space is being set up", () => {
  it("come from the person's own work first, the basics after it", () => {
    expect(ids({ nudges: [codex] })).toEqual(["focus", "connect:chatgpt", "morning", "replies"]);
    expect(ask()[0]).toMatchObject({
      options: [
        { id: "shop", hint: "41 chats" },
        { id: "billing", hint: "23 chats" },
      ],
    });
  });

  it("the next one is about the project just picked", () => {
    const asked = new Set<CanonQuestionId>(["focus"]);
    const first = ask({ asked, answers: { focus: "billing" } })[0]!;
    expect(first.id).toBe("first");
    expect(first.prompt).toContain("billing");
    expect(first.options.map((one) => one.label)).toEqual([
      "Retry failed invoices",
      "Add yearly plans",
    ]);
  });

  it("nothing about projects until all of them are read", () => {
    expect(ids({ readingDone: false })).toEqual(["morning", "replies"]);
    expect(ids({ readingDone: false, projects: [] })).toEqual(["morning", "replies"]);
  });

  it("nothing was found: what they want done, in their own words", () => {
    const found = ask({ manifests: [], projects: [] });
    expect(found.map((one) => one.id)).toEqual(["goal", "morning", "replies"]);
    expect(found[0]!.text).toBeDefined();
  });

  it("with bots of their own only what is new is asked", () => {
    expect(ids({ hadBots: true, nudges: [codex] })).toEqual(["focus", "connect:chatgpt"]);
  });

  it("nothing is asked twice, answered or skipped", () => {
    const all = new Set<CanonQuestionId>(["focus", "first", "morning", "replies"]);
    expect(ids({ asked: all })).toEqual([]);
  });

  it("never asks how much bots may do", () => {
    const words = JSON.stringify(ask({ nudges: [codex] })).toLowerCase();
    expect(words).not.toMatch(/permission|autonom|freedom|allow|mode\b/);
  });
});

describe("answers", () => {
  it("a skip changes nothing, another project drops the chat picked in the first", () => {
    const answers = { focus: "shop", first: "Speed up search" };
    expect(withAnswer(answers, "morning", SKIP)).toBe(answers);
    expect(withAnswer(answers, "focus", "billing")).toEqual({ focus: "billing", first: undefined });
    expect(withAnswer({}, "goal", "  Answer \n my mail ")).toEqual({ goal: "Answer my mail" });
    expect(withAnswer({}, "morning", "03:00")).toEqual({});
  });

  it("only Connect opens the sign-in", () => {
    expect(familyToConnect("connect:chatgpt", "connect")).toBe("chatgpt");
    expect(familyToConnect("connect:chatgpt", SKIP)).toBeNull();
    expect(familyToConnect("focus", "connect")).toBeNull();
  });

  it("titles that name no work are left out", () => {
    expect(
      workTitles([
        "/clear now please",
        "<command-name>x y</command-name>",
        "hi",
        "New chat",
        "Fix the login page",
        "fix the login page",
        "https://a.b c",
      ]),
    ).toEqual(["Fix the login page"]);
  });
});

describe("answers in bots that are drawn already", () => {
  const proposal = buildFallbackOnboardingProposal({
    manifests: MANIFESTS,
    quiz: createDefaultQuizAnswers(),
    connected_ai_sources: [],
    connected_environments: [],
    connected_connectors: [],
    existing_bot_ids: [],
    existing_bots: [],
  });
  const main = (from: typeof proposal) => from.bots.find((bot) => bot.is_main)!;

  it("no answer: the same proposal", () => {
    expect(withAnswersInBots(proposal, { }, "UTC")).toBe(proposal);
  });

  it("the summary comes at the hour picked, once, or not at all", () => {
    const nine = main(withAnswersInBots(proposal, { morning: "10:00" }, "UTC"));
    expect(nine.starter_schedules.filter((one) => /morning/i.test(one.name))).toHaveLength(1);
    expect(nine.starter_schedules[0]!.label).toBe("Daily at 10:00");
    const none = main(withAnswersInBots(proposal, { morning: "off" }, "UTC"));
    expect(none.starter_schedules.some((one) => /morning/i.test(one.name))).toBe(false);
  });

  it("how to answer replaces what was drafted, never says both", () => {
    const facts = main(withAnswersInBots(proposal, { replies: "detailed" }, "UTC"))
      .initial_memory_facts.filter((fact) => fact.kind === "preference")
      .map((fact) => fact.text);
    expect(facts.filter((text) => /detailed/i.test(text))).toHaveLength(1);
    expect(facts.some((text) => /short, to-the-point/i.test(text))).toBe(false);
  });
});

describe("what is on the screen", () => {
  const question = ask()[0]!;
  it("a problem waits for the person, else hello, questions, then the bots", () => {
    const base = { blocked: false, introDone: true, question: null, ready: false };
    expect(setupScreen({ ...base, blocked: true, question }).kind).toBe("problem");
    expect(setupScreen({ ...base, introDone: false, question }).kind).toBe("intro");
    expect(setupScreen({ ...base, question, ready: true }).kind).toBe("question");
    expect(setupScreen(base).kind).toBe("waiting");
    expect(setupScreen({ ...base, ready: true }).kind).toBe("ready");
  });

  it("the quiet line counts only what was really found", () => {
    expect(
      setupFinds({
        manifests: MANIFESTS,
        phases: [
          { id: "a", title: "Reading", state: "done" },
          { id: "b", title: "Drawing your bots", state: "running" },
        ] as never,
      }),
    ).toEqual({ found: ["64 chats", "2 projects"], now: "Drawing your bots" });
    expect(setupFinds({ manifests: [], phases: [] })).toEqual({ found: [], now: null });
  });
});
