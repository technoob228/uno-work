/**
 * The person's computers and bots, as the carrying of the old assistant needs them.
 *
 * @module components/onboarding/pickup/carryHere
 */
import { getSharedFluidBotsClient } from "../../../uno2/fluidBotsClient";
import type { CarryComputer } from "../../../uno2/onboarding/pickup/pickupCarry";
import { carryBots, carryComputer } from "../../../uno2/onboarding/pickup/pickupCarryLink";
import type { ConnectedComputer } from "../../../uno2/types";

export const botsHere = () => carryBots(getSharedFluidBotsClient());

export const answering = (computers: readonly ConnectedComputer[]): readonly CarryComputer[] =>
  computers.flatMap(({ environmentId, name, status }) =>
    environmentId && status === "online" ? [carryComputer({ environmentId, name })] : [],
  );

export function computerHere(
  computers: readonly ConnectedComputer[],
  environmentId: string,
): CarryComputer | null {
  const one = computers.find((computer) => computer.environmentId === environmentId);
  return one?.status === "online" ? carryComputer({ environmentId, name: one.name }) : null;
}
