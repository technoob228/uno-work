/**
 * Quick Bar: an exact phrase ("открой доску", "закрой панель", "сделай
 * документ про…", "стоп") runs at once, without a model (spec §4.8). The pill
 * only matches the words; the Uno Work window owns places, the panel and the
 * open document and runs the command there. When nothing on screen can run
 * it, the phrase goes to the brain as before.
 *
 * @module components/uno2/summonExactCommand
 */
import type { DesktopAppCommandResult, DesktopSummonBridge } from "@t3tools/contracts";
import type { AppCommandId } from "@t3tools/shared/appCommands";

import { matchExactCommand, type MatchedCommand } from "../../appCommands/commandGrammar";

/** Commands whose result is something to look at: Uno Work comes to the front. */
const REVEALS: ReadonlySet<AppCommandId> = new Set<AppCommandId>([
  "nav.open",
  "nav.bot",
  "doc.new",
  "doc.open",
  "panel.open",
  "browser.open",
]);

export interface PillCommandRun {
  readonly command: MatchedCommand;
  readonly result: DesktopAppCommandResult;
  readonly ms: number;
}

/** The exact command in a typed or spoken pill phrase, or null (then it is the brain's). */
export function pillExactCommand(
  phrase: string,
  bots: readonly { readonly id: string; readonly name: string }[],
): MatchedCommand | null {
  return matchExactCommand(phrase, {
    botNames: bots.map((bot) => ({ id: bot.id, name: bot.name })),
  });
}

/**
 * Run the command in the Uno Work window. `stopLocally` runs first for
 * `app.stop`: the pill's own speech and hands stop even if the window is gone.
 */
export async function runPillCommand(
  bridge: DesktopSummonBridge | null | undefined,
  command: MatchedCommand,
  phrase: string,
  options: {
    readonly botId: string | null;
    readonly stopLocally: () => void;
    readonly fromBrain?: boolean;
  },
): Promise<PillCommandRun> {
  const startedAt = performance.now();
  if (command.id === "app.stop") options.stopLocally();
  const result: DesktopAppCommandResult = bridge?.runAppCommandInMain
    ? await bridge
        .runAppCommandInMain({
          id: command.id,
          args: command.args,
          phrase,
          botId: options.botId,
          reveal: REVEALS.has(command.id),
          ...(options.fromBrain ? { fromBrain: true } : {}),
        })
        .catch(() => ({ ok: false as const, reason: "failed" as const }))
    : { ok: false, reason: "no-window" };
  return { command, result, ms: Math.round(performance.now() - startedAt) };
}

/** Stop is done in the pill whatever the window says; others count only when the window ran them. */
export function pillCommandHandled(run: PillCommandRun): boolean {
  return run.result.ok || run.command.id === "app.stop";
}
