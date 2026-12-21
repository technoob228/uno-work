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
  canLeaveStep,
  canonStepIndex,
  canReachStep,
} from "../../../uno2/onboarding/canon/canonFlow";
import { PrimaryButton } from "../../uno2/uno2Layout";
import { StepReviewLaunch } from "../v2/StepReviewLaunch";
import { CanonAiStep } from "./CanonAiStep";
import { CanonComputersStep } from "./CanonComputersStep";
import { CanonConnectorsStep } from "./CanonConnectorsStep";
import { CanonSetupStep } from "./CanonSetupStep";
import { CanonShell, CanonStepTitle } from "./CanonShell";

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
  readonly review: ComponentProps<typeof StepReviewLaunch> | null;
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
        hint: props.gate.aiReady ? null : "Connect one AI to continue",
        busy: false,
      };
    case "computers":
      return { label: "Continue", hint: null, busy: false };
    case "connectors":
      return { label: "Start setup", hint: "Takes up to 5 minutes", busy: false };
    case "setup":
      return props.gate.proposalReady
        ? { label: "Review your team", hint: null, busy: false }
        : {
            label: "Review your team",
            hint: props.setup.blocked ? "Try again, or continue without it" : "Building your bots…",
            busy: !props.setup.blocked && props.setup.designing,
          };
    case "review":
      return { label: null, hint: null, busy: false };
  }
}

export function CanonOnboardingView(props: CanonOnboardingViewProps) {
  const idx = canonStepIndex(props.step);
  const next = CANON_STEPS[idx + 1]?.id ?? null;
  const prev = idx > 0 ? CANON_STEPS[idx - 1]!.id : null;
  const footer = footerFor(props);
  const canContinue = canLeaveStep(props.step, props.gate);

  return (
    <CanonShell
      step={props.step}
      canReach={(target) => canReachStep(target, props.gate)}
      onGo={props.onGo}
      desktop={props.desktop}
      rerun={props.rerun}
      onLater={props.onLater}
      onBack={prev && !(props.review?.launching ?? false) ? () => props.onGo(prev) : null}
      hint={footer.hint}
      wide={props.step === "setup" || props.step === "review"}
      primary={
        footer.label && next ? (
          <PrimaryButton
            disabled={!canContinue}
            onClick={() => props.onGo(next)}
            data-testid="canon-continue"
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
      ) : props.review ? (
        <div className="flex flex-col" data-testid="canon-step-review">
          <CanonStepTitle
            title="Meet your team"
            lead="Each bot with its role, projects and computers. Check the model and shortcut, then launch."
          />
          <StepReviewLaunch {...props.review} />
        </div>
      ) : null}
    </CanonShell>
  );
}
