/**
 * Finishes a "Hand over" that couldn't be finished at once: the window was
 * closed half way or before the projects were on their way, or a computer was
 * asleep and is back now. It shows nothing: the bots say in their chats what
 * they have picked up.
 *
 * Only for the account that pressed, only what it agreed to then, and in one
 * window at a time.
 *
 * @module components/onboarding/pickup/PickupResume
 */
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";

import { useVisibleComputers } from "../../../uno2/baseHosts";
import {
  hasRest,
  isLaterComputer,
  newPickupJob,
  parsePickupJob,
  PICKUP_LOCK,
  pickupFinishing,
  type PickupJob,
  pickupJobText,
  readPickupJob,
  savePickupJob,
  setPickupFinishing,
  subscribePickupJob,
} from "../../../uno2/onboarding/pickup/pickupJob";
import { projectKey, projectsToSync } from "../../../uno2/onboarding/pickup/pickupProposal";
import { asPressed, pickedChats } from "../../../uno2/onboarding/pickup/pickupScreen";
import { NotConfirmed } from "../../../uno2/onboarding/pickup/pickupStart";
import type { ConnectedComputer } from "../../../uno2/types";
import { toastManager } from "../../ui/toast";
import { pickupInFlight } from "./PickupOnboarding";
import { type PickupSetup, sayWhatWasLeft, usePickupSetup } from "./usePickupSetup";

/** The app opens first; this is nobody's hurry. */
const CALM_MS = 4_000;
/** A line that is down is tried again after this. */
const AGAIN_MS = 30_000;

export function PickupResume() {
  const text = useSyncExternalStore(subscribePickupJob, () => pickupJobText());
  const job = useMemo(() => parsePickupJob(text), [text]);
  return job ? <Watch job={job} /> : null;
}

/** Nothing is asked of the account while the press goes on, or waits only for a computer. */
function Watch(props: { readonly job: PickupJob }) {
  const { job } = props;
  const back = useVisibleComputers().some(
    (computer) =>
      computer.status === "online" && job.later.some((one) => isLaterComputer(one, computer)),
  );
  const left = back || !job.handed || hasRest(job);
  return left && !pickupInFlight() ? <Worker job={job} /> : null;
}

function Worker(props: { readonly job: PickupJob }) {
  const { later } = props.job;
  const all = !props.job.handed || hasRest(props.job);
  // Closed half way: everything is read anew. Else only the computers that were away.
  const only = useCallback(
    (computer: ConnectedComputer) =>
      all || later.some((one) => isLaterComputer(one, computer)),
    [all, later],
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
  if (pickupFinishing() || pickupInFlight()) return;
  const quietly = async () => {
    setPickupFinishing(true);
    await work().catch(() => undefined);
    setPickupFinishing(false);
  };
  const locks = globalThis.navigator?.locks;
  if (!locks) return quietly();
  await locks.request(PICKUP_LOCK, { ifAvailable: true }, (lock) => (lock ? quietly() : undefined));
}

/** Tried again every half a minute; the person hears it the first time. */
const said = new Set<string>();
function sayOnce(why: string): void {
  if (said.has(why)) return;
  said.add(why);
  toastManager.add({ type: "warning", title: "Your chats wait for a computer", description: why });
}

async function finish(setup: PickupSetup): Promise<void> {
  const broken = readPickupJob(setup.account);
  if (broken?.untold) await sayWhatWasLeft(broken);
  const { plan, reading } = setup;
  const before = readPickupJob(setup.account);
  if (before === null || plan === null) return;
  // Every chat has its bot: first what was left behind them. A computer that is still away
  // with a project that stays on it doesn't hold up the chats of the others.
  if (before.handed && hasRest(before)) await setup.finishRest(before);
  const job = readPickupJob(setup.account);
  if (job === null) return;

  const back = reading.readings.flatMap(({ computer }) =>
    job.later.some((one) => isLaterComputer(one, computer)) ? [computer] : [],
  );
  if (job.handed && back.length === 0) return;
  const later = job.later.filter(
    (one) => !back.some((computer) => isLaterComputer(one, computer)),
  );
  const pressed = asPressed(plan, job, back);
  const backFrom = back.flatMap((computer) =>
    computer.environmentId ? [String(computer.environmentId)] : [],
  );
  if (job.handed && pickedChats(pressed, new Set()).length === 0) {
    // What stays on it is told to it behind this, until it has heard.
    const stay = projectsToSync(pressed).filter((one) => job.keptProjects.includes(projectKey(one)));
    const all = new Map([...(job.projects ?? []), ...stay].map((one) => [projectKey(one), one]));
    const mainId = plan.bots.find((bot) => bot.isMain)?.botId;
    const from = [...new Set([...(job.carry?.computers ?? []), ...backFrom])];
    savePickupJob({
      ...job,
      later,
      ...(all.size > 0 ? { projects: [...all.values()] } : {}),
      ...(mainId && from.length > 0 ? { carry: { botId: mainId, computers: from } } : {}),
    });
    setup.offerProjects(back, job.keptProjects);
    return;
  }
  // The week a computer is waited for counts from the person's own press.
  const { at, hello, summed, projects, setup: newBots, carry } = job;
  const left = { at, hello, summed, projects, setup: newBots, carry };
  const next = { ...newPickupJob({ ...job, later }), ...left };
  const start = setup.start(next, pressed, {
    quiet: job.handed || summed,
    // The others have handed over at the press, or the person has taken it back since.
    ...(job.handed ? { carryFrom: backFrom } : {}),
  });
  const begun = await start.done.then(
    () => true,
    (error: unknown) => {
      if (error instanceof NotConfirmed) sayOnce(error.message);
      return false;
    },
  );
  await start.over;
  // Not begun: the computer is still to be waited for, with its projects.
  if (begun) setup.offerProjects(back, job.keptProjects);
}
