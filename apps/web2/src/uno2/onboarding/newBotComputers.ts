/**
 * Which computers setup gives a bot it creates. A setup plan may name any computer; the person's own go in
 * only when setup showed them by name and folders and the person left them ticked. Everything else in the plan
 * is given only when it is a known cloud computer.
 *
 * @module uno2/onboarding/newBotComputers
 */
import { ownComputersAccess, type WorkComputerPolicyRecord } from "../workComputersPolicy";

export interface SetupComputers {
  /** Shown to the person and left ticked. */
  readonly own: readonly Pick<WorkComputerPolicyRecord, "id">[];
  /** `computer:<boxId>` of the person's cloud computers. */
  readonly cloudHands: readonly string[];
}

export const NO_SETUP_COMPUTERS: SetupComputers = { own: [], cloudHands: [] };

const isHand = (entry: string) => entry.trim().startsWith("computer:");

/** Cloud computers by hand id. One that shares its number with an own computer isn't told apart: left out. */
export function setupComputers(
  computers: readonly {
    readonly boxId?: number | null | undefined;
    readonly connectedViaHelper?: boolean | undefined;
  }[],
  listed: readonly Pick<WorkComputerPolicyRecord, "id">[],
  off: ReadonlySet<string>,
): SetupComputers {
  const ownHands = new Set(ownComputersAccess(listed).allowed_computers);
  return {
    own: listed.filter((computer) => !off.has(computer.id)),
    cloudHands: computers.flatMap((computer) => {
      if (typeof computer.boxId !== "number" || computer.connectedViaHelper) return [];
      const hand = `computer:${computer.boxId}`;
      return ownHands.has(hand) ? [] : [hand];
    }),
  };
}

export function newBotComputers(
  proposed: readonly string[] | undefined,
  computers: SetupComputers = NO_SETUP_COMPUTERS,
  /** What the person left on this bot's card, when it has one. */
  reviewed?: readonly string[] | undefined,
): { readonly allowed_computers: readonly string[]; readonly personal_mac_ids: readonly string[] } {
  const cloud = new Set(computers.cloudHands);
  const kept = (reviewed ?? proposed ?? [])
    .map((entry) => entry.trim())
    .filter((entry) => entry === "ephemeral" || cloud.has(entry));
  const takenOff =
    reviewed !== undefined && (proposed ?? []).some(isHand) && !reviewed.some(isHand);
  const own = ownComputersAccess(takenOff ? [] : computers.own);
  const allowed = [...new Set([...kept, ...own.allowed_computers])];
  return {
    allowed_computers: kept.length > 0 ? allowed : [...new Set(["ephemeral", ...allowed])],
    personal_mac_ids: own.personal_mac_ids,
  };
}
