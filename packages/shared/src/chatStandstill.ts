/**
 * Why a chat that nobody works in stands still: it was stopped half way, its
 * request got no answer, or its last answer ends with a question to the
 * person. The daemon says it in the chat inventory, where the whole answer is
 * at hand; the client does the same with an older daemon's short excerpts.
 *
 * Pure, tested in chatStandstill.test.ts.
 */
import { isPlanLimitText } from "./planLimitRules.ts";

export interface ChatStandstill {
  /** "limit": the plan's limit; "error": anything else that broke it off; "unanswered": the person's request has no answer. */
  readonly stopped?: "limit" | "error" | "unanswered";
  /** What its last answer asks the person, in its own words. */
  readonly asks?: string;
  /** It is an offer to do more ("Want me to…?"): the work asked for is done. */
  readonly offer?: boolean;
}

export interface StandstillInput {
  readonly status: "running" | "waiting" | "idle" | "error";
  readonly lastError?: string | null | undefined;
  /** The person stopped it themselves: it stays stopped. */
  readonly stoppedByPerson?: boolean | undefined;
  readonly last: { readonly role: "user" | "assistant"; readonly text: string } | null | undefined;
}

const MAX_QUESTION = 400;
const LIST_ITEM = /^\s*(?:[-*•]|\d{1,2}[.)])\s+\S/;
/** What may stand after the question mark: quotes, bold, a bracket, an emoji. */
const ENDS_ASKING =
  /\?[\s*_"'»”’)\]]*(?:(?:[\u2600-\u27bf]|[\u{1f000}-\u{1faff}])\ufe0f?\s*)*$/u;
const OFFER =
  /^(?:(?:do you |if you )?(?:want|need|like)\b|would you like\b|(?:shall|should|can) i\b|хочешь|хотите|(?:мне )?(?:сделать|добавить|продолжить)\b)/i;
/** "Anything else?" asks for nothing. */
const COURTESY =
  /(?:anything else|something else|what'?s next|how does (?:that|this) (?:look|sound)|what do you think|что-(?:то|нибудь) ещ[её]|ч(?:то|ем) (?:ещё|еще)|что дальше|как тебе|как вам|что скаж(?:ешь|ете))/i;

const plain = (text: string): string =>
  text
    .replace(/\*\*|__|`/g, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\[([^\]]+)\]\([^)\s]+\)/g, "$1")
    .trim();

/** The last sentence of a line that ends with a question mark. */
function lastQuestion(line: string): string | null {
  if (!ENDS_ASKING.test(line)) return null;
  const end = line.lastIndexOf("?");
  const before = line.slice(0, end);
  // A new sentence starts after a full stop and a space, not inside "1.5" or "site.com".
  const breaks = [...before.matchAll(/[.!?…]["»”)]?\s+(?=[\p{Lu}«"“(])/gu)];
  const last = breaks.at(-1);
  const from = last === undefined ? 0 : last.index + last[0].length;
  return line.slice(from, end + 1).trim();
}

/** The question an answer ends with, together with the choices listed under it. */
export function questionAtEnd(text: string): string | null {
  const lines = plain(text)
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0);
  let end = lines.length;
  while (end > 0 && LIST_ITEM.test(lines[end - 1]!) && !ENDS_ASKING.test(lines[end - 1]!)) end -= 1;
  const asked = lines[end - 1];
  if (asked === undefined) return null;
  const question = lastQuestion(asked.replace(/^\s*(?:[-*•]|\d{1,2}[.)])\s+/, ""));
  if (question === null || question.length < 4) return null;
  const choices = lines.slice(end).map((line) => line.trim());
  const whole = [question, ...choices].join("\n");
  return whole.length <= MAX_QUESTION ? whole : question.slice(-MAX_QUESTION);
}

export function chatStandstill(input: StandstillInput): ChatStandstill {
  if (input.status === "running" || input.status === "waiting") return {};
  const { last } = input;
  if (
    isPlanLimitText(input.lastError) ||
    (last?.role === "assistant" && isPlanLimitText(last.text))
  ) {
    return { stopped: "limit" };
  }
  if (input.stoppedByPerson === true) return {};
  if (input.status === "error") return { stopped: "error" };
  if (!last) return {};
  if (last.role === "user") return { stopped: "unanswered" };
  const asks = questionAtEnd(last.text);
  if (asks === null || COURTESY.test(asks)) return {};
  return OFFER.test(asks) ? { asks, offer: true } : { asks };
}
