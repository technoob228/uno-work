/**
 * Live 2-second interim progress & calibrated ETA UI for Fluid Bot chat.
 *
 * - `BotInterimStatusLine`: calm, crisp status line shown in the incoming
 *   assistant slot while slow tools/lookups run (fed by SSE `interim` events
 *   or `GET /v1/bots/{id}/stream` `live_interim`).
 * - `BotPersistedInterimTag`: subtle muted ETA/background progress tag on
 *   persisted handoff messages carrying `interim: true` / `eta?: string`.
 * - `resolveLiveReplyPresentation`: pure transition helper ensuring zero
 *   flicker and zero duplicated text when the backend mirrors interim text
 *   over `on_delta` for legacy clients and then streams the real answer in a
 *   later step.
 *
 * @module components/uno2/BotInterimStatus
 */
import { isActiveBotTask } from "../../uno2/fluidBotsApi";
import type { BotMessage, BotTask, VoiceInterimUpdate } from "../../uno2/types";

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
}): LiveReplyPresentation {
  const interim = input.sseInterim ?? input.polledInterim ?? null;
  const hasStreamedText = input.liveText.trim().length > 0;

  if (hasStreamedText) {
    if (!interim || input.liveStep > interim.step) {
      return { kind: "streamed", text: input.liveText };
    }
    return { kind: "interim", interim };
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
      className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 rounded-xl border border-border/70 bg-muted/40 px-3.5 py-2.5 text-[0.8125rem] leading-relaxed text-foreground/85"
      data-testid="bot-live-interim"
      role="status"
      aria-live="polite"
    >
      <span className="inline-flex shrink-0 items-center gap-1" aria-hidden>
        <span className="size-1.5 rounded-full bg-primary/70 animate-pulse" />
      </span>
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]" data-testid="bot-live-interim-text">
        {displayText}
      </span>
      {eta ? (
        <span
          className="shrink-0 rounded-md border border-border/70 bg-background/80 px-1.5 py-0.5 text-2xs font-medium tabular-nums text-muted-foreground"
          data-testid="bot-live-interim-eta"
        >
          {eta}
        </span>
      ) : null}
    </div>
  );
}

/**
 * Subtle muted ETA / background progress tag on persisted handoff messages
 * (`interim: true` and/or `eta?: string`). Hides the live-running pulse once
 * all linked tasks have finished so older history stays calm and accurate.
 */
export function BotPersistedInterimTag(props: {
  readonly message: Pick<BotMessage, "interim" | "eta" | "task_ids">;
  readonly taskById: ReadonlyMap<string, BotTask>;
}) {
  const { message, taskById } = props;
  const eta = message.eta?.trim() ?? "";
  if (!message.interim && !eta) return null;

  const linked = (message.task_ids ?? [])
    .map((id) => taskById.get(id))
    .filter((task): task is BotTask => task !== undefined);
  const allKnownTerminal = linked.length > 0 && linked.every((task) => !isActiveBotTask(task));
  if (allKnownTerminal) return null;

  return (
    <div
      className="mt-2 inline-flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"
      data-testid="bot-message-interim-tag"
    >
      <span className="inline-flex items-center gap-1.5 rounded-md border border-border/70 bg-muted/45 px-2 py-0.5 text-2xs text-muted-foreground">
        <span className="size-1.5 shrink-0 rounded-full bg-primary/65 animate-pulse" aria-hidden />
        <span>In background</span>
        {eta ? (
          <>
            <span aria-hidden>·</span>
            <span className="tabular-nums" data-testid="bot-message-interim-eta">
              {eta}
            </span>
          </>
        ) : null}
      </span>
    </div>
  );
}
