/**
 * The "Update Uno Work" notice: a banner above the composer (ChatView) and a
 * card in My Uno / on Home. One hook holds the state so every place shows the
 * same thing and the confirmation is asked once.
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CircleCheckIcon,
  DownloadIcon,
  HourglassIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { APP_VERSION } from "../branding";
import type { ComposerBannerStackItem } from "../components/chat/ComposerBannerStack";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Spinner } from "../components/ui/spinner";
import { isElectron } from "../env";
import { usePrimaryEnvironmentDescriptor } from "../environments/primary";
import { useSavedEnvironmentRuntimeStore } from "../environments/runtime";
import { useFeatureFlag } from "../hooks/useFeatureFlags";
import { useServerConfig } from "../rpc/serverState";
import { cn } from "../lib/utils";
import { reloadPageByItself } from "../reloadHold";
import { reloadPage } from "../reloadPage";
import {
  PAGE_LOADED_AT,
  cancelWaitingSelfUpdate,
  dismissSelfUpdateNotice,
  formatClock,
  isSelfUpdateNoticeDismissed,
  requestSelfUpdate,
  resolveSelfUpdateView,
  SELF_UPDATE_COPY as COPY,
  selfUpdateQueryKey,
  selfUpdateQueryOptions,
  type SelfUpdateStatus,
  type SelfUpdateView,
  type SelfUpdateWhen,
} from "./selfUpdate";
import { UpdateEverythingDialog } from "../updateEverything/UpdateEverythingDialog";

export interface SelfUpdateController {
  readonly view: SelfUpdateView | null;
  /** The person dismissed this exact notice ("Later", ×). */
  readonly dismissed: boolean;
  readonly starting: boolean;
  readonly startError: string | null;
  readonly askToUpdate: () => void;
  /** One click, no question: agents at work finish first, otherwise right away. */
  readonly start: () => void;
  /** Start right away, no question (the "Update now" of a waiting update). */
  readonly updateNow: () => void;
  /** Call off "Update when they finish". */
  readonly cancelWaiting: () => void;
  readonly dismiss: () => void;
  /** The new version is up and this page is still the old one. */
  readonly needsReload: boolean;
  /** It would have loaded again by itself, but something here isn't sent yet. */
  readonly reloadHeld: boolean;
  readonly reload: () => void;
  /** Mount once next to the notice: the confirmation dialog. */
  readonly dialog: ReactNode;
}

export function useSelfUpdate(
  environmentId: EnvironmentId | null,
  options?: { readonly offerInCloudBotMode?: boolean },
): SelfUpdateController {
  const offerInCloudBotMode = options?.offerInCloudBotMode === true;
  const queryClient = useQueryClient();
  const unoWorkV2 = useFeatureFlag("unoWorkV2");
  const primaryDescriptor = usePrimaryEnvironmentDescriptor();
  const primaryServerConfig = useServerConfig();
  const runtime = useSavedEnvironmentRuntimeStore((state) =>
    environmentId ? state.byId[environmentId] : undefined,
  );
  const handProtocol =
    environmentId && primaryDescriptor?.environmentId === environmentId
      ? (primaryServerConfig?.environment.handProtocol ?? primaryDescriptor.handProtocol ?? null)
      : (runtime?.serverConfig?.environment.handProtocol ??
        runtime?.descriptor?.handProtocol ??
        null);
  const query = useQuery(selfUpdateQueryOptions(environmentId));
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  /** This tab started the update: it reloads by itself when the new version is up. */
  const startedHere = useRef(false);
  const [reloadHeld, setReloadHeld] = useState(false);

  // The "Update now" of a waiting update. Starting one goes through the dialog.
  const mutation = useMutation({
    mutationFn: (when: SelfUpdateWhen) => {
      if (!environmentId) throw new Error("No computer to update.");
      return requestSelfUpdate(environmentId, when);
    },
    onMutate: () => setStartError(null),
    onSuccess: (status: SelfUpdateStatus) => {
      startedHere.current = true;
      queryClient.setQueryData(selfUpdateQueryKey(environmentId), status);
    },
    onError: (error: unknown) => {
      setStartError(
        error instanceof Error && error.message
          ? error.message
          : "Couldn't start the update. Try again in a minute.",
      );
      void queryClient.invalidateQueries({ queryKey: selfUpdateQueryKey(environmentId) });
    },
  });

  const cancelMutation = useMutation({
    mutationFn: () => {
      if (!environmentId) throw new Error("No computer to update.");
      return cancelWaitingSelfUpdate(environmentId);
    },
    onMutate: () => setStartError(null),
    onSuccess: (status: SelfUpdateStatus) => {
      startedHere.current = false;
      queryClient.setQueryData(selfUpdateQueryKey(environmentId), status);
    },
    onError: (error: unknown) => {
      setStartError(
        error instanceof Error && error.message ? error.message : "Couldn't cancel. Try again.",
      );
      void queryClient.invalidateQueries({ queryKey: selfUpdateQueryKey(environmentId) });
    },
  });

  const view = useMemo(
    () =>
      resolveSelfUpdateView({
        status: query.data,
        clientVersion: APP_VERSION,
        now: Date.now(),
        pageLoadedAt: PAGE_LOADED_AT,
        handProtocol,
        cloudBotMode: unoWorkV2,
        offerInCloudBotMode,
      }),
    [handProtocol, offerInCloudBotMode, query.data, unoWorkV2],
  );
  const key = view && "key" in view ? view.key : null;
  const dismissed =
    key !== null && (dismissedKey === key || isSelfUpdateNoticeDismissed(environmentId, key));

  const needsReload = view?.kind === "done" && view.needsReload && !isElectron;
  useEffect(() => {
    if (!needsReload || !startedHere.current) return;
    startedHere.current = false;
    const timer = setTimeout(() => setReloadHeld(!reloadPageByItself()), 1_500);
    return () => clearTimeout(timer);
  }, [needsReload]);

  const dismiss = useCallback(() => {
    if (key === null) return;
    dismissSelfUpdateNotice(environmentId, key);
    setDismissedKey(key);
  }, [environmentId, key]);

  return {
    view,
    dismissed,
    starting: mutation.isPending || cancelMutation.isPending,
    startError,
    askToUpdate: () => setDialogOpen(true),
    updateNow: () => mutation.mutate("now"),
    // Whether anyone works is for the computer to say at this moment: the count
    // here is up to half an hour old, and "now" cuts whoever started since.
    start: () => mutation.mutate("after-agents"),
    cancelWaiting: () => cancelMutation.mutate(),
    dismiss,
    needsReload,
    reloadHeld: needsReload && reloadHeld,
    reload: reloadPage,
    // Mounted only when open. Update is about this computer (and this app);
    // the other computers are one click further, never the default.
    dialog: dialogOpen ? (
      <UpdateEverythingDialog
        open
        onOpenChange={setDialogOpen}
        focusEnvironmentId={environmentId}
      />
    ) : null,
  };
}

interface NoticeParts {
  readonly variant: "info" | "success" | "warning";
  readonly icon: ReactNode;
  readonly title: string;
  readonly description: string;
  readonly actions: ReactNode;
  readonly dismissable: boolean;
}

/** One wording for the banner and the card. */
function noticeParts(update: SelfUpdateController, size: "xs" | "sm"): NoticeParts | null {
  const view = update.view;
  if (!view) return null;
  switch (view.kind) {
    case "available":
      return {
        variant: "info",
        icon: <DownloadIcon />,
        title: COPY.availableTitle,
        description: view.canUpdate ? COPY.availableBody(view.version) : COPY.notOwner,
        actions: view.canUpdate ? (
          <Button size={size} data-testid="self-update-button" onClick={update.askToUpdate}>
            {COPY.update}
          </Button>
        ) : null,
        dismissable: true,
      };
    case "waiting":
      return {
        variant: "info",
        icon: <HourglassIcon />,
        title: COPY.waitingTitle(view.version),
        description:
          update.startError ?? COPY.waitingBody(view.agents, formatClock(view.deadlineAt)),
        actions: view.canUpdate ? (
          <>
            <Button
              size={size}
              variant="ghost"
              data-testid="self-update-cancel-waiting"
              disabled={update.starting}
              onClick={update.cancelWaiting}
            >
              {COPY.cancelWaiting}
            </Button>
            <Button
              size={size}
              variant="outline"
              data-testid="self-update-now"
              disabled={update.starting}
              onClick={update.updateNow}
            >
              {COPY.confirm}
            </Button>
          </>
        ) : null,
        dismissable: false,
      };
    case "updating":
      return {
        variant: "info",
        icon: <Spinner />,
        title: COPY.updatingTitle(view.version),
        description: COPY.updatingBody(view.step),
        actions: null,
        dismissable: false,
      };
    case "done":
      return {
        variant: "success",
        icon: <CircleCheckIcon />,
        title: COPY.doneTitle(view.version),
        description: update.reloadHeld
          ? COPY.doneReloadHeld
          : update.needsReload
            ? COPY.doneReload
            : "",
        actions: update.needsReload ? (
          <Button size={size} variant="outline" onClick={update.reload}>
            {COPY.reload}
          </Button>
        ) : null,
        dismissable: true,
      };
    case "failed":
      return {
        // Calm, not red: nothing is broken — the computer is on the version it had.
        variant: "warning",
        icon: <TriangleAlertIcon />,
        title: COPY.failedTitle,
        description: view.message,
        actions: view.canRetry ? (
          <Button
            size={size}
            variant="outline"
            data-testid="self-update-retry"
            onClick={update.askToUpdate}
          >
            {COPY.tryAgain}
          </Button>
        ) : null,
        dismissable: true,
      };
    case "protocol_incompatible":
      return {
        variant: "warning",
        icon: <TriangleAlertIcon />,
        title: `The computer can't connect (${view.protocol})`,
        description: view.message,
        actions: view.canUpdate ? (
          <Button size={size} variant="outline" onClick={update.askToUpdate}>
            {COPY.update}
          </Button>
        ) : null,
        dismissable: true,
      };
  }
}

/** The banner above the composer; null when there is nothing to say or it was dismissed. */
export function selfUpdateBannerItem(update: SelfUpdateController): ComposerBannerStackItem | null {
  const parts = noticeParts(update, "xs");
  if (!parts || (parts.dismissable && update.dismissed)) return null;
  const key = update.view && "key" in update.view ? update.view.key : "updating";
  return {
    id: `self-update:${key}`,
    variant: parts.variant,
    icon: parts.icon,
    title: parts.title,
    ...(parts.description ? { description: parts.description } : {}),
    ...(parts.actions ? { actions: parts.actions } : {}),
    ...(parts.dismissable
      ? { dismissLabel: "Hide the update notice", onDismiss: update.dismiss }
      : {}),
  };
}

/**
 * The same notice as a card (My Uno, Home). `persistent` keeps "an update is
 * ready" visible even after "Later" on the banner — My Uno is where the person
 * comes back to press it.
 */
export function SelfUpdateCard(props: {
  readonly environmentId: EnvironmentId | null;
  readonly persistent?: boolean;
  readonly className?: string;
}) {
  const update = useSelfUpdate(props.environmentId);
  const parts = noticeParts(update, "sm");
  if (!parts) return null;
  const keepVisible = props.persistent && update.view?.kind === "available";
  if (parts.dismissable && update.dismissed && !keepVisible) return null;
  // "Updated" and "didn't finish" can be closed here too (11.10: the card on
  // Home had no way to go, it stayed for a day). "An update is ready" keeps its
  // place: Later lives on the banner, My Uno is where the person comes back.
  const canDismiss = parts.dismissable && update.view?.kind !== "available";
  return (
    <>
      <Alert variant={parts.variant} className={cn(props.className)} data-testid="self-update-card">
        {parts.icon}
        <AlertTitle>{parts.title}</AlertTitle>
        {parts.description ? <AlertDescription>{parts.description}</AlertDescription> : null}
        {parts.actions || canDismiss ? (
          <AlertAction>
            {parts.actions}
            {canDismiss ? (
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Hide the update notice"
                data-testid="self-update-card-dismiss"
                onClick={update.dismiss}
              >
                <XIcon />
              </Button>
            ) : null}
          </AlertAction>
        ) : null}
      </Alert>
      {update.dialog}
    </>
  );
}
