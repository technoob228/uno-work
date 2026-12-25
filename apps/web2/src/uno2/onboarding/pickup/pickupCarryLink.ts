/**
 * The two ends of `pickupCarry`: the Uno Work of a computer and the bots.
 *
 * @module uno2/onboarding/pickup/pickupCarryLink
 */
import type { EnvironmentId } from "@t3tools/contracts";

import { environmentFetchJson, isEnvironmentHttpError } from "../../../environments/http/target";
import type { FluidBotsClient } from "../../fluidBotsApi";
import type {
  CarryBots,
  CarryComputer,
  CarryEntry,
  CarryLook,
  CarryStepAnswer,
} from "./pickupCarry";
import { within } from "./pickupRun";

const CARRY_PATH = "/api/manager/onboarding/carry";
/** The computer asks the console a few times, and may have just woken up. */
const STEP_WAIT_MS = 90_000;
const LOOK_WAIT_MS = 30_000;

const isLook = (raw: unknown): raw is CarryLook => {
  if (typeof raw !== "object" || raw === null) return false;
  const look = raw as Partial<Record<keyof CarryLook, unknown>>;
  return (
    typeof look.present === "boolean" &&
    typeof look.computer_id === "string" &&
    Array.isArray(look.schedules) &&
    Array.isArray(look.entries) &&
    typeof look.stays === "object" &&
    look.stays !== null
  );
};

export function carryComputer(
  computer: { readonly environmentId: string; readonly name: string },
  fetchJson: typeof environmentFetchJson = environmentFetchJson,
): CarryComputer {
  const post = <T>(body: object, wait: number): Promise<T> =>
    within(
      wait,
      fetchJson<T>({
        environmentId: computer.environmentId as EnvironmentId,
        pathname: CARRY_PATH,
        method: "POST",
        body,
      }),
    );
  return {
    name: computer.name,
    look: async (memory) => {
      try {
        const raw = await post<unknown>({ action: "look", ...(memory ? { memory } : {}) }, LOOK_WAIT_MS);
        if (!isLook(raw)) throw new Error("The computer gave an unexpected answer.");
        return raw;
      } catch (error) {
        // An older Uno Work there.
        if (isEnvironmentHttpError(error) && [404, 405, 501].includes(error.status)) return null;
        throw error;
      }
    },
    entries: async () => {
      try {
        const raw = await post<{ entries?: unknown }>({ action: "entries" }, LOOK_WAIT_MS);
        return Array.isArray(raw?.entries) ? (raw.entries as CarryEntry[]) : [];
      } catch (error) {
        if (isEnvironmentHttpError(error) && [404, 405, 501].includes(error.status)) return [];
        throw error;
      }
    },
    step: (step) => post<CarryStepAnswer>(step, STEP_WAIT_MS),
  };
}

export const carryBots = (client: Pick<FluidBotsClient, "carry" | "getMode" | "listBots">): CarryBots => ({
  carry: async (botId, body) => (await client.carry?.(botId, body)) ?? null,
  // Samples or no answer don't mean it is gone: then nothing is switched.
  has: async (botId) => {
    const bots = await client.listBots();
    if (client.getMode() !== "live") throw new Error("Your bots aren’t answering.");
    return bots.some((bot) => bot.id === botId);
  },
  name: async (botId) => (await client.listBots()).find((bot) => bot.id === botId)?.name ?? null,
});
