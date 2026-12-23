import { describe, expect, it, vi } from "vitest";

import type { applyMagicImport, MagicImportClient, UndoStorage } from "../magic/importPlan";
import {
  type applyOnboardingProposal,
  type ApplyOnboardingProposalResult,
  buildInitialReviewSelections,
} from "../onboardingApply";
import { buildFallbackOnboardingProposal, createDefaultQuizAnswers } from "../onboardingContract";
import { CANON_IMPORT_ROWS, launchCanonWorkspace, unfinishedStartText } from "./canonLaunch";

const proposal = buildFallbackOnboardingProposal({
  manifests: [],
  quiz: createDefaultQuizAnswers(),
  connected_ai_sources: [],
  connected_environments: [],
  connected_connectors: [],
  existing_bot_ids: [],
});

const applied = (
  patch: Partial<ApplyOnboardingProposalResult> = {},
): ApplyOnboardingProposalResult => ({
  completed: true,
  mainBotId: "bot-main",
  starterDocId: "doc-1",
  widgetDocId: null,
  createdBotIds: ["bot-main", "bot-code"],
  keptBotIds: [],
  extendedBotIds: [],
  missedProjects: [],
  botIdByTempId: { main: "bot-main", code: "bot-code" },
  syncedProjectCount: 2,
  skippedProjects: [],
  skippedBots: [],
  warnings: [],
  journal: {} as ApplyOnboardingProposalResult["journal"],
  ...patch,
});

const undo: UndoStorage = {
  load: () => null,
  save: () => undefined,
  clear: () => undefined,
} as unknown as UndoStorage;
const style = { reach: "here", freedom: "forks", languageName: "English" } as const;

function input(over: Partial<Parameters<typeof launchCanonWorkspace>[0]> = {}) {
  return {
    proposal,
    selections: buildInitialReviewSelections(proposal),
    quiz: createDefaultQuizAnswers(),
    manifests: [],
    rerun: false,
    existingBotIds: [],
    applyDeps: {},
    setupImport: {
      client: {} as MagicImportClient,
      undo,
      scan: null,
      profile: null,
      style,
      focusTempId: "code",
    },
    ...over,
  };
}

describe("launchCanonWorkspace", () => {
  it("creates the workspace, then brings the agent setup into the bots it created", async () => {
    const apply = vi.fn(async () => applied());
    const importSetup = vi.fn(async () => ({
      journal: {},
      warnings: [],
      rulesReachBots: true,
    })) as unknown as typeof applyMagicImport;
    const out = await launchCanonWorkspace(input({ apply, importSetup }));
    expect(out.apply.mainBotId).toBe("bot-main");
    expect(importSetup).toHaveBeenCalledWith(
      expect.objectContaining({
        mainBotId: "bot-main",
        createdBotIds: ["bot-main", "bot-code"],
        focusBotId: "bot-code",
        enabled: CANON_IMPORT_ROWS,
        style,
      }),
    );
    expect([...CANON_IMPORT_ROWS].toSorted()).toEqual(["connections", "memory", "rules", "skills"]);
  });

  it("the bots that stay as they are get nothing from the import either", async () => {
    const apply = vi.fn(async (_: Parameters<typeof applyOnboardingProposal>[0]) =>
      applied({ keptBotIds: ["bot-main"] }),
    );
    const importSetup = vi.fn(async (_: Parameters<typeof applyMagicImport>[0]) => ({
      journal: { schema_version: 1 as const, created_at: "", entries: [] },
      warnings: [],
      rulesReachBots: true,
    }));
    await launchCanonWorkspace(
      input({ apply, importSetup, existingBotIds: ["bot-main", "bot-half"] }),
    );
    expect(apply.mock.calls[0]![0].keepBotIds).toEqual(new Set(["bot-main", "bot-half"]));
    // Which of them stay is decided by the account's setup journal, not by the screen.
    expect(importSetup.mock.calls[0]![0].keepBotIds).toEqual(new Set(["bot-main"]));
  });

  it("an unfinished apply doesn't import anything (Retry continues it)", async () => {
    const importSetup = vi.fn() as unknown as typeof applyMagicImport;
    const out = await launchCanonWorkspace(
      input({ apply: vi.fn(async () => applied({ completed: false })), importSetup }),
    );
    expect(out.apply.completed).toBe(false);
    expect(importSetup).not.toHaveBeenCalled();
  });

  it("a failed import never blocks the launch", async () => {
    const importSetup = vi.fn(async () => {
      throw new Error("bots service down");
    }) as unknown as typeof applyMagicImport;
    const out = await launchCanonWorkspace(
      input({ apply: vi.fn(async () => applied()), importSetup }),
    );
    expect(out.apply.completed).toBe(true);
    expect(out.importWarnings).toEqual(["bots service down"]);
  });
});

describe("unfinishedStartText", () => {
  it("names the bot and the project it didn't get", () => {
    expect(
      unfinishedStartText({ missedProjects: [{ botName: "Shop", projects: ["shop-api", "blog"] }] }),
    ).toBe("Shop didn’t get shop-api and blog. Try again, or remove them on the Bots step.");
    expect(
      unfinishedStartText({
        missedProjects: [
          { botName: "Shop", projects: ["shop-api"] },
          { botName: "Pilot", projects: ["garden"] },
        ],
      }),
    ).toBe("Shop and Pilot didn’t get their projects. Try again, or remove them on the Bots step.");
    expect(
      unfinishedStartText({ missedProjects: [{ botName: "Shop", projects: ["shop-api"] }] }),
    ).toBe("Shop didn’t get shop-api. Try again, or remove it on the Bots step.");
    expect(unfinishedStartText({ missedProjects: [] })).toBe(
      "Some setup steps didn’t finish. Try again to complete them.",
    );
  });
});
