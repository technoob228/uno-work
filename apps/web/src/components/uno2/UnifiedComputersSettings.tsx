/**
 * Work 2.0 Settings → Computers (Pass 4): ONE page for every computer.
 *
 * - All computers: the person's real computers (sandboxes and archived boxes
 *   as one quiet line), each with its real controls — Use, Wake / Sleep
 *   (confirmed), Terminal, Settings for THAT computer, copy ID, disconnect.
 * - One computer (the tab carries its name — never "this" or "selected"
 *   computer, a browser has none): the one in `?machine=` (else the active
 *   one): live load, Boost, Memory / cores, power, sleep and economy, the Uno
 *   account on it, and its deeper pages with the same `?machine=`.
 *
 * Connect computer opens the 1-command `uno-connect` pairing; New cloud
 * computer opens the real create flow.
 *
 * @module components/uno2/UnifiedComputersSettings
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  ArchiveIcon,
  ArrowLeftIcon,
  ChevronRightIcon,
  CloudIcon,
  CopyIcon,
  ExternalLinkIcon,
  FolderKanbanIcon,
  LaptopIcon,
  LockIcon,
  MousePointerClickIcon,
  PlusIcon,
  SettingsIcon,
  ShieldCheckIcon,
  TerminalSquareIcon,
  UnplugIcon,
} from "lucide-react";
import { type ReactNode, useCallback, useMemo, useState } from "react";

import { useChatRequestsHostId } from "../../chatRequests/chatRequestsStore";
import { useMyComputersHostId } from "../../computersLifecycle/useComputers";
import { readEnvironmentApi } from "../../environmentApi";
import { usePrimaryEnvironmentId } from "../../environments/primary";
import { useMachineRows } from "../../hooks/useMachineRows";
import { cn } from "../../lib/utils";
import { useSwitchEnvironment } from "../../hooks/useSwitchEnvironment";
import { unoCloudBoxPowerMutationOptions, workspaceQueryKeys } from "../../lib/workspaceReactQuery";
import { localComputer } from "../../localComputer/localComputerStore";
import { useMyComputers } from "../../localComputer/useMyComputers";
import { isBoxDead } from "../../unoBoxConnect";
import { summarizeComputersForSidebar } from "../../uno2/sidebar2.logic";
import type { ConnectedComputer } from "../../uno2/types";
import { canReadLive } from "../../uno2/computerState.logic";
import { matchWorkComputerPolicy, useWorkComputersPolicy } from "../../uno2/workComputersPolicy";
import { useCloudSessionOn, useInvisibleBaseHost } from "../../uno2/useCloudSession";
import {
  partitionAccountComputers,
  useConnectedComputersSummary,
  useThinHandsStore,
} from "../../uno2/useUno2Computers";
import { AddEnvModal } from "../AddEnvModal";
import { ComputerDetails } from "../computer/home/ComputerPill";
import { useLive } from "../computer/home/ComputersOverview";
import { LoadBars, type LoadReading } from "./ComputerLoadBars";
import { useHomeComputer } from "../computer/home/useHomeComputer";
import { EconomyCard, useComputerEconomy } from "../computer/EconomyControl";
import { useHomeLaunchers } from "../computer/useHomeLaunchers";
import { WhereAgentsRunSection } from "../computersLifecycle/WhereAgentsRun";
import { boxSleepConfirmCopy } from "../machines/boxSleepCopy";
import { ChatRequestsSettingsSection } from "../settings/ChatRequestsSettings";
import { MacBotPolicySection } from "../settings/MacBotPolicySection";
import { MacBotSafetySummary } from "../settings/MacBotSafetySummary";
import { ComputerSidebarSettingsRows } from "../settings/SettingsPanels";
import type { MachineRow } from "../settings/machineRows";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { UnoAgentAccessRow } from "../settings/UnoAgentAccessRow";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Menu, MenuItem, MenuPopup, MenuSeparator } from "../ui/menu";
import { toastManager } from "../ui/toast";
import {
  computerHealth,
  ComputerStateDot,
  copyComputerId,
  describeBackgroundBoxes,
  describeComputer,
  KindIcon,
  UNO_CONSOLE_URL,
} from "./ComputersView";
import { ConnectComputerDialog } from "./ConnectComputerDialog";
import {
  MoreMenuTrigger,
  PrimaryButton,
  QuietButton,
  TextAction,
  Uno2IconTile,
  Uno2Row,
} from "./uno2Layout";
import { ComputerPicker, SegmentedTabs, UnifiedSettingsHeader } from "./unifiedSettingsLayout";
import { useWorkspaceEnvironmentId } from "./WorkspaceComputerControls";

export type ComputersSettingsTab = "all" | "selected";

export function parseComputersSettingsTab(value: unknown): ComputersSettingsTab {
  return value === "selected" ? "selected" : "all";
}

/** The Settings link for one computer: always that computer, by id. */
export function computerSettingsSearch(environmentId: string): {
  readonly tab: "selected";
  readonly machine: string;
} {
  return { tab: "selected", machine: environmentId };
}

/** The control-plane row behind a listed computer (by environment, then by box). */
export function matchMachineRow(
  computer: Pick<ConnectedComputer, "environmentId" | "boxId">,
  rows: ReadonlyArray<MachineRow>,
): MachineRow | null {
  if (computer.environmentId) {
    const byEnvironment = rows.find((row) => row.environmentId === computer.environmentId);
    if (byEnvironment) return byEnvironment;
  }
  if (computer.boxId != null) {
    return rows.find((row) => row.box?.id === computer.boxId) ?? null;
  }
  return null;
}

/** `?machine=` when it names a computer here, else the active one, else the first. */
export function resolveSelectedComputer(
  requested: string | undefined,
  active: string | null,
  computers: ReadonlyArray<{ readonly environmentId: string }>,
): string | null {
  const ids = computers.map((computer) => computer.environmentId);
  if (requested && ids.includes(requested)) return requested;
  if (active && ids.includes(active)) return active;
  return ids[0] ?? null;
}

/** The second tab is named after the computer it shows; this before one is known. */
const ONE_COMPUTER_TAB_FALLBACK = "Computer settings";

export function UnifiedComputersSettings(props: {
  readonly tab: ComputersSettingsTab;
  readonly machine: string | undefined;
  readonly fromBot?: string | undefined;
  readonly fromBotName?: string | undefined;
}) {
  const navigate = useNavigate();
  const [connectOpen, setConnectOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const activeEnvironmentId = useWorkspaceEnvironmentId();
  const rows = useMachineRows();
  // Only real computers with a daemon can be configured one by one.
  const configurable = useMemo(
    () =>
      partitionAccountComputers(rows).computers.flatMap((row) =>
        row.environmentId ? [{ environmentId: row.environmentId as string, row }] : [],
      ),
    [rows],
  );
  const selectedId = resolveSelectedComputer(props.machine, activeEnvironmentId, configurable);
  const selected = configurable.find((entry) => entry.environmentId === selectedId) ?? null;

  const go = useCallback(
    (tab: ComputersSettingsTab, machine?: string | null) =>
      void navigate({
        to: "/settings/computers",
        search: (previous) => ({
          ...previous,
          tab,
          machine: machine === undefined ? previous.machine : (machine ?? undefined),
        }),
        replace: true,
      }),
    [navigate],
  );

  return (
    <SettingsPageContainer>
      {props.fromBot ? (
        <div className="flex items-center" data-testid="computers-back-to-bot">
          <TextAction
            onClick={() =>
              void navigate({
                to: "/bots/$botId/settings",
                params: { botId: props.fromBot! },
                search: { tab: "access" },
              })
            }
            className="gap-1.5 text-xs text-muted-foreground hover:text-foreground"
          >
            <ArrowLeftIcon className="size-3.5" />
            Back to {props.fromBotName ? `${props.fromBotName} settings` : "bot settings"}
          </TextAction>
        </div>
      ) : null}
      <UnifiedSettingsHeader
        testId="settings-computers"
        title="Computers"
        description="Your Mac, servers and cloud computers."
        actions={
          <>
            <QuietButton
              onClick={() => setConnectOpen(true)}
              data-testid="open-connect-computer-btn"
            >
              <PlusIcon />
              Connect computer
            </QuietButton>
            <PrimaryButton
              onClick={() => setCreateOpen(true)}
              data-testid="settings-create-cloud-computer"
            >
              <CloudIcon />
              New cloud computer
            </PrimaryButton>
          </>
        }
      />

      <div className="-mt-2 flex flex-wrap items-center justify-between gap-2">
        <SegmentedTabs
          label="Computers"
          testId="settings-computers-tabs"
          value={props.tab}
          onChange={(tab) => go(tab)}
          tabs={[
            { id: "all", label: "All computers" },
            {
              id: "selected",
              label: (
                <span className="max-w-40 truncate">
                  {selected?.row.label ?? ONE_COMPUTER_TAB_FALLBACK}
                </span>
              ),
            },
          ]}
        />
        {props.tab === "selected" ? (
          <ComputerPicker
            computers={configurable.map((entry) => ({
              environmentId: entry.environmentId,
              label: entry.row.label,
            }))}
            value={selectedId}
            onChange={(machine) => go("selected", machine)}
            testId="settings-computers-picker"
          />
        ) : null}
      </div>

      {props.tab === "all" ? (
        <>
          <AllComputers
            rows={rows}
            activeEnvironmentId={activeEnvironmentId}
            onOpenSettings={(environmentId) => go("selected", environmentId)}
          />
          <SidebarOptions />
        </>
      ) : selected ? (
        <SelectedComputer
          key={selected.environmentId}
          environmentId={selected.environmentId as EnvironmentId}
          row={selected.row}
        />
      ) : (
        <SettingsSection title={ONE_COMPUTER_TAB_FALLBACK}>
          <SettingsRow
            title="No computer to configure yet"
            description="Connect a computer or create a cloud computer, and its settings show here."
          />
        </SettingsSection>
      )}

      <ConnectComputerDialog open={connectOpen} onOpenChange={setConnectOpen} />
      <AddEnvModal open={createOpen} initialStep="uno" onOpenChange={setCreateOpen} />
    </SettingsPageContainer>
  );
}

/**
 * How several computers show up in the sidebar (a space each, chats from all,
 * group by computer) — folded: moved here from App → General, where the
 * account's look shouldn't start with computers.
 */
function SidebarOptions() {
  const [open, setOpen] = useState(false);
  return (
    <section className="flex flex-col gap-4" data-testid="settings-computers-sidebar">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        data-testid="settings-computers-sidebar-toggle"
        className="inline-flex w-fit cursor-pointer items-center gap-1 px-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
      >
        <ChevronRightIcon className={cn("size-3.5 transition-transform", open && "rotate-90")} />
        Sidebar options
      </button>
      {open ? (
        <SettingsSection title="Several computers in the sidebar">
          <ComputerSidebarSettingsRows />
        </SettingsSection>
      ) : null}
    </section>
  );
}

// ── All computers ────────────────────────────────────────────────────────────

function AllComputers(props: {
  readonly rows: ReadonlyArray<MachineRow>;
  readonly activeEnvironmentId: EnvironmentId | null;
  readonly onOpenSettings: (environmentId: string) => void;
}) {
  const queryClient = useQueryClient();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { computers, ephemeralRunningCount, archivedCount } = useConnectedComputersSummary();
  const background = describeBackgroundBoxes({ ephemeralRunningCount, archivedCount });
  const isBaseHost = useInvisibleBaseHost();
  // On the new way the AI sign-in place is never a computer: nothing to explain.
  const cloudSessionOn = useCloudSessionOn();
  const visibleComputers = useMemo(
    () => computers.filter((entry) => !isBaseHost(entry)),
    [computers, isBaseHost],
  );
  const hiddenBaseHostCount = cloudSessionOn ? 0 : computers.length - visibleComputers.length;
  const ordered = useMemo(
    () => summarizeComputersForSidebar(visibleComputers).ordered,
    [visibleComputers],
  );
  const removeHand = useThinHandsStore((state) => state.removeHand);
  const switchEnvironment = useSwitchEnvironment();
  // Your own Mac or PC (the local connector, moved here from Connectors 14.12):
  // its rows are in the list above; this opens the same Connect dialog.
  const myComputers = useMyComputers(useMyComputersHostId());
  const boxPower = useMutation(unoCloudBoxPowerMutationOptions(primaryEnvironmentId, queryClient));
  const [sleepTarget, setSleepTarget] = useState<MachineRow | null>(null);

  // Wake / sleep answer before the box has changed: follow it for a little
  // while (as Settings → All computers in v1) so the row turns by itself.
  const followPowerChange = useCallback(() => {
    if (!primaryEnvironmentId) return;
    const refreshNow = async () => {
      const api = readEnvironmentApi(primaryEnvironmentId);
      if (!api) return;
      const next = await api.unoCloud.getState({ refresh: true }).catch(() => null);
      if (next) queryClient.setQueryData(workspaceQueryKeys.unoCloud(primaryEnvironmentId), next);
    };
    for (const delayMs of [2_000, 5_000, 9_000, 15_000, 25_000]) {
      setTimeout(() => void refreshNow(), delayMs);
    }
  }, [primaryEnvironmentId, queryClient]);

  const power = useCallback(
    (row: MachineRow, action: "wake" | "sleep") => {
      if (!row.box) return;
      boxPower.mutate(
        { boxId: row.box.id, action },
        {
          onSettled: followPowerChange,
          onError: (error) =>
            toastManager.add({
              type: "error",
              title:
                action === "wake" ? `Couldn't wake ${row.label}` : `Couldn't sleep ${row.label}`,
              description: error instanceof Error ? error.message : String(error),
            }),
        },
      );
    },
    [boxPower, followPowerChange],
  );
  const pendingBoxId = boxPower.isPending ? (boxPower.variables?.boxId ?? null) : null;
  const sleepCopy = sleepTarget
    ? boxSleepConfirmCopy({
        label: sleepTarget.label,
        isThisScreen: sleepTarget.isPrimary,
        isConnectedHere: sleepTarget.isSavedConnection,
      })
    : null;

  return (
    <div className="flex flex-col gap-2.5">
      <div
        className="overflow-hidden rounded-xl border border-border bg-card divide-y divide-border"
        data-testid="settings-computers-list"
      >
        {ordered.length === 0 ? (
          <Uno2Row
            title="No computers yet"
            description="Connect a Mac or any server with one command."
          />
        ) : (
          ordered.map((computer) => (
            <ComputerListRow
              key={computer.id}
              computer={computer}
              row={matchMachineRow(computer, props.rows)}
              active={
                computer.environmentId != null &&
                computer.environmentId === props.activeEnvironmentId
              }
              powerPending={
                pendingBoxId !== null &&
                matchMachineRow(computer, props.rows)?.box?.id === pendingBoxId
              }
              onUse={(environmentId) => switchEnvironment(environmentId)}
              onWake={(row) => power(row, "wake")}
              onSleep={(row) => setSleepTarget(row)}
              onOpenSettings={props.onOpenSettings}
              onDisconnect={
                computer.source === "thin-connect"
                  ? () => {
                      removeHand(computer.id);
                      toastManager.add({ type: "info", title: `${computer.name} disconnected` });
                    }
                  : undefined
              }
            />
          ))
        )}
      </div>

      {myComputers.enabled ? (
        <div className="px-1">
          <TextAction
            onClick={localComputer.openConnect}
            data-testid="settings-connect-own-computer"
          >
            <LaptopIcon />
            Connect your own Mac or PC
          </TextAction>
        </div>
      ) : null}

      {background ? (
        <p className="px-1 text-xs text-muted-foreground" data-testid="computers-background-boxes">
          {background} ·{" "}
          <a
            href={UNO_CONSOLE_URL}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 underline-offset-2 transition-colors hover:text-foreground hover:underline"
          >
            Manage in Uno Console
            <ExternalLinkIcon className="size-3" aria-hidden />
          </a>
        </p>
      ) : null}

      {hiddenBaseHostCount > 0 ? (
        <p className="px-1 text-xs text-muted-foreground">
          Your AI sign-ins are kept in Uno cloud on their own (Settings → AI).
        </p>
      ) : null}

      <AlertDialog
        open={sleepTarget !== null}
        onOpenChange={(open) => {
          if (!open) setSleepTarget(null);
        }}
      >
        <AlertDialogPopup data-testid="box-sleep-confirm">
          {sleepTarget && sleepCopy ? (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>{sleepCopy.title}</AlertDialogTitle>
                <AlertDialogDescription>{sleepCopy.body}</AlertDialogDescription>
                {sleepCopy.warning ? (
                  <p className="rounded-lg border border-border px-3 py-2 text-sm text-foreground">
                    {sleepCopy.warning}
                  </p>
                ) : null}
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogClose render={<QuietButton />}>Cancel</AlertDialogClose>
                <PrimaryButton
                  data-testid="box-sleep-confirm-btn"
                  onClick={() => {
                    power(sleepTarget, "sleep");
                    setSleepTarget(null);
                  }}
                >
                  {sleepCopy.confirm}
                </PrimaryButton>
              </AlertDialogFooter>
            </>
          ) : null}
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}

const ICON_BUTTON_CLASS =
  "inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-border bg-background text-foreground/75 transition-colors hover:bg-muted/50 hover:text-foreground [&_svg]:size-3.5";

type ComputerListRowProps = {
  readonly computer: ConnectedComputer;
  readonly row: MachineRow | null;
  readonly active: boolean;
  readonly powerPending: boolean;
  readonly onUse: (environmentId: EnvironmentId) => void;
  readonly onWake: (row: MachineRow) => void;
  readonly onSleep: (row: MachineRow) => void;
  readonly onOpenSettings: (environmentId: string) => void;
  readonly onDisconnect: (() => void) | undefined;
};

/** A computer whose readings Uno Work sees: the same strain as Home's Resources. */
function LiveComputerListRow(props: ComputerListRowProps) {
  const live = useLive(props.computer.environmentId as EnvironmentId);
  return (
    <ComputerListRowView
      {...props}
      strained={live.strained}
      load={
        live.up
          ? [
              { label: "CPU", pct: live.cpu },
              { label: "Memory", pct: live.mem },
            ]
          : []
      }
    />
  );
}

function ComputerListRow(props: ComputerListRowProps) {
  return canReadLive(props.computer) ? (
    <LiveComputerListRow {...props} />
  ) : (
    <ComputerListRowView {...props} strained={null} load={[]} />
  );
}

function ComputerListRowView(
  props: ComputerListRowProps & {
    readonly strained: "disk" | "memory" | "cpu" | null;
    /** CPU and Memory as the computer reports them (none — no bars). */
    readonly load: ReadonlyArray<LoadReading>;
  },
) {
  const { computer, row } = props;
  const { state, needsUpdate } = computerHealth(computer, props.strained);
  const environmentId = (computer.environmentId ?? row?.environmentId ?? null) as
    | EnvironmentId
    | null;
  const online = computer.status === "online";
  const box = row?.box && !isBoxDead(row.box.status) ? row : null;
  const boxAwake = box?.status === "online";
  const boxAsleep = box !== null && (box.status === "sleeping" || box.status === "offline");

  return (
    <Uno2Row
      testId={`computer-hand-${computer.id}`}
      className={
        environmentId ? "cursor-pointer transition-colors hover:bg-muted/40" : undefined
      }
      onClick={
        environmentId
          ? (event) => {
              if (
                (event.target as HTMLElement | null)?.closest(
                  'button, a, input, [role="menuitem"], [role="menu"]',
                )
              ) {
                return;
              }
              props.onOpenSettings(environmentId);
            }
          : undefined
      }
      leading={
        <Uno2IconTile>
          <KindIcon kind={computer.kind} />
        </Uno2IconTile>
      }
      title={
        <span className="inline-flex items-center gap-2">
          {computer.name}
          <ComputerStateDot state={state} />
        </span>
      }
      description={
        <>
          {describeComputer(computer, needsUpdate, props.strained)}
          {props.active ? <span className="text-muted-foreground/70"> · Active</span> : null}
        </>
      }
      trailing={
        <>
          <LoadBars readings={props.load} className="me-2 max-sm:hidden" />
          {/* A fixed slot for Wake/Sleep and Terminal: the load bars line up row to row. */}
          <span className="flex items-center justify-end gap-2 sm:w-[7.5rem]">
            {box && boxAsleep ? (
              <QuietButton
                data-testid={`computer-wake-${computer.id}`}
                disabled={props.powerPending}
                onClick={() => props.onWake(box)}
              >
                {props.powerPending ? "Waking…" : "Wake"}
              </QuietButton>
            ) : box && boxAwake ? (
              <QuietButton
                data-testid={`computer-sleep-${computer.id}`}
                disabled={props.powerPending}
                onClick={() => props.onSleep(box)}
              >
                {props.powerPending ? "Sleeping…" : "Sleep"}
              </QuietButton>
            ) : null}
            {environmentId && online ? (
              <TerminalIconButton environmentId={environmentId} computerName={computer.name} />
            ) : null}
          </span>
          {/* At most two buttons in sight (Wake/Sleep, Terminal); the rest in ···. */}
          <Menu>
            <MoreMenuTrigger label={`${computer.name} options`} />
            <MenuPopup align="end" side="bottom" className="min-w-48">
              {environmentId && online && !props.active ? (
                <MenuItem
                  data-testid={`computer-use-${computer.id}`}
                  onClick={() => props.onUse(environmentId)}
                >
                  <MousePointerClickIcon />
                  Work on {computer.name}
                </MenuItem>
              ) : null}
              {environmentId ? (
                <MenuItem
                  data-testid={`computer-settings-${computer.id}`}
                  onClick={() => props.onOpenSettings(environmentId)}
                >
                  <SettingsIcon />
                  Settings
                </MenuItem>
              ) : null}
              <MenuItem onClick={() => void copyComputerId(computer)}>
                <CopyIcon />
                Copy computer ID
              </MenuItem>
              {props.onDisconnect ? (
                <>
                  <MenuSeparator />
                  <MenuItem variant="destructive" onClick={props.onDisconnect}>
                    <UnplugIcon />
                    Disconnect
                  </MenuItem>
                </>
              ) : null}
            </MenuPopup>
          </Menu>
          {environmentId ? (
            <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground/60" aria-hidden />
          ) : null}
        </>
      }
    />
  );
}

/** A Terminal on that very computer (a chat in its home folder, terminal open). */
function TerminalIconButton(props: {
  readonly environmentId: EnvironmentId;
  readonly computerName: string;
}) {
  const launchers = useHomeLaunchers(props.environmentId);
  return (
    <button
      type="button"
      className={ICON_BUTTON_CLASS}
      aria-label={`Terminal on ${props.computerName}`}
      title="Terminal"
      data-testid={`computer-terminal-${props.environmentId}`}
      onClick={() => void launchers.openTerminal()}
    >
      <TerminalSquareIcon />
    </button>
  );
}

// ── Selected computer ────────────────────────────────────────────────────────

function SelectedComputer(props: {
  readonly environmentId: EnvironmentId;
  readonly row: MachineRow;
}) {
  const navigate = useNavigate();
  const { environmentId, row } = props;
  const label = row.label;
  const isCloud = row.kind === "uno_box";
  const home = useHomeComputer({
    environmentId,
    boxId: null,
    onOpenLook: (look) => void navigate({ to: "/computer", search: { look } }),
  });
  const { economy } = useComputerEconomy(environmentId, null);
  const localRequestsHostId = useChatRequestsHostId();
  const showsLocalBotSwitch =
    !isCloud && Boolean(localRequestsHostId) && environmentId === localRequestsHostId;
  const connectedSummary = useConnectedComputersSummary();
  const workComputersPolicy = useWorkComputersPolicy(!isCloud);
  const matchedConnected = connectedSummary.computers.find(
    (computer) => computer.id === environmentId || computer.aliasIds?.includes(environmentId),
  );
  const matchedPolicy = !isCloud
    ? matchWorkComputerPolicy(workComputersPolicy.computers, {
        id: environmentId,
        helperComputerId: matchedConnected?.helperComputerId ?? null,
        aliasIds: matchedConnected?.aliasIds ?? [],
        name: label,
      })
    : null;
  const machine = { machine: environmentId as string };

  return (
    <div className="flex flex-col gap-8" data-testid="settings-selected-computer">
      <SettingsSection title={label}>
        <div className="px-4 py-4 sm:px-5">
          {home.homeComputer ? (
            <ComputerDetails computer={home.homeComputer} />
          ) : (
            <p className="text-sm text-muted-foreground">
              {home.stateQuery.isError ? `${label} didn't answer just now.` : `Reading ${label}…`}
            </p>
          )}
        </div>
      </SettingsSection>
      {home.dialogs}

      <SettingsSection title="Sleep and economy">
        {economy ? (
          <EconomyCard
            environmentId={environmentId}
            boxId={null}
            className="border-0 bg-transparent"
          />
        ) : (
          <SettingsRow
            title="Sleep and economy"
            description={
              isCloud
                ? `Not offered on ${label}'s plan.`
                : "Sleep and economy are for Uno cloud computers. This one is yours to switch off."
            }
          />
        )}
      </SettingsSection>

      <WhereAgentsRunSection />

      <SettingsSection title={`Uno account on ${label}`}>
        <UnoAgentAccessRow environmentId={environmentId} computerLabel={label} />
      </SettingsSection>

      <ChatRequestsSettingsSection environmentId={environmentId} isCloud={isCloud} />
      {!isCloud && matchedPolicy ? (
        <MacBotPolicySection
          record={matchedPolicy}
          label={label}
          foldersOnly={showsLocalBotSwitch}
        />
      ) : !isCloud && !showsLocalBotSwitch ? (
        <SettingsSection title={`Bot access on ${label}`}>
          <SettingsRow
            title={`Local bot-access switch on ${label}`}
            description={`Bot access is controlled directly on ${label} in Uno Work Desktop (off by default). Turning it off there stops active commands immediately; each bot also needs its own opt-in in Bot Settings → Access → Computers.`}
          />
          <MacBotSafetySummary testId="remote-mac-bot-safety-summary" />
        </SettingsSection>
      ) : null}

      <SettingsSection title={`More for ${label}`}>
        <MoreLink
          icon={<FolderKanbanIcon />}
          title="Projects"
          testId="selected-computer-projects"
          onClick={() => void navigate({ to: "/settings/projects", search: machine })}
        />
        <MoreLink
          icon={<LockIcon />}
          title="Security"
          testId="selected-computer-security"
          onClick={() => void navigate({ to: "/settings/security", search: machine })}
        />
        {isCloud ? (
          <MoreLink
            icon={<ShieldCheckIcon />}
            title="Cloud permissions"
            testId="selected-computer-cloud-permissions"
            onClick={() => void navigate({ to: "/settings/computer-access" })}
          />
        ) : null}
        <MoreLink
          icon={<ArchiveIcon />}
          title="Archived chats"
          testId="selected-computer-archived"
          onClick={() =>
            void navigate({
              to: "/settings/environment/$environmentId/archived",
              params: { environmentId },
            })
          }
        />
      </SettingsSection>
    </div>
  );
}

function MoreLink(props: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly testId: string;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      data-testid={props.testId}
      onClick={props.onClick}
      className="flex w-full cursor-pointer items-center gap-3 border-t border-border/60 px-4 py-3 text-left text-[13px] font-medium transition-colors first:border-t-0 hover:bg-accent/40 sm:px-5"
    >
      <span className="text-muted-foreground [&_svg]:size-4">{props.icon}</span>
      {props.title}
    </button>
  );
}
