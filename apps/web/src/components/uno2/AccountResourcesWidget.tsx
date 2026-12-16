/**
 * Work 2.0 Home's "Resources" (Misha 14.12: "Connected computers ничего не
 * говорит — должен кратко показывать, что свободно, что нет, микрошкалы";
 * then "нет никакого this machine… просто показывать статусы: connected —
 * значит можно использовать, и какая загрузка"): one quiet card, a row per
 * computer of the account by its name — its state in one word (Connected,
 * Busy, Asleep, Offline…) and, when the computer reports them, two micro bars
 * (CPU · Memory; no readings — no bars, never made-up numbers) — and a last
 * "Plan" row with how much of the plan's memory and disk is in use.
 *
 * Everything here is v1: `useLive`, `dotClass` and `statusWords` from the
 * computers chip, `LoadBars` (bars in shared columns), `usageLines` from Plan & billing. The machines
 * that only keep AI sign-ins are not computers of the person: on the old way
 * they are hidden by name (`useInvisibleBaseHost`); on the new way the
 * console never lists them, so nothing is filtered by name. AI plans have their own widget ("AI plan limits").
 * A click opens Settings → Computers.
 *
 * @module components/uno2/AccountResourcesWidget
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ChevronRightIcon, CpuIcon } from "lucide-react";

import { usageLines, type UsageLine } from "../../account/billingModel";
import { cn } from "../../lib/utils";
import { canReadLive, computerState } from "../../uno2/computerState.logic";
import { useInvisibleBaseHost } from "../../uno2/useCloudSession";
import { isInvisibleBaseHost, useConnectedComputersSummary } from "../../uno2/useUno2Computers";
import { useAllBotTasksMap, useFluidBots } from "../../uno2/useUno2Data";
import type { BotTask, ConnectedComputer } from "../../uno2/types";
import { dotClass, statusWords, useLive } from "../computer/home/ComputersOverview";
import { accountReachable, subscriptionQuery } from "../myuno/myUnoQueries";
import { LoadBars } from "./ComputerLoadBars";
import { NetworkDownLine } from "./NetworkDownLine";

/** At most this many computer rows; the rest is one "+N more" line. */
export const RESOURCES_MAX_ROWS = 4;

/** The person's computers, the base machines left out, those that can work first. */
export function resourceComputers(
  computers: readonly ConnectedComputer[],
  isBaseHost: (computer: ConnectedComputer) => boolean = isInvisibleBaseHost,
): readonly ConnectedComputer[] {
  const rank = (computer: ConnectedComputer) =>
    computer.status === "online" ? 0 : computer.status === "idle" ? 1 : 2;
  return computers
    .filter((computer) => !isBaseHost(computer))
    .toSorted((a, b) => rank(a) - rank(b));
}

/** The plan's two shared bars: memory of the computers running now, and the working disk. */
export function planResourceBars(lines: ReadonlyArray<UsageLine>): {
  readonly memory: number | null;
  readonly disk: number | null;
} | null {
  const compute = lines.find((line) => line.key === "compute");
  const disk = lines.find((line) => line.key === "disk");
  if (!compute && !disk) return null;
  return { memory: compute?.pct ?? null, disk: disk?.pct ?? null };
}

const ROW_CLASS = "flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2 text-xs";

/** Micro bars for the readings there are; an unknown one is left out, not drawn empty. */
export function knownBars(
  bars: ReadonlyArray<{ readonly label: string; readonly pct: number | null | undefined }>,
): ReadonlyArray<{ readonly label: string; readonly pct: number }> {
  return bars.flatMap((bar) =>
    typeof bar.pct === "number" ? [{ label: bar.label, pct: bar.pct }] : [],
  );
}

const TEMPORARY_HANDS = new Set(["", "ephemeral", "spark", "token-vm"]);

function isTemporaryCloudTask(task: Pick<BotTask, "target_hand">): boolean {
  const hand = (task.target_hand ?? "").trim().toLowerCase();
  return TEMPORARY_HANDS.has(hand);
}

function isSameLocalDay(iso: string | null | undefined, nowMs: number): boolean {
  if (!iso) return false;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return false;
  const a = new Date(at);
  const b = new Date(nowMs);
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export interface TemporaryComputeToday {
  readonly runsToday: number;
  readonly activeNow: number;
  readonly text: string;
}

/**
 * Today's temporary/on-demand cloud activity (never listed as persistent
 * computers — shown as one quiet usage row above Plan).
 */
export function summarizeTemporaryComputeToday(input: {
  readonly tasksByBot: Readonly<Record<string, readonly BotTask[]>> | undefined;
  readonly ephemeralRunningCount: number;
  readonly nowMs?: number;
}): TemporaryComputeToday {
  const nowMs = input.nowMs ?? Date.now();
  let runsToday = 0;
  let runningCloudTasks = 0;
  for (const tasks of Object.values(input.tasksByBot ?? {})) {
    for (const task of tasks) {
      if (!isTemporaryCloudTask(task)) continue;
      const running = task.status === "running" || task.status === "queued";
      if (running) runningCloudTasks += 1;
      if (
        running ||
        isSameLocalDay(task.created_at, nowMs) ||
        isSameLocalDay(task.updated_at, nowMs)
      ) {
        runsToday += 1;
      }
    }
  }
  const activeNow = Math.max(input.ephemeralRunningCount, runningCloudTasks);
  const effectiveRuns = Math.max(runsToday, activeNow);
  const text =
    activeNow > 0 && effectiveRuns > activeNow
      ? `${activeNow} active · ${effectiveRuns} today`
      : activeNow > 0
        ? `${activeNow} active now`
        : effectiveRuns > 0
          ? `${effectiveRuns} ${effectiveRuns === 1 ? "run" : "runs"} today`
          : "0 runs today";
  return { runsToday: effectiveRuns, activeNow, text };
}

function withAlwaysOnWord(word: string | null, computer: ConnectedComputer): string | null {
  if (!computer.alwaysOn) return word;
  return word ? `${word} · Always on` : "Always on";
}

function Name(props: {
  readonly dot: string;
  readonly name: string;
  readonly words: string | null;
}) {
  return (
    <span className="flex min-w-0 grow basis-48 items-center gap-2">
      <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", props.dot)} />
      <span className="truncate font-medium text-foreground">{props.name}</span>
      {props.words ? (
        <span className="min-w-0 truncate text-2xs text-muted-foreground">{props.words}</span>
      ) : null}
    </span>
  );
}

/**
 * A computer Uno Work reads live: its state word (the same as Settings →
 * Computers) and the CPU and memory bars it reports. A link that dropped says
 * what the link says ("Reconnecting…"), with no bars.
 */
function LiveComputerRow(props: { readonly computer: ConnectedComputer }) {
  const live = useLive(props.computer.environmentId as EnvironmentId);
  const state = computerState({ status: props.computer.status, strained: live.strained });
  const baseWords = live.up ? state.word : statusWords(live);
  return (
    <span className={ROW_CLASS} data-testid={`resources-computer-${props.computer.id}`}>
      <Name
        dot={dotClass(live, false)}
        name={props.computer.name}
        words={withAlwaysOnWord(baseWords, props.computer)}
      />
      {live.up ? (
        <LoadBars
          readings={[
            { label: "CPU", pct: live.cpu },
            { label: "Memory", pct: live.mem },
          ]}
        />
      ) : null}
    </span>
  );
}

/** Asleep, offline, or one Uno Work can't read: the dot and its word, no bars. */
function QuietComputerRow(props: { readonly computer: ConnectedComputer }) {
  // The same word and dot as Settings → Computers and the bot's chips.
  const state = computerState({ status: props.computer.status });
  return (
    <span className={ROW_CLASS} data-testid={`resources-computer-${props.computer.id}`}>
      <Name
        dot={state.dot}
        name={props.computer.name}
        words={withAlwaysOnWord(state.word, props.computer)}
      />
    </span>
  );
}

function ComputerRow(props: { readonly computer: ConnectedComputer }) {
  const { computer } = props;
  return canReadLive(computer) ? (
    <LiveComputerRow computer={computer} />
  ) : (
    <QuietComputerRow computer={computer} />
  );
}

function OnDemandRow(props: { readonly ephemeralRunningCount: number }) {
  const reachable = accountReachable();
  const { bots } = useFluidBots({ enabled: reachable });
  const tasksQuery = useAllBotTasksMap(bots);
  const summary = summarizeTemporaryComputeToday({
    tasksByBot: tasksQuery.data,
    ephemeralRunningCount: props.ephemeralRunningCount,
  });
  if (summary.activeNow === 0 && summary.runsToday === 0 && bots.length === 0) return null;
  return (
    <span className={ROW_CLASS} data-testid="resources-on-demand">
      <span className="flex min-w-0 grow basis-48 items-center gap-2">
        <span
          aria-hidden
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            summary.activeNow > 0 ? "bg-emerald-500" : "bg-transparent",
          )}
        />
        <span className="truncate font-medium text-foreground">On-demand</span>
        <span className="min-w-0 truncate text-2xs text-muted-foreground">Today</span>
      </span>
      <span className="shrink-0 text-2xs tabular-nums text-muted-foreground">{summary.text}</span>
    </span>
  );
}

function PlanRow(props: { readonly computerCount: number }) {
  const reachable = accountReachable();
  const subscription = useQuery({ ...subscriptionQuery(), enabled: reachable }).data ?? null;
  if (!subscription) return null;
  const bars = planResourceBars(
    usageLines({
      subscription,
      cloudUsedBytes: null,
      cloudQuotaBytes: null,
      sitesUsedBytes: null,
      sitesLimitBytes: null,
      computers: props.computerCount,
    }),
  );
  if (!bars) return null;
  return (
    <span className={ROW_CLASS} data-testid="resources-plan">
      {/* The same name column as the computers, so its bars fall in their columns. */}
      <span className="flex min-w-0 grow basis-48 items-center gap-2">
        <span aria-hidden className="size-1.5 shrink-0" />
        <span className="truncate font-medium text-foreground">Plan</span>
      </span>
      <LoadBars
        readings={[
          { label: "Memory", pct: bars.memory },
          { label: "Disk", pct: bars.disk },
        ]}
      />
    </span>
  );
}

export function AccountResourcesWidget(
  props: {
    /**
     * Inside Home's Customize frame, which has its own card and "Resources"
     * title: no second card, no second title (QA 14.12).
     */
    readonly inFrame?: boolean;
  } = {},
) {
  const inFrame = props.inFrame === true;
  const navigate = useNavigate();
  const { computers, ephemeralRunningCount } = useConnectedComputersSummary();
  const isBaseHost = useInvisibleBaseHost();
  const shown = resourceComputers(computers, isBaseHost);
  const rows = shown.slice(0, RESOURCES_MAX_ROWS);
  const more = shown.length - rows.length;

  // A card with two targets: the computers (Settings → Computers) and, only
  // when an exit stopped, the network line (Settings → Network).
  return (
    <div
      data-testid="account-resources-widget"
      // The same card and title row as the Home widgets beside it (HomeWidgets'
      // WidgetFrame: rounded-2xl, border-border/70, bg-card, p-4, an icon and
      // the title), full height in a row of halves.
      className={
        inFrame
          ? "flex w-full flex-col"
          : "flex w-full flex-1 flex-col rounded-2xl border border-border/70 bg-card px-4 pt-4 pb-1.5 shadow-xs/5 transition-colors hover:border-foreground/20" /* ui-primitives-ok: Home's widget card, the same as WidgetFrame */
      }
    >
      <button
        type="button"
        onClick={() => void navigate({ to: "/settings/computers" })}
        data-testid="account-resources-computers"
        className="group flex w-full cursor-pointer flex-col text-left"
      >
        {inFrame ? null : (
          <span className="flex items-center gap-2 pb-1.5">
            <CpuIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <span className="flex-1 text-sm font-semibold text-foreground">Resources</span>
            <ChevronRightIcon className="size-3.5 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-foreground" />
          </span>
        )}
        <span className="flex flex-col divide-y divide-border/60">
          {rows.length === 0 ? (
            <span className="py-2 text-xs text-muted-foreground" data-testid="resources-empty">
              No computers connected
            </span>
          ) : (
            rows.map((computer) => <ComputerRow key={computer.id} computer={computer} />)
          )}
          {more > 0 ? (
            <span className="py-2 text-2xs text-muted-foreground">+{more} more</span>
          ) : null}
          <OnDemandRow ephemeralRunningCount={ephemeralRunningCount} />
          <PlanRow computerCount={shown.length} />
        </span>
      </button>
      <NetworkDownLine />
    </div>
  );
}
