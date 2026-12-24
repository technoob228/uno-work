/**
 * Step 4 engine: reads every online computer (agent setup + agent history
 * and key project folders), then asks the frontier model for the bots and
 * the starting workspace. Plain object with a change callback, so the hook
 * stays thin and the whole run is testable without React.
 *
 * Honesty rules (founder, 21.12): a read that really failed (timeout, network,
 * 5xx, malformed answer) is read once more quietly, and only then shown as a
 * failure with Try again, never "nothing to bring over". A computer whose
 * Uno service can't read the setup yet is skipped quietly: no error, no
 * block. The run waits only when nothing was read and something really
 * failed; with only skipped computers it starts fresh from the answers.
 *
 * @module uno2/onboarding/canon/canonSetupRun
 */
import type { EnvironmentId } from "@t3tools/contracts";

import { uniqueSkills } from "../magic/importPlan";
import { SetupScanError } from "../magic/setupScanClient";
import type {
  OnboardingProfileRequestV1,
  OnboardingProfileV1,
  SetupScanV1,
} from "../magic/setupScanTypes";
import type {
  ScanEnvironmentOutcome,
  ScanEnvironmentTarget,
  SynthesizeOnboardingResult,
} from "../onboardingClient";
import type {
  OnboardingConnectedAiSourceRef,
  OnboardingConnectedEnvRef,
  OnboardingProposalV1,
  OnboardingQuizAnswers,
  OnboardingScanManifestV1,
  OnboardingSynthesizeRequestV1,
  OnboardingSynthesizeSseEvent,
} from "../onboardingContract";
import type { ExistingBotRef } from "../teamDesign";
import {
  type CanonComputerRead,
  type CanonReadStatus,
  failedReads,
  isReadFailure,
  mergeSetupScans,
  readsNeedAttention,
  readsSettled,
} from "./canonFlow";

/** A real failure on the first pass is read once more before anything shows. */
const QUIET_RETRIES_FIRST_PASS = 1;

export interface CanonSetupIo {
  /** Agent setup on one computer; null = its service has no such route. */
  readonly readSetup: (
    environmentId: EnvironmentId,
    signal: AbortSignal,
  ) => Promise<SetupScanV1 | null>;
  /** Agent history and key project folders on one computer. */
  readonly readProjects: (target: ScanEnvironmentTarget) => Promise<ScanEnvironmentOutcome>;
  /** Never throws: null when the profile service can't help. */
  readonly fetchProfile: (
    req: OnboardingProfileRequestV1,
    signal?: AbortSignal,
  ) => Promise<OnboardingProfileV1 | null>;
  readonly synthesize: (
    request: OnboardingSynthesizeRequestV1,
    options: {
      readonly onProgress?: (event: OnboardingSynthesizeSseEvent) => void;
      readonly signal?: AbortSignal | undefined;
    },
  ) => Promise<SynthesizeOnboardingResult>;
  /** Forget "this computer can't do it" before a retry. */
  readonly clearReadCache?: () => void;
  /** Pause before the quiet second try of a failed read (default: none). */
  readonly quietRetryDelayMs?: number;
}

export interface CanonSetupRequest {
  readonly targets: readonly ScanEnvironmentTarget[];
  readonly connectedAiSources: readonly OnboardingConnectedAiSourceRef[];
  readonly connectedEnvironments: readonly OnboardingConnectedEnvRef[];
  readonly connectedConnectors: readonly string[];
  /** The bots the person already has: kept, and never proposed again. */
  readonly existingBots: readonly ExistingBotRef[];
  /** Read when the model starts, so quiz answers given by then shape the bots. */
  readonly quiz: () => OnboardingQuizAnswers;
}

export interface CanonSetupSnapshot {
  readonly started: boolean;
  readonly reads: readonly CanonComputerRead[];
  readonly setupScans: readonly SetupScanV1[];
  readonly manifests: readonly OnboardingScanManifestV1[];
  /** undefined = still asking; null = no profile (nothing to read or the service is down). */
  readonly profile: OnboardingProfileV1 | null | undefined;
  readonly designing: boolean;
  readonly designMessage: string;
  readonly designPct: number;
  readonly designError: string | null;
  readonly proposal: OnboardingProposalV1 | null;
  readonly source: "live" | "fallback" | null;
  /** Nothing was read and a read really failed: waiting for Try again or Continue without it. */
  readonly blocked: boolean;
  readonly continuedWithout: boolean;
}

export const EMPTY_CANON_SETUP: CanonSetupSnapshot = {
  started: false,
  reads: [],
  setupScans: [],
  manifests: [],
  profile: undefined,
  designing: false,
  designMessage: "",
  designPct: 0,
  designError: null,
  proposal: null,
  source: null,
  blocked: false,
  continuedWithout: false,
};

export interface CanonSetupRun {
  readonly getSnapshot: () => CanonSetupSnapshot;
  readonly start: () => void;
  /** Read the failed computers again, then redesign if anything new came in. */
  readonly retry: () => void;
  /** All reads failed: go on with what Uno knows (answers, account). */
  readonly continueWithout: () => void;
  /** The design step failed: ask the model again. */
  readonly redesign: () => void;
  /** The profile, waiting for an answer still in flight. */
  readonly profileSettled: () => Promise<OnboardingProfileV1 | null>;
  readonly dispose: () => void;
}

function setupStatusFromError(error: unknown): CanonReadStatus {
  if (error instanceof SetupScanError && error.code === "timeout") return "timeout";
  return "error";
}

export function profileRequest(scan: SetupScanV1): OnboardingProfileRequestV1 | null {
  if (scan.rules.length === 0 && scan.memory.length === 0 && scan.sample_messages.length === 0) {
    return null;
  }
  return {
    rules: scan.rules.map((r) => ({
      source: r.source,
      scope: r.scope,
      project: r.project,
      excerpt: r.excerpt,
    })),
    // Global memory first: the service keeps only the first dozen stores.
    memory: scan.memory
      .toSorted((a, b) => Number(a.scope !== "global") - Number(b.scope !== "global"))
      .map((m) => ({ source: m.source, scope: m.scope, project: m.project, excerpt: m.excerpt })),
    skills: uniqueSkills(scan).map((k) => ({ name: k.name, description: k.description })),
    sample_messages: scan.sample_messages,
    ...(scan.language_hint ? { lang_hint: scan.language_hint.code } : {}),
  };
}

export function createCanonSetupRun(
  request: CanonSetupRequest,
  io: CanonSetupIo,
  onChange: (snapshot: CanonSetupSnapshot) => void,
): CanonSetupRun {
  let snap: CanonSetupSnapshot = EMPTY_CANON_SETUP;
  let disposed = false;
  const readsAbort = new AbortController();
  let designAbort: AbortController | null = null;
  let designGen = 0;
  const scanByComputer = new Map<string, SetupScanV1>();
  const manifestByComputer = new Map<string, OnboardingScanManifestV1>();
  let profilePromise: Promise<OnboardingProfileV1 | null> = Promise.resolve(null);
  let profileKey = "";

  const set = (patch: Partial<CanonSetupSnapshot>) => {
    if (disposed) return;
    snap = { ...snap, ...patch };
    onChange(snap);
  };

  const patchRead = (computerId: string, patch: Partial<CanonComputerRead>) => {
    set({
      reads: snap.reads.map((r) => (r.computerId === computerId ? { ...r, ...patch } : r)),
    });
  };

  const orderedScans = () =>
    request.targets.flatMap((t) => {
      const s = scanByComputer.get(t.id);
      return s ? [s] : [];
    });
  const orderedManifests = () =>
    request.targets.flatMap((t) => {
      const m = manifestByComputer.get(t.id);
      return m ? [m] : [];
    });

  /**
   * Runs one read, and once more after a real failure (up to `retries`
   * times) while it still shows "reading": a blip never reaches the screen.
   * "Unsupported" is an answer, not a failure: it is not asked again.
   */
  const withQuietRetry = async (
    attempt: () => Promise<CanonReadStatus>,
    retries: number,
  ): Promise<CanonReadStatus> => {
    let status = await attempt();
    for (let left = retries; left > 0 && isReadFailure(status); left -= 1) {
      if (readsAbort.signal.aborted) break;
      const delay = io.quietRetryDelayMs ?? 0;
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
      if (readsAbort.signal.aborted) break;
      status = await attempt();
    }
    return status;
  };

  const readOne = async (
    target: ScanEnvironmentTarget,
    parts: { setup: boolean; projects: boolean },
    retries: number,
  ) => {
    patchRead(target.id, {
      ...(parts.setup ? { setup: "reading" as const } : {}),
      ...(parts.projects ? { projects: "reading" as const } : {}),
    });
    const setupRead = parts.setup
      ? withQuietRetry(
          () =>
            io
              .readSetup(target.environmentId as EnvironmentId, readsAbort.signal)
              .then((scan): CanonReadStatus => {
                if (!scan) return "unsupported";
                scanByComputer.set(target.id, scan);
                return "ok";
              }, setupStatusFromError),
          retries,
        ).then((status) => {
          patchRead(target.id, { setup: status });
          set({ setupScans: orderedScans() });
        })
      : Promise.resolve();
    const projectsRead = parts.projects
      ? withQuietRetry(
          () =>
            io.readProjects(target).then(
              (outcome): CanonReadStatus => {
                if (outcome.manifest) manifestByComputer.set(target.id, outcome.manifest);
                return outcome.status;
              },
              (): CanonReadStatus => "error",
            ),
          retries,
        ).then((status) => {
          patchRead(target.id, { projects: status });
          set({ manifests: orderedManifests() });
        })
      : Promise.resolve();
    await Promise.all([setupRead, projectsRead]);
  };

  const askProfile = () => {
    const merged = mergeSetupScans(orderedScans());
    const req = merged ? profileRequest(merged) : null;
    const key = req
      ? orderedScans()
          .map((scan) => `${scan.scanned_at}:${scan.rules.length}:${scan.memory.length}`)
          .join("|")
      : "none";
    if (key === profileKey) return;
    profileKey = key;
    if (!req) {
      profilePromise = Promise.resolve(null);
      set({ profile: null });
      return;
    }
    set({ profile: undefined });
    const promise = io.fetchProfile(req, readsAbort.signal).catch(() => null);
    profilePromise = promise;
    void promise.then((profile) => {
      if (profilePromise === promise) set({ profile });
    });
  };

  const design = () => {
    designAbort?.abort();
    const controller = new AbortController();
    designAbort = controller;
    const gen = ++designGen;
    set({
      designing: true,
      designError: null,
      designMessage: "Picking your bots…",
      designPct: Math.max(snap.designPct, 10),
    });
    void io
      .synthesize(
        {
          manifests: orderedManifests(),
          quiz: request.quiz(),
          connected_ai_sources: request.connectedAiSources,
          connected_environments: request.connectedEnvironments,
          connected_connectors: request.connectedConnectors,
          existing_bot_ids: request.existingBots.map((bot) => bot.id),
          existing_bots: request.existingBots,
        },
        {
          signal: controller.signal,
          onProgress: (ev) => {
            if (gen !== designGen) return;
            set({
              ...(ev.message ? { designMessage: ev.message } : {}),
              ...(typeof ev.pct === "number"
                ? { designPct: Math.max(snap.designPct, Math.min(99, Math.round(ev.pct))) }
                : {}),
            });
          },
        },
      )
      .then((result) => {
        if (gen !== designGen) return;
        set({
          designing: false,
          proposal: result.proposal,
          source: result.source,
          designPct: 100,
          designMessage: "Ready",
        });
      })
      .catch((error: unknown) => {
        if (gen !== designGen || controller.signal.aborted) return;
        set({
          designing: false,
          designError:
            error instanceof Error && error.message.trim()
              ? `Couldn’t design the bots: ${error.message}`
              : "Couldn’t design the bots.",
        });
      });
  };

  const afterReads = (opts: { redesignIfChanged: boolean; changed: boolean }) => {
    if (disposed || !readsSettled(snap.reads)) return;
    if (readsNeedAttention(snap.reads) && !snap.continuedWithout) {
      set({ blocked: true });
      return;
    }
    set({ blocked: false });
    askProfile();
    if (!snap.proposal && !snap.designing) {
      design();
    } else if (opts.redesignIfChanged && opts.changed) {
      design();
    }
  };

  return {
    getSnapshot: () => snap,
    start: () => {
      if (snap.started) return;
      set({
        started: true,
        reads: request.targets.map((t) => ({
          computerId: t.id,
          label: t.label,
          setup: "reading",
          projects: "reading",
        })),
      });
      void Promise.all(
        request.targets.map((t) =>
          readOne(t, { setup: true, projects: true }, QUIET_RETRIES_FIRST_PASS),
        ),
      ).then(() => afterReads({ redesignIfChanged: false, changed: false }));
    },
    retry: () => {
      const failed = failedReads(snap.reads);
      if (failed.length === 0) {
        if (snap.designError) design();
        return;
      }
      io.clearReadCache?.();
      const before = orderedScans().length + orderedManifests().length;
      void Promise.all(
        failed.flatMap((r) => {
          const target = request.targets.find((t) => t.id === r.computerId);
          return target
            ? [
                // The person asked: one honest try, no extra wait.
                readOne(
                  target,
                  { setup: isReadFailure(r.setup), projects: isReadFailure(r.projects) },
                  0,
                ),
              ]
            : [];
        }),
      ).then(() => {
        const after = orderedScans().length + orderedManifests().length;
        afterReads({ redesignIfChanged: true, changed: after > before });
      });
    },
    continueWithout: () => {
      set({ continuedWithout: true, blocked: false });
      afterReads({ redesignIfChanged: false, changed: false });
    },
    redesign: design,
    profileSettled: () => profilePromise,
    dispose: () => {
      disposed = true;
      readsAbort.abort();
      designAbort?.abort();
    },
  };
}
