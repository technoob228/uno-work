/**
 * Finishes a "Hand over" that couldn't be finished at once: the window was
 * closed half way, or a computer was asleep and is back now. It shows
 * nothing: the bots say in their chats what they have picked up.
 *
 * Only for the account that pressed, only what it agreed to then, and in one
 * window at a time.
 *
 * @module components/onboarding/pickup/PickupResume
 */
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";

import { useVisibleComputers } from "../../../uno2/baseHosts";
import { getSharedFluidBotsClient } from "../../../uno2/fluidBotsClient";
import {
  isLaterComputer,
  newPickupJob,
  parsePickupJob,
  PICKUP_LOCK,
  type PickupJob,
  pickupJobText,
  readPickupJob,
  savePickupJob,
  subscribePickupJob,
} from "../../../uno2/onboarding/pickup/pickupJob";
import { sayFirstWords } from "../../../uno2/onboarding/pickup/pickupRun";
import { pickedChats } from "../../../uno2/onboarding/pickup/pickupScreen";
import type { ConnectedComputer } from "../../../uno2/types";
import { pickupInFlight } from "./PickupOnboarding";
import { type PickupSetup, usePickupSetup } from "./usePickupSetup";

/** The app opens first; this is nobody's hurry. */
const CALM_MS = 4_000;
/** A line that is down is tried again after this. */
const AGAIN_MS = 30_000;

export function PickupResume() {
  const text = useSyncExternalStore(subscribePickupJob, () => pickupJobText());
  const job = useMemo(() => parsePickupJob(text), [text]);
  return job ? <Watch job={job} /> : null;
}

/** Nothing is asked of the account while there is nothing to do but wait for a computer. */
function Watch(props: { readonly job: PickupJob }) {
  const { job } = props;
  const back = useVisibleComputers().some(
    (computer) =>
      computer.status === "online" && job.later.some((one) => isLaterComputer(one, computer)),
  );
  return back || !job.handed ? <Worker job={job} /> : null;
}

function Worker(props: { readonly job: PickupJob }) {
  const { handed, later } = props.job;
  // Closed half way: everything is read anew. Else only the computers that were away.
  const only = useCallback(
    (computer: ConnectedComputer) =>
      !handed || later.some((one) => isLaterComputer(one, computer)),
    [handed, later],
  );
  const setup = usePickupSetup({ rerun: true, only });
  const setupRef = useRef(setup);
  setupRef.current = setup;

  const ready = setup.plan !== null && setup.account !== null;
  const read = setup.reading.readings.length;
  useEffect(() => {
    if (!ready) return;
    const go = () => void oneAtATime(() => finish(setupRef.current));
    const soon = window.setTimeout(go, CALM_MS);
    const again = window.setInterval(go, AGAIN_MS);
    return () => {
      window.clearTimeout(soon);
      window.clearInterval(again);
    };
  }, [read, ready]);
  return null;
}

async function oneAtATime(work: () => Promise<void>): Promise<void> {
  if (pickupInFlight()) return;
  const quietly = () => work().catch(() => undefined);
  const locks = globalThis.navigator?.locks;
  if (!locks) return quietly();
  await locks.request(PICKUP_LOCK, { ifAvailable: true }, (lock) => (lock ? quietly() : undefined));
}

async function finish(setup: PickupSetup): Promise<void> {
  const job = readPickupJob(setup.account);
  if (job === null) return;
  await sayUntold(job);
  const { plan, reading } = setup;
  if (!plan) return;
  const back = job.later.filter((one) =>
    reading.readings.some(({ computer }) => isLaterComputer(one, computer)),
  );
  if (job.handed && back.length === 0) return;
  const later = job.later.filter((one) => !back.includes(one));
  if (pickedChats(plan, new Set(job.keptChats)).length === 0) {
    savePickupJob({ ...job, handed: true, untold: {}, later });
    return;
  }
  const next = newPickupJob({
    account: setup.account,
    lang: job.lang,
    later,
    keptChats: job.keptChats,
    keptProjects: job.keptProjects,
  });
  // The week a computer is waited for counts from the person's own press.
  await setup.start({ ...next, at: job.at }, plan, { quiet: true }).done;
}

/** Bots that got their chats and were cut off before their first words. */
async function sayUntold(job: PickupJob): Promise<void> {
  const client = getSharedFluidBotsClient();
  const { createTask, handoverImport } = client;
  if (!createTask || !handoverImport) return;
  const left = { ...job.untold };
  for (const [botId, chats] of Object.entries(job.untold ?? {})) {
    await sayFirstWords({ client: { ...client, createTask, handoverImport } }, botId, {
      id: job.id,
      chats,
      lang: job.lang,
    });
    delete left[botId];
    savePickupJob({ ...job, untold: { ...left } });
  }
}
