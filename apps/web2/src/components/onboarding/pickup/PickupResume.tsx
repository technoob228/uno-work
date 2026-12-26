/**
 * Finishes a "Hand over" that couldn't be finished at once: the window was
 * closed half way or before the projects were on their way, or a computer was
 * asleep and is back now. What was pressed goes on without a word: the bots say
 * in their chats what they have picked up. The chats of a computer that was away
 * at the press nobody has seen, so the person is asked about them (BackChats).
 *
 * Only for the account that pressed, only what it agreed to then, and in one
 * window at a time.
 *
 * @module components/onboarding/pickup/PickupResume
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { useVisibleComputers } from "../../../uno2/baseHosts";
import { PUT_OFF_MS } from "../../../uno2/onboarding/pickup/pickupBack";
import {
  hasRest,
  isLaterComputer,
  type LaterComputer,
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
import type { PickupPlan } from "../../../uno2/onboarding/pickup/pickupPlan";
import { projectKey, projectsToSync } from "../../../uno2/onboarding/pickup/pickupProposal";
import {
  asPressed,
  type BackComputer,
  keptBeside,
  pickedChats,
  pickupScreen,
  withoutKept,
} from "../../../uno2/onboarding/pickup/pickupScreen";
import { NotConfirmed } from "../../../uno2/onboarding/pickup/pickupStart";
import type { ConnectedComputer } from "../../../uno2/types";
import { toastManager } from "../../ui/toast";
import { BackChats } from "./BackChats";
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
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (job.after === undefined) return;
    const timer = window.setInterval(() => setNow(Date.now()), AGAIN_MS);
    return () => window.clearInterval(timer);
  }, [job.after]);
  const rests = (job.after ?? 0) > now;
  const back = useVisibleComputers().some(
    (computer) =>
      computer.status === "online" &&
      job.later.some((one) => isLaterComputer(one, computer) && !(rests && !one.pressed)),
  );
  const left = back || !job.handed || hasRest(job);
  return left && !pickupInFlight() ? <Worker job={job} rests={rests} /> : null;
}

type Back = LaterComputer & BackComputer;

/** The computers of an earlier press that answer now. */
const backOf = (setup: Pick<PickupSetup, "reading">, job: PickupJob): readonly Back[] =>
  setup.reading.readings.flatMap(({ computer }) =>
    job.later.flatMap((one) => (isLaterComputer(one, computer) ? [{ ...one, ...computer }] : [])),
  );

/** The chats of those nobody has seen: the person decides, unless there is nothing to decide. */
type Read = Pick<PickupSetup, "plan" | "reading">;

function unseen(setup: Read, job: PickupJob): { back: readonly Back[]; plan: PickupPlan } | null {
  if (!job.handed || setup.plan === null) return null;
  const back = backOf(setup, job).filter((one) => !one.pressed);
  const plan = asPressed(setup.plan, job, back);
  return pickupScreen(plan) === "chats" ? { back, plan } : null;
}

function Worker(props: { readonly job: PickupJob; readonly rests: boolean }) {
  const { job, rests } = props;
  const { later } = job;
  const all = !job.handed || hasRest(job);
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

  const { plan, reading } = setup;
  const question = useMemo(
    () => (rests ? null : unseen({ plan, reading }, job)),
    [job, plan, reading, rests],
  );
  if (question === null || setup.account !== job.account) return null;
  return (
    <BackChats
      computers={question.back.map((one) => one.name)}
      plan={question.plan}
      apps={setup.apps}
      onAnswer={(kept) => answer(setupRef, { back: question.back, kept })}
      onLater={() => {
        const now = readPickupJob(job.account);
        if (now) savePickupJob({ ...now, after: Date.now() + PUT_OFF_MS });
      }}
    />
  );
}

/** What the person has said about chats they hadn't seen at the press. */
interface Answer {
  readonly back: readonly Back[];
  readonly kept: ReadonlySet<string>;
}

/** False: it didn't work out, they may press again. */
async function answer(setup: { readonly current: PickupSetup }, said: Answer): Promise<boolean> {
  const until = Date.now() + AGAIN_MS;
  let done = false;
  // Something of the earlier press may be going on behind this very moment.
  while (!(await oneAtATime(async () => void (done = await finish(setup.current, said))))) {
    if (Date.now() > until) return false;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return done;
}

/** False: somebody is at it already. */
async function oneAtATime(work: () => Promise<unknown>): Promise<boolean> {
  if (pickupFinishing() || pickupInFlight()) return false;
  const quietly = async () => {
    setPickupFinishing(true);
    await work().catch(() => undefined);
    setPickupFinishing(false);
    return true;
  };
  const locks = globalThis.navigator?.locks;
  if (!locks) return quietly();
  return locks.request(PICKUP_LOCK, { ifAvailable: true }, (lock) => (lock ? quietly() : false));
}

/** Tried again every half a minute; the person hears it the first time. */
const said = new Set<string>();
function sayOnce(why: string): void {
  if (said.has(why)) return;
  said.add(why);
  toastManager.add({ type: "warning", title: "Your chats wait for a computer", description: why });
}

/** True: all that could be done now is done. */
async function finish(setup: PickupSetup, said?: Answer): Promise<boolean> {
  const broken = readPickupJob(setup.account);
  if (broken?.untold) await sayWhatWasLeft(broken);
  const { plan } = setup;
  const before = readPickupJob(setup.account);
  if (before === null || plan === null) return false;
  // Every chat has its bot: first what was left behind them. A computer that is still away
  // with a project that stays on it doesn't hold up the chats of the others.
  if (before.handed && hasRest(before)) await setup.finishRest(before);
  const job = readPickupJob(setup.account);
  if (job === null) return false;

  // While the press itself goes on nobody is back: the others are asked about after it.
  const asked = said ? [] : (unseen(setup, job)?.back ?? []);
  const back = job.handed
    ? (said?.back ?? backOf(setup, job).filter((one) => !asked.includes(one)))
    : [];
  if (job.handed && back.length === 0) return false;
  const later = job.later.filter((one) => !back.some((computer) => isLaterComputer(one, computer)));
  const all = asPressed(plan, job, job.handed ? back : backOf(setup, job));
  // Nobody was asked about these, so they stay as they are.
  const kept =
    said?.kept ??
    new Set(
      pickedChats(asPressed(plan, job, back.filter((one) => !one.pressed)), new Set()).map(
        (chat) => chat.key,
      ),
    );
  const pressed = job.handed ? withoutKept(all, kept) : all;
  const backFrom = back.flatMap((computer) =>
    computer.environmentId ? [String(computer.environmentId)] : [],
  );
  if (job.handed && pickedChats(pressed, new Set()).length === 0) {
    // What stays on it is told to it behind this, until it has heard.
    const stay = projectsToSync(pressed).filter((one) => job.keptProjects.includes(projectKey(one)));
    const left = new Map([...(job.projects ?? []), ...stay].map((one) => [projectKey(one), one]));
    const mainId = plan.bots.find((bot) => bot.isMain)?.botId;
    const from = [...new Set([...(job.carry?.computers ?? []), ...backFrom])];
    savePickupJob({
      ...job,
      later,
      after: undefined,
      ...(left.size > 0 ? { projects: [...left.values()] } : {}),
      // They have just kept all of it: neither its assistant's memory nor its schedules move.
      ...(!said && mainId && from.length > 0 ? { carry: { botId: mainId, computers: from } } : {}),
    });
    setup.offerProjects(back, job.keptProjects);
    return true;
  }
  // The week a computer is waited for counts from the person's own press.
  const { at, hello, summed, projects, setup: newBots, carry } = job;
  const after = said ? undefined : job.after;
  const left = { at, after, hello, summed, projects, setup: newBots, carry };
  // Closed half way it goes on as an unfinished press: only with what is handed over now.
  const keptChats = job.handed ? keptBeside(plan, pressed, job, later) : job.keptChats;
  const next = { ...newPickupJob({ ...job, later, keptChats }), ...left };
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
  return begun;
}
