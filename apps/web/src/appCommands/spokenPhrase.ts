/**
 * A spoken phrase outside dictation (the bot's composer, the quick bar):
 * an exact command runs now, without a model; anything else is the brain's.
 * `doc.new` and the like also go to the brain afterwards, with a note that the
 * app already did its part.
 *
 * @module appCommands/spokenPhrase
 */
import type { DesktopAppCommandRequest, DesktopAppCommandResult } from "@t3tools/contracts";
import { type AppCommandId, appCommandSpec, isAppCommandId } from "@t3tools/shared/appCommands";

import { alreadyDoneNote, sendToBrain } from "./brainBridge";
import { type GrammarContext, matchExactCommand, type MatchedCommand } from "./commandGrammar";
import {
  type AppCommandOutcome,
  currentAppCommandBot,
  hasAppCommandHandler,
  runAppCommand,
} from "./commandBus";

let grammarContext: () => GrammarContext = () => ({});

/** The runtime tells the grammar the bots and recent docs it may name. */
export function setGrammarContextProvider(provider: () => GrammarContext): void {
  grammarContext = provider;
}

export function currentGrammarContext(): GrammarContext {
  return grammarContext();
}

/**
 * Voice in a bot's chat is mostly talk to the bot: a one-word answer («Файлы.»,
 * «Отмени.», «Стоп.») must reach it. Only making or opening a document and the
 * panel run there as commands; the rest is the bot's.
 */
export function isChatVoiceCommand(id: AppCommandId): boolean {
  return id === "doc.new" || id === "doc.open" || id.startsWith("panel.");
}

/** "Стоп." / "Хватит" / "Stop" said on its own. */
export function isSpokenStop(phrase: string): boolean {
  return matchExactCommand(phrase, grammarContext())?.id === "app.stop";
}

/** The exact command this phrase is, when something on screen can run it now. */
export function runnableSpokenCommand(
  phrase: string,
  allow?: (id: AppCommandId) => boolean,
): MatchedCommand | null {
  const command = matchExactCommand(phrase, grammarContext());
  if (!command) return null;
  if (allow && !allow(command.id)) return null;
  return hasAppCommandHandler(command.id) ? command : null;
}

/**
 * Run an exact command heard in a phrase; `doc.new` and the like then go to
 * the brain too, with a note that the app already did its part.
 */
export async function runSpokenCommand(
  command: MatchedCommand,
  phrase: string,
  options: {
    readonly source: "voice" | "pill";
    readonly botId?: string | null;
    /** `performance.now()` when the phrase was final. */
    readonly phraseAt?: number;
    /** False when the brain itself asked for the command. */
    readonly toBrain?: boolean;
  },
): Promise<AppCommandOutcome> {
  const botId = options.botId ?? currentAppCommandBot();
  const { outcome } = await runAppCommand(command.id, command.args, {
    source: options.source,
    phrase,
    botId,
    ...(options.phraseAt !== undefined ? { phraseAt: options.phraseAt } : {}),
  });
  if (outcome.ok && botId && options.toBrain !== false && appCommandSpec(command.id).alsoToBrain) {
    const note = alreadyDoneNote([outcome.summary]);
    const panel = outcome.brainPanel;
    void sendToBrain(botId, {
      text: phrase,
      activePanel: panel
        ? { ...panel, content_excerpt: `${note}\n\n${panel.content_excerpt ?? ""}`.trim() }
        : { source: "app", title: "Uno Work", content_excerpt: note },
    });
  }
  return outcome;
}

/**
 * Run the phrase if it is an exact command. Returns true when it was one (the
 * caller then does not put the words in the composer or send them itself).
 */
export function routeSpokenPhrase(
  phrase: string,
  options: {
    readonly source: "voice" | "pill";
    readonly botId?: string | null;
    /** `performance.now()` when the phrase was final. */
    readonly phraseAt?: number;
    /** Which commands may run here (a bot's chat: `isChatVoiceCommand`). */
    readonly allow?: (id: AppCommandId) => boolean;
  },
): boolean {
  const command = runnableSpokenCommand(phrase, options.allow);
  if (!command) return false;
  void runSpokenCommand(command, phrase, options);
  return true;
}

/**
 * The Uno Work window's side of a Quick Bar command: the pill matched the
 * phrase, this window owns the places, the panel and the open document.
 * `no-handler` sends the phrase back to the brain.
 */
export async function answerPillCommand(
  request: DesktopAppCommandRequest,
  /** Tells the pill "taken" (it then never gives the phrase to the brain); false = too late. */
  accept: () => boolean = () => true,
): Promise<DesktopAppCommandResult> {
  if (!isAppCommandId(request.id))
    return { ok: false, reason: "failed", message: "Unknown command" };
  if (!hasAppCommandHandler(request.id)) return { ok: false, reason: "no-handler" };
  // The pill already gave up and sent the phrase to the brain: running it now would do it twice.
  if (!accept()) return { ok: false, reason: "timeout" };
  const outcome = await runSpokenCommand({ id: request.id, args: request.args }, request.phrase, {
    source: "pill",
    botId: request.botId,
    toBrain: request.fromBrain !== true,
  });
  return outcome.ok
    ? { ok: true, summary: outcome.summary }
    : { ok: false, reason: "failed", message: outcome.reason };
}
