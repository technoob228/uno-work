/**
 * Last step · Your bots. One card per bot: what it does, why this person gets
 * it, which projects it sees and what it can use. Everything on a card is a
 * chip that one click takes away and one click brings back. Below, two plain
 * lines: how bots live, and which projects move to the cloud.
 *
 * @module components/onboarding/canon/CanonTeamStep
 */
import { CheckIcon, CloudIcon, PlusIcon, ZapIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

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
  OnboardingApplyProgress,
  OnboardingBotReviewOverride,
  OnboardingReviewSelections,
} from "../../../uno2/onboarding/onboardingApply";
import {
  onboardingProjectSelectionKey,
  type OnboardingProposalV1,
  type OnboardingProposedBot,
  type OnboardingScanManifestV1,
} from "../../../uno2/onboarding/onboardingContract";
import { WHAT_SETUP_READS } from "../../../uno2/onboarding/canon/canonFlow";
import {
  botReason,
  botsLiveLine,
  connectorTitle,
  joinNames,
  newBotsIn,
  teamLead,
} from "../../../uno2/onboarding/teamDesign";
import { Skeleton } from "../../ui/skeleton";
import { Switch } from "../../ui/switch";
import { AiRolePicker } from "../../uno2/AiModelPicker";
import { NewBotsComputers, type OwnComputersGrant } from "../../uno2/OwnComputersChoice";
import { BotMonogram, QuietButton, TextAction } from "../../uno2/uno2Layout";
import { ScanAuditDialog } from "../v2/StepAutoSetup";
import { ShortcutCapturePill } from "../v2/StepReviewLaunch";
import { CanonStepTitle } from "./CanonShell";

/** One thing a bot gets. On: a check, a click takes it away. Off: a plus, a click brings it back. */
function AccessChip(props: {
  readonly label: string;
  readonly on: boolean;
  readonly disabled?: boolean | undefined;
  readonly title?: string | undefined;
  readonly testId: string;
  readonly onToggle: (on: boolean) => void;
}) {
  const Icon = props.on ? CheckIcon : PlusIcon;
  return (
    <button
      type="button"
      aria-pressed={props.on}
      disabled={props.disabled}
      title={props.title}
      data-testid={props.testId}
      onClick={() => props.onToggle(!props.on)}
      className={cn(
        "inline-flex h-7 max-w-full cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-xs transition-colors disabled:cursor-default disabled:opacity-60",
        props.on
          ? "border-border bg-background text-foreground hover:bg-muted/60"
          : "border-dashed border-border bg-transparent text-muted-foreground hover:text-foreground",
      )}
    >
      <Icon className={cn("size-3 shrink-0", props.on && "text-success")} aria-hidden />
      <span className="truncate">{props.label}</span>
    </button>
  );
}

function CardRow(props: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex items-start gap-3">
      <span className="w-14 shrink-0 pt-1.5 text-xs text-muted-foreground">{props.label}</span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">{props.children}</div>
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
  const computersOn = override.allowed_computers.some(isOwnComputer);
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
          {connectors.length + ownComputers.length + schedules.length > 0 ? (
            <CardRow label="Can use">
              {connectors.map((connector) => (
                <AccessChip
                  key={connector}
                  label={connectorTitle(connector)}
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
              ))}
              {ownComputers.length > 0 ? (
                <AccessChip
                  label={ownComputers.length === 1 ? "Your computer" : "Your computers"}
                  on={computersOn}
                  testId={`team-computers-${id}`}
                  onToggle={(on) =>
                    props.onUpdate({
                      allowed_computers: on
                        ? bot.allowed_computers
                        : override.allowed_computers.filter((hand) => !isOwnComputer(hand)),
                    })
                  }
                />
              ) : null}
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

export interface CanonTeamStepProps {
  readonly proposal: OnboardingProposalV1;
  readonly selections: OnboardingReviewSelections;
  readonly manifests: readonly OnboardingScanManifestV1[];
  /** Names of the bots the person already has: kept, never shown as new. */
  readonly existingBotNames: readonly string[];
  readonly computerLabels: Readonly<Record<string, string>>;
  /** The person's own computers the new bots get, each with one press to take it off. */
  readonly ownComputers?: Pick<OwnComputersGrant, "computers" | "off" | "setOff"> | undefined;
  /** Projects on a computer that isn't connected now: they can't move to the cloud yet. */
  readonly unavailableSyncProjects: readonly string[];
  readonly accountSetup: AiSetup;
  readonly aiPlans: readonly YourAiPlan[];
  readonly modelsLoading?: boolean | undefined;
  readonly shortcutConflicts: Readonly<Record<string, readonly string[]>>;
  readonly showDesktopShortcuts?: boolean | undefined;
  readonly launching: boolean;
  readonly applyProgress: OnboardingApplyProgress | null;
  readonly applyError: string | null;
  readonly onUpdateBot: (tempId: string, patch: Partial<OnboardingBotReviewOverride>) => void;
  readonly onPickBotModel: (tempId: string, pick: AiPick | null) => void;
  readonly onToggleProject: (key: string, on: boolean) => void;
  readonly onLaunch: () => void;
}

export function CanonTeamStep(props: CanonTeamStepProps) {
  const [auditOpen, setAuditOpen] = useState(false);
  // Right above the button that was pressed, and scrolled to if it is off screen.
  const error = props.launching ? null : props.applyError;
  const errorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ block: "nearest" });
  }, [error]);
  const bots = newBotsIn(props.proposal.bots, props.existingBotNames);
  const { projects } = props.proposal;
  const nameBySlug = new Map(projects.map((p) => [p.slug, p.name] as const));
  const slugCount = (slug: string) => projects.filter((p) => p.slug === slug).length;
  const hasComputer = props.proposal.bots.some((b) => b.allowed_computers.some(isOwnComputer));

  return (
    <div className="flex flex-col gap-6" data-testid="canon-step-review">
      <CanonStepTitle
        title={props.existingBotNames.length > 0 ? "Your new bots" : "Meet your bots"}
        lead={
          <>
            {teamLead(props.manifests)}{" "}
            {props.manifests.length > 0 ? (
              <TextAction onClick={() => setAuditOpen(true)} data-testid="team-open-audit">
                What it read
              </TextAction>
            ) : null}
          </>
        }
      />

      {props.existingBotNames.length > 0 ? (
        <p className="text-sm text-foreground" data-testid="team-kept">
          {bots.length > 0
            ? `You keep ${joinNames(props.existingBotNames)}.`
            : `${joinNames(props.existingBotNames)} already cover this work. Nothing to add.`}
        </p>
      ) : null}

      {props.ownComputers && bots.length > 0 ? (
        <NewBotsComputers grant={props.ownComputers} disabled={props.launching} />
      ) : null}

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
              projectName={(slug) => nameBySlug.get(slug) ?? slug}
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

      <div className="flex flex-col gap-4 px-1 text-[0.8125rem] leading-snug text-foreground">
        <p className="flex items-start gap-2.5" data-testid="team-how-bots-live">
          <ZapIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          {botsLiveLine(hasComputer)}
        </p>
        {projects.length > 0 ? (
          <div className="flex items-start gap-2.5" data-testid="team-cloud-projects">
            <CloudIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
            <div className="flex min-w-0 flex-col gap-2.5">
              <p>
                These projects move to the cloud and stay in sync, without your keys. Take out any
                you want to keep only on your computer.
              </p>
              <div className="flex flex-wrap gap-1.5">
                {projects.map((project) => {
                  const key = onboardingProjectSelectionKey(project);
                  const offline = props.unavailableSyncProjects.includes(project.name);
                  const computer =
                    props.computerLabels[project.environment_id] ??
                    props.manifests.find((m) => m.environment_id === project.environment_id)
                      ?.environment_label;
                  return (
                    <AccessChip
                      key={key}
                      label={
                        slugCount(project.slug) > 1 && computer
                          ? `${project.name} · ${computer}`
                          : project.name
                      }
                      on={
                        !offline &&
                        (props.selections.projectAutoUnigit[key] ??
                          props.selections.projectAutoUnigit[project.slug]) === true
                      }
                      disabled={offline}
                      title={offline ? "Its computer is offline" : undefined}
                      testId={`team-cloud-${project.slug}`}
                      onToggle={(on) => props.onToggleProject(key, on)}
                    />
                  );
                })}
              </div>
            </div>
          </div>
        ) : null}
      </div>

      {error ? (
        <div
          ref={errorRef}
          className="flex items-center justify-between gap-3 rounded-xl border border-warning/40 bg-warning/8 px-4 py-3 text-[0.8125rem] text-foreground"
          role="alert"
          data-testid="team-apply-error"
        >
          <span>{error}</span>
          <QuietButton onClick={props.onLaunch}>Try again</QuietButton>
        </div>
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
