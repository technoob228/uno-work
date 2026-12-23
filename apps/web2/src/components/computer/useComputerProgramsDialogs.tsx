/**
 * The computer's apps with their two dialogs — an app's settings
 * (`ProgramDialog`, the ⚙) and the App Store (`AppCatalogDialog`) — for every
 * screen that shows the apps: Home (`ComputerView`) and Apps (`/apps`, Work
 * 2.0), so both open the very same dialogs in place instead of one screen
 * sending the person to the other.
 *
 * One set of queries and mutations: the daemon's apps, the store's installed
 * apps and catalog, the apps' cloud folders; start / stop / hide / remove, the
 * AI limit, signed-in links, installs.
 */
import type { EnvironmentId, UnoMachineAppAction } from "@t3tools/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { HardDriveIcon } from "lucide-react";
import { type ReactNode, useCallback, useMemo, useState } from "react";

import { toastManager } from "../ui/toast";
import { AppCatalogDialog } from "./AppCatalogDialog";
import { appPrimaryAction } from "./appPrimaryAction";
import {
  appAiQueryKey,
  appAiQueryOptions,
  appAiUpdate,
  appSignInApi,
  computerAppsQueryOptions,
  computerQueryKeys,
  machineAppActionMutationOptions,
  MACHINE_APPS_ON_SCREEN_MS,
  machineAppsQueryOptions,
  removeStoreAppMutationOptions,
  setAppAiLimitMutationOptions,
} from "./computerQueries";
import { openAppSignedIn } from "./openSignedIn";
import { ProgramDialog, type ProgramRemoveControls } from "./ProgramDialog";
import {
  buildProgramTiles,
  isBrowserOnMachine,
  type ProgramTile,
  removalCloudFiles,
  withAiNotes,
} from "./programModel";
import { useAppInstalls } from "./useAppInstalls";
import { type AppPrimaryRunner, useAppPrimaryAction } from "./useAppPrimaryAction";

export interface ComputerProgramsInput {
  readonly environmentId: EnvironmentId | null;
  /** An Uno cloud computer: the store's apps and catalog are read. */
  readonly hasBox: boolean;
  readonly computerOn: boolean;
  /** The machine's size, for "Fits this computer" in the store; null — unknown. */
  readonly memTotalMb: number | null;
  /** Uno Drive in the store's "Made by Uno"; null — not here. */
  readonly onOpenDrive: (() => void) | null | undefined;
}

export function useComputerProgramsDialogs(input: ComputerProgramsInput) {
  const { environmentId, hasBox, computerOn } = input;
  const queryClient = useQueryClient();
  const machineAppsQuery = useQuery(machineAppsQueryOptions(environmentId, true, MACHINE_APPS_ON_SCREEN_MS));
  const appsQuery = useQuery(computerAppsQueryOptions(environmentId, null, hasBox));
  // Apps' cloud folders (Settings → Apps): only this machine's daemon knows them.
  const appAiQuery = useQuery({
    ...appAiQueryOptions(environmentId, true),
    // Read when the screen opens; Settings → Apps is the one that keeps polling.
    refetchInterval: false,
  });

  const appAction = useMutation(machineAppActionMutationOptions(environmentId, queryClient));
  const removeStoreApp = useMutation(
    removeStoreAppMutationOptions(environmentId, null, queryClient),
  );
  const setAiLimit = useMutation(setAppAiLimitMutationOptions(environmentId, null, queryClient));
  const signIn = appSignInApi(environmentId, null);
  const installs = useAppInstalls({
    environmentId,
    boxId: null,
    inFlight: appsQuery.data?.installed.apps ?? [],
  });
  const primary: AppPrimaryRunner = useAppPrimaryAction({ environmentId, boxId: null });

  const [storeOpen, setStoreOpen] = useState(false);
  const [detailsKey, setDetailsKey] = useState<string | null>(null);

  const browserOnMachine =
    typeof window !== "undefined" && isBrowserOnMachine(window.location.hostname);

  const tiles = useMemo(
    () =>
      withAiNotes(
        buildProgramTiles({
          machineApps: machineAppsQuery.data?.apps ?? [],
          storeApps: appsQuery.data?.installed.apps ?? [],
          installs: installs.installs,
          browserOnMachine,
          computerOn,
        }),
        appAiQuery.data?.apps,
      ),
    [
      appAiQuery.data,
      appsQuery.data,
      browserOnMachine,
      computerOn,
      installs.installs,
      machineAppsQuery.data,
    ],
  );
  const detailsTile = tiles.find((tile) => tile.key === detailsKey) ?? null;
  const catalog = appsQuery.data?.catalog;
  /** The store is there: an Uno cloud computer whose catalog answered with apps. */
  const storeAvailable = hasBox && catalog?.availability === "ok" && catalog.templates.length > 0;

  const { reset: resetAppAction } = appAction;
  const { reset: resetRemoveStoreApp } = removeStoreApp;
  const { reset: resetAiLimit } = setAiLimit;
  const resetTileMutations = useCallback(() => {
    resetAppAction();
    resetRemoveStoreApp();
    resetAiLimit();
  }, [resetAiLimit, resetAppAction, resetRemoveStoreApp]);

  /** An app's settings (⚙), by its tile key. */
  const openDetails = useCallback(
    (key: string) => {
      resetTileMutations();
      setDetailsKey(key);
    },
    [resetTileMutations],
  );

  /**
   * A tile's click is its one primary action (Open / Start / Fix with Uno);
   * with nothing to open, or while it has nothing to do yet (installing,
   * asleep) — its settings (⚙).
   */
  const openTile = (tile: ProgramTile) => {
    const action = appPrimaryAction(tile);
    if (!action.disabled && action.kind !== "settings") {
      primary.run(tile);
      return;
    }
    openDetails(tile.key);
  };

  const deleteAppCloudFiles = (appId: string, name: string) => {
    appAiUpdate(environmentId, { appId, deleteCloudFiles: true })
      .then((overview) => {
        queryClient.setQueryData(appAiQueryKey(environmentId), overview);
        toastManager.add({ type: "success", title: `Deleted ${name}'s files in the cloud` });
      })
      .catch((error: unknown) =>
        toastManager.add({
          type: "error",
          title: `${name} is removed, but its cloud files are still there`,
          description: `${
            error instanceof Error ? error.message : String(error)
          } You can delete them in Files → Cloud storage → apps.`,
        }),
      );
  };

  const removingContainer = appAction.isPending && appAction.variables?.action === "remove";
  const remove: ProgramRemoveControls = {
    pending: removeStoreApp.isPending || removingContainer,
    error:
      removeStoreApp.error instanceof Error
        ? removeStoreApp.error.message
        : appAction.variables?.action === "remove" && appAction.error instanceof Error
          ? appAction.error.message
          : null,
    onReset: () => {
      removeStoreApp.reset();
      if (appAction.variables?.action === "remove") appAction.reset();
    },
    cloudFiles: (removal) => removalCloudFiles(removal, appAiQuery.data?.apps),
    onRemove: (removal, deleteData, deleteCloudFiles, deleteCode) => {
      if (removal.kind === "store") {
        // Asked when the dialog opened; the app's id on this computer.
        const cloudFiles = deleteCloudFiles
          ? removalCloudFiles(removal, appAiQuery.data?.apps)
          : null;
        removeStoreApp.mutate(
          { deploymentId: removal.deploymentId, deleteData },
          {
            onSuccess: () => {
              installs.dismiss(removal.deploymentId);
              setDetailsKey(null);
              // After the app is gone, so it can't write new files meanwhile.
              if (cloudFiles) deleteAppCloudFiles(cloudFiles.appId, removal.name);
            },
          },
        );
        return;
      }
      if (removal.kind === "registered") {
        const cloudFiles = deleteCloudFiles
          ? removalCloudFiles(removal, appAiQuery.data?.apps)
          : null;
        // Removed from a ⋯ menu there is no Details open: name it by its tile, never its id.
        const name =
          detailsTile?.name ??
          tiles.find((tile) => tile.machineApp?.id === removal.appId)?.name ??
          removal.manifestId;
        appAction.mutate(
          { appId: removal.appId, action: "remove", ...(deleteCode ? { deleteCode: true } : {}) },
          {
            onSuccess: () => {
              setDetailsKey(null);
              toastManager.add({
                type: "success",
                title: `Removed ${name}`,
                ...(removal.codeDir && !deleteCode
                  ? { description: `Its code stays in ${removal.codeDir}.` }
                  : {}),
              });
              // After the app is stopped and its token withdrawn, so nothing writes meanwhile.
              if (cloudFiles) deleteAppCloudFiles(cloudFiles.appId, name);
              else void queryClient.invalidateQueries({ queryKey: appAiQueryKey(environmentId) });
            },
          },
        );
        return;
      }
      appAction.mutate(
        { appId: removal.appId, action: "remove" },
        { onSuccess: () => setDetailsKey(null) },
      );
    },
  };

  const invalidateStoreApps = () =>
    void queryClient.invalidateQueries({ queryKey: computerQueryKeys.apps(environmentId, null) });

  const dialogs: ReactNode = (
    <>
      <ProgramDialog
        tile={detailsTile}
        machineApps={machineAppsQuery.data}
        browserOnMachine={browserOnMachine}
        pendingAction={
          appAction.isPending
            ? (appAction.variables?.action ?? null)
            : (null as UnoMachineAppAction | null)
        }
        actionError={
          appAction.error instanceof Error && appAction.variables?.action !== "remove"
            ? appAction.error.message
            : null
        }
        onAction={(appId, action) =>
          appAction.mutate(
            { appId, action },
            // Hidden: it leaves the home screen, and its details with it.
            action === "hide" ? { onSuccess: () => setDetailsKey(null) } : undefined,
          )
        }
        onClose={() => setDetailsKey(null)}
        onPrimaryAction={(tile) => {
          const action = appPrimaryAction(tile);
          // Starting stays on the card, with its progress and any error there.
          if (action.kind === "start" && action.machineAppId !== null) {
            appAction.mutate({ appId: action.machineAppId, action: "start" });
            return;
          }
          primary.run(tile);
          setDetailsKey(null);
        }}
        remove={remove}
        aiLimit={{
          pending: setAiLimit.isPending,
          error: setAiLimit.error instanceof Error ? setAiLimit.error.message : null,
          onSave: (deploymentId, limitUsd) => setAiLimit.mutateAsync({ deploymentId, limitUsd }),
        }}
        signIn={{
          open: (deploymentId, fallbackUrl) =>
            void openAppSignedIn(() => signIn.openLink(deploymentId), fallbackUrl),
          access: signIn.access,
          share: (deploymentId, login) =>
            signIn.share(deploymentId, login).then((r) => {
              invalidateStoreApps();
              return r;
            }),
          unshare: (deploymentId, userId) =>
            signIn.unshare(deploymentId, userId).then((r) => {
              invalidateStoreApps();
              return r;
            }),
        }}
      />

      <AppCatalogDialog
        open={storeOpen}
        onOpenChange={(open) => {
          setStoreOpen(open);
          if (!open) {
            installs.clearStartError();
            installs.clearConfirm();
          }
        }}
        templates={catalog?.templates ?? []}
        categories={catalog?.categories ?? []}
        memTotalMb={input.memTotalMb}
        installedTemplateIds={
          new Set(
            [
              ...installs.installs.map((i) => i.templateId),
              ...(appsQuery.data?.installed.apps ?? []).map((a) => a.templateId),
            ].filter((id): id is string => id !== null),
          )
        }
        starting={installs.starting}
        error={installs.startError}
        computerOn={computerOn}
        onInstall={async (template, settings, options) => {
          if (await installs.install(template, settings, options)) setStoreOpen(false);
        }}
        confirm={installs.confirm}
        onCancelConfirm={installs.clearConfirm}
        appAddresses={
          new Map(
            (appsQuery.data?.installed.apps ?? []).flatMap((a) =>
              a.templateId && a.url ? [[a.templateId, a.url] as const] : [],
            ),
          )
        }
        builtInApps={
          input.onOpenDrive
            ? [
                {
                  id: "uno-drive",
                  name: "Uno Drive",
                  tagline:
                    "Your Cloud storage: find, share and open files from any computer. Send files to the Uno bot in Telegram — they land here, even while your computer sleeps.",
                  icon: (
                    <span className="flex size-12 items-center justify-center rounded-2xl bg-gradient-to-br from-sky-400 to-indigo-600 text-white">
                      <HardDriveIcon className="size-6" />
                    </span>
                  ),
                  onOpen: input.onOpenDrive,
                },
              ]
            : []
        }
      />
    </>
  );

  return {
    tiles,
    catalog,
    storeAvailable,
    machineAppsQuery,
    appsQuery,
    appAction,
    installs,
    primary,
    storeOpen,
    setStoreOpen,
    openDetails,
    openTile,
    /** The tile whose settings are open; null — closed. */
    detailsKey,
    /** Remove's controls, for a "Remove…" outside the settings (an app's ⋯ menu). */
    remove,
    dialogs,
  };
}
