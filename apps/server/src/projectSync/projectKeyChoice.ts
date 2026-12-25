/**
 * Which keys of a project's `.env` the person lets out of this computer. Pure:
 * the sync core keeps a record per project and asks here before every send.
 *
 * One rule for every way out: a key leaves only when its name is in `send`. A
 * key nobody has decided about waits, whether it was there when they looked or
 * came later. Projects from before there was a choice have no record: what is
 * in the vault already stays there, nothing else goes.
 *
 * @module projectSync/projectKeyChoice
 */
import type { ProjectKeyChoice } from "@t3tools/contracts";

import { secretNameProblem } from "../secretsEnv.ts";
import { isSecretLookingValue } from "../team/scrub.logic.ts";
import { envEntries } from "./projectSyncRules.ts";

/** What this computer remembers about one project's keys. Names only. */
export interface KeyRecord {
  /** The person let these go. */
  send: string[];
  /** The person keeps these here. */
  keep: string[];
  /** They have seen the list (also "Later"): from then on every new key waits. */
  asked: boolean;
  /**
   * Let go, not in the vault yet. `fill`: the vault's own value wins when it has
   * one (sync turned on). `replace`: this computer's value is what they sent.
   */
  due: Record<string, "fill" | "replace">;
}

export const emptyRecord = (): KeyRecord => ({ send: [], keep: [], asked: false, due: {} });

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((one): one is string => typeof one === "string") : [];

/** The records as they were saved; anything unreadable is a project nobody decided about. */
export function parseKeyRecords(raw: unknown): Record<string, KeyRecord> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw as Record<string, unknown>).flatMap(([projectId, value]) => {
      if (typeof value !== "object" || value === null) return [];
      const one = value as Record<string, unknown>;
      const keep = strings(one["keep"]);
      const send = strings(one["send"]).filter((name) => !keep.includes(name));
      const due = Object.entries((one["due"] ?? {}) as Record<string, unknown>).flatMap(
        ([name, how]) =>
          send.includes(name) && (how === "fill" || how === "replace")
            ? [[name, how] as const]
            : [],
      );
      return [
        [projectId, { send, keep, asked: one["asked"] === true, due: Object.fromEntries(due) }],
      ];
    }),
  );
}

/** The one question before anything goes to the vault. */
export const mayLeave = (record: KeyRecord | undefined, name: string): boolean =>
  record !== undefined && record.send.includes(name) && !record.keep.includes(name);

/**
 * The record after an answer. A name in both lists stays here; a name in
 * neither keeps what was said about it before.
 */
export function chosen(
  before: KeyRecord | undefined,
  answer: { readonly send: ReadonlyArray<string>; readonly keep: ReadonlyArray<string> },
  how: (name: string) => "fill" | "replace",
): KeyRecord {
  const was = before ?? emptyRecord();
  const keepNow = new Set(answer.keep);
  const sendNow = new Set(answer.send.filter((name) => !keepNow.has(name)));
  const due = Object.fromEntries(
    Object.entries(was.due).filter(([name]) => !keepNow.has(name)),
  ) as KeyRecord["due"];
  for (const name of sendNow) due[name] = how(name);
  return {
    send: [...new Set([...was.send.filter((name) => !keepNow.has(name)), ...sendNow])].toSorted(),
    keep: [...new Set([...was.keep.filter((name) => !sendNow.has(name)), ...keepNow])].toSorted(),
    asked: true,
    due,
  };
}

/** Forget what was said about a key that is gone. */
export function withoutName(record: KeyRecord, name: string): KeyRecord {
  const { [name]: _gone, ...due } = record.due;
  return {
    ...record,
    send: record.send.filter((one) => one !== name),
    keep: record.keep.filter((one) => one !== name),
    due,
  };
}

/** Keys of a `.env` that can travel at all: a usable name, and something in it. */
export const sendableKeys = (content: string): ReadonlyArray<string> => [
  ...new Set(
    envEntries(content)
      .filter((entry) => entry.value !== "" && secretNameProblem(entry.name) === null)
      .map((entry) => entry.name),
  ),
];

/** What is true of one key now. `vault`: names in the vault, null when it isn't known. */
export function choiceOf(
  name: string,
  now: {
    readonly record: KeyRecord | undefined;
    readonly vault: ReadonlySet<string> | null;
    /** It came from the vault or went there from this computer before. */
    readonly travelled: boolean;
  },
): ProjectKeyChoice {
  const { record, vault } = now;
  if (record?.keep.includes(name)) return "keep";
  if (vault?.has(name) || record?.due[name]) return "send";
  if (now.travelled || record?.send.includes(name)) {
    // Taken out of the vault on another computer: decided, not a new key.
    return vault === null ? "send" : "keep";
  }
  return "new";
}

/** A name that says what is behind it, for values too plain to tell by themselves. */
const SECRET_NAME = /token|secret|passw|pwd|key|credential|dsn/i;
const WITH_PASSWORD = /:\/\/[^/\s:@]*:[^/\s@]+@/;

/**
 * Values that must not leave inside the project's own files either: keys the
 * person hasn't let go, as far as the value can be told from ordinary text
 * (a region or a port would hold back half the project).
 */
export function privateValues(
  content: string,
  record: KeyRecord | undefined,
  travelled: (name: string) => boolean,
): ReadonlyArray<string> {
  // Before the person has looked at the list the files go as they always did.
  if (!record?.asked) return [];
  const values = envEntries(content)
    .filter(
      ({ name }) => record.keep.includes(name) || !(mayLeave(record, name) || travelled(name)),
    )
    .filter(
      ({ name, value }) =>
        isSecretLookingValue(value) &&
        (WITH_PASSWORD.test(value) ||
          (value.length >= 12 && SECRET_NAME.test(name)) ||
          (value.length >= 20 && /\d/.test(value) && /[A-Za-z]/.test(value))),
    )
    // Several lines (a certificate): its longest one is enough to know it by.
    .map(({ value }) =>
      value.split(/\r?\n/).reduce((best, line) => (line.length > best.length ? line : best), ""),
    );
  return [...new Set(values)];
}
