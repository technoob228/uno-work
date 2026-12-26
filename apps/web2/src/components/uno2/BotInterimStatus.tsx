/**
 * Live 2-second interim progress & calibrated ETA UI for Fluid Bot chat.
 *
 * - `BotInterimStatusLine`: one calm line under the message box (never in
 *   the conversation) while slow tools/lookups run (fed by SSE `interim` events
 *   or `GET /v1/bots/{id}/stream` `live_interim`).
 * - `resolveLiveReplyPresentation`: pure transition helper ensuring zero
 *   flicker and zero duplicated text when the backend mirrors interim text
 *   over `on_delta` for legacy clients and then streams the real answer in a
 *   later step.
 *
 * @module components/uno2/BotInterimStatus
 */
import type { BotLiveReply, VoiceInterimUpdate } from "../../uno2/types";

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Strips a redundant `(${eta})` parenthetical from `text` when the ETA is
 * rendered right beside it as a subtle pill, preserving punctuation cleanly.
 */
export function stripInterimDuplicateEta(text: string, eta: string): string {
  const cleanText = text.trim();
  const cleanEta = eta.trim();
  if (!cleanText || !cleanEta) return cleanText;
  const pattern = new RegExp(`\\s*\\(\\s*${escapeRegExp(cleanEta)}\\s*\\)`, "gi");
  const stripped = cleanText
    .replace(pattern, "")
    .replace(/\s+([.,;!?])/g, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();
  return stripped || cleanText;
}

export type LiveReplyPresentation =
  | { readonly kind: "streamed"; readonly text: string }
  | { readonly kind: "interim"; readonly interim: VoiceInterimUpdate }
  | { readonly kind: "thinking" };

/**
 * Decides what renders in the incoming assistant slot without flicker or
 * duplicated text:
 * - While `liveStep <= interim.step` (including when the backend mirrors the
 *   interim sentence onto `on_delta(step, interim.text)` for older clients),
 *   render ONLY the crisp `interim` status line + ETA pill.
 * - As soon as a subsequent step (`liveStep > interim.step`) streams words, or
 *   when no interim is active, transition seamlessly to the streamed text.
 */
export function resolveLiveReplyPresentation(input: {
  readonly liveStep: number;
  readonly liveText: string;
  readonly sseInterim: VoiceInterimUpdate | null;
  readonly polledInterim?: VoiceInterimUpdate | null | undefined;
  readonly polledLiveReply?: BotLiveReply | null | undefined;
}): LiveReplyPresentation {
  const interim = input.sseInterim ?? input.polledInterim ?? null;
  const hasStreamedText = input.liveText.trim().length > 0;

  if (hasStreamedText) {
    if (!interim || input.liveStep > interim.step) {
      return { kind: "streamed", text: input.liveText };
    }
    return { kind: "interim", interim };
  }

  const polledText = input.polledLiveReply?.text ?? "";
  if (polledText.trim().length > 0) {
    return { kind: "streamed", text: polledText };
  }

  if (interim) {
    return { kind: "interim", interim };
  }

  return { kind: "thinking" };
}

/** Calm live status line shown while the bot runs a slow tool/lookup. */
export function BotInterimStatusLine(props: { readonly interim: VoiceInterimUpdate }) {
  const { interim } = props;
  const eta = interim.eta.trim();
  const displayText = stripInterimDuplicateEta(interim.text, eta);

  return (
    <div
      className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
      title={eta ? `${displayText} (${eta})` : displayText}
      data-testid="bot-live-interim"
      role="status"
      aria-live="polite"
    >
      <span className="inline-flex shrink-0 items-center gap-1" aria-hidden>
        <span className="size-1.5 rounded-full bg-muted-foreground/45 animate-pulse" />
      </span>
      <span className="min-w-0 truncate" data-testid="bot-live-interim-text">
        {displayText}
      </span>
      {eta ? (
        <span className="shrink-0 tabular-nums" data-testid="bot-live-interim-eta">
          · {eta}
        </span>
      ) : null}
    </div>
  );
}
