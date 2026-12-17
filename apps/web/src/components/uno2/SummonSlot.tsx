/**
 * The one slot of the Quick Bar. Exactly one state lives here at a time and
 * replaces the previous one instead of stacking on top of it:
 *
 *   input → listening (live wave) → transcribing → working ("Thinking…",
 *   "Opening mail.google.com…") → input again,
 *
 * plus two interruptions that also take the slot: a confirmation before an
 * irreversible step and a missing macOS permission.
 *
 * The text field stays mounted (hidden) so focus and the draft survive.
 *
 * @module components/uno2/SummonSlot
 */
import {
  LoaderCircleIcon,
  MicOffIcon,
  MonitorOffIcon,
  PointerOffIcon,
  ShieldAlertIcon,
} from "lucide-react";
import type { ReactNode, RefObject } from "react";

import { cn } from "~/lib/utils";
import { Kbd } from "../ui/kbd";
import type { ScreenPermissionBanner } from "./SummonChrome";
import { SummonVoiceWave } from "./SummonVoiceWave";
import { PrimaryButton, TextAction } from "./uno2Layout";

export type SummonSlotState =
  | { readonly kind: "input" }
  | { readonly kind: "listening"; readonly partialTranscript?: string }
  | { readonly kind: "transcribing" }
  | { readonly kind: "working"; readonly label: string; readonly stoppable: boolean }
  | { readonly kind: "confirm"; readonly title: string }
  | { readonly kind: "permission"; readonly need: ScreenPermissionBanner };

/** Picks the one state the slot shows; the order is the priority. */
export function deriveSummonSlotState(input: {
  readonly permissionNeed: ScreenPermissionBanner | null;
  readonly pendingActionTitle: string | null;
  readonly isListening: boolean;
  readonly partialTranscript?: string | null;
  readonly isTranscribing: boolean;
  readonly actionStatusLabel: string | null;
  readonly readingScreen: boolean;
  readonly waiting: boolean;
  readonly passingTo: string | null;
}): SummonSlotState {
  if (input.permissionNeed) return { kind: "permission", need: input.permissionNeed };
  if (input.pendingActionTitle) return { kind: "confirm", title: input.pendingActionTitle };
  if (input.isListening) {
    const partial = input.partialTranscript?.trim();
    return partial ? { kind: "listening", partialTranscript: partial } : { kind: "listening" };
  }
  if (input.isTranscribing) return { kind: "transcribing" };
  if (input.actionStatusLabel) {
    return { kind: "working", label: input.actionStatusLabel, stoppable: true };
  }
  if (input.readingScreen) {
    return { kind: "working", label: "Looking at your screen…", stoppable: false };
  }
  if (input.waiting) {
    return {
      kind: "working",
      label: input.passingTo ? `Passing to ${input.passingTo}…` : "Thinking…",
      stoppable: false,
    };
  }
  return { kind: "input" };
}

const PERMISSION_COPY: Record<
  ScreenPermissionBanner["kind"],
  {
    readonly title: string;
    readonly why: string;
    readonly action: string;
    readonly icon: ReactNode;
  }
> = {
  microphone: {
    title: "Microphone is off",
    why: "I can't hear you yet",
    action: "Allow microphone",
    icon: <MicOffIcon className="size-4" />,
  },
  screen: {
    title: "Screen is off",
    why: "I can't see your windows",
    action: "Allow screen",
    icon: <MonitorOffIcon className="size-4" />,
  },
  accessibility: {
    title: "Control is off",
    why: "I can't click or type for you",
    action: "Allow control",
    icon: <PointerOffIcon className="size-4" />,
  },
};

export function SummonSlot(props: {
  readonly state: SummonSlotState;
  readonly appNameForPermissions?: string | undefined;
  readonly audioLevelRef?: RefObject<number> | undefined;
  readonly input: ReactNode;
  readonly onStop: () => void;
  readonly onConfirm: () => void;
  readonly onCancelConfirm: () => void;
  readonly onAllowPermission: (kind: ScreenPermissionBanner["kind"]) => void;
  readonly onDismissPermission: () => void;
}) {
  const { state } = props;
  return (
    <div
      className="relative flex min-h-14 min-w-0 flex-1 items-center"
      data-testid="summon-slot"
      data-state={state.kind}
    >
      <div className={cn("min-w-0 flex-1", state.kind !== "input" && "hidden")}>{props.input}</div>

      {state.kind === "listening" ? (
        <div
          className="summon-state flex min-w-0 flex-1 items-center gap-3 ps-4"
          role="status"
          data-testid="summon-listening"
        >
          <SummonVoiceWave active levelRef={props.audioLevelRef} />
          <span className="min-w-0 truncate text-sm text-foreground" data-testid="summon-listening-text">
            {state.partialTranscript ? (
              state.partialTranscript
            ) : (
              <>
                Listening<span className="text-muted-foreground"> · release or ↵ to send</span>
              </>
            )}
          </span>
          <span className="ms-auto hidden shrink-0 items-center gap-1 pe-2 text-xs text-muted-foreground sm:inline-flex">
            <Kbd>Esc</Kbd> cancel
          </span>
        </div>
      ) : null}

      {state.kind === "transcribing" || state.kind === "working" ? (
        <div
          className="summon-state flex min-w-0 flex-1 items-center gap-2.5 ps-4"
          role="status"
          data-testid="summon-working"
        >
          <LoaderCircleIcon className="size-4 shrink-0 animate-spin text-primary" />
          <span className="summon-shimmer min-w-0 truncate text-sm">
            {state.kind === "transcribing" ? "Catching your words…" : state.label}
          </span>
          {state.kind === "working" && state.stoppable ? (
            <TextAction className="ms-auto pe-2" onClick={props.onStop} data-testid="summon-stop">
              Stop <Kbd className="h-4 min-w-4 px-1">Esc</Kbd>
            </TextAction>
          ) : null}
        </div>
      ) : null}

      {state.kind === "confirm" ? (
        <div
          className="summon-state flex min-w-0 flex-1 items-center gap-2.5 ps-4"
          role="alertdialog"
          data-testid="summon-action-confirm"
        >
          <ShieldAlertIcon className="size-4 shrink-0 text-primary" />
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
            {state.title}?
          </span>
          <TextAction onClick={props.onCancelConfirm}>
            Cancel <Kbd className="h-4 min-w-4 px-1">Esc</Kbd>
          </TextAction>
          <PrimaryButton
            className="h-7"
            onClick={props.onConfirm}
            data-testid="summon-action-confirm-run"
          >
            Do it{" "}
            <Kbd className="h-4 min-w-4 bg-primary-foreground/20 px-1 text-primary-foreground">
              ↵
            </Kbd>
          </PrimaryButton>
        </div>
      ) : null}

      {state.kind === "permission" ? (
        <div
          className="summon-state flex min-w-0 flex-1 items-center gap-2.5 ps-4"
          role="alert"
          data-testid="summon-permission"
        >
          <span className="grid size-7 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground">
            {PERMISSION_COPY[state.need.kind].icon}
          </span>
          <div className="flex min-w-0 flex-1 flex-col leading-tight">
            <span className="truncate text-sm font-medium text-foreground">
              {PERMISSION_COPY[state.need.kind].title}
            </span>
            <span
              className="truncate text-xs text-muted-foreground"
              title={
                props.appNameForPermissions
                  ? `Allow “${props.appNameForPermissions}” in System Settings`
                  : PERMISSION_COPY[state.need.kind].why
              }
            >
              {props.appNameForPermissions
                ? `Allow “${props.appNameForPermissions}” in Settings`
                : PERMISSION_COPY[state.need.kind].why}
            </span>
          </div>
          <TextAction onClick={props.onDismissPermission} data-testid="summon-permission-later">
            Not now
          </TextAction>
          <PrimaryButton
            className="h-7 shrink-0"
            onClick={() => props.onAllowPermission(state.need.kind)}
            data-testid={`summon-allow-${state.need.kind}`}
          >
            {PERMISSION_COPY[state.need.kind].action}
          </PrimaryButton>
        </div>
      ) : null}
    </div>
  );
}
