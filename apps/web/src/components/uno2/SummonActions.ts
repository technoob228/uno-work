/**
 * The Quick Bar's hands on the Mac: a real "look → 1–3 steps → look" loop.
 *
 * Every step is checked against what is actually on screen right after it
 * (app, window title, address, a UI element — the step's `expect`) within
 * 1–3 s. A miss goes back to the planner as a new observation, not "done".
 * Stops on: done, 12 steps, 60 s, two failures in a row, or when the person
 * is needed (sign in, captcha, a one-tap confirmation). The final line is
 * honest about what the screen shows.
 *
 * @module components/uno2/SummonActions
 */
import type {
  DesktopComputerAction,
  DesktopComputerActionOptions,
  DesktopComputerActionResult,
  DesktopFrontmostAppInfo,
  DesktopSummonBridge,
} from "@t3tools/contracts";
import type { Dispatch, RefObject, SetStateAction } from "react";

import {
  describeComputerAction,
  frontmostUrlFromAxTree,
  type JarvisDirective,
  type JarvisExecutedStepSummary,
  type JarvisNeedsHuman,
  type JarvisPlannedStep,
  type JarvisStepExpect,
  requiresActionConfirmation,
} from "./jarvisContract";
import type { ScreenPermissionBanner } from "./SummonChrome";

export const PILL_LOOP_LIMITS = {
  maxSteps: 12,
  maxMs: 60_000,
  maxFailures: 2,
  /** Navigation can take a moment to show in the window title. */
  navigateCheckMs: 3_000,
  stepCheckMs: 1_500,
  pollMs: 350,
} as const;

export interface SummonPendingAction {
  readonly action: DesktopComputerAction;
  readonly remainingSteps: readonly DesktopComputerAction[];
  readonly note: string;
  /** Set while the action loop waits for the person's one tap. */
  readonly resolve?: (ok: boolean) => void;
}

export interface SummonStepView {
  readonly id: string;
  readonly label: string;
  readonly state: "running" | "done" | "failed" | "waiting";
}

export type PillLoopOutcome =
  | "done"
  | "needs_human"
  | "failed"
  | "limit"
  | "cancelled"
  | "declined";

export interface PillLoopResult {
  readonly outcome: PillLoopOutcome;
  readonly needsHuman?: JarvisNeedsHuman;
  /** Which macOS permission is missing (when `needsHuman === "permission"`). */
  readonly permission?: "accessibility" | "screen";
  /** One honest sentence in the person's language. */
  readonly finalLine: string;
  readonly executed: readonly JarvisExecutedStepSummary[];
  /** One line per step for the bot's history and the next turns. */
  readonly journal: readonly string[];
  readonly steps: readonly SummonStepView[];
  readonly rounds: number;
}

export interface PillPlannerReply {
  readonly steps: readonly JarvisPlannedStep[];
  readonly finish?: { readonly summary: string; readonly needsHuman?: JarvisNeedsHuman };
  readonly lookAgain: boolean;
  readonly text: string;
  readonly other: readonly JarvisDirective[];
}

export interface PillLoopDeps {
  readonly observe: () => Promise<DesktopFrontmostAppInfo | null>;
  /** `userConfirmed` only when the person tapped Run for this very step. */
  readonly execute: (
    action: DesktopComputerAction,
    options?: DesktopComputerActionOptions,
  ) => Promise<DesktopComputerActionResult>;
  /** Resolves `true` when the person taps Run, `false` on Cancel/Esc. */
  readonly confirm: (action: DesktopComputerAction) => Promise<boolean>;
  readonly plan: (input: {
    readonly goal: string;
    readonly round: number;
    readonly executed: readonly JarvisExecutedStepSummary[];
    readonly elapsedMs: number;
  }) => Promise<PillPlannerReply>;
  readonly onSteps: (steps: readonly SummonStepView[]) => void;
  readonly onOtherDirective?: (directive: JarvisDirective) => void;
  readonly onStepDone?: () => void;
  readonly isAborted: () => boolean;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

export type PillLang = "ru" | "en";

export function detectPillLang(text: string): PillLang {
  return /[а-яё]/i.test(text) ? "ru" : "en";
}

const HOST_BRANDS: Readonly<Record<string, string>> = {
  "mail.google.com": "Gmail",
  "calendar.google.com": "Google Calendar",
  "drive.google.com": "Google Drive",
  "docs.google.com": "Google Docs",
  "mail.yandex.ru": "Яндекс Почту",
  "web.telegram.org": "Telegram",
  "outlook.live.com": "Outlook",
  "outlook.office.com": "Outlook",
};

function hostOf(url: string): string {
  try {
    return new URL(/^https?:/i.test(url) ? url : `https://${url}`).hostname.replace(/^www\./, "");
  } catch {
    return url.replace(/^https?:\/\//i, "").split("/")[0] ?? url;
  }
}

function targetName(action: DesktopComputerAction): string | null {
  if (action.type === "open_url") {
    const host = hostOf(action.url);
    return HOST_BRANDS[host] ?? host;
  }
  if (action.type === "open_app" || action.type === "focus_window") return action.app;
  return null;
}

function comboOf(action: Extract<DesktopComputerAction, { type: "press_key" }>): string {
  const mods = (action.modifiers ?? []).map((m) =>
    m === "command" ? "⌘" : m === "shift" ? "⇧" : m === "option" ? "⌥" : "⌃",
  );
  return `${mods.join("")}${action.key.length === 1 ? action.key.toUpperCase() : action.key}`;
}

/** English UI label for the live step list ("⟳ Going to mail.google.com", "✓ Opened Chrome"). */
export function describeStepLabel(
  action: DesktopComputerAction,
  phase: "running" | "done",
): string {
  const run = phase === "running";
  switch (action.type) {
    case "open_url":
      return `${run ? "Going to" : "Opened"} ${hostOf(action.url)}`;
    case "open_app":
      return `${run ? "Opening" : "Opened"} ${action.app}`;
    case "focus_window":
      return `${run ? "Switching to" : "Switched to"} ${action.app}`;
    case "click_element":
      return `${run ? "Clicking" : "Clicked"} “${action.target}”`;
    case "type_text":
      return run ? "Typing" : "Typed text";
    case "press_key":
      return `${run ? "Pressing" : "Pressed"} ${comboOf(action)}`;
    case "highlight_element":
      return `${run ? "Showing" : "Showed"} ${action.label?.trim() || action.target?.trim() || "it"}`;
    case "clear_annotations":
      return run ? "Clearing highlights" : "Cleared highlights";
    case "run_shell": {
      const cmd = action.command.length > 40 ? `${action.command.slice(0, 37)}…` : action.command;
      return `${run ? "Running" : "Ran"} ${cmd}`;
    }
  }
}

function observedLine(obs: DesktopFrontmostAppInfo | null): string {
  if (!obs) return "";
  const title = obs.windowTitle.trim();
  return title ? `${obs.appName} — ${title.slice(0, 120)}` : obs.appName;
}

const SIGN_IN_RE =
  /\b(?:sign[ -]?in|log[ -]?in|login|choose an account|verify it'?s you)\b|войти|(?<![а-яё])вход(?![а-яё])|авториз|выберите аккаунт|подтвердите, что это вы/i;
const CAPTCHA_RE =
  /captcha|i'?m not a robot|я не робот|verify you are human|подтвердите, что вы не робот/i;

/** Does the screen ask the person to act (log in, captcha)? */
export function detectNeedsHuman(obs: DesktopFrontmostAppInfo | null): JarvisNeedsHuman | null {
  if (!obs) return null;
  const names = (obs.axTree ?? [])
    .slice(0, 60)
    .map((n) => `${n.name} ${n.value ?? ""}`)
    .join(" | ");
  if (CAPTCHA_RE.test(obs.windowTitle) || CAPTCHA_RE.test(names)) return "captcha";
  if (SIGN_IN_RE.test(obs.windowTitle)) return "sign_in";
  const hasPasswordField = (obs.axTree ?? []).some(
    (n) => /secure/i.test(n.role) || /^password$/i.test(n.name),
  );
  return hasPasswordField && SIGN_IN_RE.test(names) ? "sign_in" : null;
}

// ---------------------------------------------------------------------------
// Expect checks
// ---------------------------------------------------------------------------

const GENERIC_HOST_LABELS = new Set([
  "www",
  "m",
  "app",
  "web",
  "mail",
  "accounts",
  "login",
  "com",
  "ru",
  "org",
  "net",
  "io",
  "dev",
  "co",
  "uk",
  "de",
]);

function hostTokens(urlOrHost: string): string[] {
  const host = hostOf(urlOrHost).toLowerCase();
  const tokens = new Set<string>();
  const brand = HOST_BRANDS[host];
  if (brand) tokens.add(brand.toLowerCase().split(" ")[0]!);
  for (const label of host.split(".")) {
    if (label.length > 2 && !GENERIC_HOST_LABELS.has(label)) tokens.add(label);
  }
  return [...tokens];
}

/** Default expectation when the model gave none (navigation steps only). */
export function defaultExpect(action: DesktopComputerAction): JarvisStepExpect | undefined {
  if (action.type === "open_url") return { url: hostOf(action.url) };
  if (action.type === "open_app" || action.type === "focus_window") return { app: action.app };
  return undefined;
}

function includesCi(haystack: string, needle: string): boolean {
  return haystack.toLowerCase().includes(needle.trim().toLowerCase());
}

function appMatches(actual: string, expected: string): boolean {
  const a = actual.toLowerCase().replace(/^google /, "");
  const e = expected
    .toLowerCase()
    .replace(/^google /, "")
    .trim();
  return a.includes(e) || e.includes(a);
}

/**
 * The expectation needs the window (title, address or a UI element) but the window can't be
 * read — no title and no UI list, which is what macOS gives without Accessibility. The app
 * itself, when expected, must still match.
 */
export function canOnlyGuess(
  expect: JarvisStepExpect,
  after: DesktopFrontmostAppInfo | null,
  action?: DesktopComputerAction,
): boolean {
  if (!expect.title && !expect.url && !expect.element) return false;
  if (!after) return false;
  if ((after.windowTitle ?? "").trim() || (after.axTree?.length ?? 0) > 0) return false;
  if (expect.app) return appMatches(after.appName, expect.app);
  // A page opened: at least a browser must be in front.
  if (action?.type === "open_url") return BROWSER_APP_RE.test(after.appName);
  return true;
}

const BROWSER_APP_RE =
  /chrome|chromium|safari|firefox|arc\b|edge|brave|opera|vivaldi|orion|yandex|zen\b|ninjasurfer|browser/i;

export function verifyExpect(
  expect: JarvisStepExpect,
  after: DesktopFrontmostAppInfo | null,
): boolean {
  if (!after) return false;
  const title = after.windowTitle ?? "";
  if (expect.app && !appMatches(after.appName, expect.app)) return false;
  if (expect.title) {
    const alternatives = expect.title
      .split("|")
      .map((t) => t.trim())
      .filter(Boolean);
    if (alternatives.length > 0 && !alternatives.some((alt) => includesCi(title, alt)))
      return false;
  }
  if (expect.url) {
    const address = frontmostUrlFromAxTree(after.axTree);
    const urlOk = address
      ? includesCi(address, hostOf(expect.url)) ||
        hostTokens(expect.url).some((t) => includesCi(address, t))
      : hostTokens(expect.url).some((t) => includesCi(title, t));
    if (!urlOk) return false;
  }
  if (expect.element) {
    const needle = expect.element;
    const inTree = (after.axTree ?? []).some(
      (n) => includesCi(n.name, needle) || (n.value ? includesCi(n.value, needle) : false),
    );
    if (!inTree && !includesCi(title, needle)) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Final line
// ---------------------------------------------------------------------------

function finalLineFor(input: {
  readonly lang: PillLang;
  readonly outcome: PillLoopOutcome;
  readonly needsHuman?: JarvisNeedsHuman | undefined;
  readonly target: string | null;
  readonly lastFailed?: string | undefined;
  readonly observed?: string | undefined;
  readonly permission?: string | undefined;
  readonly lastDoneLabel?: string | undefined;
  /**
   * A step ran but could not be checked: `unreadable` — the window has no title or UI list
   * (Accessibility is off); `no-look` — the Mac did not answer "what is in front" in time.
   */
  readonly unchecked?: "unreadable" | "no-look" | null | undefined;
}): string {
  const ru = input.lang === "ru";
  const t = input.target;
  if (input.outcome === "done" && input.unchecked) {
    const did = t
      ? ru
        ? `Открыл ${t}`
        : `Opened ${t}`
      : (input.lastDoneLabel ?? (ru ? "Сделал" : "Done"));
    if (input.unchecked === "no-look") {
      return ru
        ? `${did} (проверить окно не успел).`
        : `${did} (couldn't check the window in time).`;
    }
    return ru
      ? `${did}. Проверить окно не могу — разреши Uno Work «Универсальный доступ» в настройках macOS.`
      : `${did}. I can't see the window to check — allow Accessibility for Uno Work in macOS Settings.`;
  }
  switch (input.outcome) {
    case "needs_human":
      if (input.needsHuman === "captcha") {
        return ru
          ? `${t ? `Открыл ${t}, но` : "Там"} капча — пройди её, и я продолжу.`
          : `${t ? `Opened ${t}, but` : "There's"} a captcha — solve it and I'll continue.`;
      }
      if (input.needsHuman === "permission") {
        return ru
          ? `Нужно разрешение для Uno Work в настройках macOS${input.permission ? ` (${input.permission})` : ""} — включи, и я продолжу.`
          : `Uno Work needs a macOS permission${input.permission ? ` (${input.permission})` : ""} — allow it and I'll continue.`;
      }
      return ru
        ? `${t ? `Открыл ${t}` : "Открыл"} — просит войти. Войди, и я продолжу.`
        : `Opened ${t ?? "it"} — it asks you to sign in. Sign in and I'll continue.`;
    case "done":
      if (t) return ru ? `Открыл ${t}.` : `Opened ${t}.`;
      return input.lastDoneLabel ? `${input.lastDoneLabel}.` : ru ? "Готово." : "Done.";
    case "failed":
      return ru
        ? `Не получилось: ${input.lastFailed ?? "шаг"}.${input.observed ? ` Сейчас на экране: ${input.observed}.` : ""} Скажи, как поступить.`
        : `Couldn't do it: ${input.lastFailed ?? "a step"}.${input.observed ? ` On screen now: ${input.observed}.` : ""} Tell me how to go on.`;
    case "limit":
      return ru
        ? "Остановился на лимите (12 шагов или минута) — скажи «дальше», и продолжу."
        : "Stopped at the limit (12 steps or a minute) — say “continue” and I'll go on.";
    case "cancelled":
      return ru ? "Остановил." : "Stopped.";
    case "declined":
      return ru ? "Хорошо, не делаю." : "OK, not doing it.";
  }
}

// ---------------------------------------------------------------------------
// The loop
// ---------------------------------------------------------------------------

export async function runPillActionLoop(
  input: {
    /** The person's words, verbatim. */
    readonly goal: string;
    readonly initialSteps: readonly JarvisPlannedStep[];
    /** Hand over to the planner (router said look_again, or gave no steps). */
    readonly planFirst: boolean;
  },
  deps: PillLoopDeps,
): Promise<PillLoopResult> {
  const now = deps.now ?? (() => Date.now());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const lang = detectPillLang(input.goal);
  const startedAt = now();
  const executed: JarvisExecutedStepSummary[] = [];
  const journal: string[] = [];
  const views: SummonStepView[] = [];
  let queue: JarvisPlannedStep[] = [...input.initialSteps];
  let needPlanner = input.planFirst || queue.length === 0;
  let failures = 0;
  let stepCount = 0;
  let rounds = 0;
  let target: string | null = null;
  let lastDoneLabel: string | undefined;
  let lastObserved: DesktopFrontmostAppInfo | null = null;
  /** Some step ran but could not be checked (see `finalLineFor`). */
  let unchecked: "unreadable" | "no-look" | null = null;

  const publish = () => deps.onSteps([...views]);
  const setView = (id: string, patch: Partial<SummonStepView>) => {
    const idx = views.findIndex((v) => v.id === id);
    if (idx >= 0) views[idx] = { ...views[idx]!, ...patch };
    publish();
  };
  const result = (
    outcome: PillLoopOutcome,
    extra: {
      needsHuman?: JarvisNeedsHuman;
      finalLine?: string;
      lastFailed?: string;
      permission?: "accessibility" | "screen";
    } = {},
  ): PillLoopResult => ({
    outcome,
    ...(extra.needsHuman ? { needsHuman: extra.needsHuman } : {}),
    ...(extra.permission ? { permission: extra.permission } : {}),
    finalLine:
      extra.finalLine?.trim() ||
      finalLineFor({
        lang,
        outcome,
        needsHuman: extra.needsHuman,
        target,
        lastFailed: extra.lastFailed,
        observed: observedLine(lastObserved),
        permission: extra.permission,
        lastDoneLabel,
        unchecked,
      }),
    executed,
    journal,
    steps: [...views],
    rounds,
  });

  lastObserved = await deps.observe().catch(() => null);

  while (true) {
    if (deps.isAborted()) return result("cancelled");

    if (queue.length === 0) {
      if (!needPlanner) return result("done");
      if (stepCount >= PILL_LOOP_LIMITS.maxSteps || now() - startedAt >= PILL_LOOP_LIMITS.maxMs) {
        return result("limit");
      }
      rounds += 1;
      let reply: PillPlannerReply;
      try {
        reply = await deps.plan({
          goal: input.goal,
          round: rounds,
          executed,
          elapsedMs: now() - startedAt,
        });
      } catch {
        // The planner is unreachable: end honestly instead of leaving the turn hanging.
        journal.push("✗ couldn't look at the screen for the next step");
        const ru = lang === "ru";
        const head = lastDoneLabel ? `${lastDoneLabel}. ` : "";
        return result(lastDoneLabel ? "done" : "failed", {
          finalLine: ru
            ? `${head}Дальше посмотреть на экран не смог — попробуй ещё раз.`
            : `${head}Couldn't look at the screen for the next step — try again.`,
        });
      }
      if (deps.isAborted()) return result("cancelled");
      for (const other of reply.other) deps.onOtherDirective?.(other);
      if (reply.finish) {
        const needs = reply.finish.needsHuman;
        return result(needs ? "needs_human" : "done", {
          ...(needs ? { needsHuman: needs } : {}),
          finalLine: reply.finish.summary,
        });
      }
      if (reply.steps.length === 0) {
        return result("done", reply.text ? { finalLine: reply.text } : {});
      }
      queue = reply.steps.slice(0, 3);
      needPlanner = true; // the planner always looks again until it says finish
    }

    if (stepCount >= PILL_LOOP_LIMITS.maxSteps || now() - startedAt >= PILL_LOOP_LIMITS.maxMs) {
      return result("limit");
    }

    const step = queue.shift()!;
    const action = step.action;
    const id = `s${stepCount}`;
    stepCount += 1;
    views.push({ id, label: describeStepLabel(action, "running"), state: "waiting" });
    publish();

    let tapped = false;
    if (requiresActionConfirmation(action)) {
      const ok = await deps.confirm(action);
      tapped = ok;
      if (!ok) {
        setView(id, { state: "failed", label: `${describeComputerAction(action)} — skipped` });
        journal.push(`✗ ${describeComputerAction(action)} — the person said no`);
        return result("declined");
      }
    }
    if (deps.isAborted()) return result("cancelled");

    setView(id, { state: "running" });
    const res = await deps.execute(action, tapped ? { userConfirmed: true } : undefined).catch(
      (error: unknown): DesktopComputerActionResult => ({
        ok: false,
        reason: "failed",
        message: error instanceof Error ? error.message : String(error),
      }),
    );

    if (!res.ok) {
      const label = describeStepLabel(action, "running");
      executed.push({
        summary: describeComputerAction(action),
        ok: false,
        error: res.message,
        ...(res.permission ? { permission: res.permission } : {}),
      });
      setView(id, { state: "failed" });
      journal.push(`✗ ${label} — ${res.message.slice(0, 140)}`);
      if (res.reason === "cancelled") return result("cancelled");
      if (res.reason === "permission-denied") {
        return result("needs_human", {
          needsHuman: "permission",
          ...(res.permission ? { permission: res.permission } : {}),
        });
      }
      failures += 1;
      if (failures >= PILL_LOOP_LIMITS.maxFailures) return result("failed", { lastFailed: label });
      queue = [];
      needPlanner = true;
      continue;
    }

    // Check the step's expectation against the live window.
    const expect = step.expect ?? defaultExpect(action);
    let verified = true;
    let stepUnchecked = false;
    let after: DesktopFrontmostAppInfo | null = lastObserved;
    if (expect) {
      const budget =
        action.type === "open_url" || action.type === "open_app"
          ? PILL_LOOP_LIMITS.navigateCheckMs
          : PILL_LOOP_LIMITS.stepCheckMs;
      const deadline = now() + budget;
      verified = false;
      let blindPolls = 0;
      let sawWindow = false;
      while (true) {
        await sleep(PILL_LOOP_LIMITS.pollMs);
        after = await deps.observe().catch(() => null);
        if (after) sawWindow = true;
        if (verifyExpect(expect, after)) {
          verified = true;
          break;
        }
        // No window title and no UI list (Accessibility is off): the page can't be checked.
        if (canOnlyGuess(expect, after, action)) blindPolls += 1;
        if (blindPolls >= 2 || now() >= deadline || deps.isAborted()) break;
      }
      if (!verified && canOnlyGuess(expect, after, action)) {
        verified = true;
        stepUnchecked = true;
        unchecked = "unreadable";
      } else if (!verified && !sawWindow) {
        // The Mac never said what is in front (slow or busy): don't redo the step blindly.
        after = null;
        verified = true;
        stepUnchecked = true;
        unchecked ??= "no-look";
      }
    } else if (
      action.type === "click_element" ||
      action.type === "type_text" ||
      action.type === "press_key"
    ) {
      await sleep(PILL_LOOP_LIMITS.pollMs);
      after = await deps.observe().catch(() => null);
    }
    lastObserved = after ?? lastObserved;
    const observed = observedLine(after);
    const doneLabel = describeStepLabel(action, "done");

    executed.push({
      summary: res.summary || describeComputerAction(action),
      ok: verified,
      ...(res.output ? { output: res.output } : {}),
      ...(verified
        ? {}
        : { error: `expected ${describeExpect(expect)}, but the screen shows something else` }),
      ...(observed ? { observed } : {}),
    });
    deps.onStepDone?.();

    if (!verified) {
      setView(id, {
        state: "failed",
        label: `${describeStepLabel(action, "running")} — not there yet`,
      });
      journal.push(
        `✗ ${describeStepLabel(action, "running")} — expected ${describeExpect(expect)}; screen: ${observed || "unknown"}`,
      );
      failures += 1;
      if (failures >= PILL_LOOP_LIMITS.maxFailures) {
        return result("failed", { lastFailed: describeStepLabel(action, "running") });
      }
      queue = [];
      needPlanner = true;
      continue;
    }

    failures = 0;
    target = targetName(action) ?? target;
    lastDoneLabel = doneLabel;
    setView(id, {
      state: "done",
      label: stepUnchecked ? `${doneLabel} (not checked)` : doneLabel,
    });
    journal.push(
      `✓ ${doneLabel}${stepUnchecked ? " — not checked (the window couldn't be read)" : observed ? ` — screen: ${observed}` : ""}`,
    );

    const needs = detectNeedsHuman(after);
    if (needs) return result("needs_human", { needsHuman: needs });
  }
}

function describeExpect(expect: JarvisStepExpect | undefined): string {
  if (!expect) return "a change";
  return [
    expect.app ? `app ${expect.app}` : null,
    expect.title ? `window “${expect.title}”` : null,
    expect.url ? `page ${expect.url}` : null,
    expect.element ? `“${expect.element}” on screen` : null,
  ]
    .filter(Boolean)
    .join(", ");
}

/** Splits a model turn into planner instructions for `runPillActionLoop`. */
export function plannerReplyFromDirectives(
  directives: readonly JarvisDirective[],
  text: string,
): PillPlannerReply {
  const steps: JarvisPlannedStep[] = [];
  const other: JarvisDirective[] = [];
  let finish: PillPlannerReply["finish"];
  let lookAgain = false;
  for (const d of directives) {
    if (d.kind === "action")
      steps.push({ action: d.action, ...(d.expect ? { expect: d.expect } : {}) });
    else if (d.kind === "plan") {
      steps.push(...d.steps);
      if (d.done === false) lookAgain = true;
    } else if (d.kind === "finish") {
      finish = {
        summary: d.summary || text,
        ...(d.needsHuman ? { needsHuman: d.needsHuman } : {}),
      };
    } else if (d.kind === "look_again") lookAgain = true;
    else if (d.kind !== "answer" && d.kind !== "converse") other.push(d);
  }
  return { steps, ...(finish ? { finish } : {}), lookAgain, text, other };
}

// ---------------------------------------------------------------------------
// One-off queue (a confirmed card action outside a running loop)
// ---------------------------------------------------------------------------

export interface SummonActionUi {
  readonly abortRef: RefObject<boolean>;
  readonly setStatusError: Dispatch<SetStateAction<string | null>>;
  readonly setPendingAction: Dispatch<SetStateAction<SummonPendingAction | null>>;
  readonly setPermissionBanner: Dispatch<SetStateAction<ScreenPermissionBanner | null>>;
  readonly setRunningAction: Dispatch<SetStateAction<boolean>>;
  readonly setActionStatusLabel: Dispatch<SetStateAction<string | null>>;
}

export interface SummonActionOutcome {
  readonly ok: boolean;
  readonly pausedForConfirm: boolean;
  readonly cancelled: boolean;
  readonly executed: readonly JarvisExecutedStepSummary[];
}

export async function runSummonActionQueue(
  bridge: DesktopSummonBridge | undefined,
  steps: readonly DesktopComputerAction[],
  options: { readonly skipFirstConfirm?: boolean; readonly note?: string } | undefined,
  ui: SummonActionUi,
): Promise<SummonActionOutcome> {
  const executed: JarvisExecutedStepSummary[] = [];
  if (!bridge?.executeComputerAction) {
    ui.setStatusError("On-screen actions need the desktop app.");
    return { ok: false, pausedForConfirm: false, cancelled: false, executed };
  }
  ui.setPendingAction(null);
  ui.setStatusError(null);
  ui.setPermissionBanner(null);
  ui.abortRef.current = false;
  for (let i = 0; i < steps.length; i += 1) {
    if (ui.abortRef.current)
      return { ok: false, pausedForConfirm: false, cancelled: true, executed };
    const step = steps[i]!;
    if (!(i === 0 && options?.skipFirstConfirm) && requiresActionConfirmation(step)) {
      ui.setPendingAction({
        action: step,
        remainingSteps: steps.slice(i + 1),
        note: options?.note ?? describeComputerAction(step),
      });
      return { ok: true, pausedForConfirm: true, cancelled: false, executed };
    }
    ui.setRunningAction(true);
    ui.setActionStatusLabel(`${describeStepLabel(step, "running")}…`);
    try {
      // The first step was approved by the Run tap that started this queue.
      const tapped = i === 0 && options?.skipFirstConfirm === true;
      const res = await bridge.executeComputerAction(
        step,
        tapped ? { userConfirmed: true } : undefined,
      );
      if (res.ok) {
        executed.push({
          summary: res.summary,
          ok: true,
          ...(res.output ? { output: res.output } : {}),
        });
        continue;
      }
      executed.push({ summary: describeComputerAction(step), ok: false, error: res.message });
      if (res.reason === "permission-denied" && res.permission) {
        ui.setPermissionBanner({ kind: res.permission, message: res.message });
      } else if (res.reason !== "cancelled") {
        ui.setStatusError(res.message);
      }
      return {
        ok: false,
        pausedForConfirm: false,
        cancelled: res.reason === "cancelled",
        executed,
      };
    } finally {
      ui.setRunningAction(false);
      ui.setActionStatusLabel(null);
    }
  }
  return { ok: true, pausedForConfirm: false, cancelled: false, executed };
}
