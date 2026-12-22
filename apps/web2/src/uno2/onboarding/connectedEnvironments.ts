/**
 * The person's computers as the setup service sees them (shared by every
 * onboarding flow).
 *
 * @module uno2/onboarding/connectedEnvironments
 */
import type { ConnectedComputer } from "../types";
import { botHandIdForComputer } from "../useUno2Computers";
import type { OnboardingConnectedEnvRef, OnboardingEnvironmentKind } from "./onboardingContract";

export function onboardingEnvironmentKind(kind: string): OnboardingEnvironmentKind {
  if (kind === "mac") return "mac";
  if (kind === "vps") return "vps";
  return "cloud_vm";
}

export function buildConnectedOnboardingEnvironments(
  computers: readonly Pick<
    ConnectedComputer,
    | "id"
    | "name"
    | "kind"
    | "boxId"
    | "source"
    | "connectedViaHelper"
    | "helperComputerId"
    | "aliasIds"
  >[],
): readonly OnboardingConnectedEnvRef[] {
  return computers.map((c) => ({
    id: c.id,
    label: c.name,
    kind: onboardingEnvironmentKind(c.kind),
    ...(typeof c.boxId === "number" ? { box_id: c.boxId } : {}),
    bot_hand_id: botHandIdForComputer(c),
  }));
}
