/**
 * What the person sees first after "Create": the starter plan, the welcome
 * card and the "This week" widget. They are written at launch from what the
 * person kept and answered, not from the first draft of the team: a bot taken
 * out or an answer given later must not be contradicted by the first page.
 *
 * @module uno2/onboarding/canon/canonFirstDesk
 */
import type { OnboardingReviewSelections } from "../onboardingApply";
import {
  weekWidgetHtml,
  welcomeCardHtml,
  type OnboardingProposalV1,
  type OnboardingQuizAnswers,
} from "../onboardingContract";

export const STARTER_DOC_TITLE = "Weekly plan";

export function withFirstDesk(
  proposal: OnboardingProposalV1,
  selections: OnboardingReviewSelections,
  quiz: Pick<OnboardingQuizAnswers, "weekly_goal" | "enable_morning_brief" | "morning_brief_time">,
): OnboardingProposalV1 {
  const bots = proposal.bots.flatMap((bot) => {
    const kept = selections.bots[bot.temp_id];
    if (kept?.included === false) return [];
    return [{ name: kept?.name.trim() || bot.name, role: kept?.role.trim() || bot.role }];
  });
  const goal = quiz.weekly_goal?.trim() ?? "";
  const brief = quiz.enable_morning_brief && quiz.morning_brief_time !== "off";
  const content = [
    `# ${STARTER_DOC_TITLE}`,
    ...(goal ? ["", `**Most important:** ${goal}`] : []),
    "",
    "## Bots",
    ...bots.map((bot) => `- **${bot.name}**: ${bot.role}`),
    ...(proposal.projects.length > 0
      ? ["", "## Projects", ...proposal.projects.map((project) => `- ${project.name}`)]
      : []),
    ...(brief ? ["", `Morning brief: every day at ${quiz.morning_brief_time}.`] : []),
  ].join("\n");

  const { first_dialog: dialog, workspace_ui: ui } = proposal;
  return {
    ...proposal,
    workspace_ui: {
      ...ui,
      starter_widgets: ui.starter_widgets.map((widget) =>
        widget.html_doc?.key === "weekly-pulse-widget"
          ? { ...widget, html_doc: { ...widget.html_doc, html: weekWidgetHtml(goal) } }
          : widget,
      ),
    },
    first_dialog: {
      ...dialog,
      starter_doc: { ...dialog.starter_doc, title: STARTER_DOC_TITLE, kind: "markdown", content },
      welcome_message: {
        ...dialog.welcome_message,
        html_block: { ...dialog.welcome_message.html_block, html: welcomeCardHtml(bots, goal) },
      },
    },
  };
}
