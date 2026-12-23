/**
 * Your bots. One card per new bot: what it does, why this person gets it (their
 * own chats), which projects it sees and what it can use. Under them, the bots
 * the person already has and the projects those get. Everything is a chip that
 * one click takes away and one click brings back.
 *
 * @module components/onboarding/canon/CanonTeamStep
 */
import { type ReactNode, useState } from "react";

import { isElectron } from "../../../env";
import { cn } from "../../../lib/utils";
import {
  type AiPick,
  type AiSetup,
  modelGroupsForRole,
  withPick,
  type YourAiPlan,
} from "../../../uno2/aiSetup.logic";
import type {
  OnboardingBotReviewOverride,
  OnboardingReviewSelections,
} from "../../../uno2/onboarding/onboardingApply";
import type {
  OnboardingProposalV1,
  OnboardingProposedBot,
  OnboardingScanManifestV1,
} from "../../../uno2/onboarding/onboardingContract";
import { WHAT_SETUP_READS } from "../../../uno2/onboarding/canon/canonFlow";
import {
  type BotExtension,
  botReason,
  connectorTitle,
  type ExistingBotRef,
  extensionReason,
  joinNames,
  newBotsIn,
  teamLead,
} from "../../../uno2/onboarding/teamDesign";
import { Kbd } from "../../ui/kbd";
import { Skeleton } from "../../ui/skeleton";
import { Switch } from "../../ui/switch";
import { AiRolePicker } from "../../uno2/AiModelPicker";
import { BotMonogram, TextAction, Uno2Section } from "../../uno2/uno2Layout";
import { ScanAuditDialog } from "../v2/StepAutoSetup";
import { ShortcutCapturePill } from "../v2/StepReviewLaunch";
import { AccessChip } from "./AccessChip";
import { CanonStepTitle } from "./CanonShell";

function CardRow(props: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex items-start gap-3">
      <span className="w-16 shrink-0 pt-1.5 text-xs text-muted-foreground">{props.label}</span>
      <div className="flex min-h-7 min-w-0 flex-1 flex-wrap items-center gap-1.5">
        {props.children}
      </div>
    </div>
  );
}

const isOwnComputer = (hand: string) => hand.startsWith("computer:");

const without = (list: readonly string[], item: string) => list.filter((one) => one !== item);

function BotCard(props: {
  readonly bot: OnboardingProposedBot;
  readonly override: OnboardingBotReviewOverride;
  readonly reason: string | null;
  readonly projectName: (slug: string) => string;
  readonly computerName: (hand: string) => string;
  readonly connectorAccounts: Readonly<Record<string, readonly string[]>>;
  readonly accountSetup: AiSetup;
  readonly aiPlans: readonly YourAiPlan[];
  readonly modelsLoading: boolean;
  readonly showShortcut: boolean;
  readonly shortcutTaken: boolean;
  readonly onUpdate: (patch: Partial<OnboardingBotReviewOverride>) => void;
  readonly onPickModel: (pick: AiPick | null) => void;
}) {
  const { bot, override } = props;
  const id = bot.temp_id;
  const included = bot.is_main || override.included;
  const slot = override.modelPick
    ? withPick(props.accountSetup, "work", override.modelPick, props.aiPlans).work
    : props.accountSetup.work;
  const ownComputers = bot.allowed_computers.filter(isOwnComputer);
  const connectors = [...new Set(bot.connectors)];
  const schedules = bot.starter_schedules.filter((s) => s.enabled);
  const skipped = override.skipped_schedules ?? [];

  return (
    <article
      data-testid={`team-bot-${id}`}
      className="flex flex-col gap-3.5 rounded-xl border border-border bg-card px-5 py-4"
    >
      <div className="flex items-start justify-between gap-4">
        <div className={cn("flex min-w-0 items-start gap-3", !included && "opacity-50")}>
          <BotMonogram name={override.name} bot={{ id, emoji: bot.emoji }} size="md" />
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-foreground">{override.name}</h2>
            <p className="mt-0.5 text-[0.8125rem] leading-snug text-muted-foreground">
              {override.role}
            </p>
            {included && props.reason ? (
              <p
                className="mt-1 text-[0.8125rem] leading-snug text-foreground"
                data-testid={`team-reason-${id}`}
              >
                {props.reason}
              </p>
            ) : null}
          </div>
        </div>
        {bot.is_main ? null : (
          <Switch
            checked={override.included}
            onCheckedChange={(on) => props.onUpdate({ included: Boolean(on) })}
            aria-label={`Create ${override.name}`}
            data-testid={`team-toggle-${id}`}
          />
        )}
      </div>

      {included ? (
        <div className="flex flex-col gap-2 sm:pl-10">
          {bot.projects.length > 0 ? (
            <CardRow label="Sees">
              {bot.projects.map((slug) => (
                <AccessChip
                  key={slug}
                  label={props.projectName(slug)}
                  on={override.projects.includes(slug)}
                  testId={`team-project-${id}-${slug}`}
                  onToggle={(on) =>
                    props.onUpdate({
                      projects: on
                        ? bot.projects.filter((s) => s === slug || override.projects.includes(s))
                        : without(override.projects, slug),
                    })
                  }
                />
              ))}
            </CardRow>
          ) : null}
          {connectors.length + ownComputers.length > 0 ? (
            <CardRow label="Can use">
              {connectors.map((connector) => {
                const accounts = props.connectorAccounts[connector] ?? [];
                return (
                  <AccessChip
                    key={connector}
                    // Two Google accounts: the bot gets both, so the chip says so.
                    label={
                      accounts.length > 1
                        ? `${connectorTitle(connector)} · ${accounts.length} accounts`
                        : connectorTitle(connector)
                    }
                    title={accounts.length > 1 ? accounts.join(", ") : undefined}
                    on={override.connectors.includes(connector)}
                    testId={`team-app-${id}-${connector}`}
                    onToggle={(on) =>
                      props.onUpdate({
                        connectors: on
                          ? connectors.filter(
                              (c) => c === connector || override.connectors.includes(c),
                            )
                          : without(override.connectors, connector),
                      })
                    }
                  />
                );
              })}
              {ownComputers.map((hand) => (
                <AccessChip
                  key={hand}
                  label={props.computerName(hand)}
                  on={override.allowed_computers.includes(hand)}
                  testId={`team-computer-${id}-${hand}`}
                  onToggle={(on) =>
                    props.onUpdate({
                      allowed_computers: on
                        ? bot.allowed_computers.filter(
                            (one) => one === hand || override.allowed_computers.includes(one),
                          )
                        : without(override.allowed_computers, hand),
                    })
                  }
                />
              ))}
            </CardRow>
          ) : null}
          {schedules.length > 0 ? (
            <CardRow label="Will do">
              {schedules.map((schedule) => (
                <AccessChip
                  key={schedule.name}
                  label={schedule.label ? `${schedule.name}, ${schedule.label}` : schedule.name}
                  on={!skipped.includes(schedule.name)}
                  testId={`team-schedule-${id}`}
                  onToggle={(on) =>
                    props.onUpdate({
                      skipped_schedules: on
                        ? without(skipped, schedule.name)
                        : [...skipped, schedule.name],
                    })
                  }
                />
              ))}
            </CardRow>
          ) : null}
          <CardRow label="Model">
            {props.modelsLoading ? (
              <Skeleton
                className="h-7 w-36 rounded-lg"
                role="status"
                aria-label="Loading your AI plans"
                data-testid={`team-model-loading-${id}`}
              />
            ) : (
              <AiRolePicker
                role="work"
                slot={slot}
                groups={modelGroupsForRole("work", props.aiPlans)}
                onPick={props.onPickModel}
                testId={`team-model-${id}`}
              />
            )}
            {props.showShortcut ? (
              <ShortcutCapturePill
                botName={override.name}
                value={override.shortcut}
                hasConflict={props.shortcutTaken}
                onChange={(shortcut) => props.onUpdate({ shortcut })}
                testId={`team-shortcut-${id}`}
              />
            ) : null}
          </CardRow>
        </div>
      ) : null}
    </article>
  );
}

/** A bot the person has: what it gets now, and why. Its own setup is not touched. */
function ExtensionRow(props: {
  readonly extension: BotExtension;
  readonly projects: readonly string[];
  readonly reason: string;
  readonly shortcut: string | null;
  readonly projectName: (slug: string) => string;
  readonly onChange: (projects: readonly string[]) => void;
}) {
  const { extension } = props;
  return (
    <div
      className="flex items-start gap-3 px-5 py-4"
      data-testid={`team-extension-${extension.bot_id}`}
    >
      <BotMonogram
        name={extension.name}
        bot={{ id: extension.bot_id, emoji: extension.emoji ?? null }}
        size="md"
      />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex min-w-0 items-center justify-between gap-3">
          <h3 className="truncate text-sm font-semibold text-foreground">{extension.name}</h3>
          {props.shortcut ? <Kbd>{props.shortcut}</Kbd> : null}
        </div>
        <CardRow label="Also sees">
          {extension.projects.map((slug) => (
            <AccessChip
              key={slug}
              label={props.projectName(slug)}
              on={props.projects.includes(slug)}
              testId={`team-extend-${extension.bot_id}-${slug}`}
              onToggle={(on) =>
                props.onChange(
                  on
                    ? extension.projects.filter((s) => s === slug || props.projects.includes(s))
                    : without(props.projects, slug),
                )
              }
            />
          ))}
        </CardRow>
        <p className="text-[0.8125rem] leading-snug text-muted-foreground">{props.reason}</p>
      </div>
    </div>
  );
}

export interface CanonTeamStepProps {
  readonly proposal: OnboardingProposalV1;
  readonly selections: OnboardingReviewSelections;
  readonly manifests: readonly OnboardingScanManifestV1[];
  /** The bots the person already has: kept, never shown as new. */
  readonly existingBots: readonly ExistingBotRef[];
  /** Their shortcuts in the desktop app, shown quietly so they are easy to remember. */
  readonly existingShortcuts: Readonly<Record<string, string>>;
  readonly computerLabels: Readonly<Record<string, string>>;
  /** App → its accounts: with more than one, a bot gets them all. */
  readonly connectorAccounts: Readonly<Record<string, readonly string[]>>;
  readonly accountSetup: AiSetup;
  readonly aiPlans: readonly YourAiPlan[];
  readonly modelsLoading?: boolean | undefined;
  readonly shortcutConflicts: Readonly<Record<string, readonly string[]>>;
  readonly showDesktopShortcuts?: boolean | undefined;
  readonly onUpdateBot: (tempId: string, patch: Partial<OnboardingBotReviewOverride>) => void;
  readonly onPickBotModel: (tempId: string, pick: AiPick | null) => void;
  readonly onExtendBot: (botId: string, projects: readonly string[]) => void;
}

export function CanonTeamStep(props: CanonTeamStepProps) {
  const [auditOpen, setAuditOpen] = useState(false);
  const { existingBots } = props;
  const bots = newBotsIn(
    props.proposal.bots,
    existingBots.map((bot) => bot.name),
  );
  const extensions = props.proposal.bot_extensions ?? [];
  const extended = new Set(extensions.map((one) => one.bot_id));
  const unchanged = existingBots.filter((bot) => !extended.has(bot.id)).map((bot) => bot.name);
  const nameBySlug = new Map([
    ...props.manifests.flatMap((m) => m.projects.map((p) => [p.slug, p.name] as const)),
    ...props.proposal.projects.map((p) => [p.slug, p.name] as const),
  ]);
  const projectName = (slug: string) => nameBySlug.get(slug) ?? slug;

  return (
    <div className="flex flex-col gap-6" data-testid="canon-step-review">
      <CanonStepTitle
        title={existingBots.length > 0 ? "Your bots" : "Meet your bots"}
        lead={
          <>
            {existingBots.length > 0 && bots.length + extensions.length === 0
              ? `${joinNames(existingBots.map((bot) => bot.name))} already cover your work. Nothing to add.`
              : teamLead(props.manifests, { newBots: bots.length, extended: extensions.length })}{" "}
            {props.manifests.length > 0 ? (
              <TextAction onClick={() => setAuditOpen(true)} data-testid="team-open-audit">
                What it read
              </TextAction>
            ) : null}
          </>
        }
      />

      {bots.length > 0 ? (
        <div className="flex flex-col gap-3" data-testid="team-bots">
          {bots.map((bot) => {
            const override = props.selections.bots[bot.temp_id];
            return override ? (
              <BotCard
                key={bot.temp_id}
                bot={bot}
                override={override}
                // The main bot's reason counts what it sees now; a project bot's says why it is offered.
                reason={botReason(
                  bot.is_main ? { ...bot, projects: override.projects } : bot,
                  props.manifests,
                )}
                projectName={projectName}
                computerName={(hand) => props.computerLabels[hand] ?? "Your computer"}
                connectorAccounts={props.connectorAccounts}
                accountSetup={props.accountSetup}
                aiPlans={props.aiPlans}
                modelsLoading={props.modelsLoading === true}
                showShortcut={props.showDesktopShortcuts ?? isElectron}
                shortcutTaken={Boolean(props.shortcutConflicts[bot.temp_id]?.length)}
                onUpdate={(patch) => props.onUpdateBot(bot.temp_id, patch)}
                onPickModel={(pick) => props.onPickBotModel(bot.temp_id, pick)}
              />
            ) : null;
          })}
        </div>
      ) : null}

      {existingBots.length > 0 && extensions.length > 0 ? (
        <Uno2Section label="You already have" testId="team-extensions">
          {extensions.map((extension) => (
            <ExtensionRow
              key={extension.bot_id}
              extension={extension}
              projects={props.selections.extensions?.[extension.bot_id] ?? extension.projects}
              reason={extensionReason(extension, props.manifests)}
              shortcut={props.existingShortcuts[extension.bot_id] ?? null}
              projectName={projectName}
              onChange={(projects) => props.onExtendBot(extension.bot_id, projects)}
            />
          ))}
        </Uno2Section>
      ) : null}
      {unchanged.length > 0 && bots.length + extensions.length > 0 ? (
        <p className="px-1 text-[0.8125rem] text-muted-foreground" data-testid="team-kept">
          {joinNames(unchanged)} {unchanged.length === 1 ? "stays as it is." : "stay as they are."}
        </p>
      ) : null}

      <ScanAuditDialog
        open={auditOpen}
        onOpenChange={setAuditOpen}
        manifests={props.manifests}
        description={WHAT_SETUP_READS}
      />
    </div>
  );
}
