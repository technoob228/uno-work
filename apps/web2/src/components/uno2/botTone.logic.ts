/**
 * A bot's own color, taken from its face: the ring round the face when it
 * thinks or works, the numbers and dots of the lists in its answers. One step
 * per theme, dark enough on white and light enough on black to read as text.
 *
 * @module components/uno2/botTone.logic
 */
import type { AvatarTone } from "../assistants/assistantTeam.logic";
import type { BotAvatarName, BotFace } from "./botProfile.logic";

export interface BotTone {
  readonly light: string;
  readonly dark: string;
}

/** The gradient of each drawn avatar (`BotAvatarArt`): its deep end on white, its light end on black. */
export const AVATAR_TONES: Readonly<Record<BotAvatarName, BotTone>> = {
  dawn: { light: "#b4475e", dark: "#f2a08f" },
  tide: { light: "#2e6a97", dark: "#7acbcb" },
  orbit: { light: "#5646b8", dark: "#a9a4f5" },
  moss: { light: "#2f7a5f", dark: "#9ad48f" },
  moon: { light: "#3d4e92", dark: "#a3b1ea" },
  bloom: { light: "#b8446a", dark: "#f5a3bf" },
  peak: { light: "#5361be", dark: "#a9c8f2" },
  pebble: { light: "#2f7d62", dark: "#a9dfbf" },
  hoot: { light: "#a85d1f", dark: "#f3c878" },
  ember: { light: "#b93f32", dark: "#f6a36c" },
  ripple: { light: "#2a739f", dark: "#8fd3e8" },
  prism: { light: "#6450b8", dark: "#c6b4f5" },
  cloud: { light: "#3a6db5", dark: "#9cc8f1" },
  bean: { light: "#8a4fae", dark: "#e0b4ec" },
  honey: { light: "#99650f", dark: "#fad484" },
  kite: { light: "#257673", dark: "#98decb" },
};

/** The background tones an emoji face stands on. */
export const EMOJI_TONES: Readonly<Record<AvatarTone, BotTone>> = {
  amber: { light: "#b45309", dark: "#fcd34d" },
  teal: { light: "#0f766e", dark: "#5eead4" },
  orange: { light: "#c2410c", dark: "#fdba74" },
  violet: { light: "#6d28d9", dark: "#c4b5fd" },
  sky: { light: "#0369a1", dark: "#7dd3fc" },
  emerald: { light: "#047857", dark: "#6ee7b7" },
  rose: { light: "#be123c", dark: "#fda4af" },
  slate: { light: "#475569", dark: "#cbd5e1" },
};

export const botTone = (face: BotFace): BotTone =>
  face.kind === "avatar" ? AVATAR_TONES[face.avatar] : EMOJI_TONES[face.tone];
