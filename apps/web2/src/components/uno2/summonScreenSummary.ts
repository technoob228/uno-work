/**
 * What the bot learns about the screen from a Quick Bar turn.
 *
 * The bot never gets the picture itself, only a text. The window's UI list
 * (Accessibility) is instant and free, but it is labels, not what is seen: a
 * question about the screen needs the picture read. When that fails, the bot
 * is told so instead of silently answering blind.
 *
 * @module components/uno2/summonScreenSummary
 */
import type { DesktopFrontmostAppInfo } from "@t3tools/contracts";

import { samplesOnly } from "../../uno2/sampleData";
import { refersToScreen } from "./summonLiveBrain";

/** Not about the screen: a short wait, counted from the start of the turn (the router runs meanwhile). */
export const SCREEN_SUMMARY_WAIT_MS = 3_000;
/** A question about the screen is worth the seconds the vision model takes. */
export const SCREEN_QUESTION_WAIT_MS = 8_000;

/** A short "what is on screen" from the window's UI list — no extra model call. */
export function screenSummaryFromAx(frontmost: DesktopFrontmostAppInfo | null): string | null {
  const nodes = (frontmost?.axTree ?? []).filter((n) => !/secure|password/i.test(n.role));
  if (nodes.length < 4) return null;
  const parts: string[] = [];
  for (const n of nodes.slice(0, 80)) {
    const label = [n.name, n.value].filter(Boolean).join(": ").trim();
    if (label && !parts.includes(label)) parts.push(label.slice(0, 80));
  }
  return parts.join(" · ").slice(0, 2_000) || null;
}

export interface ScreenPicture {
  readonly imageBase64: string;
  readonly mimeType: string;
  readonly sourceTitle: string;
}

export type DescribeScreen = (
  input: ScreenPicture & { readonly promptHint: string },
) => Promise<{ readonly description: string }>;

/** Starts at once (in parallel with the router); never rejects. */
export async function readScreenSummary(input: {
  readonly text: string;
  readonly frontmost: DesktopFrontmostAppInfo | null;
  readonly screen: ScreenPicture | null;
  readonly describe: DescribeScreen | undefined;
  /** The person turned the eyes on for this take: the picture is the point. */
  readonly pointed?: boolean;
  /** Why there is no picture although the words are about the screen. */
  readonly unseen?: string | null;
  readonly waitMs?: number;
}): Promise<string | null> {
  const { screen } = input;
  // `?demo=1`: never send screen/camera frames to the vision reader.
  const describe = samplesOnly() ? undefined : input.describe;
  const fromAx = screenSummaryFromAx(input.frontmost);
  // No words at all is "What's on my screen right now?".
  const asksAboutScreen =
    input.pointed === true || !input.text.trim() || refersToScreen(input.text);
  if (fromAx && !asksAboutScreen) return fromAx;
  // No picture: labels are not what the person sees, so the bot hears why it is blind.
  if (!screen) {
    if (!asksAboutScreen || !input.unseen) return fromAx;
    const note = `(The person's screen was not seen: ${input.unseen.slice(0, 200).replace(/[.\s]+$/, "")}. Say so in one line; do not guess what is on it.)`;
    return fromAx ? `${note} Window labels only: ${fromAx}` : note;
  }

  let failure = "screen reading is not available";
  let description = "";
  if (describe) {
    const waitMs =
      input.waitMs ?? (asksAboutScreen ? SCREEN_QUESTION_WAIT_MS : SCREEN_SUMMARY_WAIT_MS);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        describe({
          imageBase64: screen.imageBase64,
          mimeType: screen.mimeType,
          sourceTitle: screen.sourceTitle,
          promptHint: input.text.trim() || "What is on screen?",
        }),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), waitMs);
        }),
      ]);
      description = result?.description.trim() ?? "";
      failure = result ? "the reader returned nothing" : "the reader took too long";
    } catch (error) {
      failure = (error instanceof Error && error.message.trim()) || "the reader failed";
    } finally {
      clearTimeout(timer);
    }
  }
  if (description) return description;
  if (!asksAboutScreen) return fromAx;
  const note = `(A picture of the window was taken but could not be read: ${failure.slice(0, 200)}. Say so; do not guess what it shows.)`;
  return fromAx ? `${note} Window labels only: ${fromAx}` : note;
}

/** What the camera saw, in words. Never rejects; a failure is said, not guessed over. */
export async function readCameraSummary(input: {
  readonly text: string;
  readonly camera: ScreenPicture | null;
  readonly describe: DescribeScreen | undefined;
  readonly waitMs?: number;
}): Promise<string | null> {
  if (!input.camera) return null;
  const words = input.text.trim();
  const summary = await readScreenSummary({
    text: `A photo from the person's own camera, not their screen. ${
      words ? `They said: ${words}` : "What are they showing?"
    }`,
    frontmost: null,
    screen: input.camera,
    describe: input.describe,
    pointed: true,
    ...(input.waitMs !== undefined ? { waitMs: input.waitMs } : {}),
  });
  return summary ? `Camera: ${summary.replace("picture of the window", "photo")}` : null;
}
