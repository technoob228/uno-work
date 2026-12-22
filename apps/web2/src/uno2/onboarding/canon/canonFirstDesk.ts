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
  onboardingProjectSelectionKey,
  weekWidgetHtml,
  welcomeCardHtml,
  type OnboardingProposalV1,
  type OnboardingQuizAnswers,
} from "../onboardingContract";

export const STARTER_DOC_TITLE = "Weekly plan";
const WEEK_WIDGET_TITLE = "This week";
const WELCOME_TEXT =
  "Your workspace is ready, and your weekly plan is open on the right. Pick a quick step below or tell me where to start.";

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
  // A project stays in the plan while a kept bot sees it or it moves to the cloud.
  const seen = new Set(
    proposal.bots.flatMap((bot) => {
      const kept = selections.bots[bot.temp_id];
      return kept?.included === false ? [] : (kept?.projects ?? bot.projects);
    }),
  );
  const projects = proposal.projects.filter(
    (project) =>
      seen.has(project.slug) ||
      selections.projectAutoUnigit[onboardingProjectSelectionKey(project)] === true,
  );
  const keptPaths = new Set(projects.map((project) => project.path));
  const outPaths = new Set(
    proposal.projects.map((project) => project.path).filter((path) => !keptPaths.has(path)),
  );
  const goal = quiz.weekly_goal?.trim() ?? "";
  const brief = quiz.enable_morning_brief && quiz.morning_brief_time !== "off";
  const content = [
    `# ${STARTER_DOC_TITLE}`,
    ...(goal ? ["", `**Most important:** ${goal}`] : []),
    "",
    "## Bots",
    ...bots.map((bot) => `- **${bot.name}**: ${bot.role}`),
    ...(projects.length > 0
      ? ["", "## Projects", ...projects.map((project) => `- ${project.name}`)]
      : []),
    ...(brief ? ["", `Morning brief: every day at ${quiz.morning_brief_time}.`] : []),
  ].join("\n");

  const { first_dialog: dialog, workspace_ui: ui } = proposal;
  return {
    ...proposal,
    workspace_ui: {
      ...ui,
      pinned_items: ui.pinned_items.filter((pin) => !pin.path || !outPaths.has(pin.path)),
      starter_widgets: ui.starter_widgets.map((widget) =>
        // Whoever wrote it: a page from the model may name bots the person took out.
        widget.html_doc
          ? {
              ...widget,
              label: WEEK_WIDGET_TITLE,
              html_doc: {
                ...widget.html_doc,
                title: WEEK_WIDGET_TITLE,
                html: weekWidgetHtml(goal),
              },
            }
          : widget,
      ),
    },
    first_dialog: {
      ...dialog,
      starter_doc: { ...dialog.starter_doc, title: STARTER_DOC_TITLE, kind: "markdown", content },
      welcome_message: {
        text: WELCOME_TEXT,
        html_block: {
          ...dialog.welcome_message.html_block,
          title: "Workspace overview",
          html: welcomeCardHtml(bots, goal),
        },
      },
    },
  };
}
