/**
 * The push's state on disk (`assistants/push-state.json` in the daemon's
 * state dir): watches, notices not delivered yet, what was told, holds.
 *
 * @module manager/pushStateFile
 */
import * as fsp from "node:fs/promises";
import * as nodePath from "node:path";

import { EMPTY_PUSH_STATE, type PushState } from "./assistantPush.ts";

export const pushStateFile = (stateDir: string) =>
  nodePath.join(stateDir, "assistants", "push-state.json");

const isRecord = (value: unknown): value is Record<string, never> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export async function readPushState(file: string): Promise<PushState> {
  try {
    const parsed = JSON.parse(await fsp.readFile(file, "utf8")) as Partial<PushState>;
    return {
      watches: Array.isArray(parsed.watches) ? parsed.watches : [],
      outbox: Array.isArray(parsed.outbox) ? parsed.outbox : [],
      sentKeys: Array.isArray(parsed.sentKeys) ? parsed.sentKeys : [],
      turns: isRecord(parsed.turns) ? parsed.turns : {},
      letters: Array.isArray(parsed.letters) ? parsed.letters : [],
      ...(isRecord(parsed.sending) ? { sending: parsed.sending } : {}),
      ...(isRecord(parsed.hold) &&
      isRecord(parsed.hold.stops) &&
      isRecord(parsed.hold.autoSettled) &&
      isRecord(parsed.hold.selfTurns)
        ? { hold: parsed.hold }
        : {}),
    };
  } catch {
    return EMPTY_PUSH_STATE;
  }
}

export async function writePushState(file: string, state: PushState): Promise<void> {
  await fsp.mkdir(nodePath.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(temporary, `${JSON.stringify(state)}\n`, { encoding: "utf8", mode: 0o600 });
  await fsp.rename(temporary, file);
}
