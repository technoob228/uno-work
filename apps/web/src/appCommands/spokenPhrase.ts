/**
 * A spoken phrase outside dictation (the bot's composer, the quick bar):
 * an exact command runs now, without a model; anything else is the brain's.
 * `doc.new` and the like also go to the brain afterwards, with a note that the
 * app already did its part.
 *
 * @module appCommands/spokenPhrase
 */
import { appCommandSpec } from "@t3tools/shared/appCommands";

import { alreadyDoneNote, sendToBrain } from "./brainBridge";
import { type GrammarContext, matchExactCommand, type MatchedCommand } from "./commandGrammar";
import { currentAppCommandBot, hasAppCommandHandler, runAppCommand } from "./commandBus";

let grammarContext: () => GrammarContext = () => ({});

/** The runtime tells the grammar the bots and recent docs it may name. */
export function setGrammarContextProvider(provider: () => GrammarContext): void {
  grammarContext = provider;
}

export function currentGrammarContext(): GrammarContext {
  return grammarContext();
}

/** The exact command this phrase is, when something on screen can run it now. */
export function runnableSpokenCommand(phrase: string): MatchedCommand | null {
  const command = matchExactCommand(phrase, grammarContext());
  if (!command) return null;
  return hasAppCommandHandler(command.id) ? command : null;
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
  },
): boolean {
  const command = runnableSpokenCommand(phrase);
  if (!command) return false;
  const botId = options.botId ?? currentAppCommandBot();
  void runAppCommand(command.id, command.args, {
    source: options.source,
    phrase,
    botId,
    ...(options.phraseAt !== undefined ? { phraseAt: options.phraseAt } : {}),
  }).then(({ outcome }) => {
    if (!outcome.ok || !botId || !appCommandSpec(command.id).alsoToBrain) return;
    const note = alreadyDoneNote([outcome.summary]);
    const panel = outcome.brainPanel;
    void sendToBrain(botId, {
      text: phrase,
      activePanel: panel
        ? { ...panel, content_excerpt: `${note}\n\n${panel.content_excerpt ?? ""}`.trim() }
        : { source: "app", title: "Uno Work", content_excerpt: note },
    });
  });
  return true;
}
