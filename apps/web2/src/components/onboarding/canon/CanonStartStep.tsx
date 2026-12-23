/**
 * Last step · What happens now. Before anything is written: which projects go
 * to the cloud, what stays on the computer, where keys go, how bots live, and
 * what comes first this week. The person reads it once and presses Start.
 *
 * @module components/onboarding/canon/CanonStartStep
 */
import { CloudUploadIcon, FlagIcon, KeyRoundIcon, LaptopIcon, ZapIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";

import { cn } from "../../../lib/utils";
import type {
  OnboardingApplyProgress,
  OnboardingReviewSelections,
} from "../../../uno2/onboarding/onboardingApply";
import {
  onboardingProjectSelectionKey,
  type OnboardingProposalV1,
  type OnboardingScanManifestV1,
} from "../../../uno2/onboarding/onboardingContract";
import { howBotsLive, rankProjects } from "../../../uno2/onboarding/teamDesign";
import { QuietButton, Uno2Section } from "../../uno2/uno2Layout";
import { AccessChip } from "./AccessChip";
import { CanonStepTitle } from "./CanonShell";

function Fact(props: {
  readonly icon: typeof ZapIcon;
  readonly title: string;
  readonly testId: string;
  readonly children: ReactNode;
}) {
  const Icon = props.icon;
  return (
    <div className="flex items-start gap-3.5 px-5 py-4" data-testid={props.testId}>
      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <h2 className="text-sm font-medium text-foreground">{props.title}</h2>
        <div className="flex flex-col gap-2 text-[0.8125rem] leading-snug text-muted-foreground">
          {props.children}
        </div>
      </div>
    </div>
  );
}

export interface CanonStartStepProps {
  readonly proposal: OnboardingProposalV1;
  readonly selections: OnboardingReviewSelections;
  readonly manifests: readonly OnboardingScanManifestV1[];
  readonly computerLabels: Readonly<Record<string, string>>;
  /** Projects on a computer that isn't connected now: they can't move to the cloud yet. */
  readonly unavailableSyncProjects: readonly string[];
  /** At least one bot may work on the person's own computer. */
  readonly hasComputer: boolean;
  readonly focus: {
    readonly options: readonly { readonly slug: string; readonly name: string }[];
    readonly picked: string | null;
    /** What the pick changes, in one line. */
    readonly effect: string;
  };
  readonly launching: boolean;
  /** An earlier Start didn't finish: part of the list may be done already. */
  readonly startTried?: boolean | undefined;
  readonly applyProgress: OnboardingApplyProgress | null;
  readonly applyError: string | null;
  readonly onToggleProject: (key: string, on: boolean) => void;
  readonly onPickFocus: (slug: string) => void;
  readonly onLaunch: () => void;
}

export function CanonStartStep(props: CanonStartStepProps) {
  // Right above the button that was pressed, and scrolled to if it is off screen.
  const error = props.launching ? null : props.applyError;
  const errorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ block: "nearest" });
  }, [error]);

  const { projects } = props.proposal;
  const slugCount = (slug: string) => projects.filter((p) => p.slug === slug).length;
  const rows = projects.map((project) => {
    const key = onboardingProjectSelectionKey(project);
    const offline = props.unavailableSyncProjects.includes(project.name);
    const computer =
      props.computerLabels[project.environment_id] ??
      props.manifests.find((m) => m.environment_id === project.environment_id)?.environment_label;
    return {
      key,
      slug: project.slug,
      offline,
      // Where it was first: a chip the person clicks never jumps to another place.
      offered: project.auto_unigit,
      label:
        slugCount(project.slug) > 1 && computer ? `${project.name} · ${computer}` : project.name,
      on:
        !offline &&
        (props.selections.projectAutoUnigit[key] ??
          props.selections.projectAutoUnigit[project.slug]) === true,
    };
  });
  const going = rows.filter((row) => row.on).length;
  const chips = (offered: boolean) =>
    rows
      .filter((row) => row.offered === offered)
      .map((row) => (
        <AccessChip
          key={row.key}
          label={row.label}
          on={row.on}
          disabled={row.offline || props.launching}
          title={row.offline ? "Its computer is offline" : undefined}
          testId={`team-cloud-${row.slug}`}
          onToggle={(on) => props.onToggleProject(row.key, on)}
        />
      ));
  const cloud = chips(true);
  const staying = chips(false);
  const known = new Set(projects.map((project) => project.slug));
  const more = rankProjects(props.manifests).filter((project) => !known.has(project.slug)).length;

  return (
    <div className="flex flex-col gap-6" data-testid="canon-step-start">
      <CanonStepTitle
        title="What happens now"
        lead={
          props.launching
            ? "Starting. This takes a few seconds."
            : props.startTried
              ? "The last start didn’t finish. Start again, nothing is added twice."
              : "Nothing has changed yet. Look once, then start."
        }
      />

      <Uno2Section label="After you press Start" testId="start-facts">
        {cloud.length > 0 ? (
          <Fact
            icon={CloudUploadIcon}
            title={
              going === 0
                ? "No projects go to the cloud"
                : `${going} ${going === 1 ? "project goes" : "projects go"} to your cloud`
            }
            testId="start-cloud"
          >
            <p>
              {going === 0
                ? "Pick the ones your bots may work on while your computer is off."
                : going === 1
                  ? "It stays in sync, so bots can work on it while your computer is off."
                  : "They stay in sync, so bots can work on them while your computer is off."}
            </p>
            <div className="flex flex-wrap gap-1.5">{cloud}</div>
          </Fact>
        ) : null}
        {staying.length > 0 ? (
          <Fact icon={LaptopIcon} title="Stays only on your computer" testId="start-stays">
            <p>
              {more > 0 ? `And ${more} more. ` : ""}Add any you want in the cloud too.
            </p>
            <div className="flex flex-wrap gap-1.5">{staying}</div>
          </Fact>
        ) : null}
        {going > 0 ? (
          <Fact icon={KeyRoundIcon} title="Keys stay out of the copied files" testId="start-keys">
            {/* The sync writes a project's keys into .env on the person's other computers
                (projectSyncCore syncKeys): a bot that works there needs no word for them. */}
            <p>
              Keys from .env files go to your private Uno vault and your other computers. Bots on
              your cloud computer can use them without asking. Temporary computers don’t get them.
            </p>
          </Fact>
        ) : null}
        <Fact icon={ZapIcon} title="How your bots live" testId="start-bots-live">
          {howBotsLive(props.hasComputer).map((line) => (
            <p key={line}>{line}</p>
          ))}
        </Fact>
        {props.focus.options.length > 1 && props.focus.picked ? (
          <Fact icon={FlagIcon} title="First this week" testId="start-focus">
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="First this week">
              {props.focus.options.map((option) => {
                const on = option.slug === props.focus.picked;
                return (
                  <button
                    key={option.slug}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    disabled={props.launching}
                    onClick={() => props.onPickFocus(option.slug)}
                    data-testid={`start-focus-${option.slug}`}
                    className={cn(
                      "inline-flex h-7 cursor-pointer items-center rounded-full border px-3 text-xs transition-colors disabled:cursor-default",
                      on
                        ? "border-primary/60 bg-primary/10 text-foreground"
                        : "border-border bg-background text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {option.name}
                  </button>
                );
              })}
            </div>
            <p data-testid="start-focus-effect">{props.focus.effect}</p>
          </Fact>
        ) : null}
      </Uno2Section>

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
    </div>
  );
}
