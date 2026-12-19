/**
 * PlanLimitsService — Home's "AI plan limits": how much of the person's own
 * Claude and ChatGPT plan is used, from this computer's Claude Code and
 * Codex sign-ins (`uno.computer.planLimits`), and the limits of every other
 * harness signed in here, each read by its own driver (harnessRows.ts).
 *
 * One reader per daemon (its 5-minute cache and the Keychain's "don't ask
 * again" live here, not per connection); the CLIs' homes are taken from the
 * settings on every read. The reading itself, and what it never does with
 * the tokens, is in `planLimitsReader.ts`.
 *
 * @module planLimits/PlanLimitsService
 */
import os from "node:os";
import nodePath from "node:path";

import type { PlanLimits, PlanLimitsInput } from "@t3tools/contracts";
import { Context, Effect, Layer } from "effect";

import { ServerConfig } from "../config.ts";
import { ProviderInstanceRegistry } from "../provider/Services/ProviderInstanceRegistry.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { openHarnessLimits, type HarnessCandidate } from "./harnessRows.ts";
import {
  makeMacClaudeKeychain,
  openPlanLimitsReader,
  planLimitsHomes,
} from "./planLimitsReader.ts";

export interface PlanLimitsServiceShape {
  /**
   * Never fails: a computer without sign-ins has no accounts. `maxAgeMs`: how
   * old the numbers may be when this read has a reason to want them fresher
   * than the 5-minute cache (a chat just stopped at the limit).
   */
  readonly read: (
    input: PlanLimitsInput,
    options?: { readonly maxAgeMs?: number },
  ) => Effect.Effect<PlanLimits>;
}

export class PlanLimitsService extends Context.Service<PlanLimitsService, PlanLimitsServiceShape>()(
  "t3/planLimits/PlanLimitsService",
) {}

export const makePlanLimitsService = () =>
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    const settings = yield* ServerSettingsService;
    const registry = yield* ProviderInstanceRegistry;
    const harnessLimits = openHarnessLimits();
    const reader = yield* Effect.promise(() =>
      openPlanLimitsReader({
        cacheFile: nodePath.join(config.stateDir, "plan-limits.json"),
        keychain: process.platform === "darwin" ? makeMacClaudeKeychain() : null,
      }),
    );

    /** The other harnesses' rows (harnessRows.ts); none when the registry can't answer. */
    const readHarnesses = (input: PlanLimitsInput, options?: { readonly maxAgeMs?: number }) =>
      registry.listInstances.pipe(
        Effect.flatMap((instances) =>
          Effect.forEach(
            instances,
            (instance) =>
              instance.snapshot.getSnapshot.pipe(
                Effect.map(
                  (snapshot): HarnessCandidate => ({
                    snapshot,
                    ...(instance.readLimits ? { readLimits: instance.readLimits } : {}),
                  }),
                ),
              ),
            { concurrency: "unbounded" },
          ),
        ),
        Effect.flatMap((candidates) =>
          Effect.promise(() =>
            harnessLimits.read(candidates, {
              ...(input.signInsOnly ? { signInsOnly: true } : {}),
              ...(options?.maxAgeMs !== undefined ? { maxAgeMs: options.maxAgeMs } : {}),
            }),
          ),
        ),
        Effect.orElseSucceed(() => []),
      );

    const readAccounts: PlanLimitsServiceShape["read"] = (input, options) =>
      settings.getSettings.pipe(
        Effect.map((current) => planLimitsHomes(current, os.homedir(), process.env)),
        Effect.flatMap((homes) =>
          Effect.promise(() =>
            reader.read({
              homes,
              ...(input.signInsOnly ? { signInsOnly: true } : {}),
              ...(options?.maxAgeMs !== undefined ? { maxAgeMs: options.maxAgeMs } : {}),
            }),
          ),
        ),
        Effect.orElseSucceed((): PlanLimits => ({ accounts: [] })),
      );

    const read: PlanLimitsServiceShape["read"] = (input, options) =>
      Effect.all([readAccounts(input, options), readHarnesses(input, options)], {
        concurrency: "unbounded",
      }).pipe(
        Effect.map(
          ([plans, harnesses]): PlanLimits => ({
            accounts: plans.accounts,
            ...(harnesses.length > 0 ? { harnesses } : {}),
          }),
        ),
      );

    return { read } satisfies PlanLimitsServiceShape;
  });

export const PlanLimitsServiceLive = Layer.effect(PlanLimitsService, makePlanLimitsService());
