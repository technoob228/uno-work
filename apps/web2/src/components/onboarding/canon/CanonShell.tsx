/**
 * Frame of the first-run setup: one thought in the middle of an empty screen,
 * one button under it. The title bar carries only the way back, where you are
 * (dots) and the way out, and keeps clear of the window buttons (macOS on the
 * left, Windows and Linux on the right, next to Close).
 *
 * @module components/onboarding/canon/CanonShell
 */
import { ChevronLeftIcon } from "lucide-react";
import { type CSSProperties, type ReactNode, useCallback, useEffect, useRef } from "react";

import { cn } from "../../../lib/utils";
import { CANON_STEPS, type CanonStepId } from "../../../uno2/onboarding/canon/canonFlow";
import { PRIMARY_BUTTON_CLASS, TextAction } from "../../uno2/uno2Layout";
import { SoftSwap } from "./SoftSwap";

/** The faces come in one after another, like people walking into a room. */
const FACE_DELAY_MS = 110;
const FIRST_FACE_MS = 320;

const DOTS = CANON_STEPS.filter((step) => step.id !== "hello");

export function CanonDots(props: {
  /** null: nothing to count any more, the setup is done. */
  readonly step: CanonStepId | null;
  readonly canReach: (step: CanonStepId) => boolean;
  readonly onGo: (step: CanonStepId) => void;
}) {
  const current = DOTS.findIndex((s) => s.id === props.step);
  return (
    <nav
      aria-label="Setup steps"
      // On the first screen there is nothing to count yet: the dots come with the first step.
      inert={current < 0}
      className={cn(
        "flex items-center transition-opacity duration-700",
        current < 0 ? "opacity-0" : "opacity-100",
      )}
      data-testid="canon-stepper"
    >
      {DOTS.map((s, idx) => {
        const here = idx === current;
        return (
          <button
            key={s.id}
            type="button"
            aria-current={here ? "step" : undefined}
            aria-label={`Step ${idx + 1}: ${s.label}`}
            title={s.label}
            disabled={here || !props.canReach(s.id)}
            onClick={() => props.onGo(s.id)}
            data-testid={`canon-step-${s.id}`}
            className="no-drag group grid h-6 cursor-pointer place-items-center px-1 disabled:cursor-default"
          >
            <span
              className={cn(
                "block h-1.5 rounded-full transition-[width,background-color] duration-500 ease-[cubic-bezier(0.16,1,0.3,1)]",
                here
                  ? "w-5 bg-primary"
                  : idx < current
                    ? "w-1.5 bg-foreground/35 group-hover:bg-foreground/60"
                    : "w-1.5 bg-foreground/12",
              )}
            />
          </button>
        );
      })}
    </nav>
  );
}

export interface CanonShellPrimary {
  readonly label: string;
  readonly disabled: boolean;
  readonly testId: string;
  readonly onPress: () => void;
  /** Return presses it too. Off where a press starts real work. */
  readonly onReturn: boolean;
}

export function CanonShell(props: {
  /** What is on the screen: a new id slides in, the same one updates. */
  readonly screen: string;
  readonly dots: ReactNode;
  /** Short screens sit in the middle; lists start at the same height every time. */
  readonly centered: boolean;
  /** Desktop app: the title bar leaves room for the window buttons and drags the window. */
  readonly desktop: boolean;
  readonly later: { readonly label: string; readonly onPress: () => void } | null;
  readonly onBack: (() => void) | null;
  readonly primary: CanonShellPrimary | null;
  /** What the press agrees to: right above the button, never scrolled or faded away. */
  readonly terms?: ReactNode;
  /** One quiet line under the button (why it's disabled, what goes on meanwhile). */
  readonly hint?: ReactNode;
  readonly children: ReactNode;
}) {
  const { primary } = props;
  // A new screen starts at its title, and the keyboard and screen readers go there too.
  const mainRef = useRef<HTMLElement>(null);
  const onShown = useCallback(() => {
    const main = mainRef.current;
    if (!main) return;
    main.scrollTop = 0;
    if (!main.contains(document.activeElement)) {
      main.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
    }
  }, []);

  const buttonRef = useRef<HTMLButtonElement>(null);
  const onReturn = primary !== null && primary.onReturn && !primary.disabled;
  useEffect(() => {
    if (!onReturn) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Enter" || event.repeat || event.defaultPrevented) return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      const target = event.target as HTMLElement | null;
      // Return on a control does that control's job only.
      if (target?.closest("button, a, input, textarea, select, summary, [role=dialog]")) return;
      event.preventDefault();
      buttonRef.current?.click();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onReturn]);

  return (
    <div
      className="flex h-dvh min-h-0 flex-col bg-background text-foreground"
      data-testid="canon-onboarding"
    >
      <header
        className={cn(
          "grid h-[52px] shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-4 pr-5 max-md:gap-2",
          props.desktop
            ? "drag-region pl-[88px] fullscreen:pl-5 wco:h-[env(titlebar-area-height)] wco:pr-[calc(100vw-env(titlebar-area-width)-env(titlebar-area-x)+1em)] wco:pl-[calc(env(titlebar-area-x)+1em)]"
            : "pl-4",
        )}
        data-testid="canon-header"
      >
        <div className="flex min-w-0 items-center">
          <span className="sr-only">Uno Work</span>
          {props.onBack ? (
            <TextAction
              onClick={props.onBack}
              aria-label="Back"
              className="no-drag text-[0.8125rem] [&_svg]:size-4"
              data-testid="canon-back"
            >
              <ChevronLeftIcon />
              <span className="max-md:hidden">Back</span>
            </TextAction>
          ) : null}
        </div>
        {props.dots}
        <div className="flex justify-end">
          {props.later ? (
            <TextAction
              onClick={props.later.onPress}
              className="no-drag text-[0.8125rem]"
              data-testid="canon-later"
            >
              {props.later.label}
            </TextAction>
          ) : null}
        </div>
      </header>

      <main
        ref={mainRef}
        // What doesn't fit fades out above the button instead of being cut by it.
        className="flex min-h-0 flex-1 flex-col overflow-y-auto [mask-image:linear-gradient(to_bottom,black_calc(100%-2rem),transparent)]"
      >
        <SoftSwap
          id={props.screen}
          onShown={onShown}
          className={cn(
            "mx-auto flex w-full max-w-xl flex-col px-6 pb-10 max-md:px-5",
            props.centered ? "my-auto pt-6" : "pt-[clamp(1.5rem,9vh,6rem)]",
          )}
        >
          {props.children}
        </SoftSwap>
      </main>

      <footer className="flex shrink-0 flex-col items-center gap-3 px-6 pt-4 pb-[clamp(1.25rem,5vh,3rem)] max-md:px-5">
        {props.terms}
        <div className="flex h-11 items-center">
          {primary ? (
            // ui-primitives-ok: PrimaryButton's own look; the native button is here for its ref
            <button
              type="button"
              ref={buttonRef}
              disabled={primary.disabled}
              // The second half of a double click would press the next screen's button.
              onClick={(event) => (event.detail > 1 ? undefined : primary.onPress())}
              data-testid={primary.testId}
              className={cn(
                PRIMARY_BUTTON_CLASS,
                "uno-onb-enter h-11 min-w-60 rounded-xl px-6 text-[0.9375rem]",
              )}
            >
              {primary.label}
            </button>
          ) : null}
        </div>
        <div
          className="flex min-h-5 max-w-full items-center justify-center text-center text-[0.8125rem] text-muted-foreground"
          data-testid="canon-hint"
        >
          {props.hint}
        </div>
      </footer>
    </div>
  );
}

/** One screen's content: its parts settle in one after another. */
export function CanonScreen(props: { readonly testId: string; readonly children: ReactNode }) {
  return (
    <div className="uno-onb-screen flex flex-col gap-9" data-testid={props.testId}>
      {props.children}
    </div>
  );
}

/** Title and a line or two under it, the same on every screen. */
export function CanonTitle(props: { readonly title: ReactNode; readonly lead?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3.5 text-center">
      <h1
        tabIndex={-1}
        className="text-[2.125rem] leading-[1.12] font-semibold tracking-[-0.026em] text-balance text-foreground outline-none max-md:text-[1.75rem]"
      >
        {props.title}
      </h1>
      {props.lead ? (
        <p className="max-w-md text-base leading-relaxed text-balance text-muted-foreground">
          {props.lead}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Faces side by side: up to five in one row, more in even rows. Wider than the
 * text above it, the same distance from the middle on both sides.
 */
export function CanonFaceRow(props: {
  readonly count: number;
  readonly testId?: string;
  readonly children: ReactNode;
}) {
  const perRow = props.count <= 5 ? props.count : props.count === 6 ? 3 : 4;
  return (
    <div
      className="flex flex-wrap items-start justify-center gap-x-2 gap-y-7 max-md:gap-x-1 max-md:gap-y-5"
      style={{ marginInline: `calc(50% - min(46vw, ${perRow * 4.75}rem))` }}
      data-testid={props.testId}
    >
      {props.children}
    </div>
  );
}

/** Where a face comes from: out of the middle of its row, one after another. */
export function faceEntrance(index: number, count: number): CSSProperties {
  return {
    animationDelay: `${FIRST_FACE_MS + index * FACE_DELAY_MS}ms`,
    "--uno-face-from": `${((count - 1) / 2 - index) * 3}rem`,
  } as CSSProperties;
}

/** The one list a screen may have. */
export function CanonList(props: { readonly testId?: string; readonly children: ReactNode }) {
  return (
    <div
      className="overflow-hidden rounded-2xl border border-border bg-card text-card-foreground [&>*+*]:border-t [&>*+*]:border-border/70"
      data-testid={props.testId}
    >
      {props.children}
    </div>
  );
}

/** Words for those who want them, folded away for everybody else. */
export function CanonMore(props: {
  readonly label: string;
  readonly testId?: string;
  readonly children: ReactNode;
}) {
  return (
    <details className="group flex flex-col items-center text-center" data-testid={props.testId}>
      <summary className="mx-auto w-fit cursor-pointer list-none rounded-md text-[0.8125rem] font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        {props.label}
      </summary>
      <div className="mt-4 text-[0.8125rem] leading-relaxed text-pretty text-muted-foreground">
        {props.children}
      </div>
    </details>
  );
}
