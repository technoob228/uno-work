/**
 * A computer that was asleep at "Hand over" is back and its chats have joined.
 * Its projects stay there: here they are named, with the same words about the
 * keys as in the entry, and go to the cloud only when the person says so.
 *
 * @module components/onboarding/pickup/BackProjects
 */
import { useMemo, useState, useSyncExternalStore } from "react";
import { useShallow } from "zustand/react/shallow";

import { selectProjectsAcrossEnvironments, useStore } from "../../../store";
import { useVisibleComputers } from "../../../uno2/baseHosts";
import {
  type BackOffer,
  backOfferText,
  parseBackOffer,
  saveBackOffer,
  subscribeBackOffer,
} from "../../../uno2/onboarding/pickup/pickupBack";
import { projectKey } from "../../../uno2/onboarding/pickup/pickupProposal";
import { joinNames } from "../../../uno2/onboarding/teamDesign";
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
import { syncProjects } from "./usePickupSetup";

export function BackProjects() {
  const text = useSyncExternalStore(subscribeBackOffer, () => backOfferText());
  const offer = useMemo(() => parseBackOffer(text), [text]);
  const computers = useVisibleComputers();
  // Asked when it can be done at once.
  const here =
    offer?.projects.every((project) =>
      computers.some((one) => one.id === project.computerId && one.status === "online"),
    ) ?? false;
  return offer && here ? <Question key={text} offer={offer} /> : null;
}

function Question(props: { readonly offer: BackOffer }) {
  const { computers, projects } = props.offer;
  const all = useVisibleComputers();
  const storeProjects = useStore(useShallow(selectProjectsAcrossEnvironments));
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [silent, setSilent] = useState(false);
  const going = projects.filter((project) => !kept.has(projectKey(project)));

  const answer = async (stay: ReadonlySet<string>) => {
    setBusy(true);
    setSilent(false);
    projectsAgreed();
    const left = await syncProjects(projects, stay, {
      all,
      reading: { readings: [] },
      storeProjects,
    }).catch(() => projects);
    if (left.length === 0) return saveBackOffer(null);
    setBusy(false);
    setSilent(true);
  };

  const one = computers.length === 1;
  const single = projects.length === 1;
  return (
    <Dialog open>
      <DialogPopup className="max-w-md" showCloseButton={false} data-testid="pickup-back">
        <DialogHeader>
          <DialogTitle>
            {joinNames(computers)} {one ? "is" : "are"} back. Take {one ? "its" : "their"}{" "}
            {single ? "project" : "projects"} to the cloud too?
          </DialogTitle>
          <DialogDescription>
            {silent
              ? `${joinNames(computers)} didn’t answer. Try again.`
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
            }))}
            onToggleProject={(key, on) =>
              setKept((was) => new Set(on ? [...was].filter((each) => each !== key) : [...was, key]))
            }
          />
        </DialogPanel>
        <DialogFooter>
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
