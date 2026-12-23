import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { MachineAppsService } from "../machineApps/MachineAppsService.ts";
import {
  ComputerResourcesService,
  type ExecResult,
  makeComputerResourcesService,
} from "./ComputerResourcesService.ts";

const machineApps = new Proxy({} as Record<string | symbol, unknown>, {
  get: () => Effect.succeed([]),
}) as unknown as MachineAppsService["Service"];

const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                              100000.
Pages active:                            200000.
Pages inactive:                          200000.
Pages speculative:                        10000.
Pages wired down:                        100000.
Pages occupied by compressor:             50000.
File-backed pages:                       150000.
`;

/** A Mac, where every reading of the memory starts a program: they can be counted. */
function mac() {
  const counts = { memory: 0 };
  const exec = async (command: string): Promise<ExecResult> => {
    if (command === "vm_stat") counts.memory += 1;
    return {
      code: 0,
      stdout: command === "vm_stat" ? VM_STAT : "",
      stderr: "",
      missing: command === "docker",
    };
  };
  return { counts, exec };
}

const run = <A>(
  options: Parameters<typeof makeComputerResourcesService>[0],
  use: (service: ComputerResourcesService["Service"]) => Promise<A>,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const service = yield* ComputerResourcesService;
      return yield* Effect.promise(() => use(service));
    }).pipe(
      Effect.provide(
        Layer.effect(ComputerResourcesService, makeComputerResourcesService(options)).pipe(
          Layer.provide(Layer.succeed(MachineAppsService, machineApps)),
        ),
      ),
    ),
  );

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (done: () => boolean | Promise<boolean>, what: string) => {
  const end = Date.now() + 8_000;
  while (!(await done())) {
    if (Date.now() > end) throw new Error(`Timed out: ${what}`);
    await sleep(10);
  }
};

describe("the history sampler", () => {
  it("by default reads the computer all the time", async () => {
    const { counts, exec } = mac();
    await run({ platform: "darwin", exec, historyStepMs: 20 }, () =>
      until(() => counts.memory > 3, "samples without a question"),
    );
  });

  it("only while watched: silent before the first question and after the last one", async () => {
    const { counts, exec } = mac();
    await run(
      { platform: "darwin", exec, historyStepMs: 20, watchedForMs: 400, onlyWhileWatched: true },
      async (service) => {
        await sleep(200);
        expect(counts.memory).toBe(0);

        const first = await Effect.runPromise(service.snapshot);
        expect(first.memory.totalMb).toBeGreaterThan(0);
        expect(first.history).toEqual([]);

        // While it is watched the chart fills by itself.
        const afterFirst = counts.memory;
        await until(() => counts.memory > afterFirst + 3, "samples while watched");
        await until(async () => {
          const next = await Effect.runPromise(service.snapshot);
          return next.history.length > 1;
        }, "a chart with points");

        // Nobody asks any more: it stops.
        await sleep(600);
        const stopped = counts.memory;
        await sleep(300);
        expect(counts.memory).toBe(stopped);

        // Coming back starts a new chart: the pause is not drawn as one long step.
        const back = await Effect.runPromise(service.snapshot);
        expect(back.history).toEqual([]);
      },
    );
  }, 20_000);
});
