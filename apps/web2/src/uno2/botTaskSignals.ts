/**
 * What a newer bot service says about its tasks beside their status: what it
 * needs from the person (`needs_you`) and what a task waits for by itself
 * (`waiting`). The summary of many tasks in one message is in `botDigest`.
 *
 * Every field is optional and comes from outside: what is missing or unknown is
 * left out and the chat works as before, nothing here throws.
 *
 * @module uno2/botTaskSignals
 */
import type { BotTask } from "./types";

const PHRASE_CHARS = 160;

export const fieldsOf = (value: unknown): Readonly<Record<string, unknown>> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null;

/** One line of somebody else's text; empty when it is not text. */
export function phrase(value: unknown, max = PHRASE_CHARS): string {
  if (typeof value !== "string") return "";
  const line = value.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

// ── Needs the person ─────────────────────────────────────────────────────────

export interface TaskNeed {
  /** The same for every task that needs the same thing. */
  readonly id: string;
  /** In the person's language: `Allow commands on “demo-work”`. */
  readonly text: string;
}

export function taskNeed(task: BotTask): TaskNeed | null {
  const need = fieldsOf((task as { readonly needs_you?: unknown }).needs_you);
  if (!need) return null;
  const id = phrase(need.id);
  const text = phrase(need.text);
  return id && text ? { id, text } : null;
}

// ── Waits by itself ──────────────────────────────────────────────────────────

export interface TaskWait {
  /** `limit`, `subscription`, `computer`, `queue`, or something newer. */
  readonly reason: string;
  /** In the person's language: `Claude's limit, I go on at 18:00`. */
  readonly text: string;
}

/** Null for a task that works, and for one that waits for the person: that is a need. */
export function taskWait(task: BotTask): TaskWait | null {
  const wait = fieldsOf((task as { readonly waiting?: unknown }).waiting);
  if (!wait || taskNeed(task)) return null;
  const text = phrase(wait.text);
  return text ? { reason: phrase(wait.reason), text } : null;
}
