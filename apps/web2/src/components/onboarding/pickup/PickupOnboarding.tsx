/**
 * The entry to Uno Work 2.0: one screen that reads the person's open chats,
 * shows which bot takes which, and hands them over with one press. Also the
 * second setup for somebody who has bots already: it only adds.
 *
 * Closing it at any moment costs nothing: before the press nothing has
 * changed, after it the rest is finished without this screen.
 *
 * @module components/onboarding/pickup/PickupOnboarding
 */
import { scopeThreadRef } from "@t3tools/client-runtime";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { isElectron } from "../../../env";
import { useUpdateSettings } from "../../../hooks/useSettings";
import { selectSidebarThreadsAcrossEnvironments, useStore } from "../../../store";
import { answersFor, EMPTY_DRAFT, type KeysDraft } from "../../../projectKeys/keysDraft";
import { finishedBefore } from "../../../uno2/onboarding/pickup/pickupFinished";
import {
  isLaterComputer,
  newPickupJob,
  PICKUP_LOCK,
  pickupFinishing,
  type PickupJob,
  readPickupJob,
  savePickupJob,
  stillKept,
} from "../../../uno2/onboarding/pickup/pickupJob";
import { putPickupOfferAway } from "../../../uno2/onboarding/pickup/pickupOffer";
import type { PickupPlan } from "../../../uno2/onboarding/pickup/pickupPlan";
import {
  pickupLanguage,
  projectKey,
  projectsToSync,
} from "../../../uno2/onboarding/pickup/pickupProposal";
import {
  asListed,
  asPressed,
  pickedChats,
  pickupScreen,
} from "../../../uno2/onboarding/pickup/pickupScreen";
import { within } from "../../../uno2/onboarding/pickup/pickupRun";
import {
  LAND_WAIT_MS,
  type PickupStart,
  StillGoing,
} from "../../../uno2/onboarding/pickup/pickupStart";
import { useUnoSignIn } from "../../account/useUnoSignIn";
import { projectsPutOff } from "../../projectSync/ProjectSyncWelcome";
import { AddAISourceDialog } from "../../uno2/AddAISourceDialog";
import { PickupView } from "./PickupView";
import { loadPickupResume } from "./UnfinishedPickup";
import { usePicked } from "./usePicked";
import { sayWhatWasLeft, usePickupSetup } from "./usePickupSetup";

/** A plan older than this is read once more before the press. */
const FRESH_MS = 60_000;

interface Press {
  readonly plan: PickupPlan;
  readonly start: PickupStart;
}

/** The press going on in this window: closing the screen doesn't stop it, opening it finds it. */
let inFlight: Press | null = null;
/** Presses of this window that aren't over yet, with what goes on behind the chats. */
let atWork = 0;

/** This window is at it already: `PickupResume` waits. */
export const pickupInFlight = (): boolean => atWork > 0;

/** One window of the app hands over at a time. Null: another one is at it. */
const takeTurn = (): Promise<(() => void) | null> =>
  new Promise((resolve) => {
    const free = () => resolve(() => undefined);
    const locks = globalThis.navigator?.locks;
    if (!locks) return free();
    locks
      .request(PICKUP_LOCK, { ifAvailable: true }, (lock) =>
        lock ? new Promise<void>((release) => resolve(release)) : resolve(null),
      )
      .catch(free);
  });

/** Before the bots are asked: reading the chats anew, words left from an earlier press. */
const PREPARE_MS = 20_000;

/** A chat of a computer that is away: the app has its list from before. */
const titleOfChat = (threadId: string): string | null =>
  selectSidebarThreadsAcrossEnvironments(useStore.getState())
    .find((thread) => thread.id === threadId)
    ?.title.trim() || null;

const reasonOf = (error: unknown): string => {
  // They have pressed already: the line coming back is enough (`online` below).
  if (globalThis.navigator?.onLine === false) {
    return "You’re offline. Your bots go on by themselves when you’re back.";
  }
  const text = error instanceof Error ? error.message.trim() : "";
  // What the service says about itself is for the log; the person needs what to do.
  return /HTTP \d|fetch|network|time|reach/i.test(text) || !text
    ? "The connection dropped. What’s done stays done, try again."
    : text;
};

export function PickupOnboarding(props: { readonly rerun: boolean }) {
  const navigate = useNavigate();
  const { updateSettings } = useUpdateSettings();
  const setup = usePickupSetup({ rerun: props.rerun });
  const unfinished = useMemo(() => readPickupJob(setup.account), [setup.account]);

  const [keptProjects, setKeptProjects] = useState<ReadonlySet<string>>(new Set());
  const [keysDraft, setKeysDraft] = useState<KeysDraft>(EMPTY_DRAFT);
  const [press, setPress] = useState<Press | null>(inFlight);
  const [going, setGoing] = useState(inFlight !== null);
  const [given, setGiven] = useState<ReadonlySet<string>>(new Set());
  const [failure, setFailure] = useState<string | null>(null);
  /** It takes too long to stand and look: it goes on, and the person can too. */
  const [slow, setSlow] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);

  // What was on the screen when they pressed stays there until it is done.
  const plan = press?.plan ?? setup.plan;
  const picked = usePicked(plan);
  const { kept, set: setPicked } = picked;
  const planAt = useRef(Date.now());
  useEffect(() => {
    planAt.current = Date.now();
  }, [setup.plan]);

  // An earlier press that isn't over: what they took out then is still out.
  useEffect(() => {
    if (!unfinished) return;
    setPicked(unfinished.keptChats, []);
    setKeptProjects((was) => new Set([...was, ...unfinished.keptProjects]));
  }, [setPicked, unfinished]);

  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    // What finishes the job after this screen, while the line is surely up.
    void loadPickupResume().catch(() => undefined);
    return () => {
      open.current = false;
    };
  }, []);
  const goTo = useCallback(
    (botId: string) => void navigate({ to: "/bots/$botId", params: { botId }, replace: true }),
    [navigate],
  );

  const follow = useCallback(
    async (one: Press) => {
      setPress(one);
      setGoing(true);
      setFailure(null);
      try {
        const botId = await one.start.landed.catch((error: unknown) => {
          if (!(error instanceof StillGoing)) throw error;
          if (open.current) setSlow(error.message);
          return one.start.arrived;
        });
        if (open.current) goTo(botId);
      } catch (error) {
        if (!open.current) return;
        setSlow(null);
        setFailure(reasonOf(error));
        setPress(null);
        setGoing(false);
      }
    },
    [goTo],
  );
  // Closed while it was going on and opened again: the same press, not a second one.
  const followRef = useRef(follow);
  followRef.current = follow;
  useEffect(() => {
    if (inFlight) void followRef.current(inFlight);
  }, []);

  /** Computers that were waited for after that press and answer now. */
  const backOf = (job: PickupJob) =>
    setup.reading.readings.flatMap(({ computer }) =>
      job.later.flatMap((one) => (isLaterComputer(one, computer) ? [{ ...one, ...computer }] : [])),
    );
  const backOfRef = useRef(backOf);
  backOfRef.current = backOf;

  const pressing = useRef(false);
  const hand = async (choice: Choice): Promise<void> => {
    if (pressing.current) return;
    pressing.current = true;
    await handNow(choice).finally(() => {
      pressing.current = false;
    });
  };
  interface Choice {
    readonly chats: ReadonlySet<string>;
    readonly projects: ReadonlySet<string>;
    /** The window was closed on that press: nobody has pressed since. */
    readonly earlier?: PickupJob;
  }
  const handNow = async (choice: Choice) => {
    if (inFlight || going || !setup.plan) return;
    // What the list shows as they press: nothing that comes up later goes along.
    const listed = new Set(projectsToSync(setup.plan).map(projectKey));
    const until = Date.now() + LAND_WAIT_MS;
    setGoing(true);
    setFailure(null);
    const release = pickupInFlight() ? () => undefined : await takeTurn();
    const stop = (why: string) => {
      release?.();
      setGoing(false);
      setFailure(why);
    };
    if (release === null) {
      return stop(
        pickupFinishing()
          ? "Uno is still finishing your last hand over. Try again in a minute."
          : "Your chats are being handed over in another window already.",
      );
    }
    // An earlier try has left something: words not said, bots not finished, projects not sent.
    const broken = pickupInFlight() ? null : readPickupJob(setup.account);
    if (broken?.untold) {
      try {
        await within(PREPARE_MS, sayWhatWasLeft(broken));
      } catch (error) {
        return stop(reasonOf(error));
      }
    }
    let now = setup.plan;
    // The screen may have been open for an hour, and a try before this one has done its part.
    if (failure !== null || Date.now() - planAt.current > FRESH_MS) {
      const fresh = await within(PREPARE_MS, setup.planNow()).catch(() => null);
      if (!fresh) return stop(reasonOf(null));
      now = asListed(fresh, listed);
      if (!choice.earlier) choice = { ...choice, chats: picked.keptIn(now) };
    }
    const back = choice.earlier ? backOf(choice.earlier) : [];
    if (choice.earlier) now = asPressed(now, choice.earlier, back);
    setGiven(new Set());
    putPickupOfferAway();
    const job: PickupJob = {
      ...newPickupJob({
        account: setup.account,
        lang: broken?.lang ?? pickupLanguage(now),
        // Those that are back haven't been shown: they are asked about after this.
        later: [...setup.reading.later, ...back],
        keptChats: stillKept(
          choice.chats,
          new Set(pickedChats(now, new Set()).map((chat) => chat.key)),
          broken?.keptChats,
        ),
        keptProjects: stillKept(choice.projects, listed, broken?.keptProjects),
        // Gone on with after a closed window: what they ticked at that press stands.
        keys: choice.earlier
          ? choice.earlier.keys
          : { ...broken?.keys, ...answersFor(keysDraft, setup.keys) },
      }),
      ...(broken
        ? {
            hello: broken.hello,
            summed: broken.summed,
            projects: broken.projects,
            setup: broken.setup,
            carry: broken.carry,
          }
        : {}),
      ...(choice.earlier ? { at: choice.earlier.at } : {}),
    };
    const one: Press = {
      plan: now,
      start: setup.start(job, now, {
        onGiven: (key) => setGiven((was) => new Set([...was, key])),
        quiet: broken?.summed,
        landWaitMs: Math.max(PREPARE_MS, until - Date.now()),
      }),
    };
    inFlight = one;
    atWork += 1;
    void one.start.done.then(ended, ended);
    void one.start.over.finally(() => {
      atWork -= 1;
      release();
    });
    function ended() {
      if (inFlight === one) inFlight = null;
    }
    void one.start.arrived.then(
      () => {
        const at = new Date().toISOString();
        const threads = selectSidebarThreadsAcrossEnvironments(useStore.getState());
        for (const thread of finishedBefore(threads, now, at)) {
          useStore
            .getState()
            .setThreadReadAt(scopeThreadRef(thread.environmentId, thread.id), at);
        }
      },
      () => undefined,
    );
    void follow(one);
  };

  // The window was closed half way: they have pressed already, so it goes on by itself.
  const resumed = useRef(false);
  const handRef = useRef(hand);
  handRef.current = hand;
  useEffect(() => {
    if (resumed.current || !setup.plan || !unfinished || unfinished.handed || inFlight) return;
    resumed.current = true;
    const pressed = pickedChats(
      asPressed(setup.plan, unfinished, backOfRef.current(unfinished)),
      new Set(),
    );
    const chats = new Set(
      pickedChats(setup.plan, new Set(pressed.map((chat) => chat.key))).map((chat) => chat.key),
    );
    const projects = new Set(unfinished.keptProjects);
    setPicked(chats, pressed.map((chat) => chat.key));
    setKeptProjects(projects);
    void handRef.current({ chats, projects, earlier: unfinished });
  }, [setPicked, setup.plan, unfinished]);

  // The line is back: they have pressed already, nobody has to press again.
  useEffect(() => {
    if (failure === null) return;
    const goOn = () => void handRef.current({ chats: kept, projects: keptProjects });
    window.addEventListener("online", goOn);
    return () => window.removeEventListener("online", goOn);
  }, [failure, kept, keptProjects]);

  const later = useCallback(async () => {
    projectsPutOff();
    // Also when it was opened from Settings: on a device that never finished a
    // first setup, Later would otherwise lead straight back here.
    await updateSettings({ onboardingCompleted: true, machineOnboarded: true });
    void navigate({ to: "/", replace: true });
  }, [navigate, updateSettings]);

  // They leave a screen that had nothing to hand over: the line in the sidebar goes too.
  // On leaving, because a slow computer may still bring its chats.
  const nothing = useRef(false);
  nothing.current = plan !== null && pickupScreen(plan) === "nothing";
  useEffect(
    () => () => {
      if (nothing.current) putPickupOfferAway();
    },
    [],
  );

  /** The bots run it all already: what the old assistant did comes to them behind this. */
  const carryBehind = (botId: string) => {
    if (!setup.carry || !setup.account || !plan) return;
    const { account, carryFrom: computers } = setup;
    const lang = pickupLanguage(plan);
    const job = readPickupJob(account) ?? {
      ...newPickupJob({ account, lang, later: [], keptChats: [], keptProjects: [] }),
      handed: true,
    };
    savePickupJob({ ...job, carry: { botId, computers } });
  };

  const signIn = useUnoSignIn(setup.retryBots);
  const main = plan?.bots.find((bot) => bot.isMain);
  const problem =
    setup.botsProblem === "sign-in"
      ? {
          text: "Uno signed you out. Sign in to go on.",
          label: signIn.busy ? "Signing in…" : "Sign in to Uno",
          onPress: () => void signIn.signIn(),
        }
      : setup.botsProblem === "unread"
        ? {
            text: "Uno couldn’t check which bots you already have.",
            label: "Try again",
            onPress: setup.retryBots,
          }
        : slow !== null
          ? { text: slow, label: "Open Uno Work", onPress: () => void later(), wayOut: true }
          : failure !== null
            ? {
                text: failure,
                label: "Try again",
                onPress: () => void hand({ chats: kept, projects: keptProjects }),
              }
            : null;
  const toggled = (was: ReadonlySet<string>, key: string, on: boolean): ReadonlySet<string> => {
    const next = new Set(was);
    if (on) next.add(key);
    else next.delete(key);
    return next;
  };

  return (
    <>
      <PickupView
        desktop={isElectron}
        plan={plan}
        kept={kept}
        onKeepChat={picked.keepChat}
        titleOf={titleOfChat}
        projects={(plan ? projectsToSync(plan) : []).map((project) => ({
          key: projectKey(project),
          title: project.title,
          on: !keptProjects.has(projectKey(project)),
          inCloud: project.inCloud,
        }))}
        onToggleProject={(key, on) => setKeptProjects((was) => toggled(was, key, !on))}
        keys={{ projects: setup.keys, draft: keysDraft, onChange: setKeysDraft }}
        later={setup.reading.later.map((computer) => computer.name)}
        outdated={setup.reading.outdated}
        carry={setup.carry}
        apps={setup.apps}
        ai={setup.ai}
        going={going}
        given={given}
        problem={problem}
        onPress={() => {
          if (plan && pickupScreen(plan) === "nothing" && main?.botId) {
            void updateSettings({ onboardingCompleted: true, machineOnboarded: true });
            carryBehind(main.botId);
            goTo(main.botId);
          } else void hand({ chats: kept, projects: keptProjects });
        }}
        onConnectAi={() => setConnecting(true)}
        onLater={() => void later()}
      />
      <AddAISourceDialog
        open={connecting}
        initialChoice="claude"
        onOpenChange={(isOpen) => {
          if (isOpen) return;
          setConnecting(false);
          setup.recheckAi();
        }}
      />
    </>
  );
}
