/**
 * Frame of the canonical first-run setup: the Uno mark and the
 * stepper in a title bar that keeps clear of the window buttons (macOS on the
 * left, Windows and Linux on the right, next to Close), the step in the
 * middle, Back / Continue at the bottom.
 *
 * @module components/onboarding/canon/CanonShell
 */
import { ArrowLeftIcon, CheckIcon } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef } from "react";

import { cn } from "../../../lib/utils";
import { CANON_STEPS, type CanonStepId } from "../../../uno2/onboarding/canon/canonFlow";
import { UnoIcon } from "../../Icons";
import { QuietButton, TextAction } from "../../uno2/uno2Layout";

export function CanonStepper(props: {
  readonly step: CanonStepId;
  readonly canReach: (step: CanonStepId) => boolean;
  readonly onGo: (step: CanonStepId) => void;
}) {
  const current = CANON_STEPS.findIndex((s) => s.id === props.step);
  return (
    <nav aria-label="Setup steps" className="flex items-center gap-1 max-md:gap-0" data-testid="canon-stepper">
      {CANON_STEPS.map((s, idx) => {
        const done = idx < current;
        const here = idx === current;
        const reachable = !here && props.canReach(s.id);
        return (
          <div key={s.id} className="flex items-center gap-1 max-md:gap-0">
            {idx > 0 ? (
              <span
                aria-hidden
                className={cn(
                  "h-px w-5 transition-colors max-md:hidden",
                  done || here ? "bg-primary/50" : "bg-border",
                )}
              />
            ) : null}
            <button
              type="button"
              aria-current={here ? "step" : undefined}
              disabled={!reachable}
              // Phones show the numbers only: the names don't fit next to "Set up later".
              aria-label={`Step ${idx + 1}: ${s.label}`}
              onClick={() => props.onGo(s.id)}
              data-testid={`canon-step-${s.id}`}
              className={cn(
                "inline-flex cursor-pointer items-center gap-1.5 rounded-full py-1 pr-2.5 pl-1 text-xs font-medium transition-colors disabled:cursor-default max-md:p-1.5",
                here
                  ? "bg-primary/10 text-foreground max-md:bg-transparent"
                  : done
                    ? "text-foreground hover:bg-muted/60"
                    : "text-muted-foreground",
              )}
            >
              <span
                className={cn(
                  "grid size-5 place-items-center rounded-full text-2xs tabular-nums",
                  here
                    ? "bg-primary text-primary-foreground"
                    : done
                      ? "bg-primary/15 text-primary"
                      : "border border-border bg-background",
                )}
              >
                {done ? <CheckIcon className="size-3" strokeWidth={3} /> : idx + 1}
              </span>
              <span className="max-md:hidden">{s.label}</span>
            </button>
          </div>
        );
      })}
    </nav>
  );
}

export function CanonShell(props: {
  readonly step: CanonStepId;
  readonly canReach: (step: CanonStepId) => boolean;
  readonly onGo: (step: CanonStepId) => void;
  /** Desktop app: the title bar leaves room for the window buttons and drags the window. */
  readonly desktop: boolean;
  readonly rerun: boolean;
  readonly onLater: () => void;
  readonly onBack: (() => void) | null;
  /** Primary action on the right of the footer (Continue, Review…). */
  readonly primary: ReactNode;
  /** One quiet line next to the primary action (why it's disabled, what happens next). */
  readonly hint?: ReactNode;
  readonly children: ReactNode;
}) {
  // A new step starts at its title, not where the previous one was scrolled to,
  // and the keyboard and screen readers go to that title too.
  const mainRef = useRef<HTMLElement>(null);
  const shownStep = useRef(props.step);
  useLayoutEffect(() => {
    if (shownStep.current === props.step) return;
    shownStep.current = props.step;
    const main = mainRef.current;
    if (!main) return;
    main.scrollTop = 0;
    main.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
  }, [props.step]);

  return (
    <div
      className="flex h-dvh min-h-0 flex-col bg-background text-foreground"
      data-testid="canon-onboarding"
    >
      <header
        className={cn(
          "grid h-[52px] shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-4 border-b border-border/60 pr-4 max-md:gap-2",
          props.desktop
            ? "drag-region pl-[88px] fullscreen:pl-5 wco:h-[env(titlebar-area-height)] wco:pr-[calc(100vw-env(titlebar-area-width)-env(titlebar-area-x)+1em)] wco:pl-[calc(env(titlebar-area-x)+1em)]"
            : "pl-5 max-md:pl-4",
        )}
        data-testid="canon-header"
      >
        <div className="flex min-w-0 items-center gap-2">
          <UnoIcon className="size-5 shrink-0" aria-hidden />
          <span className="truncate text-sm font-semibold tracking-tight max-md:sr-only">
            Uno Work
          </span>
          {props.rerun ? (
            <span className="truncate text-xs text-muted-foreground max-md:sr-only">
              · adds to what you have
            </span>
          ) : null}
        </div>
        <CanonStepper step={props.step} canReach={props.canReach} onGo={props.onGo} />
        <div className="flex justify-end">
          <TextAction onClick={props.onLater} data-testid="canon-later">
            {props.rerun ? "Close" : "Set up later"}
          </TextAction>
        </div>
      </header>

      <main ref={mainRef} className="min-h-0 flex-1 overflow-y-auto">
        <div
          className={cn(
            "mx-auto flex w-full flex-col px-6 pt-10 pb-12",
            "max-w-2xl",
          )}
        >
          {props.children}
        </div>
      </main>

      <footer className="shrink-0 border-t border-border/60 bg-background">
        <div
          className={cn(
            "mx-auto flex h-16 w-full items-center justify-between gap-3 px-6",
            "max-w-2xl",
          )}
        >
          <div>
            {props.onBack ? (
              <QuietButton onClick={props.onBack} data-testid="canon-back">
                <ArrowLeftIcon />
                Back
              </QuietButton>
            ) : null}
          </div>
          <div className="flex min-w-0 items-center gap-3">
            {props.hint ? (
              <span className="truncate text-xs text-muted-foreground" data-testid="canon-hint">
                {props.hint}
              </span>
            ) : null}
            {props.primary}
          </div>
        </div>
      </footer>
    </div>
  );
}

/** Title and one line under it, the same on every step. */
export function CanonStepTitle(props: { readonly title: string; readonly lead: ReactNode }) {
  return (
    <div className="mb-1">
      <h1
        tabIndex={-1}
        className="text-2xl font-semibold tracking-tight text-foreground outline-none"
      >
        {props.title}
      </h1>
      <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted-foreground">{props.lead}</p>
    </div>
  );
}
