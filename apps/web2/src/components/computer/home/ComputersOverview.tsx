/**
 * Several computers (Misha 28.10 picked variant C; spaces as an option in
 * Settings — see spaces.ts; the spaces rail reuses useLive, dotClass… from here).
 *
 * Variant C of several computers (Misha 28.10): no "current computer" in the
 * header — the top-right chip shows every computer at once (on Home a status
 * dot each, Misha 01.11: a kind, a name and a bar per computer was too much),
 * and its menu is "Your computers": a row
 * per computer with the status in words, live CPU / memory / disk and what it
 * is doing; a row opens into that computer's details (the old menu, for the
 * page's own computer). Misha: "they keep falling off" — the link is said
 * plainly per computer (Reconnecting…, Not reachable, Asleep) with how often
 * it dropped lately.
 *
 * With one computer the old chip stays (ComputerPill decides).
 */
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useQuery } from "@tanstack/react-query";
import { useShallow } from "zustand/react/shallow";
import { useNavigate } from "@tanstack/react-router";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CloudIcon,
  CpuIcon,
  HardDriveIcon,
  LaptopIcon,
  LayoutGridIcon,
  Loader2Icon,
  MemoryStickIcon,
  PlusIcon,
  TriangleAlertIcon,
} from "lucide-react";
import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import { cn } from "~/lib/utils";
import { useComputersLifecycleOn } from "../../../computersLifecycle/flag";
import { useOwnComputers } from "../../../computersLifecycle/useComputers";
import { useMachineRows } from "../../../hooks/useMachineRows";
import { CloudComputerActions, OwnComputerRow } from "../../computersLifecycle/ComputerActions";
import { usePrimaryEnvironmentId } from "../../../environments/primary/context";
import { useSpaceScope, useSwitchSpace } from "../../../spaces";
import { selectEnvironmentState, useStore } from "../../../store";
import { useSidebarDComputers } from "../../sidebar/SidebarDComputers";
import type { SidebarDComputer } from "../../sidebar/sidebarDView.logic";
import { ComputerSwitcherDialogs } from "../../computerSwitcher/ComputerSwitcherList";
import {
  type ComputerSwitcher,
  useComputerSwitcher,
} from "../../computerSwitcher/useComputerSwitcher";
import { Button } from "../../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../../ui/popover";
import { localMetricsQueryOptions } from "../computerQueries";
import { formatGb, formatMemory, percent } from "../computerFormat";
import { Meter } from "../computerUi";
import { CONNECTION_ACTION_LABEL, connectionDot } from "./connectionStatus";
import { type ComputerConnection, useComputerConnection } from "./useComputerConnection";

/** The computers the overview shows: connected ones and the ones asleep on the account. */
export function useOverviewComputers(): ReadonlyArray<SidebarDComputer> {
  return useSidebarDComputers();
}

// ── The link's recent drops (per computer, this page's lifetime) ─────────

const DROP_WINDOW_MS = 60 * 60_000;
const drops = new Map<string, number[]>();

function recordDrop(environmentId: string) {
  const now = Date.now();
  const list = (drops.get(environmentId) ?? []).filter((at) => now - at < DROP_WINDOW_MS);
  list.push(now);
  drops.set(environmentId, list);
}

function recentDrops(environmentId: string): number[] {
  const now = Date.now();
  return (drops.get(environmentId) ?? []).filter((at) => now - at < DROP_WINDOW_MS);
}

function clock(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

// ── What one computer is doing right now ─────────────────────────────────

interface Live {
  readonly connection: ComputerConnection;
  readonly up: boolean;
  readonly cpu: number | null;
  readonly mem: number | null;
  readonly disk: number | null;
  readonly memLine: string | null;
  readonly diskLine: string | null;
  /** CPU, memory or disk close to full. */
  readonly strained: "cpu" | "memory" | "disk" | null;
  readonly running: ReadonlyArray<{ readonly id: ThreadId; readonly title: string }>;
}

function runningThreads(
  state: Parameters<typeof selectEnvironmentState>[0],
  environmentId: EnvironmentId,
) {
  const envState = selectEnvironmentState(state, environmentId);
  return envState.threadIds.flatMap((id) => {
    const thread = envState.sidebarThreadSummaryById[id];
    return thread && !thread.archivedAt && thread.session?.status === "running" ? [thread] : [];
  });
}

/** Was the link up when last seen (any component): a drop is counted once. */
const lastUp = new Map<string, boolean>();

/**
 * 02.11, Work felt heavier since 0.0.172: a dot per computer sat on every
 * screen, polled each computer every 3 s, ticked every second while one was
 * down and redrew on every streamed chunk. A glance (`fast` off: the chip's
 * dots, the spaces rail) now asks every 30 s and ticks every 10 s; the open
 * menu asks as often as before. Running chats are picked out of the store
 * shallowly, so a streaming answer no longer redraws the dots.
 */
const GLANCE_METRICS_MS = 30_000;
const GLANCE_TICK_MS = 10_000;
const FAST_METRICS_MS = 3_000;
const FAST_TICK_MS = 1_000;

export function useLive(environmentId: EnvironmentId, fast = false): Live {
  const connection = useComputerConnection(environmentId, fast ? FAST_TICK_MS : GLANCE_TICK_MS);
  const up = connection.status.kind === "connected";
  useEffect(() => {
    if (lastUp.get(environmentId) === true && !up) recordDrop(environmentId);
    lastUp.set(environmentId, up);
  }, [up, environmentId]);
  const metrics = useQuery(
    localMetricsQueryOptions(environmentId, up, fast ? FAST_METRICS_MS : GLANCE_METRICS_MS),
  ).data;
  // Flat lists of strings: equal while the same chats run, whatever streams in them.
  const runningIds = useStore(
    useShallow((state) => runningThreads(state, environmentId).map((thread) => thread.id)),
  );
  const runningTitles = useStore(
    useShallow((state) => runningThreads(state, environmentId).map((thread) => thread.title)),
  );
  const running = useMemo(
    () => runningIds.map((id, index) => ({ id, title: runningTitles[index] ?? "" })),
    [runningIds, runningTitles],
  );
  const cpu = up && metrics?.cpuPct != null ? Math.round(metrics.cpuPct) : null;
  const mem = up && metrics ? Math.round(percent(metrics.memUsedMb, metrics.memTotalMb)) : null;
  const disk = up && metrics ? Math.round(percent(metrics.diskUsedGb, metrics.diskTotalGb)) : null;
  const diskFreeGb =
    up && metrics?.diskUsedGb != null && metrics.diskTotalGb != null
      ? Math.max(0, metrics.diskTotalGb - metrics.diskUsedGb)
      : null;
  // On large laptop drives (e.g. 512 GB with 48 GB free = 90%), 90% isn't "almost full";
  // warn when >= 95% full or >= 90% with under 10 GB left.
  const diskStrained =
    disk !== null && (disk >= 95 || (disk >= 90 && (diskFreeGb === null || diskFreeGb < 10)));
  const strained =
    diskStrained
      ? "disk"
      : mem !== null && mem >= 90
        ? "memory"
        : cpu !== null && cpu >= 85
          ? "cpu"
          : null;
  return {
    connection,
    up,
    cpu,
    mem,
    disk,
    memLine:
      metrics && up
        ? `${formatMemory(metrics.memUsedMb)} of ${formatMemory(metrics.memTotalMb)}`
        : null,
    diskLine:
      metrics?.diskUsedGb != null && metrics.diskTotalGb != null && up
        ? `${formatGb(metrics.diskUsedGb)} of ${formatGb(metrics.diskTotalGb)}`
        : null,
    strained,
    running,
  };
}

/**
 * The dot (Misha 10.11: "красное — это прям пиздец, компьютер недоступен"):
 * green — fine; amber — it works but something is off (memory, disk or the
 * processor near the limit, the link coming back, a sign-in it waits for);
 * red — only when the computer can't be reached; blue — asleep. Before, a
 * full memory and a dead computer were the same red.
 */
export function dotClass(live: Live | null, asleep: boolean): string {
  if (asleep || live?.connection.status.kind === "asleep") return "bg-info";
  if (!live) return "bg-muted-foreground/40";
  return connectionDot(live.connection.status.kind, live.strained !== null);
}

/** The status line's colour, matching the dot: amber words for "off", red only for "unreachable". */
function statusTone(live: Live): string {
  const kind = live.connection.status.kind;
  if (kind === "lost") return "font-medium text-destructive";
  if (live.strained || kind === "offline" || kind === "sign-in") {
    return "font-medium text-warning-foreground";
  }
  return "text-muted-foreground";
}

/** One short line: what it is doing, or what is wrong with the link. */
export function statusWords(live: Live): string {
  const status = live.connection.status;
  if (status.kind !== "connected") return status.chip ?? status.line;
  const working = live.running.length;
  if (live.strained === "disk") return "Disk almost full";
  if (live.strained === "memory") return "Memory almost full";
  if (live.strained === "cpu") return working > 0 ? `Busy · ${working} working` : "Busy";
  return working > 0 ? `On · ${working} chat${working === 1 ? "" : "s"} working` : "On · idle";
}

export function KindIcon({ cloud, className }: { cloud: boolean; className?: string }) {
  const Icon = cloud ? CloudIcon : LaptopIcon;
  return <Icon aria-hidden className={cn("size-3.5 shrink-0", className)} />;
}

// ── The chip: a mark per computer ────────────────────────────────────────

/**
 * Misha 02.11, ten dots were still too many: a chat's chip names its own
 * computer and folds the rest into "+10" (one dot beside it only when one of
 * them is in trouble); Home shows at most five dots, trouble first, then "+N".
 */
const HOME_MAX_DOTS = 5;

/** Where a mark goes in the chip: trouble first, asleep last. */
type MarkRank = 0 | 1 | 2 | 3;

/** What a mark tells the chip about its computer, so the chip can order and fold. */
interface MarkReport {
  readonly rank: MarkRank;
  readonly dot: string;
  readonly title: string;
}

/** 0 — can't be reached (red), 1 — works but something is off (amber), 2 — fine, 3 — asleep. */
function markRank(live: Live | null, asleep: boolean): MarkRank {
  if (asleep || !live || live.connection.status.kind === "asleep") return 3;
  switch (live.connection.status.kind) {
    case "connected":
      return live.strained ? 1 : 2;
    case "connecting":
    case "waking":
    case "starting":
    case "no-network":
      return 2;
    case "reconnecting":
    case "offline":
    case "sign-in":
    // Online, but Uno Work on it isn't answering: amber, like the dot (0.0.189).
    case "not-responding":
    case "not-started":
      return 1;
    case "lost":
      return 0;
  }
}

/** A computer nothing has connected to: asleep, or on and one click away. */
function unconnectedWords(computer: SidebarDComputer): string {
  return computer.status === "sleeping" ? "Asleep" : "Not connected";
}

function markTitle(computer: SidebarDComputer, live: Live | null, lead = ""): string {
  return `${lead}${computer.label} · ${live ? statusWords(live) : unconnectedWords(computer)}`;
}

function LiveMark(props: {
  computer: SidebarDComputer;
  current: boolean;
  quiet: boolean;
  lead: string;
  fit: "home" | "chat";
  /** Folded into "+N": still watched, so trouble can surface beside the count. */
  hidden: boolean;
  onReport: (key: string, report: MarkReport) => void;
}) {
  const { computer, hidden, onReport, ...rest } = props;
  const live = useLive(computer.environmentId as EnvironmentId);
  const rank = markRank(live, false);
  const dot = dotClass(live, false);
  const title = markTitle(computer, live);
  useEffect(() => {
    onReport(computer.key, { rank, dot, title });
  }, [computer.key, dot, onReport, rank, title]);
  return hidden ? null : <Mark computer={computer} {...rest} live={live} />;
}

function Mark({
  computer,
  live,
  current = false,
  quiet = false,
  lead = "",
  fit = "home",
}: {
  computer: SidebarDComputer;
  live: Live | null;
  /** The one computer the chip names: the chat's or the space's. Home has none. */
  current?: boolean;
  /** Just the status dot: a chat's or a space's chip names only its own computer. */
  quiet?: boolean;
  /** The tooltip's start, "This chat runs on " in a chat. */
  lead?: string;
  /** In a chat the name folds away when the header is short of room (Misha 02.11). */
  fit?: "home" | "chat";
}) {
  const asleep = computer.status === "sleeping" && !live;
  const title = markTitle(computer, live, lead);
  if (quiet) {
    return (
      <span
        className={cn("size-1.5 shrink-0 rounded-full", dotClass(live, asleep))}
        data-testid="computers-chip-mark"
        title={title}
      />
    );
  }
  return (
    <span
      className="flex min-w-0 items-center gap-1"
      data-testid="computers-chip-mark"
      title={title}
    >
      <span className={cn("size-1.5 shrink-0 rounded-full", dotClass(live, asleep))} aria-hidden />
      <KindIcon cloud={computer.cloud ?? false} className="size-3 text-muted-foreground" />
      <span
        className={cn(
          "truncate text-[11px]",
          current ? "max-w-40 font-medium" : "max-w-20",
          // A chat names its computer always (Misha 10.11: "надо показывать название,
          // а то мне надо нажать и посмотреть"): shorter when the header is tight.
          fit === "chat" && "max-w-24 @3xl/header-actions:max-w-36",
          live?.up ? "text-foreground/90" : "text-muted-foreground",
        )}
      >
        {computer.label}
      </span>
      {live?.up && live.cpu !== null ? (
        <Meter
          value={live.cpu}
          className={cn("h-1 w-5", fit === "chat" && "hidden @6xl/header-actions:block")}
        />
      ) : null}
    </span>
  );
}

// ── The menu: a row per computer ─────────────────────────────────────────

function Bars({ live }: { live: Live }) {
  const rows: Array<{ icon: ReactNode; pct: number | null; label: string }> = [
    { icon: <CpuIcon />, pct: live.cpu, label: live.cpu !== null ? `${live.cpu}%` : "—" },
    { icon: <MemoryStickIcon />, pct: live.mem, label: live.memLine ?? "—" },
    { icon: <HardDriveIcon />, pct: live.disk, label: live.diskLine ?? "—" },
  ];
  return (
    <div className="grid grid-cols-[auto_1fr_auto] items-center gap-x-2 gap-y-1 text-[11px]">
      {rows.map((row, index) => (
        <span key={index} className="contents [&>svg]:size-3 [&>svg]:text-muted-foreground">
          {row.icon}
          <Meter value={row.pct ?? 0} className="h-1" />
          <span className="min-w-16 text-right text-muted-foreground tabular-nums">
            {row.label}
          </span>
        </span>
      ))}
    </div>
  );
}

function LiveRow(props: {
  computer: SidebarDComputer;
  isThis: boolean;
  /** The tag on the row of the computer on screen: "this chat", "this space"; Home has none. */
  thisWord: string | null;
  /** Spaces on: switch to this computer's space (null — spaces off). */
  onSwitchSpace: (() => void) | null;
  open: boolean;
  onToggle: () => void;
  thisDetails: ReactNode;
  switcher: ComputerSwitcher;
  onClose: () => void;
  /** Computers lifecycle: the account's box behind a cloud computer (Delete needs it). */
  boxId?: number | null;
  lastOnPlan?: boolean;
}) {
  const { computer } = props;
  const environmentId = computer.environmentId as EnvironmentId;
  const lifecycleOn = useComputersLifecycleOn();
  // A row of the open menu: live numbers.
  const live = useLive(environmentId, true);
  const navigate = useNavigate();
  const status = live.connection.status;
  const dropped = recentDrops(environmentId);
  const openChat = (threadId: ThreadId) => {
    props.onClose();
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId },
    } as never);
  };
  return (
    <li className="list-none" data-testid="computers-row">
      <button
        type="button"
        onClick={props.onToggle}
        aria-expanded={props.open}
        className={cn(
          "flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left transition-colors hover:bg-accent/60",
          props.open && "bg-accent/40",
        )}
      >
        <span className="relative mt-0.5">
          <KindIcon cloud={computer.cloud ?? false} className="size-4 text-muted-foreground" />
          <span
            className={cn(
              "absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-popover",
              dotClass(live, false),
            )}
            aria-hidden
          />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-1.5">
            <span className="truncate text-sm font-medium">{computer.label}</span>
            {props.isThis && props.thisWord ? (
              <span className="shrink-0 text-[10px] text-muted-foreground">{props.thisWord}</span>
            ) : null}
          </span>
          <span
            className={cn("block truncate text-xs", statusTone(live))}
            data-testid="computers-row-status"
          >
            {statusWords(live)}
          </span>
          {live.up ? (
            <span className="mt-1.5 flex items-center gap-2 text-[10px] text-muted-foreground tabular-nums">
              <MiniBar label="CPU" pct={live.cpu} />
              <MiniBar label="RAM" pct={live.mem} />
              <MiniBar label="Disk" pct={live.disk} />
            </span>
          ) : null}
        </span>
        {props.onSwitchSpace && !props.isThis ? (
          // Spaces on: the chip switches spaces too (Misha 28.10), not only the rail.
          <span
            role="button"
            tabIndex={0}
            data-testid="computers-row-switch"
            onClick={(event) => {
              event.stopPropagation();
              props.onClose();
              props.onSwitchSpace?.();
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter" && event.key !== " ") return;
              event.preventDefault();
              event.stopPropagation();
              props.onClose();
              props.onSwitchSpace?.();
            }}
            className="shrink-0 rounded-md border border-border px-2 py-0.5 text-[11px] font-medium hover:bg-accent"
          >
            Switch
          </span>
        ) : null}
        <ChevronRightIcon
          className={cn(
            "mt-1 size-3.5 shrink-0 text-muted-foreground transition-transform",
            props.open && "rotate-90",
          )}
        />
      </button>
      {props.open ? (
        <div className="mb-1 ml-8 flex flex-col gap-2.5 border-l border-border/60 py-1 pr-2 pl-3">
          {status.kind !== "connected" ? (
            <div className="flex items-center gap-2 text-xs" role="status">
              <span className="min-w-0 flex-1 text-foreground">{status.line}</span>
              {live.connection.act && status.action ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={live.connection.acting}
                  onClick={live.connection.act}
                >
                  {CONNECTION_ACTION_LABEL[status.action]}
                </Button>
              ) : null}
            </div>
          ) : null}
          {props.isThis && props.thisDetails ? (
            props.thisDetails
          ) : live.up ? (
            <Bars live={live} />
          ) : null}
          {live.strained && !props.isThis ? (
            <p className="flex items-start gap-1.5 text-[11px] text-warning-foreground">
              <TriangleAlertIcon className="mt-px size-3 shrink-0" />
              {live.strained === "disk"
                ? "The disk is almost full — new files and apps may not fit."
                : live.strained === "memory"
                  ? "Running low on memory — programs may slow down."
                  : "The processor is busy — chats may answer slower."}
            </p>
          ) : null}
          {live.running.length > 0 ? (
            <div className="flex flex-col">
              <span className="text-[10px] tracking-wide text-muted-foreground uppercase">
                Working now
              </span>
              {live.running.map((thread) => (
                <button
                  key={thread.id}
                  type="button"
                  onClick={() => openChat(thread.id)}
                  className="flex items-center gap-1.5 rounded-md py-1 text-left text-xs hover:text-foreground"
                >
                  <Loader2Icon className="size-3 shrink-0 animate-spin text-muted-foreground" />
                  <span className="truncate">{thread.title}</span>
                </button>
              ))}
            </div>
          ) : null}
          <p className="text-[11px] text-muted-foreground" data-testid="computers-row-drops">
            {dropped.length === 0
              ? "Link steady this past hour."
              : `Link dropped ${dropped.length}× in the last hour, last at ${clock(dropped.at(-1)!)}.`}
          </p>
          {!props.isThis && live.up ? (
            <button
              type="button"
              onClick={() => {
                props.onClose();
                if (props.onSwitchSpace) props.onSwitchSpace();
                else
                  props.switcher.openMachine(
                    environmentId,
                    computer.cloud ? "uno_box" : "computer",
                  );
              }}
              className="self-start text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
            >
              {props.onSwitchSpace ? "Switch to its space" : "Open its files and apps"}
            </button>
          ) : null}
          {lifecycleOn && computer.cloud ? (
            <CloudComputerActions
              boxId={props.boxId ?? null}
              environmentId={environmentId}
              name={computer.label}
              lastOnPlan={props.lastOnPlan ?? false}
              onBeforeDialog={props.onClose}
            />
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

/** `CPU ▬ 12%`: one micro bar with its word and number (also Work 2.0 Home's Resources). */
export function MiniBar({ label, pct }: { label: string; pct: number | null }) {
  return (
    <span className="flex items-center gap-1">
      {label}
      <Meter value={pct ?? 0} className="h-1 w-8" />
      <span className="w-7">{pct !== null ? `${pct}%` : "—"}</span>
    </span>
  );
}

/** A cloud computer on the account nothing has connected to: Wake (or Connect) opens it. */
function AsleepRow(props: {
  computer: SidebarDComputer;
  switcher: ComputerSwitcher;
  /** Computers lifecycle: the row opens into Delete. */
  open?: boolean;
  onToggle?: () => void;
  boxId?: number | null;
  lastOnPlan?: boolean;
  onClose?: () => void;
}) {
  const { computer, switcher } = props;
  const row = switcher.accountBoxes.find((box) => box.key === computer.key) ?? null;
  const waking = row !== null && switcher.connecting?.boxId === row.box?.id;
  const asleep = computer.status === "sleeping";
  return (
    <li className="list-none" data-testid="computers-row">
      <div
        className={cn(
          "flex w-full items-start gap-2.5 rounded-lg px-2 py-2",
          props.onToggle && "cursor-pointer hover:bg-accent/60",
          props.open && "bg-accent/40",
        )}
        {...(props.onToggle
          ? {
              role: "button",
              tabIndex: 0,
              "aria-expanded": props.open ?? false,
              onClick: props.onToggle,
              onKeyDown: (event: KeyboardEvent) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  props.onToggle?.();
                }
              },
            }
          : {})}
      >
        <span className="relative mt-0.5">
          <KindIcon cloud={computer.cloud ?? true} className="size-4 text-muted-foreground/70" />
          <span
            className={cn(
              "absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-popover",
              dotClass(null, asleep),
            )}
            aria-hidden
          />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-muted-foreground">
            {computer.label}
          </span>
          <span
            className="block truncate text-xs text-muted-foreground"
            data-testid="computers-row-status"
          >
            {waking && switcher.connecting
              ? switcher.connecting.label
              : asleep
                ? "Asleep · its chats wait until it wakes"
                : "On · not connected here yet"}
          </span>
        </span>
        {row ? (
          <Button
            size="xs"
            variant="outline"
            disabled={switcher.connecting !== null}
            onClick={(event) => {
              event.stopPropagation();
              void switcher.openAccountBox(row);
            }}
          >
            {waking ? <Loader2Icon className="size-3 animate-spin" /> : null}
            {asleep ? "Wake" : "Connect"}
          </Button>
        ) : null}
        {props.onToggle ? (
          <ChevronRightIcon
            className={cn(
              "mt-1 size-3.5 shrink-0 text-muted-foreground transition-transform",
              props.open && "rotate-90",
            )}
          />
        ) : null}
      </div>
      {props.open ? (
        <div className="mb-1 ml-8 flex flex-col gap-2.5 border-l border-border/60 py-1 pr-2 pl-3">
          <CloudComputerActions
            boxId={props.boxId ?? row?.box?.id ?? null}
            environmentId={null}
            name={computer.label}
            lastOnPlan={props.lastOnPlan ?? false}
            {...(props.onClose ? { onBeforeDialog: props.onClose } : {})}
          />
        </div>
      ) : null}
    </li>
  );
}

// ── The whole thing ──────────────────────────────────────────────────────

export function ComputersPill(props: {
  computers: ReadonlyArray<SidebarDComputer>;
  /** The computer on screen: the open chat's, or the one picked on Home. */
  focusId: EnvironmentId | null;
  /** The page's own computer, folded the old way (bars, Memory / cores, Sleep…). */
  thisDetails: ReactNode;
  fit: "home" | "chat";
}) {
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const inChat = props.fit === "chat";
  const switcher = useComputerSwitcher(() => setOpen(false), inChat ? props.focusId : undefined);
  const primaryId = usePrimaryEnvironmentId();
  // Spaces on: a row switches to that computer's space.
  const spaceScope = useSpaceScope();
  const switchSpace = useSwitchSpace();
  const thisId = props.focusId ?? spaceScope ?? primaryId;
  const thisWord = spaceScope ? "this space" : inChat ? "this chat" : null;
  // Home has no computer of its own: all are dots, none set apart.
  const focused = thisWord !== null;
  const chatComputer = inChat
    ? props.computers.find((computer) => computer.environmentId === thisId)
    : undefined;
  // The computer on screen first, then the others that answer, the asleep ones last.
  const computers = useMemo(
    () =>
      props.computers.toSorted(
        (a, b) =>
          (focused ? Number(b.environmentId === thisId) - Number(a.environmentId === thisId) : 0) ||
          Number(a.environmentId === null) - Number(b.environmentId === null),
      ),
    [focused, props.computers, thisId],
  );
  const asleep = computers.filter((computer) => computer.status === "sleeping").length;
  // Computers lifecycle: the person's computers used as tools (no chats of their own) are listed too.
  const lifecycleExtras = useLifecycleMenuExtras(props.computers);
  const total = computers.length + lifecycleExtras.own.length;
  const summary = `${total} computers${asleep > 0 ? ` · ${asleep} asleep` : ""}`;
  // Each live mark says how its computer is; the chip orders and folds by that.
  const [reports, setReports] = useState<Readonly<Record<string, MarkReport>>>({});
  const onReport = useCallback((key: string, report: MarkReport) => {
    setReports((prev) => {
      const old = prev[key];
      return old && old.rank === report.rank && old.dot === report.dot && old.title === report.title
        ? prev
        : { ...prev, [key]: report };
    });
  }, []);
  const rankOf = (computer: SidebarDComputer): MarkRank =>
    computer.environmentId === null ? 3 : (reports[computer.key]?.rank ?? 2);
  // A chat (or a space) names its computer; the others fold into "+N".
  const named = focused
    ? computers.find((computer) => computer.environmentId === thisId)
    : undefined;
  const others = computers.filter((computer) => computer !== named);
  const shown = new Set(
    (named
      ? [named]
      : others
          .map((computer, index) => ({ computer, index }))
          .toSorted((a, b) => rankOf(a.computer) - rankOf(b.computer) || a.index - b.index)
          .slice(0, HOME_MAX_DOTS)
          .map(({ computer }) => computer)
    ).map((computer) => computer.key),
  );
  const folded = computers.filter((computer) => !shown.has(computer.key));
  // Beside a chat's "+N": one dot, only when a folded computer is in trouble.
  const foldedTrouble = named
    ? folded
        .flatMap((computer) => {
          const report = reports[computer.key];
          return report && report.rank <= 1 ? [report] : [];
        })
        .toSorted((a, b) => a.rank - b.rank)
    : [];
  const orderOf = (computer: SidebarDComputer): number =>
    named === computer ? -1 : rankOf(computer);
  return (
    <>
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setExpanded(null);
        }}
      >
        <PopoverTrigger
          render={
            <button
              type="button"
              data-testid={props.fit === "home" ? "home-computer-pill" : "chat-computer-chip"}
              aria-label={
                chatComputer
                  ? `This chat runs on ${chatComputer.label} — your computers`
                  : `Your computers — ${summary}`
              }
              title={chatComputer ? `This chat runs on ${chatComputer.label}` : undefined}
              className={cn(
                "flex shrink-0 items-center rounded-full border border-border/70 bg-card/60 text-xs transition-colors outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring",
                named ? "gap-2.5" : "gap-1.5",
                props.fit === "home"
                  ? "h-8 max-w-[34rem] pr-2.5 pl-3"
                  : "h-7 max-w-[26rem] px-2.5 sm:h-6",
              )}
            >
              {computers
                .toSorted((a, b) => orderOf(a) - orderOf(b))
                .map((computer) =>
                  computer.environmentId !== null ? (
                    <LiveMark
                      key={computer.key}
                      computer={computer}
                      current={named === computer}
                      quiet={named !== computer}
                      lead={chatComputer === computer ? "This chat runs on " : ""}
                      fit={props.fit}
                      hidden={!shown.has(computer.key)}
                      onReport={onReport}
                    />
                  ) : shown.has(computer.key) ? (
                    <Mark key={computer.key} computer={computer} live={null} quiet />
                  ) : null,
                )}
              {folded.length > 0 ? (
                <span
                  className="flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground tabular-nums"
                  data-testid="computers-chip-more"
                  title={
                    foldedTrouble.length > 0
                      ? foldedTrouble.map((report) => report.title).join("\n")
                      : `${folded.length} more computer${folded.length === 1 ? "" : "s"}`
                  }
                >
                  +{folded.length}
                  {foldedTrouble[0] ? (
                    <span
                      className={cn("size-1.5 shrink-0 rounded-full", foldedTrouble[0].dot)}
                      aria-hidden
                      data-testid="computers-chip-trouble"
                    />
                  ) : null}
                </span>
              ) : null}
              <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
            </button>
          }
        />
        <PopoverPopup
          align="end"
          className="max-h-[min(85vh,760px)] w-[min(420px,calc(100vw-1.5rem))] overflow-y-auto"
        >
          <div className="flex flex-col gap-1" data-testid="computers-menu">
            <div className="flex items-baseline justify-between px-2 pb-1">
              <span className="text-sm font-semibold">
                Your computers
                {spaceScope ? (
                  <span className="ml-1.5 text-[11px] font-normal text-muted-foreground">
                    · a space each
                  </span>
                ) : null}
              </span>
              <span className="text-[11px] text-muted-foreground">{summary}</span>
            </div>
            <ul className="flex flex-col">
              {computers.map((computer) =>
                computer.environmentId !== null ? (
                  <LiveRow
                    key={computer.key}
                    computer={computer}
                    isThis={computer.environmentId === thisId}
                    thisWord={thisWord}
                    onSwitchSpace={
                      spaceScope ? () => switchSpace(computer.environmentId as EnvironmentId) : null
                    }
                    open={expanded === computer.key}
                    onToggle={() =>
                      setExpanded((current) => (current === computer.key ? null : computer.key))
                    }
                    thisDetails={props.thisDetails}
                    switcher={switcher}
                    onClose={() => setOpen(false)}
                    boxId={lifecycleExtras.boxIdOf(computer.key)}
                    lastOnPlan={lifecycleExtras.lastOnPlan}
                  />
                ) : lifecycleExtras.on ? (
                  <AsleepRow
                    key={computer.key}
                    computer={computer}
                    switcher={switcher}
                    open={expanded === computer.key}
                    onToggle={() =>
                      setExpanded((current) => (current === computer.key ? null : computer.key))
                    }
                    boxId={lifecycleExtras.boxIdOf(computer.key)}
                    lastOnPlan={lifecycleExtras.lastOnPlan}
                    onClose={() => setOpen(false)}
                  />
                ) : (
                  <AsleepRow key={computer.key} computer={computer} switcher={switcher} />
                ),
              )}
              {lifecycleExtras.own.map((tool) => (
                <OwnComputerRow
                  key={tool.id}
                  computer={tool}
                  open={expanded === `tool:${tool.id}`}
                  onToggle={() =>
                    setExpanded((current) =>
                      current === `tool:${tool.id}` ? null : `tool:${tool.id}`,
                    )
                  }
                  onClose={() => setOpen(false)}
                />
              ))}
            </ul>
            <div className="-mx-1 mt-1 flex flex-col border-t border-border/60 pt-1.5">
              <FooterRow icon={<LayoutGridIcon />} onClick={switcher.goAllComputers}>
                All computers, sites and plan
              </FooterRow>
              <FooterRow icon={<PlusIcon />} onClick={switcher.openAddComputer}>
                Add computer
              </FooterRow>
            </div>
          </div>
        </PopoverPopup>
      </Popover>
      <ComputerSwitcherDialogs switcher={switcher} />
    </>
  );
}

/**
 * Computers lifecycle: what the menu adds — the person's own computers (a tool
 * for agents or a full computer: either way not a computer of its own here,
 * their chats live on the cloud computer), the box id behind each cloud
 * computer, and whether a cloud computer is the plan's last (it can only be
 * turned off then).
 */
function useLifecycleMenuExtras(computers: ReadonlyArray<SidebarDComputer>) {
  const on = useComputersLifecycleOn();
  const { computers: own } = useOwnComputers();
  const rows = useMachineRows();
  const cloudCount = computers.filter((computer) => computer.cloud).length;
  return {
    on,
    own: on ? own : [],
    lastOnPlan: cloudCount <= 1,
    boxIdOf: (key: string): number | null => rows.find((row) => row.key === key)?.box?.id ?? null,
  };
}

function FooterRow(props: { icon: ReactNode; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={props.onClick}
      className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground [&_svg]:size-3.5"
    >
      {props.icon}
      <span className="flex-1">{props.children}</span>
    </button>
  );
}

// ── Order ───────────────────────────────────────────────────────────────

/** Ordered: this window's computer, then the others that answer, the asleep ones last. */
export function useOrdered(computers: ReadonlyArray<SidebarDComputer>) {
  const primaryId = usePrimaryEnvironmentId();
  return useMemo(
    () =>
      computers.toSorted(
        (a, b) =>
          Number(b.environmentId === primaryId) - Number(a.environmentId === primaryId) ||
          Number(a.environmentId === null) - Number(b.environmentId === null),
      ),
    [computers, primaryId],
  );
}
