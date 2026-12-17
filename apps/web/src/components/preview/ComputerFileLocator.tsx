/**
 * Before a panel tab reads a computer's file, makes sure it asks the computer
 * that has it (Misha 17.12: a pinned cloud file opened as "isn't connected"
 * while that cloud computer was up — the pin named this Mac).
 *
 * - The tab's computer is connected and can hold the path → the file as is.
 * - Otherwise the likely computers are asked in turn (`fileComputer.logic`);
 *   the first that has the file becomes the tab's computer.
 * - None has it → an honest line naming the computer it belongs to, Retry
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
import { type ReactNode, useEffect, useMemo, useState } from "react";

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
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { MetadataPlaceholder } from "./PreviewBodyRenderers";
import { type PreviewFile, useOptionalPreviewPaneActions } from "./PreviewPaneContext";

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
  const search = useQuery({
    queryKey: ["locateComputerFile", path, order.join(",")] as const,
    queryFn: () => findComputerWithFile(path, order),
    enabled: !settled && order.length > 0,
    staleTime: 0,
    gcTime: 0,
    retry: 0,
  });
  const found = settled ? null : (search.data ?? null);

  // The tab follows the file: its header, pin, share and full screen name the right computer.
  useEffect(() => {
    if (!found || !actions || found === environmentId) return;
    actions.updateFile(file.id, (tab) => ({ ...tab, environmentId: found }));
  }, [actions, environmentId, file.id, found]);

  const wake = useMutation(unoCloudBoxPowerMutationOptions(primaryEnvironmentId, queryClient));
  const [retrying, setRetrying] = useState(false);
  const home = placement.kind === "search" ? placement.home : null;

  if (settled) return render(environmentId);
  if (found) return render(found);
  if (waiting || search.isFetching || (order.length > 0 && search.isPending)) return <Finding />;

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
