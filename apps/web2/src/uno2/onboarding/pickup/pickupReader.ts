/**
 * Reads the person's computers for the pickup: all at once, each on its own.
 * What has answered is shown without waiting for the slow ones; a computer
 * that is asleep or silent is only named, the person is asked about its chats when it is back.
 *
 * Read-only: nothing on the computers changes. Tested in pickupReader.test.ts.
 *
 * @module uno2/onboarding/pickup/pickupReader
 */
import type { EnvironmentId } from "@t3tools/contracts";

import { readEnvironmentApi } from "../../../environmentApi";
import type { ConnectedComputer } from "../../types";
import { onboardingEnvironmentKind } from "../connectedEnvironments";
import { collectHandoverInventories } from "../handoverInventoryClient";
import type { HandoverInventoryResponse } from "../handoverTypes";
import { scanEnvironmentOutcomeForOnboarding } from "../onboardingClient";
import type { OnboardingScanManifestV1 } from "../onboardingContract";
import type { LaterComputer } from "./pickupJob";
import { type PickupReading, WAITING_DAYS } from "./pickupPlan";

export type ReadComputer = Pick<
  ConnectedComputer,
  "id" | "name" | "kind" | "status" | "environmentId" | "boxId"
>;

/** silent = no answer; outdated = its Uno Work can't say; closed = not this person's to read. */
export type NoReading = "silent" | "outdated" | "closed";

interface SyncSoFar {
  readonly undecided: readonly string[];
  readonly inCloud: readonly string[];
}

export interface PickupReaderIo {
  readonly readChats: (
    computer: ReadComputer & { readonly environmentId: string },
  ) => Promise<HandoverInventoryResponse | NoReading>;
  readonly readFolders: (
    computer: ReadComputer & { readonly environmentId: string },
  ) => Promise<OnboardingScanManifestV1 | undefined>;
  /** Ids of the older projects it would ask the person about, and of those that have gone to the cloud before. */
  readonly readSync: (
    computer: ReadComputer & { readonly environmentId: string },
  ) => Promise<SyncSoFar>;
}

export interface PickupReaderState {
  /** Enough has answered to show; more may still come in. */
  readonly ready: boolean;
  readonly readings: readonly PickupReading[];
  readonly later: readonly LaterComputer[];
  /** Names of computers with an Uno Work too old to hand anything over. */
  readonly outdated: readonly string[];
}

/** The list may still grow in the first moment. */
export const SETTLE_MS = 700;
/** With something to show, the slow ones are waited for this much longer. */
export const SLOW_ONES_MS = 3_000;
export const MAX_WAIT_MS = 9_000;
/** The rest only adds names and what may be synced: the chats don't wait for it longer. */
export const FOLDERS_WAIT_MS = 3_000;
const CHATS_TIMEOUT_MS = 12_000;
/** Why a chat stands still is read from its last words: for a heavy user too, as many as a computer gives. */
const CHATS_READ = 300;

export const LIVE_PICKUP_IO: PickupReaderIo = {
  readChats: async (computer) => {
    const { inventories, offline_computers } = await collectHandoverInventories({
      targets: [
        {
          environmentId: computer.environmentId as EnvironmentId,
          ...(typeof computer.boxId === "number" ? { boxId: computer.boxId } : {}),
          name: computer.name,
          status: "online",
        },
      ],
      idleDays: WAITING_DAYS,
      maxDeepChats: CHATS_READ,
      perComputerTimeoutMs: CHATS_TIMEOUT_MS,
    });
    if (inventories[0]) return inventories[0];
    const reason = offline_computers[0]?.reason;
    return reason === "unsupported_version"
      ? "outdated"
      : reason === "unauthorized"
        ? "closed"
        : "silent";
  },
  readFolders: async (computer) => {
    const outcome = await scanEnvironmentOutcomeForOnboarding(
      {
        id: computer.id,
        environmentId: computer.environmentId as EnvironmentId,
        label: computer.name,
        kind: onboardingEnvironmentKind(computer.kind),
      },
      { read_cli_history: true, scan_projects: true },
    );
    return outcome.manifest;
  },
  readSync: async ({ environmentId }) => {
    const status = await readEnvironmentApi(environmentId as EnvironmentId)?.projectSync.status();
    // About the too big ones it asks by itself, with their size.
    return {
      undecided:
        status?.askKind === "big" ? [] : (status?.askAbout ?? []).map((one) => one.projectId),
      inCloud: (status?.projects ?? []).flatMap((one) =>
        one.enabled || one.lastSyncedAt !== null ? [one.projectId] : [],
      ),
    };
  },
};

interface Entry {
  readonly computer: ReadComputer & { readonly environmentId: string };
  answer: HandoverInventoryResponse | NoReading | null;
  folders: OnboardingScanManifestV1 | undefined;
  sync: SyncSoFar | undefined;
}

const EMPTY: PickupReaderState = { ready: false, readings: [], later: [], outdated: [] };

export class PickupReader {
  readonly #io: PickupReaderIo;
  readonly #now: () => number;
  readonly #entries = new Map<string, Entry>();
  readonly #listeners = new Set<() => void>();
  #computers: readonly ReadComputer[] = [];
  #coming = false;
  #startedAt: number | null = null;
  #firstAt: number | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #state: PickupReaderState = EMPTY;

  constructor(io: PickupReaderIo = LIVE_PICKUP_IO, now: () => number = Date.now) {
    this.#io = io;
    this.#now = now;
  }

  readonly snapshot = (): PickupReaderState => this.#state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
      if (this.#listeners.size === 0) clearTimeout(this.#timer);
    };
  };

  /**
   * The person's computers as they are known now; a new one is read at once.
   * `coming`: the list isn't whole yet, or a connection is just being made.
   */
  see(computers: readonly ReadComputer[], coming = false): void {
    this.#computers = computers;
    this.#coming = coming;
    this.#startedAt ??= this.#now();
    for (const computer of computers) {
      const { environmentId } = computer;
      if (computer.status !== "online" || !environmentId) continue;
      const known = this.#entries.get(environmentId);
      // It answered nothing and shows up again: ask it once more.
      if (known && !(known.answer === "silent" && !this.#wasOnline.has(environmentId))) continue;
      this.#read({ ...computer, environmentId });
    }
    this.#wasOnline = new Set(
      computers.flatMap((one) =>
        one.status === "online" && one.environmentId ? [one.environmentId] : [],
      ),
    );
    this.#settle();
  }
  #wasOnline: ReadonlySet<string> = new Set();

  /** The chats once more, right before they are handed over. What doesn't answer now stays as read. */
  async refresh(waitMs = 3_000): Promise<PickupReaderState> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const enough = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, waitMs);
    });
    await Promise.race([
      enough,
      Promise.all(
        [...this.#entries.values()].map(async (entry) => {
          if (typeof entry.answer !== "object" || entry.answer === null) return;
          const again = await this.#io.readChats(entry.computer).catch(() => "silent" as const);
          if (typeof again === "object") entry.answer = again;
        }),
      ),
    ]);
    clearTimeout(timer);
    this.#settle();
    return this.#state;
  }

  #read(computer: Entry["computer"]): void {
    const entry: Entry = { computer, answer: null, folders: undefined, sync: undefined };
    this.#entries.set(computer.environmentId, entry);
    const join = (known: Partial<Pick<Entry, "folders" | "sync">>) => {
      Object.assign(entry, known);
      if (entry.answer !== null) this.#settle();
    };
    const rest = Promise.all([
      this.#io.readFolders(computer).then((folders) => join({ folders }), () => undefined),
      this.#io.readSync(computer).then((sync) => join({ sync }), () => undefined),
    ]);
    void this.#io
      .readChats(computer)
      .catch(() => "silent" as const)
      .then(async (answer) => {
        if (typeof answer === "object") {
          await Promise.race([
            rest,
            new Promise((resolve) => setTimeout(resolve, FOLDERS_WAIT_MS)),
          ]);
        }
        entry.answer = answer;
        if (typeof answer === "object") this.#firstAt ??= this.#now();
        this.#settle();
      });
  }

  #settle(): void {
    const now = this.#now();
    const passed = now - (this.#startedAt ?? now);
    const pending = [...this.#entries.values()].some((entry) => entry.answer === null);
    const coming =
      this.#coming || this.#computers.some((one) => one.status === "online" && !one.environmentId);
    const waits: number[] = [];
    let ready = this.#state.ready;
    if (!ready) {
      const settled = passed >= SETTLE_MS;
      const slowOver = this.#firstAt !== null && now - this.#firstAt >= SLOW_ONES_MS;
      ready = (settled && !pending && !coming) || slowOver || passed >= MAX_WAIT_MS;
      if (!ready) {
        waits.push(MAX_WAIT_MS - passed);
        if (!settled) waits.push(SETTLE_MS - passed);
        if (this.#firstAt !== null) waits.push(this.#firstAt + SLOW_ONES_MS - now);
      }
    }
    const answered = [...this.#entries.values()];
    const readings = answered.flatMap(({ computer, answer, folders, sync }): PickupReading[] =>
      typeof answer === "object" && answer !== null
        ? [
            {
              computer: {
                id: computer.id,
                environmentId: computer.environmentId,
                name: computer.name,
                ...(typeof computer.boxId === "number" ? { boxId: computer.boxId } : {}),
              },
              inventory: answer,
              ...(folders ? { manifest: folders } : {}),
              ...(sync?.undecided.length ? { undecided: sync.undecided } : {}),
              ...(sync?.inCloud.length ? { inCloud: sync.inCloud } : {}),
            },
          ]
        : [],
    );
    const later = this.#computers.flatMap((computer): LaterComputer[] => {
      const answer = computer.environmentId
        ? this.#entries.get(computer.environmentId)?.answer
        : undefined;
      const absent = computer.status !== "online" ? answer === undefined : answer === "silent";
      const slow = ready && computer.status === "online" && answer !== undefined && answer === null;
      return absent || slow || (ready && computer.status === "online" && !computer.environmentId)
        ? [
            {
              id: computer.id,
              name: computer.name,
              ...(typeof computer.boxId === "number" ? { boxId: computer.boxId } : {}),
            },
          ]
        : [];
    });
    this.#state = {
      ready,
      readings,
      later,
      outdated: answered
        .filter((entry) => entry.answer === "outdated")
        .map((entry) => entry.computer.name),
    };
    clearTimeout(this.#timer);
    const next = Math.min(...waits);
    if (!ready && Number.isFinite(next)) {
      this.#timer = setTimeout(() => this.#settle(), Math.max(0, next));
    }
    for (const listener of this.#listeners) listener();
  }
}
