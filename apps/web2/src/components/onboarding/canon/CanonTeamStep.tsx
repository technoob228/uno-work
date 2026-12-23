/**
 * Meet your bots: their faces, names and what each one is for. Nothing here
 * has to be set: a press on a face opens the bot up close
 * (`CanonBotDetails`). Bots the person already has are met only when
 * they get something new; the rest are named in one quiet line.
 *
 * @module components/onboarding/canon/CanonTeamStep
 */
import { type ReactNode, useState } from "react";

import { isElectron } from "../../../env";
import { cn } from "../../../lib/utils";
import type { AiPick, AiSetup, YourAiPlan } from "../../../uno2/aiSetup.logic";
import { WHAT_SETUP_READS } from "../../../uno2/onboarding/canon/canonFlow";
import type {
  OnboardingBotReviewOverride,
  OnboardingReviewSelections,
} from "../../../uno2/onboarding/onboardingApply";
import type {
  OnboardingProposalV1,
  OnboardingScanManifestV1,
} from "../../../uno2/onboarding/onboardingContract";
import {
  botReason,
  type ExistingBotRef,
  extensionReason,
  joinNames,
  newBotsIn,
  teamLead,
} from "../../../uno2/onboarding/teamDesign";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../ui/dialog";
import { NewBotsComputers, type OwnComputersGrant } from "../../uno2/OwnComputersChoice";
import { BotMonogram, TextAction } from "../../uno2/uno2Layout";
import { ScanAuditDialog } from "../v2/StepAutoSetup";
import { CanonBotDetails, CanonExtensionDetails } from "./CanonBotDetails";
import { CanonFaceRow, CanonScreen, CanonTitle, faceEntrance } from "./CanonShell";

function BotTile(props: {
  readonly index: number;
  readonly count: number;
  readonly name: string;
  readonly face: { readonly id: string; readonly emoji?: string | null };
  readonly line: string;
  /** Left out by the person: still here, one press away from coming back. */
  readonly off: boolean;
  readonly testId: string;
  readonly onOpen: () => void;
}) {
  return (
    <button
      type="button"
      onClick={props.onOpen}
      aria-label={props.off ? `${props.name}, left out` : props.name}
      aria-haspopup="dialog"
      data-testid={props.testId}
      style={faceEntrance(props.index, props.count)}
      className="uno-onb-face group flex w-36 cursor-pointer flex-col items-center rounded-2xl px-1 py-3 text-center outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring max-md:w-28"
    >
      <span
        className={cn(
          "flex flex-col items-center gap-4 transition-opacity duration-300 max-md:gap-3",
          props.off && "opacity-40",
        )}
      >
        <BotMonogram
          name={props.name}
          bot={props.face}
          size="lg"
          className="size-18 max-md:size-16 transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:scale-105"
        />
        <span className="flex flex-col items-center gap-1">
          <span className="max-w-34 truncate text-base max-md:max-w-26 font-semibold text-foreground">
            {props.name}
          </span>
          <span className="line-clamp-3 text-[0.8125rem] max-md:line-clamp-4 leading-snug text-pretty text-muted-foreground">
            {props.off ? "Left out" : props.line}
          </span>
        </span>
      </span>
    </button>
  );
}

function BotDialog(props: {
  readonly title: string;
  readonly role: string | null;
  readonly face: { readonly id: string; readonly emoji?: string | null };
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly children: ReactNode;
}) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup data-testid="team-bot-dialog">
        <DialogHeader>
          <div className="flex items-center gap-4 pr-8">
            <BotMonogram name={props.title} bot={props.face} size="lg" />
            <div className="flex min-w-0 flex-col gap-1.5">
              <DialogTitle className="truncate">{props.title}</DialogTitle>
              {props.role ? <DialogDescription>{props.role}</DialogDescription> : null}
            </div>
          </div>
        </DialogHeader>
        <DialogPanel>{props.children}</DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

export interface CanonTeamStepProps {
  readonly proposal: OnboardingProposalV1;
  readonly selections: OnboardingReviewSelections;
  readonly manifests: readonly OnboardingScanManifestV1[];
  /** The bots the person already has: kept, never shown as new. */
  readonly existingBots: readonly ExistingBotRef[];
  readonly computerLabels: Readonly<Record<string, string>>;
  /** App → its accounts: with more than one, a bot gets them all. */
  readonly connectorAccounts: Readonly<Record<string, readonly string[]>>;
  /** The person's own computers the new bots get, each with one press to take it off. */
  readonly ownComputers?: Pick<OwnComputersGrant, "computers" | "off" | "setOff"> | undefined;
  readonly accountSetup: AiSetup;
  readonly aiPlans: readonly YourAiPlan[];
  readonly modelsLoading?: boolean | undefined;
  readonly shortcutConflicts: Readonly<Record<string, readonly string[]>>;
  readonly showDesktopShortcuts?: boolean | undefined;
  readonly onUpdateBot: (tempId: string, patch: Partial<OnboardingBotReviewOverride>) => void;
  readonly onPickBotModel: (tempId: string, pick: AiPick | null) => void;
  readonly onExtendBot: (botId: string, projects: readonly string[]) => void;
}

/** Names of the projects behind the slugs, from what was read and what is proposed. */
function projectNames(props: Pick<CanonTeamStepProps, "manifests" | "proposal">) {
  const nameBySlug = new Map([
    ...props.manifests.flatMap((m) => m.projects.map((p) => [p.slug, p.name] as const)),
    ...props.proposal.projects.map((p) => [p.slug, p.name] as const),
  ]);
  return (slug: string) => nameBySlug.get(slug) ?? slug;
}

export function CanonTeamStep(props: CanonTeamStepProps) {
  const [auditOpen, setAuditOpen] = useState(false);
  // Kept while the dialog closes, so it doesn't empty on its way out.
  const [shown, setShown] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const look = (id: string) => {
    setShown(id);
    setOpen(true);
  };

  const { existingBots } = props;
  const showShortcuts = props.showDesktopShortcuts ?? isElectron;
  const bots = newBotsIn(
    props.proposal.bots,
    existingBots.map((bot) => bot.name),
  );
  const extensions = props.proposal.bot_extensions ?? [];
  const count = bots.length + extensions.length;
  const extended = new Set(extensions.map((one) => one.bot_id));
  const unchanged = existingBots.filter((bot) => !extended.has(bot.id)).map((bot) => bot.name);
  const projectName = projectNames(props);
  const conflicts = bots.some((bot) => props.shortcutConflicts[bot.temp_id]?.length);

  const shownBot = bots.find((bot) => bot.temp_id === shown);
  const shownOverride = shownBot ? props.selections.bots[shownBot.temp_id] : undefined;
  const shownExtension = extensions.find((one) => one.bot_id === shown);

  return (
    <CanonScreen testId="canon-step-review">
      <CanonTitle
        title={existingBots.length > 0 ? "Your bots." : "Meet your bots."}
        lead={
          <>
            {existingBots.length > 0 && count === 0
              ? `${joinNames(existingBots.map((bot) => bot.name))} already cover your work. Nothing to add.`
              : teamLead(props.manifests, { newBots: bots.length, extended: extensions.length })}{" "}
            {props.manifests.length > 0 ? (
              <TextAction
                onClick={() => setAuditOpen(true)}
                className="align-baseline text-[length:inherit] underline decoration-border underline-offset-4"
                data-testid="team-open-audit"
              >
                What it read
              </TextAction>
            ) : null}
          </>
        }
      />

      {count > 0 ? (
        <CanonFaceRow count={count} testId="team-bots">
          {bots.map((bot, idx) => {
            const override = props.selections.bots[bot.temp_id];
            return override ? (
              <BotTile
                key={bot.temp_id}
                index={idx}
                count={count}
                name={override.name}
                face={{ id: bot.temp_id, emoji: bot.emoji }}
                line={override.role}
                off={!bot.is_main && !override.included}
                testId={`team-bot-${bot.temp_id}`}
                onOpen={() => look(bot.temp_id)}
              />
            ) : null;
          })}
          {extensions.map((extension, idx) => {
            const gets = props.selections.extensions?.[extension.bot_id] ?? extension.projects;
            return (
              <BotTile
                key={extension.bot_id}
                index={bots.length + idx}
                count={count}
                name={extension.name}
                face={{ id: extension.bot_id, emoji: extension.emoji ?? null }}
                line={
                  gets.length > 0 ? `Also sees ${joinNames(gets.map(projectName))}` : "As it was"
                }
                off={false}
                testId={`team-bot-${extension.bot_id}`}
                onOpen={() => look(extension.bot_id)}
              />
            );
          })}
        </CanonFaceRow>
      ) : null}

      {props.ownComputers && bots.length > 0 ? (
        <NewBotsComputers grant={props.ownComputers} />
      ) : null}

      {conflicts || (unchanged.length > 0 && count > 0) ? (
        <div className="flex flex-col items-center gap-2 text-center text-[0.8125rem] text-muted-foreground">
          {conflicts ? (
            <p className="text-warning-foreground" role="status" data-testid="team-key-conflict">
              Two bots share a key. Open one to change it.
            </p>
          ) : null}
          {unchanged.length > 0 ? (
            <p data-testid="team-kept">
              {joinNames(unchanged)}{" "}
              {unchanged.length === 1 ? "stays as it is." : "stay as they are."}
            </p>
          ) : null}
        </div>
      ) : null}

      {shownBot && shownOverride ? (
        <BotDialog
          title={shownOverride.name}
          role={shownOverride.role}
          face={{ id: shownBot.temp_id, emoji: shownBot.emoji }}
          open={open}
          onOpenChange={setOpen}
        >
          <CanonBotDetails
            bot={shownBot}
            override={shownOverride}
            // The main bot's reason counts what it sees now; a project bot's says why it is offered.
            reason={botReason(
              shownBot.is_main ? { ...shownBot, projects: shownOverride.projects } : shownBot,
              props.manifests,
            )}
            projectName={projectName}
            computerName={(hand) => props.computerLabels[hand] ?? "Your computer"}
            connectorAccounts={props.connectorAccounts}
            accountSetup={props.accountSetup}
            aiPlans={props.aiPlans}
            modelsLoading={props.modelsLoading === true}
            showShortcut={showShortcuts}
            shortcutTaken={Boolean(props.shortcutConflicts[shownBot.temp_id]?.length)}
            onUpdate={(patch) => props.onUpdateBot(shownBot.temp_id, patch)}
            onPickModel={(pick) => props.onPickBotModel(shownBot.temp_id, pick)}
          />
        </BotDialog>
      ) : null}
      {shownExtension ? (
        <BotDialog
          title={shownExtension.name}
          role={null}
          face={{ id: shownExtension.bot_id, emoji: shownExtension.emoji ?? null }}
          open={open}
          onOpenChange={setOpen}
        >
          <CanonExtensionDetails
            extension={shownExtension}
            projects={
              props.selections.extensions?.[shownExtension.bot_id] ?? shownExtension.projects
            }
            reason={extensionReason(shownExtension, props.manifests)}
            projectName={projectName}
            onChange={(projects) => props.onExtendBot(shownExtension.bot_id, projects)}
          />
        </BotDialog>
      ) : null}

      <ScanAuditDialog
        open={auditOpen}
        onOpenChange={setAuditOpen}
        manifests={props.manifests}
        description={WHAT_SETUP_READS}
      />
    </CanonScreen>
  );
}
