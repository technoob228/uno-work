/**
 * The demo computer hears dictation: the words of a made-up phrase come one by
 * one while the person holds the microphone, whatever is said into it.
 * `?dictation=breaks`: the voice service fails on the first take, Retry works.
 */
import { type UnoTranscribeStreamEvent, WS_METHODS } from "@t3tools/contracts";

const PHRASES = [
  "Make the headline on the pricing page shorter and move the button under it",
  "and check how it looks on a phone",
  "then send me the link",
];
const WORD_MS = 170;

let take = -1;
let failed = false;
let spoken: ReturnType<typeof setInterval> | null = null;

const breaks = () => new URLSearchParams(location.search).get("dictation") === "breaks";
const phrase = () => PHRASES[Math.max(0, take) % PHRASES.length]!;
const hush = () => {
  if (spoken) clearInterval(spoken);
  spoken = null;
};

/** A take starts: `ready` first, then `emit` sends what is heard to the page. */
export function startDemoDictation(
  emit: (event: UnoTranscribeStreamEvent) => void,
): ReadonlyArray<UnoTranscribeStreamEvent> {
  hush();
  take += 1;
  const words = phrase().split(" ");
  let heard = 0;
  spoken = setInterval(() => {
    heard += 1;
    emit({ type: "partial", text: words.slice(0, heard).join(" ") });
    if (heard >= words.length || (breaks() && !failed && heard >= 6)) hush();
  }, WORD_MS);
  return [{ type: "ready", model: "demo" }];
}

export function answerDictationRpc(
  tag: string,
  body: Readonly<Record<string, unknown>>,
  emit: (event: UnoTranscribeStreamEvent) => void,
): unknown {
  switch (tag) {
    case WS_METHODS.unoTranscribeStreamAudio:
      return {};
    case WS_METHODS.unoTranscribeStreamStop:
      hush();
      if (body["cancel"] === true) return {};
      setTimeout(() => {
        if (breaks() && !failed) {
          emit({ type: "error", reason: "gateway", message: "closed", fallbackToBatch: true });
        } else {
          emit({ type: "done", text: phrase(), model: "demo" });
        }
      }, 350);
      return {};
    case WS_METHODS.unoTranscribeAudio:
      if (breaks() && !failed) {
        failed = true;
        return Promise.reject(new Error("status 502"));
      }
      return new Promise((done) =>
        setTimeout(() => done({ text: phrase() }), 700),
      );
    default:
      return undefined;
  }
}
