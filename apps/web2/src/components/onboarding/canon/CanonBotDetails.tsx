/**
 * One bot up close, opened from its face on "Meet your bots": why this person
 * gets it, what it sees and uses, what it does by itself, its model and key.
 * Everything is a chip one click takes away and one click brings back. Nobody
 * has to open it: the setup is good as it is.
 *
 * @module components/onboarding/canon/CanonBotDetails
 */
import type { ReactNode } from "react";

import {
  type AiPick,
  type AiSetup,
  modelGroupsForRole,
  withPick,
  type YourAiPlan,
} from "../../../uno2/aiSetup.logic";
import type { OnboardingBotReviewOverride } from "../../../uno2/onboarding/onboardingApply";
import type { OnboardingProposedBot } from "../../../uno2/onboarding/onboardingContract";
import { type BotExtension, connectorTitle } from "../../../uno2/onboarding/teamDesign";
import { Skeleton } from "../../ui/skeleton";
import { Switch } from "../../ui/switch";
import { AiRolePicker } from "../../uno2/AiModelPicker";
import { ShortcutCapturePill } from "../v2/StepReviewLaunch";
import { AccessChip } from "./AccessChip";

function Row(props: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex items-start gap-4 max-sm:flex-col max-sm:gap-1.5">
      <span className="w-20 shrink-0 pt-1.5 text-[0.8125rem] text-muted-foreground max-sm:pt-0">
        {props.label}
      </span>
      <div className="flex min-h-7 min-w-0 flex-1 flex-wrap items-center gap-1.5">
        {props.children}
      </div>
    </div>
  );
}

const isOwnComputer = (hand: string) => hand.startsWith("computer:");

const without = (list: readonly string[], item: string) => list.filter((one) => one !== item);

export interface CanonBotDetailsProps {
  readonly bot: OnboardingProposedBot;
  readonly override: OnboardingBotReviewOverride;
  readonly reason: string | null;
  readonly projectName: (slug: string) => string;
  readonly computerName: (hand: string) => string;
  /** App → its accounts: with more than one, the bot gets them all. */
  readonly connectorAccounts: Readonly<Record<string, readonly string[]>>;
  readonly accountSetup: AiSetup;
  readonly aiPlans: readonly YourAiPlan[];
  readonly modelsLoading: boolean;
  readonly showShortcut: boolean;
  readonly shortcutTaken: boolean;
  readonly onUpdate: (patch: Partial<OnboardingBotReviewOverride>) => void;
  readonly onPickModel: (pick: AiPick | null) => void;
}

export function CanonBotDetails(props: CanonBotDetailsProps) {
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
    <div className="flex flex-col gap-5" data-testid={`team-details-${id}`}>
      {props.reason ? (
        <p
          className="text-sm leading-relaxed text-pretty text-foreground"
          data-testid={`team-reason-${id}`}
        >
          {props.reason}
        </p>
      ) : null}

      {included ? (
        <div className="flex flex-col gap-3.5">
          {bot.projects.length > 0 ? (
            <Row label="Sees">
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
            </Row>
          ) : null}
          {connectors.length + ownComputers.length > 0 ? (
            <Row label="Can use">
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
            </Row>
          ) : null}
          {schedules.length > 0 ? (
            <Row label="Will do">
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
            </Row>
          ) : null}
          <Row label="Model">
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
          </Row>
          {props.showShortcut ? (
            <Row label="Key">
              <ShortcutCapturePill
                botName={override.name}
                value={override.shortcut}
                hasConflict={props.shortcutTaken}
                onChange={(shortcut) => props.onUpdate({ shortcut })}
                testId={`team-shortcut-${id}`}
              />
            </Row>
          ) : null}
        </div>
      ) : null}

      {bot.is_main ? null : (
        <label className="flex cursor-pointer items-center justify-between gap-4 border-t border-border pt-4 text-sm text-foreground">
          {included ? `${override.name} is in your space` : `${override.name} is left out`}
          <Switch
            checked={override.included}
            onCheckedChange={(on) => props.onUpdate({ included: Boolean(on) })}
            aria-label={`Create ${override.name}`}
            data-testid={`team-toggle-${id}`}
          />
        </label>
      )}
    </div>
  );
}

/** A bot the person has: what it gets now, and why. Its own setup is not touched. */
export function CanonExtensionDetails(props: {
  readonly extension: BotExtension;
  readonly projects: readonly string[];
  readonly reason: string;
  readonly projectName: (slug: string) => string;
  readonly onChange: (projects: readonly string[]) => void;
}) {
  const { extension } = props;
  return (
    <div className="flex flex-col gap-5" data-testid={`team-extension-${extension.bot_id}`}>
      <p className="text-sm leading-relaxed text-pretty text-foreground">{props.reason}</p>
      <Row label="Also sees">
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
      </Row>
    </div>
  );
}
