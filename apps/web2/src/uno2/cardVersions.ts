/**
 * One current card per object in a bot's chat (FOCUS_SESSION_1217: "одна
 * актуальная схема / смета, без дублей"). The bot service marks card blocks
 * with `card_key` (the object) and `card_version`. A card is an earlier
 * version when a card with the same key and a version at least as high comes
 * later in the conversation; a repeat of the same version ("back to the
 * scheme") makes the lowest copy the current one. Blocks without both fields
 * stay as they are.
 *
 * @module uno2/cardVersions
 */
import type { BotBlock, BotMessage } from "./types";

/** What the card is about and which version of it this is; null when the service didn't say both. */
export function cardRef(block: BotBlock): { key: string; version: number } | null {
  const raw = block as { readonly card_key?: unknown; readonly card_version?: unknown };
  if (typeof raw.card_key !== "string" || raw.card_key.trim() === "") return null;
  if (typeof raw.card_version !== "number" || !Number.isFinite(raw.card_version)) return null;
  return { key: raw.card_key.trim(), version: raw.card_version };
}

/**
 * Where a block sits: its message and its own id. A reshown card may carry the
 * same block id as the copy above it ("back to the scheme", or `html-0` in
 * every message), so the block id alone can't tell them apart.
 */
export function cardBlockRef(messageId: string, blockId: string): string {
  return `${messageId}\u0000${blockId}`;
}

/** The card blocks (`cardBlockRef`) that a later card of the same object replaces. */
export function earlierCardBlockIds(messages: readonly BotMessage[]): ReadonlySet<string> {
  const ordered = messages.toSorted((a, b) => a.seq - b.seq);
  const newestBelow = new Map<string, number>();
  const earlier = new Set<string>();
  for (let m = ordered.length - 1; m >= 0; m--) {
    const message = ordered[m]!;
    const blocks = message.blocks ?? [];
    for (let b = blocks.length - 1; b >= 0; b--) {
      const block = blocks[b]!;
      const ref = cardRef(block);
      if (!ref) continue;
      const seen = newestBelow.get(ref.key);
      if (seen !== undefined && seen >= ref.version) earlier.add(cardBlockRef(message.id, block.id));
      if (seen === undefined || ref.version > seen) newestBelow.set(ref.key, ref.version);
    }
  }
  return earlier;
}
