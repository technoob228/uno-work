/**
 * Per-phrase measurements built into every build (spec §5 "Что меряем в
 * каждой сборке"): exact command → applied, words behind speech, undo within
 * 5 s. On the desktop each entry also lands in the quick bar's
 * `jarvis-metrics.jsonl`; everywhere it is kept in a small local ring that the
 * live checks read (`readVoiceMetrics`).
 *
 * No words of the person are stored — only the command id and the timings.
 *
 * @module appCommands/voiceMetrics
 */

export type VoiceMetricKind =
  /** An exact command ran. */
  | "command"
  /** A command was undone (within 5 s or later). */
  | "undo"
  /** A dictation take: how far the words were behind the speech. */
  | "dictation"
  /** A phrase in dictation went to the bot (rules б/в). */
  | "to-brain"
  /** A command run on draft words was taken back (the phrase went on). */
  | "draft-rollback";

export interface VoiceMetricEntry {
  readonly kind: VoiceMetricKind;
  readonly commandId?: string;
  readonly source?: string;
  /** Phrase final (or key press) → command applied on screen, ms. */
  readonly phraseToAppliedMs?: number | null;
  /** The handler alone, ms. */
  readonly handlerMs?: number | null;
  /** Last new word heard → command applied (includes the 0.4 s pause rule), ms. */
  readonly lastWordToAppliedMs?: number | null;
  /** First speech energy → first word on screen, ms. */
  readonly firstWordLagMs?: number | null;
  /** Median gap between a word update arriving and it being on screen, ms. */
  readonly paintLagMedianMs?: number | null;
  readonly words?: number;
  /** For `undo`: how long after the command. */
  readonly undoAfterMs?: number | null;
  readonly withinFiveSeconds?: boolean;
  readonly ok?: boolean;
  readonly at: string;
}

const STORAGE_KEY = "uno-work:voice-metrics";
const MAX_ENTRIES = 400;

let memory: VoiceMetricEntry[] | null = null;

function load(): VoiceMetricEntry[] {
  if (memory) return memory;
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    memory = Array.isArray(parsed) ? (parsed as VoiceMetricEntry[]) : [];
  } catch {
    memory = [];
  }
  return memory;
}

export function recordVoiceMetric(entry: Omit<VoiceMetricEntry, "at">): VoiceMetricEntry {
  const full: VoiceMetricEntry = { ...entry, at: new Date().toISOString() };
  const entries = load();
  entries.push(full);
  if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // Quota or private mode: the in-memory ring still answers.
  }
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge?.summon;
  void bridge
    ?.logTelemetry?.({
      commandId: `voice:${full.kind}:${full.commandId ?? "-"}`,
      inputKind: "voice",
      totalMs: full.phraseToAppliedMs ?? full.firstWordLagMs ?? full.undoAfterMs ?? null,
      createdAt: full.at,
      voice: { ...full },
    })
    ?.catch(() => undefined);
  return full;
}

export function readVoiceMetrics(): readonly VoiceMetricEntry[] {
  return [...load()];
}

export function clearVoiceMetrics(): void {
  memory = [];
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
}

/** The summary the live checks print: medians, p90 and the undo share. */
export function summarizeVoiceMetrics(entries: readonly VoiceMetricEntry[] = readVoiceMetrics()): {
  readonly commands: number;
  readonly phraseToAppliedMedianMs: number | null;
  readonly phraseToAppliedP90Ms: number | null;
  readonly handlerMedianMs: number | null;
  readonly firstWordLagMedianMs: number | null;
  readonly undoShareWithin5s: number | null;
  readonly draftRollbackShare: number | null;
} {
  const commands = entries.filter((entry) => entry.kind === "command" && entry.ok !== false);
  const applied = commands
    .map((entry) => entry.phraseToAppliedMs)
    .filter((value): value is number => typeof value === "number");
  const sorted = [...applied].toSorted((a, b) => a - b);
  const p90 =
    sorted.length === 0
      ? null
      : sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.9))]!;
  const undos = entries.filter((entry) => entry.kind === "undo" && entry.withinFiveSeconds);
  const lags = entries
    .map((entry) => entry.firstWordLagMs)
    .filter((value): value is number => typeof value === "number");
  const handlers = commands
    .map((entry) => entry.handlerMs)
    .filter((value): value is number => typeof value === "number");
  return {
    commands: commands.length,
    phraseToAppliedMedianMs: median(applied),
    phraseToAppliedP90Ms: p90,
    handlerMedianMs: median(handlers),
    firstWordLagMedianMs: median(lags),
    undoShareWithin5s: commands.length === 0 ? null : undos.length / commands.length,
    draftRollbackShare:
      commands.length === 0
        ? null
        : entries.filter((entry) => entry.kind === "draft-rollback").length / commands.length,
  };
}
