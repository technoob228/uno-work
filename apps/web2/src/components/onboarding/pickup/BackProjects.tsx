/**
 * A computer that was asleep at "Hand over" is back and its chats have joined.
 * Its projects stay there: here they are named, with the same words about the
 * keys as in the entry, and go to the cloud only when the person says so. They
 * may say it later: nothing goes until then.
 *
 * @module components/onboarding/pickup/BackProjects
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useShallow } from "zustand/react/shallow";

import { answersFor, EMPTY_DRAFT, type KeysDraft } from "../../../projectKeys/keysDraft";
import { selectProjectsAcrossEnvironments, useStore } from "../../../store";
import { useVisibleComputers } from "../../../uno2/baseHosts";
import { canonAccountKey } from "../../../uno2/onboarding/canon/canonDraft";
import {
  answerBack,
  askedNow,
  backAnswered,
  backOfferText,
  parseBackOffer,
  putBackOff,
  subscribeBackOffer,
} from "../../../uno2/onboarding/pickup/pickupBack";
import type { PickupProject } from "../../../uno2/onboarding/pickup/pickupPlan";
import { projectKey } from "../../../uno2/onboarding/pickup/pickupProposal";
import { joinNames } from "../../../uno2/onboarding/teamDesign";
import { accountReachable, balanceQuery } from "../../myuno/myUnoQueries";
import { projectsAgreed } from "../../projectSync/ProjectSyncWelcome";
import { Button } from "../../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../ui/dialog";
import { CloudTerms } from "./PickupView";
import { keepMeanwhile, syncProjects, useProjectKeysAt } from "./usePickupSetup";

/** Something put off is looked at again this often. */
const LOOK_MS = 60_000;

export function BackProjects() {
  const text = useSyncExternalStore(subscribeBackOffer, () => backOfferText());
  const offer = useMemo(() => parseBackOffer(text), [text]);
  const all = useVisibleComputers();
  const reachable = accountReachable();
  const balance = useQuery({ ...balanceQuery(), enabled: reachable });
  const account = canonAccountKey(balance.data?.userId, reachable);

  const [at, setAt] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setAt(Date.now()), LOOK_MS);
    return () => window.clearInterval(timer);
  }, []);

  const online = new Set(all.filter((one) => one.status === "online").map((one) => one.id));
  const now = askedNow(offer, { account, online, at });
  /** What the open question is about: a computer that comes back meanwhile is asked about after it. */
  const [asked, setAsked] = useState<ReadonlySet<string> | null>(null);
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    if (asked === null && now.length > 0) setAsked(new Set(now.map(projectKey)));
  }, [asked, now]);
  const projects = now.filter((project) => asked?.has(projectKey(project)));

  if (account === null || projects.length === 0) {
    // Those it was about sleep again, and others are here.
    if (asked !== null && now.length > 0) setAsked(null);
    return null;
  }
  return (
    <Question
      account={account}
      projects={projects}
      kept={kept}
      onKeep={(key, keep) =>
        setKept((was) => new Set(keep ? [...was, key] : [...was].filter((one) => one !== key)))
      }
      onOver={() => {
        setAsked(null);
        setAt(Date.now());
      }}
    />
  );
}

function Question(props: {
  readonly account: string;
  readonly projects: readonly PickupProject[];
  readonly kept: ReadonlySet<string>;
  readonly onKeep: (key: string, keep: boolean) => void;
  readonly onOver: () => void;
}) {
  const { account, projects, kept } = props;
  const queryClient = useQueryClient();
  const all = useVisibleComputers();
  const storeProjects = useStore(useShallow(selectProjectsAcrossEnvironments));
  const [busy, setBusy] = useState(false);
  const [silent, setSilent] = useState(false);
  const going = projects.filter((project) => !kept.has(projectKey(project)));
  const at = { all, reading: { readings: [] }, storeProjects };
  const keys = useProjectKeysAt(projects, at);
  const [draft, setDraft] = useState<KeysDraft>(EMPTY_DRAFT);
  const putOff = useRef(false);
  const sending = useRef<Promise<unknown>>(Promise.resolve());

  const answer = async (stay: ReadonlySet<string>) => {
    setBusy(true);
    setSilent(false);
    const end = await answerBack({
      account,
      accountNow: async () => {
        const reachable = accountReachable();
        const balance = reachable
          ? await queryClient.fetchQuery({ ...balanceQuery(), staleTime: 0 })
          : null;
        return canonAccountKey(balance?.userId, reachable);
      },
      send: () => {
        if (putOff.current) return Promise.resolve(projects);
        projectsAgreed();
        const sent = syncProjects(projects, stay, answersFor(draft, keys), at);
        sending.current = sent;
        return sent;
      },
    });
    if (putOff.current) return;
    setBusy(false);
    if (end === "silent") return setSilent(true);
    if (end === "done") backAnswered(account, projects);
    props.onOver();
  };
  const later = () => {
    putOff.current = true;
    // The last word is "not now", also after a press that has got no answer.
    const keep = () => keepMeanwhile(projects, at);
    void keep()
      .then(() => sending.current)
      .then(keep, keep)
      .catch(() => undefined);
    putBackOff(account);
    props.onOver();
  };

  const computers = all
    .filter((one) => projects.some((project) => project.computerId === one.id))
    .map((one) => one.name);
  const one = computers.length === 1;
  const single = projects.length === 1;
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : later())}>
      <DialogPopup className="max-w-md" showCloseButton={false} data-testid="pickup-back">
        <DialogHeader>
          <DialogTitle>
            {joinNames(computers)} {one ? "is" : "are"} back. Take {one ? "its" : "their"}{" "}
            {single ? "project" : "projects"} to the cloud too?
          </DialogTitle>
          <DialogDescription>
            {silent
              ? `${joinNames(computers)} didn’t answer. Try again, or leave it for later: nothing goes until you say so.`
              : `Your bots have ${one ? "its" : "their"} chats already. ${single ? "The project is" : "The projects are"} still only there.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="text-center text-[0.8125rem] leading-relaxed text-pretty text-muted-foreground">
          <CloudTerms
            open
            going={busy}
            projects={projects.map((project) => ({
              key: projectKey(project),
              title: project.title,
              on: !kept.has(projectKey(project)),
              inCloud: project.inCloud,
            }))}
            keys={{ projects: keys, draft, onChange: setDraft }}
            onToggleProject={(key, on) => props.onKeep(key, !on)}
          />
        </DialogPanel>
        <DialogFooter>
          <Button
            variant="ghost"
            className="sm:mr-auto"
            onClick={later}
            data-testid="pickup-back-later"
          >
            Later
          </Button>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void answer(new Set(projects.map(projectKey)))}
            data-testid="pickup-back-stay"
          >
            Keep {single ? "it" : "them"} there
          </Button>
          <Button
            disabled={busy || going.length === 0}
            onClick={() => void answer(kept)}
            data-testid="pickup-back-go"
          >
            {going.length === 1 ? "Take one project" : `Take ${going.length} projects`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
