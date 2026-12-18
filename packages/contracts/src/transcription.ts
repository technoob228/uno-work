import { Schema } from "effect";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * uno.transcribeAudio — dictation clips recorded in the web client are
 * transcribed server-side through the Uno Gateway `/audio/transcriptions`
 * route, so the account API key never reaches the browser.
 */

/** ~16 MB of base64 ≈ 12 MB of audio — far above any realistic dictation clip. */
export const UNO_TRANSCRIBE_MAX_BASE64_LENGTH = 16_000_000;

export const UnoTranscribeAudioInput = Schema.Struct({
  audioBase64: TrimmedNonEmptyString.check(Schema.isMaxLength(UNO_TRANSCRIBE_MAX_BASE64_LENGTH)),
  mimeType: TrimmedNonEmptyString,
  fileName: Schema.optional(Schema.String),
  /** ISO-639-1 hint ("ru", "en"); omitted = the model detects. */
  language: Schema.optional(Schema.String),
});
export type UnoTranscribeAudioInput = typeof UnoTranscribeAudioInput.Type;

export const UnoTranscribeAudioResult = Schema.Struct({
  text: Schema.String,
});
export type UnoTranscribeAudioResult = typeof UnoTranscribeAudioResult.Type;

export class UnoTranscriptionError extends Schema.TaggedErrorClass<UnoTranscriptionError>()(
  "UnoTranscriptionError",
  {
    message: Schema.String,
    reason: Schema.optional(Schema.Literals(["missing-api-key", "invalid-audio", "gateway"])),
  },
) {}

/**
 * uno.transcribeStream* — real-time word-by-word dictation over the Uno Gateway
 * WebSocket (`GET /v1/audio/transcriptions/stream`) or OpenRouter Realtime
 * WebSocket (`elevenlabs/scribe-v3-live`). Binary 16 kHz mono PCM chunks stream
 * from browser → local daemon → upstream, returning live `partial` and
 * `committed` transcript events.
 */
export const UNO_TRANSCRIBE_STREAM_MODEL = "elevenlabs/scribe-v3-live";
export const UNO_TRANSCRIBE_STREAM_SAMPLE_RATE = 16_000;

export const UnoTranscribeStreamSessionInput = Schema.Struct({
  sessionId: TrimmedNonEmptyString,
  sampleRate: Schema.Number,
  language: Schema.optional(Schema.String),
});
export type UnoTranscribeStreamSessionInput = typeof UnoTranscribeStreamSessionInput.Type;

export const UnoTranscribeStreamAudioInput = Schema.Struct({
  sessionId: TrimmedNonEmptyString,
  /** Base64-encoded 16-bit little-endian mono PCM bytes. */
  audioBase64: Schema.String,
});
export type UnoTranscribeStreamAudioInput = typeof UnoTranscribeStreamAudioInput.Type;

export const UnoTranscribeStreamStopInput = Schema.Struct({
  sessionId: TrimmedNonEmptyString,
  cancel: Schema.optional(Schema.Boolean),
});
export type UnoTranscribeStreamStopInput = typeof UnoTranscribeStreamStopInput.Type;

export const UnoTranscribeStreamEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("ready"),
    model: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("partial"),
    text: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("committed"),
    text: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("done"),
    text: Schema.String,
    model: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("error"),
    message: Schema.String,
    reason: Schema.optional(Schema.Literals(["missing-api-key", "invalid-audio", "gateway"])),
    fallbackToBatch: Schema.Boolean,
  }),
]);
export type UnoTranscribeStreamEvent = typeof UnoTranscribeStreamEvent.Type;

/**
 * uno.describeVideo — Loom Work (28.10): a screen recording made in Work is
 * watched by the Uno Gateway's `POST /video/describe` (speech + what was on
 * screen, one multimodal call). The browser first stages the small "agent
 * copy" of the recording on the computer; the daemon reads it from there, so
 * no 20 MB frame goes over the WebSocket and the key stays server-side.
 */
export const UNO_DESCRIBE_VIDEO_MAX_BYTES = 25 * 1024 * 1024;
/** One part (and a recording in one call). */
export const UNO_DESCRIBE_VIDEO_MAX_SECONDS = 10 * 60;
/** A long recording, watched from its parts in Uno Drive. */
export const UNO_DESCRIBE_VIDEO_LONG_MAX_SECONDS = 60 * 60;

export const UnoDescribeVideoDrivePart = Schema.Struct({
  key: TrimmedNonEmptyString.check(Schema.isMaxLength(900)),
  durationSec: Schema.Number,
});
export type UnoDescribeVideoDrivePart = typeof UnoDescribeVideoDrivePart.Type;

export const UNO_DESCRIBE_VIDEO_MAX_EVENTS = 2000;

export const UnoDescribeVideoEvent = Schema.Struct({
  t: Schema.Number,
  kind: Schema.Literal("click"),
  x: Schema.optional(Schema.Number),
  y: Schema.optional(Schema.Number),
});
export type UnoDescribeVideoEvent = typeof UnoDescribeVideoEvent.Type;

export const UnoDescribeVideoTimelineEntry = Schema.Struct({
  /** Seconds from the start of the recording. */
  t: Schema.Number,
  say: Schema.String,
  see: Schema.String,
  do: Schema.String,
});
export type UnoDescribeVideoTimelineEntry = typeof UnoDescribeVideoTimelineEntry.Type;

export const UnoDescribeVideoInput = Schema.Struct({
  /**
   * One file inside the home folder (`~/.uno-recordings/<id>/agent.webm` or
   * absolute) — sent to `/video/describe`. Or:
   */
  path: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(4096))),
  /** …the parts of a long recording already in Uno Drive, in order — `/video/describe/drive`. */
  driveParts: Schema.optional(
    Schema.Array(UnoDescribeVideoDrivePart).check(Schema.isMaxLength(24)),
  ),
  mimeType: TrimmedNonEmptyString,
  durationSec: Schema.Number,
  /**
   * "timeline": also second by second — what is said, where the cursor is
   * and what happens (the gateway's timeline mode; an older gateway ignores it).
   */
  mode: Schema.optional(Schema.Literal("timeline")),
  /** Clicks Work saw: seconds from the start, x/y as fractions of the frame. */
  events: Schema.optional(
    Schema.Array(UnoDescribeVideoEvent).check(Schema.isMaxLength(UNO_DESCRIBE_VIDEO_MAX_EVENTS)),
  ),
});
export type UnoDescribeVideoInput = typeof UnoDescribeVideoInput.Type;

export const UnoDescribeVideoResult = Schema.Struct({
  /** Verbatim transcript of what was said ("" when nobody spoke). */
  speech: Schema.String,
  /** What was on screen, with readable text quoted. */
  visual: Schema.String,
  /** Second by second (mode "timeline", from a gateway that has it). */
  timeline: Schema.optional(Schema.Array(UnoDescribeVideoTimelineEntry)),
});
export type UnoDescribeVideoResult = typeof UnoDescribeVideoResult.Type;

export class UnoDescribeVideoError extends Schema.TaggedErrorClass<UnoDescribeVideoError>()(
  "UnoDescribeVideoError",
  {
    message: Schema.String,
    reason: Schema.optional(
      Schema.Literals(["missing-api-key", "invalid-path", "too-large", "unsupported", "gateway"]),
    ),
  },
) {}

/**
 * uno.describeScreen — Quick Bar screen vision: a single captured screen or
 * active window JPEG is summarized server-side through the Uno Gateway so bots
 * see what is on screen without exposing the account API key to the renderer.
 */
export const UNO_DESCRIBE_SCREEN_MAX_BASE64_LENGTH = 8_000_000;

export const UnoDescribeScreenInput = Schema.Struct({
  imageBase64: TrimmedNonEmptyString.check(
    Schema.isMaxLength(UNO_DESCRIBE_SCREEN_MAX_BASE64_LENGTH),
  ),
  mimeType: TrimmedNonEmptyString,
  sourceTitle: Schema.optional(Schema.String),
  promptHint: Schema.optional(Schema.String),
});
export type UnoDescribeScreenInput = typeof UnoDescribeScreenInput.Type;

export const UnoDescribeScreenResult = Schema.Struct({
  description: Schema.String,
});
export type UnoDescribeScreenResult = typeof UnoDescribeScreenResult.Type;

export class UnoDescribeScreenError extends Schema.TaggedErrorClass<UnoDescribeScreenError>()(
  "UnoDescribeScreenError",
  {
    message: Schema.String,
    reason: Schema.optional(Schema.Literals(["missing-api-key", "invalid-image", "gateway"])),
  },
) {}

/**
 * uno.perceiveMultimodal — Direct audio + screen perception for Quick Bar.
 * Sends raw voice audio (`input_audio`) and/or screen frame (`image_url`) in a
 * single call to a native multimodal model on the Uno Gateway, avoiding a
 * separate STT + screenshot-description round-trip when supported.
 */
export const UnoPerceiveMultimodalInput = Schema.Struct({
  text: Schema.optional(Schema.String),
  audioBase64: Schema.optional(
    TrimmedNonEmptyString.check(Schema.isMaxLength(UNO_TRANSCRIBE_MAX_BASE64_LENGTH)),
  ),
  audioMimeType: Schema.optional(TrimmedNonEmptyString),
  imageBase64: Schema.optional(
    TrimmedNonEmptyString.check(Schema.isMaxLength(UNO_DESCRIBE_SCREEN_MAX_BASE64_LENGTH)),
  ),
  imageMimeType: Schema.optional(TrimmedNonEmptyString),
  sourceTitle: Schema.optional(Schema.String),
  /** Optional model override (e.g. bot's Chatting model if natively multimodal). */
  model: Schema.optional(TrimmedNonEmptyString),
});
export type UnoPerceiveMultimodalInput = typeof UnoPerceiveMultimodalInput.Type;

export const UnoPerceiveMultimodalResult = Schema.Struct({
  /** "native" when audio/screen went straight to the multimodal model. */
  mode: Schema.Literals(["native"]),
  model: Schema.String,
  /** Verbatim speech heard by the model ("" when no audio was sent). */
  transcript: Schema.String,
  /** Short direct answer for simple questions, or "" when work is handed to the bot. */
  reply: Schema.String,
  /** Structured visual summary when screen was attached (for bot handoff context). */
  screenSummary: Schema.String,
  /** True when the request requires the bot's tools, memory, files, or background work. */
  needsBotWork: Schema.Boolean,
});
export type UnoPerceiveMultimodalResult = typeof UnoPerceiveMultimodalResult.Type;

export class UnoPerceiveMultimodalError extends Schema.TaggedErrorClass<UnoPerceiveMultimodalError>()(
  "UnoPerceiveMultimodalError",
  {
    message: Schema.String,
    reason: Schema.optional(
      Schema.Literals(["missing-api-key", "unsupported-model", "invalid-media", "gateway"]),
    ),
  },
) {}
