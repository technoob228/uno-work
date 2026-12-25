/**
 * What sync says unasked. The first project that saved by itself gets one
 * line with a way to its settings; projects from before sync was on by
 * default get one question, answered once for all computers. After that,
 * silence, except when someone else changed the same file as you.
 *
 * @module projectSync/ProjectSyncWelcome
 */
import type { EnvironmentId, ProjectId, ProjectSyncSnapshot } from "@t3tools/contracts";
import { useEffect, useMemo, useRef, useState } from "react";

import { ensureEnvironmentApi, readEnvironmentApi } from "../../environmentApi";
import { answersFor, EMPTY_DRAFT, type KeysDraft, keysReading } from "../../projectKeys/keysDraft";
import { useProjectKeys } from "../../projectKeys/useProjectKeys";
import { KeysChoice } from "../projectKeys/KeysChoice";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { toastManager } from "../ui/toast";
import { conflictLine, mineWasReplaced, nameList, openQuestions } from "./projectSync.logic";
import { useRefreshProjectSync } from "./useProjectSync";

/** One line for the person, not one per computer. */
const INTRO_SHOWN_KEY = "uno:projectSyncIntroShown";
/** When the person agreed to it on another screen, and how long the computers have to hear of it. */
const AGREED_KEY = "uno:projectSyncAgreedAt";
const AGREED_FOR_MS = 15 * 60_000;
const PUT_OFF_KEY = "uno:projectSyncPutOff";

const introAlreadyShown = () => {
  try {
    return window.localStorage?.getItem(INTRO_SHOWN_KEY) === "1";
  } catch {
    return false;
  }
};
const rememberIntroShown = () => {
  try {
    window.localStorage?.setItem(INTRO_SHOWN_KEY, "1");
  } catch {
    // No storage: the daemon's note still keeps it to one per computer.
  }
};

/** The person has just decided about their projects elsewhere: neither the line nor the question. */
export const projectsAgreed = (now: number = Date.now()) => {
  rememberIntroShown();
  try {
    window.localStorage?.setItem(AGREED_KEY, String(now));
  } catch {
    // No storage: the question may come once more.
  }
};
/** They put off a screen that asks it among other things: not again before the next start. */
export const projectsPutOff = () => {
  try {
    window.sessionStorage?.setItem(PUT_OFF_KEY, "1");
  } catch {
    // No storage: the question comes now.
  }
};
const saidElsewhere = (now: number = Date.now()) => {
  try {
    const at = Number(window.localStorage?.getItem(AGREED_KEY) ?? Number.NaN);
    return now - at < AGREED_FOR_MS || window.sessionStorage?.getItem(PUT_OFF_KEY) === "1";
  } catch {
    return false;
  }
};

type Statuses = ReadonlyArray<{
  environmentId: EnvironmentId;
  status: ProjectSyncSnapshot | undefined;
}>;

export function ProjectSyncWelcome(props: {
  statuses: Statuses;
  onOpenSettings: (environmentId: EnvironmentId, projectId: ProjectId) => void;
}) {
  const { statuses, onOpenSettings } = props;
  const refresh = useRefreshProjectSync();
  const introduced = useRef(new Set<EnvironmentId>());
  const toldConflicts = useRef(new Set<string>());
  const [answering, setAnswering] = useState(false);
  const [answered, setAnswered] = useState(false);

  useEffect(() => {
    for (const { environmentId, status } of statuses) {
      const intro = status?.intro;
      if (!intro || introduced.current.has(environmentId)) continue;
      introduced.current.add(environmentId);
      void readEnvironmentApi(environmentId)
        ?.projectSync.introSeen()
        .catch(() => undefined);
      if (introAlreadyShown()) continue;
      rememberIntroShown();
      const waiting =
        status.projects.find((entry) => entry.projectId === intro.projectId)?.keysWaiting ?? 0;
      toastManager.add({
        type: "info",
        title: "This project is saved and on all your computers.",
        ...(waiting > 0
          ? {
              description: `${waiting === 1 ? "Its key stays" : `Its ${waiting} keys stay`} on the computer until you choose.`,
            }
          : {}),
        actionProps: {
          children: waiting > 0 ? "Choose keys" : "Settings",
          onClick: () => onOpenSettings(environmentId, intro.projectId),
        },
      });
    }
  }, [statuses, onOpenSettings]);

  useEffect(() => {
    for (const { environmentId, status } of statuses) {
      for (const entry of status?.projects ?? []) {
        const conflict = entry.conflict;
        const key = `${environmentId}:${entry.projectId}:${conflict?.at}`;
        if (!conflict?.person || toldConflicts.current.has(key)) continue;
        toldConflicts.current.add(key);
        toastManager.add({
          type: "warning",
          title: conflictLine(entry),
          ...(mineWasReplaced(conflict)
            ? {
                actionProps: {
                  children: "Bring mine back",
                  onClick: () => {
                    void readEnvironmentApi(environmentId)
                      ?.projectSync.resolve({ projectId: entry.projectId, keep: "mine" })
                      .then((next) => refresh(environmentId, next))
                      .catch(() => onOpenSettings(environmentId, entry.projectId));
                  },
                },
              }
            : {}),
        });
      }
    }
  }, [statuses, onOpenSettings, refresh]);

  const open = useMemo(() => (answered ? [] : openQuestions(statuses, saidElsewhere())), [
    statuses,
    answered,
  ]);
  const asking = open.map((one) => one.environmentId);
  const names = open.flatMap((one) => one.projects.map((project) => project.title));
  const keys = useProjectKeys(
    open.flatMap(({ environmentId, projects }) =>
      projects.map((project) => ({
        key: `${environmentId}:${project.projectId}`,
        title: project.title,
        environmentId,
        projectId: project.projectId,
      })),
    ),
  );
  const [draft, setDraft] = useState<KeysDraft>(EMPTY_DRAFT);
  const [failed, setFailed] = useState(false);

  const answer = async (turnOn: boolean) => {
    setAnswering(true);
    setFailed(false);
    if (turnOn) {
      // Before anything starts: each computer lets out only the ticked keys.
      const answers = answersFor(draft, keys);
      const told = await Promise.allSettled(
        open.flatMap(({ environmentId, projects }) =>
          projects.flatMap(({ projectId }) => {
            const answer = answers[`${environmentId}:${projectId}`];
            return answer
              ? [ensureEnvironmentApi(environmentId).projectSync.keysChoose({ projectId, ...answer })]
              : [];
          }),
        ),
      );
      if (told.some((one) => one.status === "rejected")) {
        setFailed(true);
        setAnswering(false);
        return;
      }
    }
    await Promise.all(
      asking.map((environmentId) =>
        readEnvironmentApi(environmentId)
          ?.projectSync.answerOld({ turnOn })
          .catch(() => undefined),
      ),
    );
    for (const environmentId of asking) refresh(environmentId);
    setAnswered(true);
    setAnswering(false);
  };

  return (
    <Dialog open={asking.length > 0}>
      <DialogPopup className="max-w-md" showCloseButton={false} data-testid="project-sync-question">
        <DialogHeader>
          <DialogTitle>Keep your projects on all your computers?</DialogTitle>
          <DialogDescription>
            Uno can save versions of {nameList([...new Set(names)])} as you work, and keep them the
            same on every computer of yours. The keys you choose go to your private Uno vault, not
            into those versions.
          </DialogDescription>
        </DialogHeader>
        {keys.length > 0 ? (
          <DialogPanel className="text-sm text-muted-foreground">
            <KeysChoice projects={keys} draft={draft} onChange={setDraft} disabled={answering} />
            {failed ? (
              <p role="alert" className="mt-2 text-xs text-destructive">
                A computer didn’t answer, so nothing has started. Try again.
              </p>
            ) : null}
          </DialogPanel>
        ) : null}
        <DialogFooter>
          <Button variant="outline" disabled={answering} onClick={() => void answer(false)}>
            Not now
          </Button>
          <Button
            disabled={answering || keysReading(keys)}
            onClick={() => void answer(true)}
          >
            Turn on
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
