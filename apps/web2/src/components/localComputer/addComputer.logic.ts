/**
 * "Add your computer" with one terminal command (founder, 21.12): the person's
 * Mac, Windows or Linux computer, from the setup's step 2 (a row) and from the
 * Computers page, Computers settings and the older setup (a dialog). It asks
 * the cloud computer for a pairing code (the same `myComputer.pair` as
 * "Connect my computer"), shows the command for the system the browser runs
 * on, and turns into the computer once it connects.
 *
 * Never a dead command: while no code can be had (the cloud computer is still
 * starting, the console didn't answer), it says so calmly and asks again on
 * its own; a code that expired or can't be used any more is replaced. An
 * account that can't connect computers gets one calm line and no retries.
 *
 * @module components/localComputer/addComputer.logic
 */
import type { MyComputer, MyComputerPairCommands, MyComputerPairing } from "@t3tools/contracts";

import type { LocalOs, PairProgress } from "./connectComputer.logic";

export type AddComputerState =
  /** The first code is on its way. */
  | { readonly kind: "preparing" }
  /** No code yet (the cloud computer isn't ready): asking again by itself. */
  | { readonly kind: "not-ready" }
  /** The account can't connect computers: said once, nothing asked again. */
  | { readonly kind: "unavailable" }
  | {
      readonly kind: "command";
      readonly command: string;
      /**
       * waiting — nothing ran it yet; finishing — the code was taken, the helper
       * is coming up; again — the last run didn't finish, run it again.
       */
      readonly wait: "waiting" | "finishing" | "again";
    }
  | { readonly kind: "connected"; readonly computerId: string };

/** The code can't bring a computer in any more: ask for a new one. */
export function pairingIsDead(progress: PairProgress | null): boolean {
  if (progress === null) return false;
  return progress.kind === "expired" || (progress.kind === "failed" && !progress.codeUsable);
}

export function addComputerState(input: {
  /** The cloud computer that pairs (null: none answers yet). */
  readonly hostId: string | null;
  readonly commands: MyComputerPairCommands | null;
  /** Code requests that failed in a row. */
  readonly failures: number;
  readonly progress: PairProgress | null;
  readonly os: LocalOs;
  readonly connectedId: string | null;
  /** A run before this code didn't finish. */
  readonly ranBefore: boolean;
  /** The cloud computer answered that the account can't connect computers. */
  readonly off: boolean;
}): AddComputerState {
  if (input.connectedId !== null) return { kind: "connected", computerId: input.connectedId };
  if (input.progress?.kind === "connected") {
    return { kind: "connected", computerId: input.progress.computerId };
  }
  if (input.off) return { kind: "unavailable" };
  if (input.hostId === null) return { kind: "not-ready" };
  // A dead code is being replaced: its command is never shown.
  if (input.commands === null || pairingIsDead(input.progress)) {
    return input.failures > 0 ? { kind: "not-ready" } : { kind: "preparing" };
  }
  const wait =
    input.progress?.kind === "finishing"
      ? "finishing"
      : input.progress?.kind === "failed" || input.ranBefore
        ? "again"
        : "waiting";
  return { kind: "command", command: input.commands[input.os], wait };
}

// ── The row's own state, event by event ─────────────────────────────────

export interface AddComputerFlow {
  /** The code in hand and the cloud computer that gave it. */
  readonly code: { readonly host: string; readonly pairing: MyComputerPairing } | null;
  /** Code asks that failed in a row. */
  readonly failures: number;
  /** Bumped to ask for a code again (after a failed ask). */
  readonly attempt: number;
  readonly ranBefore: boolean;
  readonly connectedId: string | null;
  /** The person opened or hid the row; null: as by default. */
  readonly openChoice: boolean | null;
}

export const ADD_COMPUTER_START: AddComputerFlow = {
  code: null,
  failures: 0,
  attempt: 0,
  ranBefore: false,
  connectedId: null,
  openChoice: null,
};

export type AddComputerEvent =
  | { readonly type: "paired"; readonly host: string; readonly pairing: MyComputerPairing }
  | { readonly type: "ask-failed" }
  /** The retry pause is over: ask again. */
  | { readonly type: "retry" }
  /** The code expired or can't be used: a new one is asked for. */
  | { readonly type: "code-dead"; readonly failedRun: boolean }
  | { readonly type: "connected"; readonly computerId: string }
  /** Add a(nother) computer: a fresh start with the row open. */
  | { readonly type: "open" }
  | { readonly type: "hide" };

export function addComputerFlow(flow: AddComputerFlow, event: AddComputerEvent): AddComputerFlow {
  switch (event.type) {
    case "paired":
      return { ...flow, code: { host: event.host, pairing: event.pairing }, failures: 0 };
    case "ask-failed":
      return { ...flow, failures: flow.failures + 1 };
    case "retry":
      return { ...flow, attempt: flow.attempt + 1 };
    case "code-dead":
      return { ...flow, code: null, ranBefore: flow.ranBefore || event.failedRun };
    case "connected":
      return { ...flow, code: null, connectedId: event.computerId, failures: 0 };
    case "open":
      return { ...ADD_COMPUTER_START, attempt: flow.attempt, openChoice: true };
    case "hide":
      return { ...flow, openChoice: false };
  }
}

/** The code for this cloud computer (one from another can't pair through this one). */
export function currentPairing(
  flow: AddComputerFlow,
  hostId: string | null,
): MyComputerPairing | null {
  return flow.code !== null && flow.code.host === hostId ? flow.code.pairing : null;
}

/**
 * Is the row open? In the browser it is, until the person has a computer of
 * their own (or the account can't add one); in the desktop app ("This Mac" is
 * one click) only when asked for. A computer that just connected closes it:
 * its row is in the list.
 */
export function addComputerOpen(
  flow: AddComputerFlow,
  input: {
    readonly openByDefault: boolean;
    readonly hasOwnComputer: boolean;
    readonly off: boolean;
  },
): boolean {
  if (flow.connectedId !== null) return false;
  return flow.openChoice ?? (input.openByDefault && !input.hasOwnComputer && !input.off);
}

const RETRY_STEPS_MS = [2_000, 4_000, 8_000, 15_000] as const;
/** The slowest pace while a cloud computer stays unready. */
export const PAIR_RETRY_MAX_MS = 30_000;

/** How long to wait before asking for a code again after `failures` failed asks. */
export function pairRetryDelayMs(failures: number): number {
  if (failures <= 0) return 0;
  return RETRY_STEPS_MS[failures - 1] ?? PAIR_RETRY_MAX_MS;
}

export const UNAVAILABLE_LINE = "Adding your own computer isn’t available on this account yet.";

/** The one line under the command, for each state (null: nothing to say). */
export function addComputerStatusLine(state: AddComputerState): string | null {
  switch (state.kind) {
    case "preparing":
      return "Getting your command…";
    case "not-ready":
      return "Your Uno computer is getting ready. The command shows up here in a moment.";
    case "unavailable":
      return UNAVAILABLE_LINE;
    case "connected":
      return null;
    case "command":
      return state.wait === "finishing"
        ? "Finishing setup…"
        : state.wait === "again"
          ? "It didn’t finish. Run the command again."
          : "Waiting for your computer…";
  }
}

// ── The connected computer's row ────────────────────────────────────────

const OS_NAME: Readonly<Record<string, string>> = {
  darwin: "macOS",
  macos: "macOS",
  mac: "macOS",
  windows: "Windows",
  win32: "Windows",
  linux: "Linux",
};

function archName(os: string, arch: string): string | null {
  const a = arch.trim().toLowerCase();
  if (!a) return null;
  const mac = OS_NAME[os] === "macOS";
  if (a === "arm64" || a === "aarch64") return mac ? "Apple silicon" : "ARM";
  if (a === "x64" || a === "amd64" || a === "x86_64") return mac ? "Intel" : "x64";
  return null;
}

/** What a connected computer is, from what its helper reported: `macOS · Apple silicon`. */
export function ownComputerSpecs(computer: Pick<MyComputer, "os" | "arch">): string {
  const os = computer.os.trim().toLowerCase();
  const parts = [OS_NAME[os], archName(os, computer.arch)].filter(
    (part): part is string => typeof part === "string" && part.length > 0,
  );
  return parts.length > 0 ? parts.join(" · ") : "Your computer";
}

/** Rows of the person's own computers say what they are instead of "Connected". */
export function withOwnComputerSpecs<Row extends { readonly id: string; readonly specs: string }>(
  rows: readonly Row[],
  own: readonly Pick<MyComputer, "id" | "os" | "arch">[],
): readonly Row[] {
  if (own.length === 0) return rows;
  const byId = new Map(own.map((one) => [one.id, one]));
  let changed = false;
  const next = rows.map((row) => {
    const computer = byId.get(row.id);
    if (!computer) return row;
    const specs = ownComputerSpecs(computer);
    if (specs === row.specs) return row;
    changed = true;
    return { ...row, specs };
  });
  return changed ? next : rows;
}
