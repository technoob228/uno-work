/**
 * "The person is here" for whoever must not get in their way (the automatic
 * self-update, selfUpdateAuto.ts). EconomyPresence hears it first and notes it
 * here: typing in a client, a window that just connected, the computer waking
 * up (somebody opened it, or it has work to do). It also leaves here how soon
 * an idle economy computer falls asleep.
 */
let seenAt: number | null = null;
let lastClients = 0;
let idleSleepMs: number | null = null;

export function notePersonSeen(at: number): void {
  seenAt = seenAt === null ? at : Math.max(seenAt, at);
}

/** Connected windows at this look: one more than before is the person opening Uno Work. */
export function noteConnectedClients(count: number, at: number): void {
  if (count > lastClients) notePersonSeen(at);
  lastClients = count;
}

/** null: this computer does not sleep when idle (or the console hasn't said yet). */
export function noteIdleSleep(ms: number | null): void {
  idleSleepMs = ms;
}

export function personSignal(): {
  readonly seenAt: number | null;
  readonly idleSleepMs: number | null;
} {
  return { seenAt, idleSleepMs };
}

/** Tests only. */
export function resetPersonSignal(): void {
  seenAt = null;
  lastClients = 0;
  idleSleepMs = null;
}
