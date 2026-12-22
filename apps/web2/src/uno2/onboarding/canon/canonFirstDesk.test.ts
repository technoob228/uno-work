import { describe, expect, it } from "vitest";

import { buildInitialReviewSelections } from "../onboardingApply";
import { buildFallbackOnboardingProposal, createDefaultQuizAnswers } from "../onboardingContract";
import { withFirstDesk } from "./canonFirstDesk";

const quiz = { ...createDefaultQuizAnswers(), team_split: "auto" as const };

const proposal = buildFallbackOnboardingProposal({
  manifests: [],
  quiz,
  connected_ai_sources: [],
  connected_environments: [],
  connected_connectors: ["gmail"],
  existing_bot_ids: [],
});

describe("withFirstDesk", () => {
  it("leaves out a bot the person took out, everywhere on the first page", () => {
    const inbox = proposal.bots.find((bot) => bot.name === "Inbox")!;
    const initial = buildInitialReviewSelections(proposal);
    const selections = {
      ...initial,
      bots: {
        ...initial.bots,
        [inbox.temp_id]: { ...initial.bots[inbox.temp_id]!, included: false },
      },
    };
    const { first_dialog: dialog } = withFirstDesk(proposal, selections, quiz);
    expect(dialog.starter_doc.content).toContain("**Uno**");
    expect(dialog.starter_doc.content).not.toContain("Inbox");
    expect(dialog.welcome_message.html_block.html).not.toContain("Inbox");
  });

  it("uses the answer given after the team was designed", () => {
    const { first_dialog: dialog, workspace_ui: ui } = withFirstDesk(
      proposal,
      buildInitialReviewSelections(proposal),
      { ...quiz, weekly_goal: "storefront" },
    );
    expect(dialog.starter_doc.content).toContain("**Most important:** storefront");
    expect(dialog.welcome_message.html_block.html).toContain("storefront");
    expect(ui.starter_widgets.some((w) => w.html_doc?.html.includes("storefront"))).toBe(true);
  });

  it("says nothing the person was not asked about", () => {
    const { content } = withFirstDesk(proposal, buildInitialReviewSelections(proposal), {
      ...quiz,
      enable_morning_brief: false,
      morning_brief_time: "off",
    }).first_dialog.starter_doc;
    expect(content).not.toMatch(/quiet|focus|brief/i);
  });

  it("a bot's name never becomes code in the welcome card", () => {
    const initial = buildInitialReviewSelections(proposal);
    const main = proposal.bots[0]!.temp_id;
    const { html } = withFirstDesk(
      proposal,
      { ...initial, bots: { ...initial.bots, [main]: { ...initial.bots[main]!, name: "a');x('" } } },
      quiz,
    ).first_dialog.welcome_message.html_block;
    expect(html.match(/onclick="[^"]*"/g)?.join("")).not.toContain("x(");
  });
});
