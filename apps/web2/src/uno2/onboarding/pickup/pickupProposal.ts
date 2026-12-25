/**
 * The pickup plan as a setup proposal, so the bots are made by the same
 * applier as in every setup: journaled, never twice, never over a bot the
 * person has. Only the team differs, and nothing is written about the person
 * that they didn't say: no preferences nobody asked them for, no starter plan.
 *
 * Pure. Tested in pickupProposal.test.ts, and with the applier in pickupStart.test.ts.
 *
 * @module uno2/onboarding/pickup/pickupProposal
 */
import {
  buildFallbackOnboardingProposal,
  createDefaultQuizAnswers,
  type OnboardingConnectedAiSourceRef,
  type OnboardingConnectedEnvRef,
  type OnboardingProposalV1,
  type OnboardingProposedBot,
  type OnboardingQuizAnswers,
  type OnboardingScanManifestV1,
  resolveConnectedEnvBotHandId,
} from "../onboardingContract";
import type { BotExtension, ExistingBotRef } from "../teamDesign";
import type { PickupBot, PickupPlan, PickupProject } from "./pickupPlan";

export const projectKey = (project: Pick<PickupProject, "computerId" | "path">): string =>
  `${project.computerId}::${project.path}`;

/** The projects that go to the cloud unless the person keeps them out. */
export const projectsToSync = (plan: PickupPlan): readonly PickupProject[] =>
  plan.projects.filter((project) => project.canSync);

/** What the bots talk in: the language most of the person's chats are in, else of their browser. */
export function pickupLanguage(
  plan: PickupPlan,
  browser: string = globalThis.navigator?.language ?? "",
): "ru" | "en" {
  // What they asked for says more than a title: agents like to name a chat in English.
  const chats = plan.bots.flatMap((bot) =>
    bot.chats.map((chat) => `${chat.title} ${chat.goal ?? ""}`),
  );
  const russian = chats.filter((words) => /[а-яё]/i.test(words)).length;
  const others = chats.length - russian;
  if (russian === others) return /^ru\b/i.test(browser) ? "ru" : "en";
  return russian > others ? "ru" : "en";
}

/** No question is asked: a short morning summary at nine, said on the screen and by the bot. */
export const MORNING = "09:00";

export function pickupQuiz(lang: "ru" | "en"): OnboardingQuizAnswers {
  return {
    ...createDefaultQuizAnswers(),
    morning_brief_time: MORNING,
    enable_morning_brief: true,
    team_split: "auto",
    lang,
  };
}

export interface PickupProposalInput {
  readonly plan: PickupPlan;
  readonly quiz: OnboardingQuizAnswers;
  readonly manifests: readonly OnboardingScanManifestV1[];
  readonly connectedAiSources: readonly OnboardingConnectedAiSourceRef[];
  readonly connectedEnvironments: readonly OnboardingConnectedEnvRef[];
  readonly connectedConnectors: readonly string[];
  readonly existingBots: readonly ExistingBotRef[];
}

export function pickupProposal(input: PickupProposalInput): OnboardingProposalV1 {
  const { plan, existingBots } = input;
  const base = buildFallbackOnboardingProposal({
    manifests: input.manifests,
    quiz: input.quiz,
    connected_ai_sources: input.connectedAiSources,
    connected_environments: input.connectedEnvironments,
    connected_connectors: input.connectedConnectors,
    existing_bot_ids: existingBots.map((bot) => bot.id),
    existing_bots: existingBots,
  });
  const template = base.bots.find((bot) => bot.is_main)!;
  const hasGitHub = input.connectedConnectors.includes("github");
  const handOf = new Map(
    input.connectedEnvironments.map((env) => [env.id, resolveConnectedEnvBotHandId(env)] as const),
  );
  /** A project's bot gets the computers its project is on, not all of them. */
  const handsOf = (bot: PickupBot): readonly string[] => [
    ...new Set([
      "ephemeral",
      ...plan.projects
        .filter((project) => bot.projects.includes(project.slug))
        .flatMap((project) => handOf.get(project.computerId) ?? []),
    ]),
  ];

  const fresh = plan.bots.filter((bot) => bot.botId === null && !bot.isMain);
  const planned = plan.bots.find((bot) => bot.isMain)!;
  const main: OnboardingProposedBot = {
    ...template,
    ...(planned.botId === null
      ? {
          name: planned.name,
          emoji: planned.emoji,
          projects: [...new Set(plan.projects.map((project) => project.slug))],
        }
      : {}),
    role:
      fresh.length > 0 || existingBots.length > 0
        ? "Takes any task, keeps track and hands work to the others"
        : "Takes any task and keeps track of it",
    recommended_shortcut: null,
    initial_memory_facts: [],
  };
  const specialists = fresh.map(
    (bot): OnboardingProposedBot => ({
      ...template,
      temp_id: bot.key,
      is_main: false,
      name: bot.name,
      emoji: bot.emoji,
      role: `Runs ${bot.name}`,
      instruction: `You run the project “${bot.name}”: its chats, its tasks, its results. Do the work yourself and come to the person only with what they have to decide. Ask for a password or a key only when the work needs it.`,
      duties: [`Do the tasks in ${bot.name}`, "Report what changed in plain words"],
      projects: bot.projects,
      allowed_computers: handsOf(bot),
      connectors: hasGitHub ? ["github"] : [],
      recommended_shortcut: null,
      starter_schedules: [],
      initial_memory_facts: [],
    }),
  );

  const extensions = plan.bots.flatMap((bot): BotExtension[] => {
    const had = existingBots.find((one) => one.id === bot.botId);
    if (!had || bot.projects.length === 0) return [];
    const projects = bot.projects.filter((slug) => !had.projects.includes(slug));
    if (projects.length === 0 || had.projects.includes("*")) return [];
    return [
      {
        bot_id: had.id,
        name: had.name,
        had: had.projects,
        projects,
        why: bot.isMain ? "main" : "product",
      },
    ];
  });

  const { bot_extensions: _designed, ...rest } = base;
  return {
    ...rest,
    projects: projectsToSync(plan).map((project) => ({
      slug: project.slug,
      name: project.title,
      environment_id: project.computerId,
      path: project.path,
      auto_unigit: true,
      secrets_deferred: true,
      reason: "You work in it",
    })),
    bots: [main, ...specialists],
    ...(extensions.length > 0 ? { bot_extensions: extensions } : {}),
    // Every project has its bot in the sidebar: a pin beside it would say it twice. The
    // sidebar itself stays as it is, nobody asked for another one.
    workspace_ui: { pinned_items: [], starter_widgets: [] },
  };
}
