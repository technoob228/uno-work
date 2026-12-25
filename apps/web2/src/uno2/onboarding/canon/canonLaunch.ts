/**
 * Launch after Review: create the bots, projects (Unigit autosync, no
 * secrets), first dialog and starting workspace from the proposal, then
 * carry the person's agent setup (rules, skills, connections, memory) and
 * their quiz answers into the bots it created. Both parts are additive and
 * journaled, so Retry continues where it stopped. A bot the person already had
 * gets only the projects they saw and left on, nothing else.
 *
 * @module uno2/onboarding/canon/canonLaunch
 */
import type { KeysAnswer } from "../../../projectKeys/keysDraft";
import type { SetupComputers } from "../newBotComputers";
import { withFirstDesk } from "./canonFirstDesk";
import {
  applyMagicImport,
  type ImportRowId,
  type MagicImportClient,
  type UndoStorage,
  type WorkingStyle,
} from "../magic/importPlan";
import type { OnboardingProfileV1, SetupScanV1 } from "../magic/setupScanTypes";
import {
  applyOnboardingProposal,
  type ApplyOnboardingProposalResult,
  type OnboardingApplyDeps,
  type OnboardingApplyProgress,
  type OnboardingReviewSelections,
} from "../onboardingApply";
import type {
  OnboardingProposalV1,
  OnboardingQuizAnswers,
  OnboardingScanManifestV1,
} from "../onboardingContract";
import { joinNames } from "../teamDesign";

/** What the agent setup brings into the bots. Work in progress and routines are the handover flow's. */
export const CANON_IMPORT_ROWS: ReadonlySet<ImportRowId> = new Set<ImportRowId>([
  "rules",
  "skills",
  "connections",
  "memory",
]);

export interface CanonLaunchInput {
  readonly proposal: OnboardingProposalV1;
  readonly selections: OnboardingReviewSelections;
  readonly quiz: OnboardingQuizAnswers;
  readonly manifests: readonly OnboardingScanManifestV1[];
  readonly rerun: boolean;
  /** The bots the person had when setup started: only the agreed projects are added to them. */
  readonly existingBotIds: readonly string[];
  /** Which keys go with each project, as ticked on the last step. */
  readonly projectKeys?: Readonly<Record<string, KeysAnswer>> | undefined;
  /** What new bots may use, as the last step showed it. */
  readonly computers?: SetupComputers | undefined;
  readonly onProgress?: (progress: OnboardingApplyProgress) => void;
  readonly applyDeps: OnboardingApplyDeps;
  readonly setupImport: {
    readonly client: MagicImportClient;
    readonly undo: UndoStorage;
    readonly scan: SetupScanV1 | null;
    readonly profile: OnboardingProfileV1 | null;
    readonly style: WorkingStyle;
    /** Proposal bot to put right after the main one (the week's focus). */
    readonly focusTempId?: string | undefined;
  };
  /** Test seams. */
  readonly apply?: typeof applyOnboardingProposal;
  readonly importSetup?: typeof applyMagicImport;
}

export interface CanonLaunchResult {
  readonly apply: ApplyOnboardingProposalResult;
  /** Things that didn't carry over; launch still goes on. */
  readonly importWarnings: readonly string[];
}

/** What Start says when it isn't done: which bot is short of what, when that is it. */
export function unfinishedStartText(
  apply: Pick<ApplyOnboardingProposalResult, "missedProjects">,
): string {
  const [first, ...others] = apply.missedProjects;
  if (!first) return "Some setup steps didn’t finish. Try again to complete them.";
  const what = others.length === 0 ? joinNames(first.projects) : "their projects";
  const them = others.length === 0 && first.projects.length === 1 ? "it" : "them";
  return `${joinNames(apply.missedProjects.map((miss) => miss.botName))} didn’t get ${what}. Try again, or remove ${them} on the Bots step.`;
}

export async function launchCanonWorkspace(input: CanonLaunchInput): Promise<CanonLaunchResult> {
  const apply = input.apply ?? applyOnboardingProposal;
  const result = await apply({
    proposal: withFirstDesk(input.proposal, input.selections, input.quiz),
    selections: input.selections,
    quiz: input.quiz,
    manifests: input.manifests,
    rerun: input.rerun,
    keepBotIds: new Set(input.existingBotIds),
    projectKeys: input.projectKeys,
    computers: input.computers,
    ...(input.onProgress ? { onProgress: input.onProgress } : {}),
    deps: input.applyDeps,
  });
  if (!result.completed || !result.mainBotId) {
    return { apply: result, importWarnings: [] };
  }

  const focusBotId = input.setupImport.focusTempId
    ? result.botIdByTempId[input.setupImport.focusTempId]
    : undefined;
  try {
    const imported = await (input.importSetup ?? applyMagicImport)({
      client: input.setupImport.client,
      undo: input.setupImport.undo,
      mainBotId: result.mainBotId,
      createdBotIds: result.createdBotIds,
      keepBotIds: new Set(result.keptBotIds),
      ...(focusBotId ? { focusBotId } : {}),
      enabled: CANON_IMPORT_ROWS,
      scan: input.setupImport.scan,
      profile: input.setupImport.profile,
      style: input.setupImport.style,
    });
    return { apply: result, importWarnings: imported.warnings };
  } catch (error) {
    // The workspace is up; a missing rule never blocks the first dialog.
    return {
      apply: result,
      importWarnings: [error instanceof Error ? error.message : String(error)],
    };
  }
}
