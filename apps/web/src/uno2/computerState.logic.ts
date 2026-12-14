/**
 * One computer state, one word, one dot — everywhere a computer is shown in
 * Work 2.0: Home's Resources, Settings → Computers and the bot's "Can run
 * things on" chips (QA pass 14.12, point 12: an asleep computer was a blue
 * dot on Home, an orange "Idle" in Settings and an orange chip in the bot).
 *
 * Colours follow v1's computers chip (`connectionDot`): green — fine; amber —
 * it works but something is off (disk, memory, processor near the limit, an
 * update it needs); blue — asleep; grey — offline. Red stays for a computer
 * the live link says is lost, which only the live row on Home knows about.
 *
 * @module uno2/computerState.logic
 */
import type { ConnectedComputer } from "./types";

export type ComputerStateKind =
  | "connected"
  | "busy"
  | "disk-full"
  | "memory-full"
  | "needs-update"
  | "asleep"
  | "offline";

export interface ComputerState {
  readonly kind: ComputerStateKind;
  /** The one word shown next to the name: "Connected", "Asleep", "Busy"… */
  readonly word: string;
  /** Tailwind background class for the status dot. */
  readonly dot: string;
  /** Calm: nothing to say beyond "it is there and fine". */
  readonly quiet: boolean;
}

const STATES: Readonly<Record<ComputerStateKind, Omit<ComputerState, "kind">>> = {
  connected: { word: "Connected", dot: "bg-success", quiet: true },
  busy: { word: "Busy", dot: "bg-warning", quiet: false },
  "disk-full": { word: "Disk almost full", dot: "bg-warning", quiet: false },
  "memory-full": { word: "Memory almost full", dot: "bg-warning", quiet: false },
  "needs-update": { word: "Needs an update", dot: "bg-warning", quiet: false },
  asleep: { word: "Asleep", dot: "bg-info", quiet: false },
  offline: { word: "Offline", dot: "bg-muted-foreground/40", quiet: false },
};

/**
 * A computer whose live readings (processor, memory, disk) Uno Work can read
 * itself: on, linked to this app's daemon. Home's Resources and Settings →
 * Computers ask the same readings for these (`useLive`), so both say
 * "Disk almost full" together (QA 14.12).
 */
export function canReadLive(computer: {
  readonly environmentId?: string | null | undefined;
  readonly status: ConnectedComputer["status"];
  readonly source?: ConnectedComputer["source"] | undefined;
}): boolean {
  return (
    Boolean(computer.environmentId) && computer.status === "online" && computer.source === "daemon"
  );
}

export function computerState(input: {
  /** `idle` is how the unified computers list says a computer sleeps. */
  readonly status: ConnectedComputer["status"];
  readonly needsUpdate?: boolean | undefined;
  /** What the live readings say runs near the limit, when they are known. */
  readonly strained?: "disk" | "memory" | "cpu" | null | undefined;
}): ComputerState {
  const kind: ComputerStateKind =
    input.status === "idle"
      ? "asleep"
      : input.status === "offline"
        ? "offline"
        : input.needsUpdate
          ? "needs-update"
          : input.strained === "disk"
            ? "disk-full"
            : input.strained === "memory"
              ? "memory-full"
              : input.strained === "cpu"
                ? "busy"
                : "connected";
  return { kind, ...STATES[kind] };
}
