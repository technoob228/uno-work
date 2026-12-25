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

let workAt: number | null = null;

/** An agent's turn or a command it left behind is going on at this look. */
export function noteWorkGoingOn(at: number): void {
  workAt = at;
}

/**
 * Is somebody or something at work here anyway? For small checks nobody asked
 * for: on a computer that sleeps when idle they wait for such a moment, or it
 * would run them for nobody. One that doesn't sleep has every moment.
 */
export function computerInUse(now: number, withinMs: number): boolean {
  if (idleSleepMs === null) return true;
  return [seenAt, workAt].some((at) => at !== null && now - at <= withinMs);
}

/** Tests only. */
export function resetPersonSignal(): void {
  seenAt = null;
  lastClients = 0;
  idleSleepMs = null;
  workAt = null;
}
