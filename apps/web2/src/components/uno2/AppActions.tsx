/**
 * An app's ⋯ in Work 2.0 (Misha 14.12 about the sidebar's apps: "с ними
 * ничего нельзя сделать, их нельзя ни удалить, ничего"): Open · Stop / Start
 * · Hide · Details… · Remove…, the same on the sidebar's Apps and on the
 * Launchpad tiles. Hide / Hidden apps / Show again are the same words on both.
 *
 * Details and Remove are v1's own dialogs (`ProgramDialog`,
 * `RemoveProgramDialog`) through `useComputerProgramsDialogs` — for the app's
 * own computer, which may not be the one on screen: `AppDialogsHost` mounts
 * that computer's dialogs only while one of them is open.
 *
 * @module components/uno2/AppActions
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { useQuery } from "@tanstack/react-query";
import {
  EyeOffIcon,
  ExternalLinkIcon,
  MoreHorizontalIcon,
  PinIcon,
  PinOffIcon,
  PlayIcon,
  SlidersHorizontalIcon,
  SquareIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { cn } from "../../lib/utils";
import { computerPowerState } from "../computer/computerFormat";
import { computerStateQueryOptions } from "../computer/computerQueries";
import { programRemoval, type ProgramTile } from "../computer/programModel";
import { RemoveProgramDialog } from "../computer/RemoveProgramDialog";
import { useComputerProgramsDialogs } from "../computer/useComputerProgramsDialogs";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";

// ── The menu ─────────────────────────────────────────────────────────────────

export interface AppMenuActions {
  /** Open it (in the panel or a tab); null — nothing to open right now. */
  readonly onOpen: (() => void) | null;
  /** Pin or unpin the app's icon in the sidebar's top bar; null/omitted when unavailable. */
  readonly pin?: {
    readonly pinned: boolean;
    readonly onToggle: () => void;
  } | null;
  /** Stop a running app, start a stopped one; null — this app can't be. */
  readonly power: {
    readonly running: boolean;
    readonly busy: boolean;
    readonly onToggle: () => void;
  } | null;
  /** The sidebar only: hide it (it keeps running; Apps lists it under Hidden apps). */
  readonly onHide: (() => void) | null;
  /** v1 `ProgramDialog`: address, sign-in, AI limit, internet, Remove. */
  readonly onDetails: () => void;
  /** v1 `RemoveProgramDialog`; null — this app has no Remove. */
  readonly onRemove: (() => void) | null;
}

/** Which items a menu shows, in order (unit-tested, so the menu never grows by accident). */
export function appMenuItems(actions: AppMenuActions): ReadonlyArray<string> {
  return [
    actions.onOpen ? "Open" : null,
    actions.pin ? (actions.pin.pinned ? "Unpin from top bar" : "Pin to top bar") : null,
    actions.power ? (actions.power.running ? "Stop" : "Start") : null,
    actions.onHide ? "Hide" : null,
    "Details…",
    actions.onRemove ? "Remove…" : null,
  ].filter((item): item is string => item !== null);
}

export function AppActionsMenu(props: {
  readonly name: string;
  readonly actions: AppMenuActions;
  /** The trigger's placement and show-on-hover classes. */
  readonly className?: string;
  readonly testId?: string;
}) {
  const { actions } = props;
  return (
    <Menu>
      <MenuTrigger
        aria-label={`${props.name} options`}
        data-testid={props.testId}
        onClick={(event) => event.stopPropagation()}
        className={cn(
          "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground data-[popup-open]:bg-accent data-[popup-open]:opacity-100",
          props.className,
        )}
      >
        <MoreHorizontalIcon className="size-3.5" />
      </MenuTrigger>
      <MenuPopup align="end" side="bottom" className="min-w-48">
        {actions.onOpen ? (
          <MenuItem onClick={actions.onOpen}>
            <ExternalLinkIcon />
            Open
          </MenuItem>
        ) : null}
        {actions.pin ? (
          <MenuItem onClick={actions.pin.onToggle}>
            {actions.pin.pinned ? <PinOffIcon /> : <PinIcon />}
            {actions.pin.pinned ? "Unpin from top bar" : "Pin to top bar"}
          </MenuItem>
        ) : null}
        {actions.power ? (
          <MenuItem disabled={actions.power.busy} onClick={actions.power.onToggle}>
            {actions.power.running ? <SquareIcon /> : <PlayIcon />}
            {actions.power.running ? "Stop" : "Start"}
          </MenuItem>
        ) : null}
        {actions.onHide ? (
          <MenuItem onClick={actions.onHide}>
            <EyeOffIcon />
            Hide
          </MenuItem>
        ) : null}
        <MenuItem onClick={actions.onDetails}>
          <SlidersHorizontalIcon />
          Details…
        </MenuItem>
        {actions.onRemove ? (
          <>
            <MenuSeparator />
            <MenuItem variant="destructive" onClick={actions.onRemove}>
              <Trash2Icon />
              Remove…
            </MenuItem>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

/**
 * A Launchpad tile's ⋯: Open when it has an address, Stop / Start when the
 * computer can, Details… always, Remove… when v1 has a Remove for it.
 */
export function programTileActions(
  tile: ProgramTile,
  handlers: {
    readonly open: (tile: ProgramTile) => void;
    readonly pin?: (tile: ProgramTile) => { readonly pinned: boolean; readonly onToggle: () => void } | null;
    readonly power: (appId: string, action: "start" | "stop") => void;
    readonly busy: boolean;
    readonly details: (tile: ProgramTile) => void;
    readonly remove: (tile: ProgramTile) => void;
  },
): AppMenuActions {
  const app = tile.machineApp;
  const running = tile.status === "running";
  const canPower =
    app !== null && ((running && app.canStop) || (tile.status === "stopped" && app.canStart));
  return {
    onOpen: tile.openUrl ? () => handlers.open(tile) : null,
    pin: handlers.pin ? handlers.pin(tile) : null,
    power:
      canPower && app
        ? {
            running,
            busy: handlers.busy,
            onToggle: () => handlers.power(app.id, running ? "stop" : "start"),
          }
        : null,
    onHide: null,
    onDetails: () => handlers.details(tile),
    onRemove: programRemoval(tile) !== null ? () => handlers.remove(tile) : null,
  };
}

// ── One computer's apps with their dialogs ───────────────────────────────────

/**
 * `useComputerProgramsDialogs` for any connected computer, with what it needs
 * to know about it (an Uno cloud computer: the store's apps; on or asleep).
 * `onOpenDrive`: Uno Drive in the store, offered only with the account linked.
 */
export function useComputerPrograms(
  environmentId: EnvironmentId | null,
  onOpenDrive: (() => void) | null = null,
) {
  const stateQuery = useQuery(computerStateQueryOptions(environmentId, null));
  const box = stateQuery.data?.box ?? null;
  const hasBox = box !== null;
  const linked = stateQuery.data?.linked === true;
  const programs = useComputerProgramsDialogs({
    environmentId,
    hasBox,
    computerOn: box ? computerPowerState(box.status) === "on" : true,
    memTotalMb: box?.ramMb || null,
    onOpenDrive: linked ? onOpenDrive : null,
  });
  return { ...programs, stateQuery, hasBox, linked };
}

/** The tile of a computer's app by its id there (a store app's tile may carry another key). */
export function findAppTile(tiles: ReadonlyArray<ProgramTile>, appId: string): ProgramTile | null {
  return (
    tiles.find((tile) => tile.key === appId) ??
    tiles.find((tile) => tile.machineApp?.id === appId) ??
    null
  );
}

export interface AppDialogRequest {
  readonly environmentId: EnvironmentId;
  readonly appId: string;
  readonly intent: "details" | "remove";
}

/** Details or Remove of an app on any connected computer; nothing while closed. */
export function AppDialogsHost(props: {
  readonly request: AppDialogRequest | null;
  readonly onDone: () => void;
}) {
  const { request } = props;
  if (!request) return null;
  return (
    <AppDialogsFor
      key={`${request.environmentId}:${request.appId}:${request.intent}`}
      request={request}
      onDone={props.onDone}
    />
  );
}

function AppDialogsFor(props: { readonly request: AppDialogRequest; readonly onDone: () => void }) {
  const { request, onDone } = props;
  const programs = useComputerPrograms(request.environmentId);
  const { openDetails, detailsKey, remove } = programs;
  const tile = findAppTile(programs.tiles, request.appId);
  const loaded =
    programs.machineAppsQuery.isFetched && (!programs.hasBox || programs.appsQuery.isFetched);

  const removal = tile ? programRemoval(tile) : null;
  const cantRemove = request.intent === "remove" && tile !== null && removal === null;

  // Once the app was found, its going away is the removal itself (or another
  // window's): close quietly — never a second, alarming "isn't there" toast.
  const seenTile = useRef(false);
  if (tile) seenTile.current = true;
  // The app isn't there (anymore), or has no Remove: say so instead of a dialog that never opens.
  useEffect(() => {
    if (!loaded || (tile && !cantRemove)) return;
    if (!tile && seenTile.current) {
      onDone();
      return;
    }
    toastManager.add({
      type: "info",
      title: tile
        ? `${tile.name} can't be removed from here`
        : "That app isn't on the computer anymore",
      ...(tile ? { description: "Its Details say what it is and how to stop it." } : {}),
    });
    onDone();
  }, [cantRemove, loaded, onDone, tile]);

  // Details: open once the tile is known; done when the person closes it.
  const [opened, setOpened] = useState(false);
  const tileKey = tile?.key ?? null;
  useEffect(() => {
    if (request.intent !== "details" || tileKey === null || opened) return;
    openDetails(tileKey);
  }, [openDetails, opened, request.intent, tileKey]);
  useEffect(() => {
    if (detailsKey !== null) setOpened(true);
    else if (opened) onDone();
  }, [detailsKey, onDone, opened]);

  // Remove: done once the removal went through.
  const wasPending = useRef(false);
  useEffect(() => {
    if (remove.pending) {
      wasPending.current = true;
      return;
    }
    if (!wasPending.current) return;
    wasPending.current = false;
    if (remove.error === null) onDone();
  }, [onDone, remove.error, remove.pending]);

  if (request.intent === "details") return <>{programs.dialogs}</>;
  return (
    <RemoveProgramDialog
      open={removal !== null}
      name={tile?.name ?? ""}
      removal={removal}
      cloudFiles={removal ? (remove.cloudFiles?.(removal) ?? null) : null}
      pending={remove.pending}
      error={remove.error}
      onOpenChange={(open) => {
        if (!open) {
          remove.onReset();
          onDone();
        }
      }}
      onConfirm={(deleteData, deleteCloudFiles, deleteCode) => {
        if (removal) remove.onRemove(removal, deleteData, deleteCloudFiles, deleteCode);
      }}
    />
  );
}
