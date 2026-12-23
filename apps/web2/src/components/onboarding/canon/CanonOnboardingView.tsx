/**
 * The canonical first-run setup as a pure view: everything it shows comes
 * in as props, so the container stays the only place with network and the
 * screens render the same on mocks (tests, screenshots).
 *
 * @module components/onboarding/canon/CanonOnboardingView
 */
import { ArrowRightIcon, Loader2Icon } from "lucide-react";
import type { ComponentProps } from "react";

import {
  CANON_STEPS,
  type CanonGateInput,
  type CanonStepId,
  aiStepHint,
  canLeaveStep,
  canonStepIndex,
  canReachStep,
} from "../../../uno2/onboarding/canon/canonFlow";
import { PrimaryButton } from "../../uno2/uno2Layout";
import { CanonAiStep } from "./CanonAiStep";
import { CanonComputersStep } from "./CanonComputersStep";
import { CanonConnectorsStep } from "./CanonConnectorsStep";
import { CanonSetupStep } from "./CanonSetupStep";
import { CanonShell } from "./CanonShell";
import { CanonStartStep } from "./CanonStartStep";
import { CanonTeamStep } from "./CanonTeamStep";

export interface CanonOnboardingViewProps {
  readonly step: CanonStepId;
  readonly desktop: boolean;
  readonly rerun: boolean;
  readonly gate: CanonGateInput;
  readonly onGo: (step: CanonStepId) => void;
  readonly onLater: () => void;
  readonly ai: ComponentProps<typeof CanonAiStep>;
  readonly computers: ComponentProps<typeof CanonComputersStep>;
  readonly connectors: ComponentProps<typeof CanonConnectorsStep>;
  readonly setup: ComponentProps<typeof CanonSetupStep> & { readonly designing: boolean };
  /** null until the setup produced a proposal. */
  readonly review: ComponentProps<typeof CanonTeamStep> | null;
  /** Same: what will be done, shown before it is done. */
  readonly start: ComponentProps<typeof CanonStartStep> | null;
}

function footerFor(props: CanonOnboardingViewProps): {
  readonly label: string | null;
  readonly hint: string | null;
  readonly busy: boolean;
} {
  switch (props.step) {
    case "ai":
      return {
        label: "Continue",
        hint: aiStepHint(props.ai.unoAi.state, props.gate.aiReady),
        busy: false,
      };
    case "computers":
      return { label: "Continue", hint: null, busy: false };
    case "connectors":
      return { label: "Start setup", hint: null, busy: false };
    case "setup":
      return props.gate.proposalReady
        ? { label: "See your bots", hint: null, busy: false }
        : {
            label: "See your bots",
            hint: props.setup.blocked ? "Try again, or continue without it" : null,
            busy: !props.setup.blocked && props.setup.designing,
          };
    case "review":
      return { label: props.review ? "Continue" : null, hint: null, busy: false };
    case "start": {
      const start = props.start;
      if (!start) return { label: null, hint: null, busy: false };
      return {
        label: "Start",
        hint: start.launching ? (start.applyProgress?.label ?? null) : null,
        busy: start.launching,
      };
    }
  }
}

export function CanonOnboardingView(props: CanonOnboardingViewProps) {
  const idx = canonStepIndex(props.step);
  const next = CANON_STEPS[idx + 1]?.id ?? null;
  const prev = idx > 0 ? CANON_STEPS[idx - 1]!.id : null;
  const footer = footerFor(props);
  const start = props.step === "start" ? props.start : null;
  const launching = props.start?.launching ?? false;
  const canContinue = start
    ? !launching && props.review?.modelsLoading !== true
    : canLeaveStep(props.step, props.gate);

  return (
    <CanonShell
      step={props.step}
      canReach={(target) => canReachStep(target, props.gate)}
      onGo={props.onGo}
      desktop={props.desktop}
      rerun={props.rerun}
      onLater={props.onLater}
      onBack={prev && !launching ? () => props.onGo(prev) : null}
      hint={footer.hint}
      primary={
        footer.label && (next || start) ? (
          <PrimaryButton
            disabled={!canContinue}
            onClick={() => (start ? start.onLaunch() : next ? props.onGo(next) : undefined)}
            data-testid={start ? "canon-launch" : "canon-continue"}
          >
            {footer.busy ? <Loader2Icon className="animate-spin" /> : null}
            {footer.label}
            {footer.busy ? null : <ArrowRightIcon />}
          </PrimaryButton>
        ) : null
      }
    >
      {props.step === "ai" ? (
        <CanonAiStep {...props.ai} />
      ) : props.step === "computers" ? (
        <CanonComputersStep {...props.computers} />
      ) : props.step === "connectors" ? (
        <CanonConnectorsStep {...props.connectors} />
      ) : props.step === "setup" ? (
        <CanonSetupStep {...props.setup} />
      ) : props.step === "review" ? (
        props.review ? (
          <CanonTeamStep {...props.review} />
        ) : null
      ) : props.start ? (
        <CanonStartStep {...props.start} />
      ) : null}
    </CanonShell>
  );
}
