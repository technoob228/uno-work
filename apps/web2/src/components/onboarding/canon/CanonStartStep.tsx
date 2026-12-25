/**
 * The last screen before anything is written: one honest sentence about what
 * Start does, and Start. Which projects go to the cloud, where keys go and how
 * bots live are one press away for those who want to know or change it.
 *
 * @module components/onboarding/canon/CanonStartStep
 */
import { useEffect, useRef } from "react";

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
import type { KeysDraft, KeysProject } from "../../../projectKeys/keysDraft";
import { KeysChoice } from "../../projectKeys/KeysChoice";
import { BotMonogram, QuietButton } from "../../uno2/uno2Layout";
import { AccessChip } from "./AccessChip";
import { CanonMore, CanonScreen, CanonTitle } from "./CanonShell";

/** A bot as a face: who starts working after the press. */
export interface CanonFace {
  readonly id: string;
  readonly name: string;
  readonly emoji?: string | null | undefined;
}

export function CanonFaces(props: { readonly bots: readonly CanonFace[] }) {
  if (props.bots.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center justify-center gap-3" data-testid="canon-faces">
      {props.bots.slice(0, 8).map((bot) => (
        <BotMonogram
          key={bot.id}
          name={bot.name}
          bot={{ id: bot.id, emoji: bot.emoji ?? null }}
          size="lg"
          className="size-12"
        />
      ))}
    </div>
  );
}

export interface CanonStartStepProps {
  readonly proposal: OnboardingProposalV1;
  readonly selections: OnboardingReviewSelections;
  readonly manifests: readonly OnboardingScanManifestV1[];
  /** Everybody who will be there after Start. */
  readonly faces: readonly CanonFace[];
  readonly computerLabels: Readonly<Record<string, string>>;
  /** Projects on a computer that isn't connected now: they can't move to the cloud yet. */
  readonly unavailableSyncProjects: readonly string[];
  /** At least one bot may work on the person's own computer. */
  readonly hasComputer: boolean;
  readonly launching: boolean;
  /** An earlier Start didn't finish: part of the list may be done already. */
  readonly startTried?: boolean | undefined;
  readonly applyProgress: OnboardingApplyProgress | null;
  readonly applyError: string | null;
  readonly onToggleProject: (key: string, on: boolean) => void;
  /** Which of their keys go along. */
  readonly keys: {
    readonly projects: readonly KeysProject[];
    readonly draft: KeysDraft;
    readonly onChange: (draft: KeysDraft) => void;
  };
  readonly onLaunch: () => void;
}

/** What Start does, in one breath. Which keys leave with the projects has its own line below. */
function startLead(going: number, startTried: boolean): string {
  const before = startTried
    ? "The last start didn’t finish. Start again, nothing is added twice."
    : "Nothing has changed yet.";
  if (going === 0) return `${before} Your projects stay on your computer.`;
  return `${before} ${
    going === 1 ? "One project goes" : `${going} projects go`
  } to your private Uno cloud, so bots can work while your computer is off.`;
}

export function CanonStartStep(props: CanonStartStepProps) {
  // Right under the title, and scrolled to if it is off screen.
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
  const on = new Set(rows.filter((row) => row.on).map((row) => row.key));
  const goingKeys = props.keys.projects.filter((project) => on.has(project.key));
  const sorted = [...rows.filter((row) => row.offered), ...rows.filter((row) => !row.offered)];
  const known = new Set(projects.map((project) => project.slug));
  const more = rankProjects(props.manifests).filter((project) => !known.has(project.slug)).length;

  if (props.launching) {
    return (
      <CanonScreen testId="canon-step-starting">
        <CanonFaces bots={props.faces} />
        <CanonTitle title="Putting it all in place." lead="This takes a few seconds." />
      </CanonScreen>
    );
  }

  return (
    <CanonScreen testId="canon-step-start">
      <CanonFaces bots={props.faces} />
      <CanonTitle title="Ready when you are." lead={startLead(going, props.startTried === true)} />

      {error ? (
        <div
          ref={errorRef}
          className="flex items-center justify-between gap-4 rounded-2xl border border-warning/40 bg-warning/8 px-5 py-4 text-sm text-foreground"
          role="alert"
          data-testid="team-apply-error"
        >
          <span>{error}</span>
          <QuietButton onClick={props.onLaunch}>Try again</QuietButton>
        </div>
      ) : null}

      <div className="flex flex-col items-center gap-5">
        {goingKeys.length > 0 ? (
          <div className="w-full max-w-md text-center text-sm text-muted-foreground">
            <KeysChoice
              projects={goingKeys}
              draft={props.keys.draft}
              onChange={props.keys.onChange}
              centered
            />
          </div>
        ) : null}
        {sorted.length > 0 ? (
          <CanonMore label="Choose projects" testId="start-projects">
            <div className="mx-auto flex max-w-md flex-col gap-4">
              <div className="flex flex-wrap justify-center gap-1.5">
                {sorted.map((row) => (
                  <AccessChip
                    key={row.key}
                    label={row.label}
                    on={row.on}
                    disabled={row.offline}
                    title={row.offline ? "Its computer is offline" : undefined}
                    testId={`team-cloud-${row.slug}`}
                    onToggle={(on) => props.onToggleProject(row.key, on)}
                  />
                ))}
              </div>
              {rows.length - going + more > 0 ? (
                <p>
                  {rows.length - going + more === 1
                    ? "One project stays"
                    : `${rows.length - going + more} projects stay`}{" "}
                  only on your computer.
                </p>
              ) : null}
            </div>
          </CanonMore>
        ) : null}
        <CanonMore label="How it works" testId="start-how">
          <div className="mx-auto flex max-w-md flex-col gap-2">
            {howBotsLive(props.hasComputer).map((line) => (
              <p key={line}>{line}</p>
            ))}
            {going > 0 ? (
              // The sync writes a project's keys into .env on the person's other computers
              // (projectSyncCore syncKeys): a bot that works there needs no word for them.
              <p data-testid="start-keys">
                Projects stay in sync between your computer and the cloud. The keys you tick go to
                your private Uno vault and your other computers, where bots can use them without
                asking. Temporary computers don’t get them.
              </p>
            ) : null}
          </div>
        </CanonMore>
      </div>
    </CanonScreen>
  );
}
