/**
 * Bot-service errors in words for a person. The clients throw `HTTP 502:
 * {"error":"bad gateway"}`: useful in a log, noise on a card or in a toast.
 *
 * @module uno2/botErrorText
 */
import { questionOver } from "./questionNumber";
import { unsentReason } from "./unsentBotMessages";

export const SERVICE_SILENT = "Uno isn’t answering right now. Try again in a minute.";
export const SERVICE_REFUSED = "Uno couldn’t do that. Try again.";

/** Its message is already written for the person. */
export class PlainWordsError extends Error {}

/** What the service said in words, or what to do when it only gave a code. */
export function botErrorText(error: unknown): string {
  if (error instanceof PlainWordsError) return error.message;
  const said = questionOver(error) ?? unsentReason(error);
  if (said) return said;
  const message = error instanceof Error ? error.message : String(error);
  return /^(?:HTTP )?5\d\d\b/.test(message) ? SERVICE_SILENT : SERVICE_REFUSED;
}
