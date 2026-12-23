import { HTML_RENDER_DEFAULT_FONTS, htmlRenderTheme } from "@t3tools/shared/htmlRender";
import { UNO_DARK_THEME_COLORS } from "@t3tools/shared/themePalettes";
import { describe, expect, it } from "vitest";

import { buildInitialReviewSelections } from "../onboardingApply";
import {
  buildFallbackOnboardingProposal,
  createDefaultQuizAnswers,
  onboardingProjectSelectionKey,
} from "../onboardingContract";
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

  it("the model's own words can't name a bot or a project the person took out", () => {
    const at = (slug: string) => ({
      slug,
      name: slug,
      environment_id: "mac",
      path: `~/${slug}`,
      auto_unigit: true,
      secrets_deferred: true as const,
      reason: "",
    });
    const byModel = {
      ...proposal,
      projects: [at("shop"), at("taken-out")],
      workspace_ui: {
        ...proposal.workspace_ui,
        pinned_items: [
          { kind: "folder" as const, label: "shop", path: "~/shop" },
          { kind: "folder" as const, label: "taken-out", path: "~/taken-out" },
        ],
        starter_widgets: [
          {
            kind: "ai_mini_widget" as const,
            label: "Inbox today",
            size: "s" as const,
            block_type: "bot-doc" as const,
            html_doc: { key: "model-widget", title: "Inbox today", html: "<p>Ask Inbox</p>" },
          },
        ],
      },
      first_dialog: {
        ...proposal.first_dialog,
        welcome_message: {
          ...proposal.first_dialog.welcome_message,
          text: "Inbox is sorting your mail in taken-out.",
        },
      },
    };
    const initial = buildInitialReviewSelections(byModel);
    const inbox = byModel.bots.find((bot) => bot.name === "Inbox")!;
    const selections = {
      ...initial,
      bots: {
        ...initial.bots,
        [inbox.temp_id]: { ...initial.bots[inbox.temp_id]!, included: false },
      },
      projectAutoUnigit: {
        ...initial.projectAutoUnigit,
        [onboardingProjectSelectionKey(byModel.projects[1]!)]: false,
      },
    };
    const desk = withFirstDesk(byModel, selections, quiz);
    const page = JSON.stringify([desk.first_dialog, desk.workspace_ui.starter_widgets]);
    expect(page).not.toContain("Inbox");
    expect(page).not.toContain("taken-out");
    expect(desk.first_dialog.starter_doc.content).toContain("- shop");
    expect(desk.workspace_ui.pinned_items.map((pin) => pin.label)).toEqual(["shop"]);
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

  // The first card used names no page theme has: dark theme showed black on black.
  it("the first pages use only the colors the page theme provides", () => {
    const { first_dialog: dialog, workspace_ui: ui } = withFirstDesk(
      proposal,
      buildInitialReviewSelections(proposal),
      { ...quiz, weekly_goal: "storefront" },
    );
    const { variables } = htmlRenderTheme(UNO_DARK_THEME_COLORS, "dark", HTML_RENDER_DEFAULT_FONTS);
    const html = [
      dialog.welcome_message.html_block.html,
      ...ui.starter_widgets.map((w) => w.html_doc?.html ?? ""),
    ].join("");
    const used = [...html.matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1]!);
    expect(used.length).toBeGreaterThan(0);
    expect(used.filter((name) => !(name in variables))).toEqual([]);
    expect(html).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  });
});
