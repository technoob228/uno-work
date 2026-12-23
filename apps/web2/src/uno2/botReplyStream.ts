/**
 * A bot's reply by words (Misha 15.12: "нужно, чтобы был стриминг"):
 * `POST /v1/bots/{id}/messages` with `"stream": true` answers Server-Sent
 * Events — `data: {"step":N,"delta":"…"}` while the bot writes, then
 * `data: {"done":<the same JSON a plain reply has>}` or
 * `data: {"error":"VOICE_FAILED","message":"…"}` (uno-fluid-bot `handler.ts`).
 * A service that doesn't stream yet answers plain JSON; the client takes both.
 *
 * Pure parsing (no React); `readBotReplyStream` reads a fetch body.
 *
 * @module uno2/botReplyStream
 */
import type { SendBotMessageResponse, VoiceInterimUpdate } from "./types";

export type BotReplyStreamEvent =
  | { readonly kind: "delta"; readonly step: number; readonly delta: string }
  | { readonly kind: "interim"; readonly interim: VoiceInterimUpdate }
  | { readonly kind: "done"; readonly result: SendBotMessageResponse }
  | { readonly kind: "error"; readonly code: string; readonly message: string };

/** The reply failed on the bot's side mid-way (`{"error": …}` in the stream). */
export class BotReplyStreamError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message || "The bot couldn't answer");
    this.name = "BotReplyStreamError";
    this.code = code;
  }
}

/** One `data:` payload → an event; anything else (comments, unknown shapes) → null. */
export function botReplyEventOf(data: string): BotReplyStreamEvent | null {
  const text = data.trim();
  if (!text || text === "[DONE]") return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (record.done && typeof record.done === "object") {
    return { kind: "done", result: record.done as SendBotMessageResponse };
  }
  if (typeof record.error === "string" || (record.error && typeof record.error === "object")) {
    const code = typeof record.error === "string" ? record.error : "ERROR";
    const message =
      typeof record.message === "string"
        ? record.message
        : typeof (record.error as { message?: unknown }).message === "string"
          ? String((record.error as { message: string }).message)
          : "";
    return { kind: "error", code, message };
  }
  if (record.interim && typeof record.interim === "object" && !Array.isArray(record.interim)) {
    const raw = record.interim as Record<string, unknown>;
    const text = typeof raw.text === "string" ? raw.text.trim() : "";
    if (!text) return null;
    const eta = typeof raw.eta === "string" ? raw.eta.trim() : "";
    const tools = Array.isArray(raw.tools)
      ? raw.tools.filter(
          (item): item is string => typeof item === "string" && item.trim().length > 0,
        )
      : [];
    const step = typeof raw.step === "number" && Number.isFinite(raw.step) ? raw.step : 1;
    const at = typeof raw.at === "string" ? raw.at : "";
    return {
      kind: "interim",
      interim: { text, eta, tools, step, at },
    };
  }
  if (typeof record.delta === "string") {
    const step = typeof record.step === "number" && Number.isFinite(record.step) ? record.step : 1;
    return { kind: "delta", step, delta: record.delta };
  }
  return null;
}

/**
 * Text → events, chunk by chunk: an event may be cut anywhere between chunks
 * (mid-line, mid-JSON, between `\r` and `\n`), and one chunk may carry many.
 * Events end at a blank line; `data:` lines of one event are joined by `\n`.
 */
export function createSseParser(onEvent: (event: BotReplyStreamEvent) => void) {
  let buffer = "";
  let data: string[] = [];
  const dispatch = () => {
    if (data.length === 0) return;
    const event = botReplyEventOf(data.join("\n"));
    data = [];
    if (event) onEvent(event);
  };
  const line = (raw: string) => {
    if (raw === "") {
      dispatch();
      return;
    }
    if (raw.startsWith(":")) return;
    const colon = raw.indexOf(":");
    const field = colon === -1 ? raw : raw.slice(0, colon);
    if (field !== "data") return;
    let value = colon === -1 ? "" : raw.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    data.push(value);
  };
  return {
    feed(chunk: string) {
      buffer += chunk;
      // A lone `\r` at the end may be half of `\r\n`: wait for the next chunk.
      for (;;) {
        const match = /\r\n|\n|\r(?!$)/.exec(buffer);
        if (!match) break;
        line(buffer.slice(0, match.index));
        buffer = buffer.slice(match.index + match[0].length);
      }
    },
    end() {
      if (buffer) {
        line(buffer.replace(/\r$/, ""));
        buffer = "";
      }
      dispatch();
    },
  };
}

/** Whether a response is the streamed form (else it is the plain JSON reply). */
export function isEventStream(response: Pick<Response, "headers">): boolean {
  return (response.headers.get("content-type") ?? "").toLowerCase().includes("text/event-stream");
}

/**
 * Reads a streamed reply to its end: words go to `onDelta` as they come, the
 * final `done` is returned. An `error` event, or a stream that ends without
 * `done`, throws.
 */
export async function readBotReplyStream(
  body: ReadableStream<Uint8Array>,
  onDelta: (step: number, delta: string) => void,
  onInterim?: (interim: VoiceInterimUpdate) => void,
): Promise<SendBotMessageResponse> {
  let result: SendBotMessageResponse | null = null;
  let failure: BotReplyStreamError | null = null;
  const parser = createSseParser((event) => {
    if (failure || result) return;
    if (event.kind === "delta") onDelta(event.step, event.delta);
    else if (event.kind === "interim") onInterim?.(event.interim);
    else if (event.kind === "done") result = event.result;
    else failure = new BotReplyStreamError(event.code, event.message);
  });
  const reader = body.getReader();
  const decoder = new TextDecoder();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parser.feed(decoder.decode(value, { stream: true }));
      if (failure) throw failure;
    }
    parser.feed(decoder.decode());
    parser.end();
  } finally {
    reader.releaseLock();
  }
  if (failure) throw failure;
  if (!result) throw new Error("The reply was cut off. Try again.");
  return result;
}

/**
 * What the reply shows while it streams: the words of its latest step (a
 * step that called a tool is followed by another; only the last one is the
 * answer, as in the final message).
 */
export function appendLiveReply(
  live: { readonly step: number; readonly text: string },
  step: number,
  delta: string,
): { readonly step: number; readonly text: string } {
  if (step > live.step) {
    // Ignore whitespace-only deltas on a step jump so a tool-only follow-up step
    // never blanks out the text the person is already reading.
    if (delta.trim().length === 0 && live.text.trim().length > 0) return live;
    return { step, text: delta };
  }
  if (step < live.step) return live;
  return { step, text: live.text + delta };
}
