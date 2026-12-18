/**
 * Runs app commands from any side (voice, `⌘K`, the brain, the quick bar)
 * through one path: the handler that owns the command, a way back
 * (`app.undo` / `app.redo`), the "Done: … · Undo" toast for 5 s, a line in
 * the bot's action journal (so the brain knows it is already done) and a
 * measurement.
 *
 * Handlers are registered by whoever owns the thing (`useAppCommandRuntime`
 * for routes and the panel, the open document for editing). The latest
 * registration wins until it unregisters — the document on screen, not one
 * left in a hidden tab.
 *
 * @module appCommands/commandBus
 */
import { appendActionJournal } from "../components/uno2/jarvisContract";
import { showCommandToast } from "./commandToast";
import type { BotActivePanelContext } from "../uno2/types";
import { type AppCommandId, appCommandSpec } from "@t3tools/shared/appCommands";
import { recordVoiceMetric } from "./voiceMetrics";

export type AppCommandSource = "voice" | "dictation" | "palette" | "brain" | "pill" | "button";

export interface AppCommandContext {
  readonly source: AppCommandSource;
  /** The words, when spoken; kept only in memory for "insert as text". */
  readonly phrase?: string;
  readonly botId?: string | null;
  /** `performance.now()` when the phrase was final (or the key was pressed). */
  readonly phraseAt?: number;
  /** `performance.now()` of the last new word heard (dictation). */
  readonly lastWordAt?: number;
  /** Put the phrase in as text instead (dictation's "that was text"). */
  readonly insertAsText?: (text: string) => void;
  /** No toast (a burst of edits where the words on screen are the feedback). */
  readonly quiet?: boolean;
}

export type AppCommandOutcome =
  | {
      readonly ok: true;
      /** "heading → “January goals”" — what the toast and the journal say. */
      readonly summary: string;
      readonly undo?: () => void | Promise<void>;
      readonly redo?: () => void | Promise<void>;
      /** False when the undo would no longer be safe (the document moved on). */
      readonly canUndo?: () => boolean;
      /** What the brain should see with the phrase (e.g. the doc just made). */
      readonly brainPanel?: BotActivePanelContext;
    }
  | { readonly ok: false; readonly reason: string };

export type AppCommandHandler = (
  args: Readonly<Record<string, unknown>>,
  context: AppCommandContext,
) => AppCommandOutcome | Promise<AppCommandOutcome>;

interface Registration {
  readonly token: symbol;
  readonly handler: AppCommandHandler;
}

const handlers = new Map<AppCommandId, Registration[]>();
const stopParticipants = new Set<() => void>();
const listeners = new Set<() => void>();

let currentBotId: string | null = null;

interface UndoEntry {
  readonly id: AppCommandId;
  readonly summary: string;
  readonly undo: () => void | Promise<void>;
  readonly redo?: () => void | Promise<void>;
  readonly canUndo?: () => boolean;
  readonly phrase?: string;
  readonly insertAsText?: (text: string) => void;
  readonly source: AppCommandSource;
  readonly at: number;
}

/** Said, not clicked: "Отмени" takes back only these, never a ⌘K jump or a button. */
const SPOKEN_SOURCES = new Set<AppCommandSource>(["voice", "dictation", "pill"]);

const MAX_UNDO = 50;
const undoStack: UndoEntry[] = [];
const redoStack: UndoEntry[] = [];
export const UNDO_TOAST_MS = 5_000;

function now(): number {
  return typeof performance === "undefined" ? Date.now() : performance.now();
}

function notify(): void {
  for (const listener of listeners) listener();
}

export function subscribeAppCommands(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function registerAppCommandHandler(
  id: AppCommandId,
  handler: AppCommandHandler,
): () => void {
  const token = Symbol(id);
  const list = handlers.get(id) ?? [];
  list.push({ token, handler });
  handlers.set(id, list);
  notify();
  return () => {
    const current = handlers.get(id);
    if (!current) return;
    const next = current.filter((entry) => entry.token !== token);
    if (next.length === 0) handlers.delete(id);
    else handlers.set(id, next);
    notify();
  };
}

export function hasAppCommandHandler(id: AppCommandId): boolean {
  if (id === "app.undo") return undoStack.length > 0;
  if (id === "app.redo") return redoStack.length > 0;
  if (id === "app.stop") return true;
  return (handlers.get(id)?.length ?? 0) > 0;
}

/** Dictation, speech, hands: each stops itself on `app.stop`. */
export function registerStopParticipant(stop: () => void): () => void {
  stopParticipants.add(stop);
  return () => stopParticipants.delete(stop);
}

/** The bot whose journal hears about commands when the caller does not say. */
export function setCurrentAppCommandBot(botId: string | null): void {
  currentBotId = botId;
}

export function currentAppCommandBot(): string | null {
  return currentBotId;
}

function showToast(title: string, action: { label: string; run: () => void } | null): void {
  showCommandToast({ title, tone: "done", action, timeoutMs: UNDO_TOAST_MS });
}

async function runUndo(context: AppCommandContext, asText: boolean): Promise<AppCommandOutcome> {
  // By voice: the last thing done by voice (a ⌘K jump in between is not "the last thing said").
  const spoken = SPOKEN_SOURCES.has(context.source);
  const index = spoken
    ? undoStack.findLastIndex((item) => SPOKEN_SOURCES.has(item.source))
    : undoStack.length - 1;
  const entry = index >= 0 ? undoStack[index] : undefined;
  if (!entry) return { ok: false, reason: "Nothing to undo" };
  if (entry.canUndo && !entry.canUndo()) {
    // The document moved on since: undoing would take newer words with it.
    undoStack.length = 0;
    const reason = `Can't undo ${entry.summary}: the document changed since`;
    if (!context.quiet) {
      showCommandToast({ title: reason, tone: "info", action: null, timeoutMs: UNDO_TOAST_MS });
    }
    return { ok: false, reason };
  }
  undoStack.splice(index, 1);
  await entry.undo();
  if (entry.redo) redoStack.push(entry);
  const afterMs = now() - entry.at;
  recordVoiceMetric({
    kind: "undo",
    commandId: entry.id,
    source: context.source,
    undoAfterMs: Math.round(afterMs),
    withinFiveSeconds: afterMs <= UNDO_TOAST_MS,
  });
  const phrase = entry.phrase;
  const putAsText = entry.insertAsText;
  if (asText && phrase && putAsText) {
    putAsText(phrase);
    return { ok: true, summary: `“${phrase}” typed as text` };
  }
  if (!context.quiet) {
    showToast(
      `Undone: ${entry.summary}`,
      phrase && putAsText ? { label: "Insert as text", run: () => putAsText(phrase) } : null,
    );
  }
  notify();
  return { ok: true, summary: `undid ${entry.summary}` };
}

async function runRedo(): Promise<AppCommandOutcome> {
  const entry = redoStack.pop();
  if (!entry?.redo) return { ok: false, reason: "Nothing to redo" };
  await entry.redo();
  undoStack.push({ ...entry, at: now() });
  notify();
  return { ok: true, summary: `redid ${entry.summary}` };
}

export interface AppCommandRunResult {
  readonly outcome: AppCommandOutcome;
  /** Phrase final → applied (or call → applied when no phrase time), ms. */
  readonly appliedMs: number;
}

/**
 * Run a command now. Never throws: a missing handler or a failure is an
 * outcome the caller shows (or passes on to the brain).
 */
export async function runAppCommand(
  id: AppCommandId,
  args: Readonly<Record<string, unknown>>,
  context: AppCommandContext,
): Promise<AppCommandRunResult> {
  const startedAt = now();
  const spec = appCommandSpec(id);
  let outcome: AppCommandOutcome;
  try {
    if (id === "app.undo") {
      outcome = await runUndo(context, args["asText"] === true);
    } else if (id === "app.redo") {
      outcome = await runRedo();
    } else if (id === "app.stop") {
      for (const stop of stopParticipants) {
        try {
          stop();
        } catch {
          // one participant failing must not keep the others running
        }
      }
      const registered = handlers.get(id)?.at(-1);
      outcome = registered
        ? await registered.handler(args, context)
        : { ok: true, summary: "stopped" };
    } else if (spec.state === "not-built") {
      outcome = { ok: false, reason: `${spec.title} isn't built yet` };
    } else {
      const registered = handlers.get(id)?.at(-1);
      outcome = registered
        ? await registered.handler(args, context)
        : { ok: false, reason: `${spec.title} isn't available here` };
    }
  } catch (error) {
    outcome = { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
  const appliedAt = now();
  const handlerMs = appliedAt - startedAt;
  const appliedMs = context.phraseAt === undefined ? handlerMs : appliedAt - context.phraseAt;

  if (outcome.ok && outcome.undo && id !== "app.undo" && id !== "app.redo") {
    undoStack.push({
      id,
      summary: outcome.summary,
      undo: outcome.undo,
      ...(outcome.redo ? { redo: outcome.redo } : {}),
      ...(outcome.canUndo ? { canUndo: outcome.canUndo } : {}),
      ...(context.phrase ? { phrase: context.phrase } : {}),
      ...(context.insertAsText ? { insertAsText: context.insertAsText } : {}),
      source: context.source,
      at: appliedAt,
    });
    if (undoStack.length > MAX_UNDO) undoStack.shift();
    redoStack.length = 0;
  }

  if (id !== "app.undo") {
    recordVoiceMetric({
      kind: "command",
      commandId: id,
      source: context.source,
      ok: outcome.ok,
      handlerMs: Math.round(handlerMs),
      phraseToAppliedMs: context.phraseAt === undefined ? null : Math.round(appliedMs),
      lastWordToAppliedMs:
        context.lastWordAt === undefined ? null : Math.round(appliedAt - context.lastWordAt),
    });
  }

  if (outcome.ok) {
    // The brain reads this journal with the next turn: it will not do it again.
    const botId = context.botId ?? currentBotId;
    if (botId && id !== "app.undo" && id !== "app.redo") {
      appendActionJournal(botId, [`app ${id}: ${outcome.summary} (done, ${context.source})`]);
    }
    const toastable = !context.quiet && id !== "app.undo" && id !== "app.redo";
    if (toastable) {
      const undoable = Boolean(outcome.undo);
      showToast(
        `Done: ${outcome.summary}`,
        undoable
          ? { label: "Undo", run: () => void runAppCommand("app.undo", {}, { source: "button" }) }
          : null,
      );
    }
  } else if (context.source === "palette" || context.source === "button") {
    showCommandToast({
      title: outcome.reason,
      tone: "error",
      action: null,
      timeoutMs: UNDO_TOAST_MS,
    });
  }
  notify();
  return { outcome, appliedMs };
}

export function __resetAppCommandBusForTests(): void {
  handlers.clear();
  stopParticipants.clear();
  undoStack.length = 0;
  redoStack.length = 0;
  currentBotId = null;
}
