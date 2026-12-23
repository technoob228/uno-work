/**
 * Opening the app before this computer's server answers ("window first").
 *
 * The first start waits for the server — nothing is known about the computer
 * yet. Every later start opens at once as the computer it was last time, and
 * makes sure in the background: the same computer, still signed in. If not, the
 * page starts over and asks the server like the first time.
 *
 * What is remembered is only the computer's public description (name, system,
 * id). It is not a permission: the server decides about every request.
 */
import type { ExecutionEnvironmentDescriptor } from "@t3tools/contracts";

import {
  askPrimaryEnvironmentDescriptor,
  ensurePrimaryEnvironmentReady,
  resolveInitialServerAuthGateState,
  updatePrimaryEnvironmentDescriptor,
} from "../environments/primary";
import { isTransientBootstrapError } from "../environments/primary/auth";
import { checkHands, handsReady, isWindowFirst, whenHandsReady } from "./hands";

const MEMORY_KEY = "uno:window-first:computer";
const ASK_AGAIN_MS = 1_000;

type AuthGateState = Awaited<ReturnType<typeof resolveInitialServerAuthGateState>>;

export interface PrimaryComputer {
  readonly descriptor: ExecutionEnvironmentDescriptor;
  readonly authGateState: AuthGateState;
}

function recall(): ExecutionEnvironmentDescriptor | null {
  try {
    const value = JSON.parse(localStorage.getItem(MEMORY_KEY) ?? "null");
    return typeof value?.environmentId === "string" && typeof value.label === "string"
      ? (value as ExecutionEnvironmentDescriptor)
      : null;
  } catch {
    return null;
  }
}

function remember({ descriptor, authGateState }: PrimaryComputer): void {
  try {
    if (authGateState.status === "authenticated") {
      localStorage.setItem(MEMORY_KEY, JSON.stringify(descriptor));
    } else {
      localStorage.removeItem(MEMORY_KEY);
    }
  } catch {
    // Storage is full or off: the next start waits for the server, that's all.
  }
}

let confirmed = false;
/**
 * The computer the page opened as: from memory first, then in the server's own
 * words. Every screen starts by asking for it, also while the server is away.
 */
let opened: PrimaryComputer | null = null;
let settleConfirmed: () => void = () => {};
let whenConfirmed = new Promise<void>((resolve) => (settleConfirmed = resolve));

/** The server is there, it is the computer we think it is, and we are signed in. */
export const isComputerConfirmed = (): boolean => confirmed || !isWindowFirst();
export const whenComputerConfirmed = (): Promise<void> =>
  isComputerConfirmed() ? Promise.resolve() : whenConfirmed;

function confirm(computer: PrimaryComputer): PrimaryComputer {
  if (isWindowFirst()) {
    remember(computer);
    opened = computer.authGateState.status === "authenticated" ? computer : null;
  }
  confirmed = true;
  settleConfirmed();
  return computer;
}

/** Asks until it gets an answer: a server that goes away on the way is waited for again. */
async function ask(
  readDescriptor: () => Promise<ExecutionEnvironmentDescriptor>,
): Promise<PrimaryComputer> {
  for (;;) {
    await whenHandsReady();
    try {
      const [descriptor, authGateState] = await Promise.all([
        readDescriptor(),
        resolveInitialServerAuthGateState(),
      ]);
      if (isWindowFirst() && authGateState.status === "requires-auth" && authGateState.unanswered) {
        throw new TypeError(authGateState.errorMessage);
      }
      return { descriptor, authGateState };
    } catch (error) {
      // It is here and refuses: that is for the error screen to say. No answer is not a refusal:
      // it may hang, and then the shell starts another.
      const refused = handsReady() && opened === null && !isTransientBootstrapError(error);
      if (!isWindowFirst() || refused) throw error;
      console.warn("[window-first] the computer did not answer yet", { error });
      if (handsReady()) checkHands();
      await new Promise((resolve) => setTimeout(resolve, ASK_AGAIN_MS));
    }
  }
}

async function confirmOpened(expected: ExecutionEnvironmentDescriptor): Promise<void> {
  const computer = await ask(askPrimaryEnvironmentDescriptor);
  if (
    computer.authGateState.status !== "authenticated" ||
    computer.descriptor.environmentId !== expected.environmentId
  ) {
    localStorage.removeItem(MEMORY_KEY);
    window.location.reload();
    return;
  }
  updatePrimaryEnvironmentDescriptor(computer.descriptor);
  confirm(computer);
}

export async function openPrimaryComputer(): Promise<PrimaryComputer> {
  if (opened) return opened;
  if (isWindowFirst() && !confirmed) {
    const remembered = handsReady() ? null : recall();
    if (remembered) {
      opened = { descriptor: remembered, authGateState: { status: "authenticated" } };
      updatePrimaryEnvironmentDescriptor(remembered);
      void confirmOpened(remembered);
      return opened;
    }
  }
  return confirm(await ask(ensurePrimaryEnvironmentReady));
}

export function __resetPrimaryComputerForTests(): void {
  confirmed = false;
  opened = null;
  whenConfirmed = new Promise<void>((resolve) => (settleConfirmed = resolve));
}
