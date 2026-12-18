/**
 * The compact center slot of the Skydive Glass Pill. Exactly one state lives
 * here at a time and replaces the previous one without expanding the capsule:
 *
 *   input → listening (live waveform + streaming words) → transcribing →
 *   working ("Thinking…", "Opening Gmail…") → input again,
 *
 * plus two crisp inline interruptions: 1-click confirmation before an
 * irreversible step and a missing macOS permission prompt.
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
  | {
      readonly kind: "listening";
      readonly partialTranscript?: string;
      readonly handsFree?: boolean;
    }
  | { readonly kind: "transcribing" }
  | { readonly kind: "working"; readonly label: string; readonly stoppable: boolean }
  | { readonly kind: "confirm"; readonly title: string }
  | { readonly kind: "permission"; readonly need: ScreenPermissionBanner };

/** Picks the one state the slot shows; the order is the priority. */
export function deriveSummonSlotState(input: {
  readonly permissionNeed: ScreenPermissionBanner | null;
  readonly pendingActionTitle: string | null;
  readonly isListening: boolean;
  readonly handsFree?: boolean;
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
    return {
      kind: "listening",
      ...(partial ? { partialTranscript: partial } : {}),
      ...(input.handsFree ? { handsFree: true } : {}),
    };
  }
  if (input.isTranscribing) return { kind: "transcribing" };
  if (input.actionStatusLabel) {
    return { kind: "working", label: input.actionStatusLabel, stoppable: true };
  }
  if (input.readingScreen) {
    return { kind: "working", label: "Looking at screen…", stoppable: false };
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
    readonly action: string;
    readonly icon: ReactNode;
  }
> = {
  microphone: {
    title: "Allow microphone",
    action: "Allow",
    icon: <MicOffIcon className="size-3.5" />,
  },
  screen: {
    title: "Allow screen view",
    action: "Allow",
    icon: <MonitorOffIcon className="size-3.5" />,
  },
  accessibility: {
    title: "Allow Mac control",
    action: "Allow",
    icon: <PointerOffIcon className="size-3.5" />,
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
      className="relative flex min-h-11 min-w-0 flex-1 items-center"
      data-testid="summon-slot"
      data-state={state.kind}
    >
      <div className={cn("min-w-0 flex-1", state.kind !== "input" && "hidden")}>{props.input}</div>

      {state.kind === "listening" ? (
        <div
          className="summon-state flex min-w-0 flex-1 items-center gap-2.5 ps-1"
          role="status"
          data-testid="summon-listening"
        >
          <SummonVoiceWave active levelRef={props.audioLevelRef} />
          <span
            className="min-w-0 flex-1 truncate text-[0.8125rem] text-foreground"
            data-testid="summon-listening-text"
          >
            {state.partialTranscript ? (
              state.partialTranscript
            ) : state.handsFree ? (
              <span className="text-muted-foreground">Listening · tap key or ↵</span>
            ) : (
              <span className="text-muted-foreground">Listening…</span>
            )}
          </span>
        </div>
      ) : null}

      {state.kind === "transcribing" || state.kind === "working" ? (
        <div
          className="summon-state flex min-w-0 flex-1 items-center gap-2 ps-1"
          role="status"
          data-testid="summon-working"
        >
          <LoaderCircleIcon className="size-3.5 shrink-0 animate-spin text-primary" />
          <span className="summon-shimmer min-w-0 flex-1 truncate text-[0.8125rem]">
            {state.kind === "transcribing" ? "Finishing words…" : state.label}
          </span>
          {state.kind === "working" && state.stoppable ? (
            <TextAction className="shrink-0 pe-1" onClick={props.onStop} data-testid="summon-stop">
              Stop
            </TextAction>
          ) : null}
        </div>
      ) : null}

      {state.kind === "confirm" ? (
        <div
          className="summon-state flex min-w-0 flex-1 items-center gap-2 ps-1"
          role="alertdialog"
          data-testid="summon-action-confirm"
        >
          <ShieldAlertIcon className="size-3.5 shrink-0 text-primary" />
          <span
            className="min-w-0 flex-1 truncate text-xs font-medium text-foreground"
            title={state.title}
          >
            {state.title}?
          </span>
          <TextAction onClick={props.onCancelConfirm}>Cancel</TextAction>
          <PrimaryButton
            className="h-6 shrink-0 px-2 text-xs"
            onClick={props.onConfirm}
            data-testid="summon-action-confirm-run"
          >
            Run{" "}
            <Kbd className="h-3.5 min-w-3.5 bg-primary-foreground/20 px-1 text-primary-foreground">
              ↵
            </Kbd>
          </PrimaryButton>
        </div>
      ) : null}

      {state.kind === "permission" ? (
        <div
          className="summon-state flex min-w-0 flex-1 items-center gap-2 ps-1"
          role="alert"
          data-testid="summon-permission"
        >
          <span className="grid size-6 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground">
            {PERMISSION_COPY[state.need.kind].icon}
          </span>
          <span
            className="min-w-0 flex-1 truncate text-xs font-medium text-foreground"
            title={
              props.appNameForPermissions
                ? `Allow “${props.appNameForPermissions}” in macOS Settings`
                : PERMISSION_COPY[state.need.kind].title
            }
          >
            {PERMISSION_COPY[state.need.kind].title}
          </span>
          <TextAction onClick={props.onDismissPermission} data-testid="summon-permission-later">
            Later
          </TextAction>
          <PrimaryButton
            className="h-6 shrink-0 px-2 text-xs"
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
