/**
 * Before a panel tab reads a computer's file, makes sure it asks the computer
 * that has it (Misha 17.12: a pinned cloud file opened as "isn't connected"
 * while that cloud computer was up — the pin named this Mac).
 *
 * - The tab's computer is connected and can hold the path → the file as is.
 * - Otherwise the project's copy in the account's cloud, at once: a file opens
 *   with every computer off (Misha 22.12: "why isn't this file visible?").
 * - The cloud has no such file, or is known to be behind a computer that is on →
 *   the likely computers are asked in turn (`fileComputer.logic`); the first
 *   that has the file becomes the tab's computer.
 * - Nobody has it → an honest line naming the computer it belongs to, Retry
 *   (reconnects that computer first) and Wake when it is an asleep cloud one.
 *
 * Once a file showed, it stays: a connection blip never unmounts an editor
 * (the body handles a computer going away by itself).
 *
 * @module components/preview/ComputerFileLocator
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2Icon, PowerIcon } from "lucide-react";
import { lazy, type ReactNode, Suspense, useEffect, useMemo, useState } from "react";

import { fsDocId } from "../../documentBuffer/draftJournal";
import { useDocumentBufferStore } from "../../documentBuffer/documentBufferStore";
import { usePrimaryEnvironmentId } from "../../environments/primary";
import { reconnectSavedEnvironment } from "../../environments/runtime";
import { unoCloudBoxPowerMutationOptions } from "../../lib/workspaceReactQuery";
import {
  type FileComputer,
  fileComputerMissingText,
  placeComputerFile,
} from "../../navigation/fileComputer.logic";
import { findComputerWithFile, useFileComputers } from "../../navigation/useFileComputers";
import { chooseProjectSource, cloudProjectForPath } from "../files2/cloudProjects";
import { cloudTreeQueryOptions, useCloudProjects } from "../files2/useCloudProjects";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { MetadataPlaceholder } from "./PreviewBodyRenderers";
import { type PreviewFile, useOptionalPreviewPaneActions } from "./PreviewPaneContext";

const LazyCloudFileViewer = lazy(() =>
  import("../files2/CloudFileViewer").then((mod) => ({ default: mod.CloudFileViewer })),
);

/** How long to wait for a computer that is still connecting before saying where the file is. */
const CONNECTING_WAIT_MS = 15_000;
/** After Wake: try to reach the computer again at these moments. */
const AFTER_WAKE_RECONNECT_MS = [6_000, 15_000, 30_000] as const;

function Finding() {
  return (
    <div
      className="flex h-full items-center justify-center text-sm text-muted-foreground"
      data-testid="preview-file-locating"
    >
      <Loader2Icon className="mr-2 size-4 animate-spin" />
      Opening the file…
    </div>
  );
}

function reconnect(computer: FileComputer | null): Promise<void> {
  if (!computer || !computer.savedConnection || computer.reachable) {
    return Promise.resolve();
  }
  return reconnectSavedEnvironment(computer.environmentId as EnvironmentId).catch(() => undefined);
}

/**
 * The file's copy in the account's cloud: `place` when it is there, null when it
 * isn't (or the cloud isn't open here), undefined while the answer is on its way.
 */
function useCloudCopy(
  path: string,
  options: { readonly enabled: boolean; readonly computerOn: boolean },
): {
  readonly place: { readonly ref: string; readonly path: string } | null | undefined;
  /** The cloud's copy may be older than what a computer that is on has. */
  readonly behind: boolean;
} {
  const { projects, isPending } = useCloudProjects();
  const place = useMemo(
    () => (projects && path ? cloudProjectForPath(path, projects) : null),
    [path, projects],
  );
  const project = place ? projects?.find((candidate) => candidate.ref === place.ref) : undefined;
  const slash = place ? place.path.lastIndexOf("/") : 0;
  const folder = useQuery({
    ...cloudTreeQueryOptions(
      place?.ref ?? "",
      place?.path.slice(0, slash) || "/",
      project?.head?.version ?? null,
    ),
    enabled: options.enabled && place !== null,
  });
  if (!options.enabled) return { place: null, behind: false };
  if (!place) return { place: isPending ? undefined : null, behind: false };
  const name = place.path.slice(slash + 1);
  const there = folder.data?.entries.some((entry) => entry.name === name && entry.kind === "file");
  return {
    place: folder.isPending ? undefined : there ? place : null,
    behind:
      chooseProjectSource({
        inCloud: true,
        desktop: false,
        localHere: false,
        computerOn: options.computerOn,
        hands: project?.hands ?? [],
      }) === "computer",
  };
}

export function ComputerFileLocator(props: {
  readonly file: PreviewFile;
  readonly environmentId: EnvironmentId;
  readonly render: (environmentId: EnvironmentId) => ReactNode;
}) {
  const { file, environmentId, render } = props;
  const path = file.path ?? "";
  const computers = useFileComputers();
  const actions = useOptionalPreviewPaneActions();
  const queryClient = useQueryClient();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const hasBuffer = useDocumentBufferStore(
    (state) => state.entries[fsDocId(environmentId, path)] !== undefined,
  );

  const placement = useMemo(
    () => placeComputerFile({ path, environmentId, computers }),
    [computers, environmentId, path],
  );
  // A file that showed once (or has an open draft) keeps showing on its computer.
  const key = `${environmentId}\u0000${path}`;
  const [shownKey, setShownKey] = useState<string | null>(null);
  useEffect(() => {
    if (placement.kind === "here") setShownKey(key);
  }, [key, placement.kind]);
  const settled =
    computers.length === 0 || hasBuffer || shownKey === key || placement.kind === "here";

  const [waitedOut, setWaitedOut] = useState(false);
  const waiting = placement.kind === "search" && placement.waiting && !waitedOut;
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setTimeout(() => setWaitedOut(true), CONNECTING_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [waiting]);

  const order = placement.kind === "search" ? placement.order : [];
  const cloud = useCloudCopy(path, { enabled: !settled, computerOn: order.length > 0 || waiting });
  // The copy on screen stays: its computer coming back never swaps an open editor.
  const [cloudShown, setCloudShown] = useState<{
    readonly key: string;
    readonly place: { readonly ref: string; readonly path: string };
  } | null>(null);
  const askComputers = cloud.place === null || cloud.behind;
  const search = useQuery({
    queryKey: ["locateComputerFile", path, order.join(",")] as const,
    queryFn: () => findComputerWithFile(path, order),
    enabled: !settled && askComputers && cloudShown?.key !== key && order.length > 0,
    staleTime: 0,
    gcTime: 0,
    retry: 0,
  });
  const found = settled ? null : (search.data ?? null);
  const asking = search.isFetching || (askComputers && order.length > 0 && search.isPending);
  const cloudNow =
    settled || found || (askComputers && (asking || waiting)) ? null : (cloud.place ?? null);
  useEffect(() => {
    if (cloudNow) setCloudShown({ key, place: cloudNow });
  }, [cloudNow, key]);
  const fromCloud = cloudShown?.key === key ? cloudShown.place : cloudNow;

  // The tab follows the file: its header, pin, share and full screen name the right computer.
  useEffect(() => {
    if (!found || !actions || found === environmentId) return;
    actions.updateFile(file.id, (tab) => ({ ...tab, environmentId: found }));
  }, [actions, environmentId, file.id, found]);

  const wake = useMutation(unoCloudBoxPowerMutationOptions(primaryEnvironmentId, queryClient));
  const [retrying, setRetrying] = useState(false);
  const home = placement.kind === "search" ? placement.home : null;

  if (fromCloud) {
    return (
      <Suspense fallback={<Finding />}>
        <LazyCloudFileViewer cloudRef={fromCloud.ref} path={fromCloud.path} version={null} />
      </Suspense>
    );
  }
  if (settled) return render(environmentId);
  if (found) return render(found);
  if (cloud.place === undefined || waiting || asking) return <Finding />;

  const retry = () => {
    setWaitedOut(false);
    setRetrying(true);
    void reconnect(home)
      .then(() => search.refetch())
      .finally(() => setRetrying(false));
  };
  const canWake = home !== null && home.boxId !== null && !home.reachable;
  const wakeHome = () => {
    if (!home || home.boxId === null) return;
    wake.mutate(
      { boxId: home.boxId, action: "wake" },
      {
        onSuccess: () => {
          for (const delay of AFTER_WAKE_RECONNECT_MS) {
            window.setTimeout(() => void reconnect(home), delay);
          }
        },
        onError: (error) =>
          toastManager.add({
            type: "error",
            title: `Couldn't wake ${home.label}`,
            description: error instanceof Error ? error.message : String(error),
          }),
      },
    );
  };

  return (
    <MetadataPlaceholder
      file={file}
      environmentId={home?.environmentId as EnvironmentId | undefined}
      label={fileComputerMissingText(home)}
      onRetry={retry}
      retrying={retrying || search.isFetching}
      actions={
        canWake ? (
          <Button
            size="sm"
            variant="outline"
            disabled={wake.isPending || wake.isSuccess}
            onClick={wakeHome}
            data-testid="preview-file-wake"
          >
            <PowerIcon className="size-3.5" />
            {wake.isPending || wake.isSuccess ? `Waking ${home.label}…` : `Wake ${home.label}`}
          </Button>
        ) : null
      }
    />
  );
}
