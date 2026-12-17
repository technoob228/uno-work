/**
 * This computer as one of the project's hands, once the project lives in the
 * cloud (the console answers the project routes):
 *
 * - listens to "new version" events and brings a version made elsewhere here
 *   at once (the 3-minute look stays as the fallback);
 * - tells the cloud, per project, which version it is on and whether it has
 *   edits that haven't gone up yet, and since when (`hands`);
 * - brings projects that appeared in the cloud (made in the web, on a phone,
 *   by a bot) to a laptop: small ones by themselves, big ones stay a row and
 *   come when opened. A cloud computer takes a project only when it's opened
 *   there.
 *
 * A console without the routes leaves everything as it was: `live()` stays
 * false and the core keeps its old rules.
 *
 * @module projectSync/cloudLink
 */
import type { ProjectSyncState } from "@t3tools/contracts";

import {
  CloudUnsupported,
  type CloudEvent,
  type CloudHead,
  type CloudProject,
  type CloudProjectsApi,
  type HandReport,
} from "./cloudApi.ts";
import { subscribeCloudEvents, type CloudEventsSubscription } from "./cloudEvents.ts";
import type { SchedulerTimers } from "./projectSyncRules.ts";
import { ARRIVE_BY_ITSELF_BYTES } from "./syncByDefault.ts";

/** A hand reports at least this often while Work runs (the cloud counts it offline after 3 min). */
export const HAND_HEARTBEAT_MS = 60_000;
/** Reports after a change of state wait this long for the next one. */
const HAND_REPORT_DEBOUNCE_MS = 1_000;
/** While the console doesn't answer the routes, it is asked again this often. */
export const PROBE_AGAIN_MS = 15 * 60_000;
/** A sync failing this long is "stuck" for the cloud ("Needs you"). */
const STUCK_AFTER_MS = 10 * 60_000;
/** Projects named in events this computer doesn't have: looked up together. */
const ARRIVALS_DEBOUNCE_MS = 2_000;

/** What the link reads and writes of a project the core keeps. */
export interface CloudLinkEntry {
  name: string | null;
  enabled: boolean;
  state: ProjectSyncState;
  message: string;
  lastSyncedAt: string | null;
  held?: ReadonlyArray<string>;
  team?: { readonly id: number };
  /** Unsent edits here since (ISO); null — everything is up. */
  dirtySince?: string | null;
  /** The cloud's version this copy has (journal number and commit). */
  cloudSeq?: number;
  cloudVersion?: string | null;
}

/** What the link remembers across restarts, kept by the core with its notes. */
export interface CloudLinkNotes {
  /**
   * Projects that were in the cloud the first time this computer looked:
   * they stay rows, only newer ones come by themselves. Null — never looked.
   */
  cloudSeen: string[] | null;
}

export interface CloudRunResult {
  readonly ok: boolean;
  readonly state: string;
  /** The version the engine left this copy on, when it says (newer engines). */
  readonly cloud?: { readonly seq: number; readonly version: string | null } | null;
}

export interface CloudLinkDeps {
  readonly api: CloudProjectsApi;
  /** This computer: its stable id in Work and its name; null — not known yet. */
  readonly computer: () => Promise<{ readonly id: string; readonly name: string } | null>;
  /** An Uno cloud computer: projects come there only when opened there. */
  readonly cloudComputer: () => Promise<boolean>;
  readonly timers: SchedulerTimers;
  readonly log: (level: "info" | "warn", message: string, data?: Record<string, unknown>) => void;
  readonly random?: () => number;
  // The core's side:
  readonly entries: () => Readonly<Record<string, CloudLinkEntry>>;
  readonly notes: CloudLinkNotes;
  readonly persist: () => Promise<void>;
  /** Bring the cloud's newest version of this project here now. */
  readonly pull: (projectId: string) => void;
  readonly isRunning: (projectId: string) => boolean;
  /** A project of the cloud, into ~/projects (Get it here). */
  readonly bringHere: (name: string) => Promise<void>;
  /** The routes started or stopped answering. */
  readonly liveChanged: (live: boolean) => void;
}

const refOf = (entry: CloudLinkEntry) => (entry.team ? `~${entry.team.id}` : entry.name);

export function createCloudLink(deps: CloudLinkDeps) {
  let live = false;
  let stopped = false;
  let probing: Promise<void> | null = null;
  let firstProbe: Promise<void> | null = null;
  let lastProbeAt = Number.NEGATIVE_INFINITY;
  let events: CloudEventsSubscription | null = null;
  let heartbeat: unknown = null;
  let arrivalsTimer: unknown = null;
  let arriving: Promise<void> | null = null;
  /** Hands can't be reported with this key (a cloud computer's key for another box): stop trying. */
  let handsRefused = false;
  /** The newest head the cloud told about, per project ref, and when it was heard. */
  const heads = new Map<string, { head: CloudHead; heardAt: number }>();
  const reportTimers = new Map<string, unknown>();
  /** Why a project needs the person, and since when, as the cloud is told. */
  const problems = new Map<string, { code: string; since: number }>();
  /** A cloud project that failed to come here: not tried again until Work starts again. */
  const failedToArrive = new Set<string>();
  const now = () => deps.timers.now();
  const iso = (ms: number) => new Date(ms).toISOString();

  const localOf = (ref: string): [string, CloudLinkEntry] | null => {
    for (const [projectId, entry] of Object.entries(deps.entries())) {
      if (entry.name && refOf(entry) === ref) return [projectId, entry];
    }
    return null;
  };

  const hear = (ref: string, head: CloudHead) => {
    const known = heads.get(ref);
    if (!known || known.head.seq < head.seq) heads.set(ref, { head, heardAt: now() });
  };

  // ── Live or not ─────────────────────────────────────────────────────

  const setLive = (next: boolean) => {
    if (live === next) return;
    live = next;
    deps.log(
      "info",
      next
        ? "project sync: projects live in the cloud"
        : "project sync: the cloud's project routes aren't on here",
      {},
    );
    if (next) {
      events = subscribeCloudEvents({
        api: deps.api,
        timers: deps.timers,
        onEvent,
        onReset: () => void lookAtEverything(),
        onUnsupported: () => setLive(false),
        log: deps.log,
        ...(deps.random ? { random: deps.random } : {}),
      });
      beat();
    } else {
      events?.stop();
      events = null;
      if (heartbeat !== null) deps.timers.clearTimeout(heartbeat);
      heartbeat = null;
    }
    deps.liveChanged(next);
  };

  /** Ask the console for the projects; it answering is what turns the link on. */
  const probe = () =>
    (probing ??= (async () => {
      lastProbeAt = now();
      try {
        const list = await deps.api.list();
        if (stopped) return;
        setLive(true);
        await took(list);
      } catch (error) {
        if (error instanceof CloudUnsupported) setLive(false);
        else if (!live) {
          deps.log("info", "project sync: couldn't look at the cloud's projects", {
            reason: error instanceof Error ? error.message : String(error),
          });
        }
      } finally {
        probing = null;
      }
    })());

  // ── Versions made elsewhere ─────────────────────────────────────────

  function onEvent(event: CloudEvent) {
    if (stopped) return;
    const head: CloudHead = { version: event.version, seq: event.seq, at: event.at, by: event.by };
    hear(event.ref, head);
    const local = localOf(event.ref);
    if (!local) {
      if (!event.ref.startsWith("~")) lookForArrivalsSoon();
      return;
    }
    void catchUp(local[0], local[1], head);
  }

  /** This copy against the cloud's head: bring the newer version, or note our own. */
  async function catchUp(projectId: string, entry: CloudLinkEntry, head: CloudHead) {
    if (!entry.enabled || (entry.cloudSeq ?? 0) >= head.seq) return;
    const me = await deps.computer().catch(() => null);
    if (me && head.by?.computer === me.id) {
      // Our own version, just sent: nothing to bring.
      entry.cloudSeq = head.seq;
      entry.cloudVersion = head.version;
      await deps.persist();
      reportSoon(projectId);
      return;
    }
    deps.pull(projectId);
  }

  /** The cursor was too old, or the link just came on: every project against the list. */
  async function lookAtEverything() {
    try {
      await took(await deps.api.list());
    } catch (error) {
      if (error instanceof CloudUnsupported) setLive(false);
    }
  }

  async function took(list: ReadonlyArray<CloudProject>) {
    for (const project of list) {
      if (project.head) hear(project.ref, project.head);
    }
    for (const project of list) {
      const local = localOf(project.ref);
      if (local && project.head) await catchUp(local[0], local[1], project.head);
    }
    await arrivals(list);
  }

  // ── Projects that appeared in the cloud ─────────────────────────────

  const lookForArrivalsSoon = () => {
    if (arrivalsTimer !== null || stopped) return;
    arrivalsTimer = deps.timers.setTimeout(() => {
      arrivalsTimer = null;
      void lookAtEverything();
    }, ARRIVALS_DEBOUNCE_MS);
  };

  const arrivals = (list: ReadonlyArray<CloudProject>) =>
    (arriving ??= (async () => {
      try {
        if (!live || (await deps.cloudComputer().catch(() => true))) return;
        const own = list.filter((project) => !project.ref.startsWith("~") && project.head !== null);
        const entries = Object.values(deps.entries());
        if (deps.notes.cloudSeen === null) {
          // A computer that already kept projects: what the cloud had before stays a row.
          const keptBefore = entries.some((entry) => entry.name !== null);
          deps.notes.cloudSeen = keptBefore ? own.map((project) => project.name) : [];
          await deps.persist();
        }
        const here = new Set(
          entries.flatMap((entry) => (entry.name && !entry.team ? [entry.name] : [])),
        );
        const seen = new Set(deps.notes.cloudSeen);
        for (const project of own) {
          if (stopped || here.has(project.name) || seen.has(project.name)) continue;
          if (failedToArrive.has(project.name)) continue;
          if (project.sizeBytes > ARRIVE_BY_ITSELF_BYTES) {
            // Big: a row in "Projects on your other computers"; it comes when opened.
            deps.notes.cloudSeen.push(project.name);
            await deps.persist();
            continue;
          }
          try {
            await deps.bringHere(project.name);
            deps.log("info", "project sync: a project from the cloud came here", {
              project: project.name,
            });
            // It was fetched after the list named this head: the copy has it.
            const local = localOf(project.ref);
            const known = project.head;
            if (local && known && (local[1].cloudSeq ?? 0) < known.seq) {
              local[1].cloudSeq = known.seq;
              local[1].cloudVersion = known.version;
              await deps.persist();
            }
            if (local) {
              // A newer version heard while it was coming: bring that too.
              const newest = heads.get(project.ref)?.head;
              if (newest) await catchUp(local[0], local[1], newest);
              reportSoon(local[0]);
            }
          } catch (error) {
            failedToArrive.add(project.name);
            deps.log("warn", "project sync: a project from the cloud didn't come here", {
              project: project.name,
              reason: error instanceof Error ? error.message : String(error),
            });
          }
        }
      } finally {
        arriving = null;
      }
    })());

  // ── Hands: this computer's report ───────────────────────────────────

  const problemOf = (projectId: string, entry: CloudLinkEntry): HandReport["problem"] => {
    const code =
      entry.state === "too-big"
        ? "TOO_LARGE"
        : entry.state === "blocked"
          ? "BLOCKED"
          : entry.state === "conflict"
            ? "CONFLICT"
            : entry.state === "error"
              ? "ERROR"
              : (entry.held?.length ?? 0) > 0
                ? "KEY_IN_FILE"
                : null;
    if (code === null) {
      problems.delete(projectId);
      return undefined;
    }
    let known = problems.get(projectId);
    if (!known || known.code !== code) {
      known = { code, since: now() };
      problems.set(projectId, known);
    }
    // A failure is the person's only once it lasts: the next sync usually gets through.
    if (code === "ERROR") {
      if (now() - known.since < STUCK_AFTER_MS) return undefined;
      return { code: "STUCK", detail: entry.message, since: iso(known.since) };
    }
    const detail =
      code === "KEY_IN_FILE"
        ? `${entry.held?.length ?? 0} file(s) wait on this computer: something like a key is inside.`
        : entry.message;
    return { code, ...(detail ? { detail } : {}), since: iso(known.since) };
  };

  async function report(projectId: string) {
    if (!live || handsRefused || stopped) return;
    const entry = deps.entries()[projectId];
    if (!entry?.enabled || !entry.name) return;
    const me = await deps.computer().catch(() => null);
    if (!me) return;
    const ref = refOf(entry)!;
    const problem = problemOf(projectId, entry);
    try {
      const head = await deps.api.reportHand(ref, me.id, {
        name: me.name,
        seq: entry.cloudSeq ?? 0,
        ...(entry.cloudVersion ? { version: entry.cloudVersion } : {}),
        lastSyncAt: entry.lastSyncedAt,
        dirtySince: entry.dirtySince ?? null,
        ...(problem ? { problem } : {}),
      });
      if (head) {
        hear(ref, head);
        // A project that needs the person isn't tried again every minute: its row says why.
        const healthy =
          entry.state === "synced" || entry.state === "empty" || entry.state === "conflict";
        if (healthy && !deps.isRunning(projectId)) await catchUp(projectId, entry, head);
      }
    } catch (error) {
      if (error instanceof CloudUnsupported && error.status === 403) {
        handsRefused = true;
        deps.log("info", "project sync: this computer's key can't report to the cloud", {});
      }
      // 404: the cloud doesn't list this project yet; anything else: the next report.
    }
  }

  function reportSoon(projectId: string) {
    if (!live || stopped) return;
    const pending = reportTimers.get(projectId);
    if (pending !== undefined) deps.timers.clearTimeout(pending);
    reportTimers.set(
      projectId,
      deps.timers.setTimeout(() => {
        reportTimers.delete(projectId);
        void report(projectId);
      }, HAND_REPORT_DEBOUNCE_MS),
    );
  }

  function beat() {
    if (!live || stopped) return;
    void (async () => {
      for (const [projectId, entry] of Object.entries(deps.entries())) {
        if (!live || stopped) return;
        if (entry.enabled && entry.name && !reportTimers.has(projectId)) await report(projectId);
      }
    })();
    heartbeat = deps.timers.setTimeout(beat, HAND_HEARTBEAT_MS);
  }

  return {
    /** First look at the console; the link comes on if it answers. */
    start: () => (firstProbe ??= probe()),
    /** The first look is done (whatever it found). */
    ready: () => firstProbe ?? Promise.resolve(),
    live: () => live,

    /** The core's 3-minute look: projects that came meanwhile; a console that may have the routes now. */
    poll: () => {
      if (stopped) return;
      if (live) void lookAtEverything();
      else if (now() - lastProbeAt >= PROBE_AGAIN_MS) void probe();
    },

    /** A file in the project changed here. */
    changed: (projectId: string) => {
      const entry = deps.entries()[projectId];
      if (!entry?.enabled || entry.dirtySince) return;
      entry.dirtySince = iso(now());
      void deps.persist();
      reportSoon(projectId);
    },

    /** A sync of the project finished; it started at `startedAt`. */
    ran: (projectId: string, startedAt: number, result: CloudRunResult) => {
      const entry = deps.entries()[projectId];
      if (!entry) return;
      if (result.ok && result.state !== "busy") {
        if (result.cloud) {
          entry.cloudSeq = result.cloud.seq;
          entry.cloudVersion = result.cloud.version;
        } else {
          const ref = refOf(entry);
          const known = ref ? heads.get(ref) : undefined;
          // Only a version heard of before the sync started is surely in it.
          if (known && known.heardAt <= startedAt && known.head.seq > (entry.cloudSeq ?? 0)) {
            entry.cloudSeq = known.head.seq;
            entry.cloudVersion = known.head.version;
          }
        }
        if (entry.dirtySince && Date.parse(entry.dirtySince) < startedAt) entry.dirtySince = null;
      }
      reportSoon(projectId);
    },

    stop: () => {
      stopped = true;
      events?.stop();
      if (heartbeat !== null) deps.timers.clearTimeout(heartbeat);
      if (arrivalsTimer !== null) deps.timers.clearTimeout(arrivalsTimer);
      for (const timer of reportTimers.values()) deps.timers.clearTimeout(timer);
      reportTimers.clear();
    },

    /** Tests and diagnostics. */
    events: () => events,
  };
}

export type CloudLink = ReturnType<typeof createCloudLink>;
