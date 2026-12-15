/**
 * A computer's load in two small bars — CPU and Memory — wherever Work 2.0
 * lists computers (Misha 15.12: "почему не показываются ресурсы, которые на
 * компьютерах задействованы… хотя бы шкалы какие-нибудь небольшие"): Home's
 * Resources, Settings → Computers, the Threads menu's computers and the
 * direct thread's computer picker. One source of readings (`useLive`, the
 * same query Home's Resources reads, so the lists share it); a computer that
 * reports nothing gets no bars — never an empty or made-up one.
 *
 * - `labeled`: "CPU ▬ 92%  Memory ▬ 58%" (a row with room: Resources, Settings);
 * - `tiny`: two short bars without words, the numbers in the tooltip (a menu
 *   row or the sidebar, where a line is short).
 *
 * @module components/uno2/ComputerLoadBars
 */
import type { EnvironmentId } from "@t3tools/contracts";

import { cn } from "../../lib/utils";
import { Meter } from "../computer/computerUi";
import { MiniBar, useLive } from "../computer/home/ComputersOverview";

export interface LoadReading {
  readonly label: "CPU" | "Memory" | "Disk";
  readonly pct: number | null | undefined;
}

/** The readings there are; an unknown one is left out, not drawn empty. */
export function knownLoad(
  readings: ReadonlyArray<LoadReading>,
): ReadonlyArray<{ readonly label: LoadReading["label"]; readonly pct: number }> {
  return readings.flatMap((reading) =>
    typeof reading.pct === "number" && Number.isFinite(reading.pct)
      ? [{ label: reading.label, pct: Math.max(0, Math.min(100, Math.round(reading.pct))) }]
      : [],
  );
}

/** "CPU 92% · Memory 58%" — the tooltip of the tiny bars. */
export function loadTitle(readings: ReadonlyArray<LoadReading>): string {
  return knownLoad(readings)
    .map((reading) => `${reading.label} ${reading.pct}%`)
    .join(" · ");
}

/** Bars for readings already at hand (Home's Plan row, a row that reads `useLive` itself). */
export function LoadBars(props: {
  readonly readings: ReadonlyArray<LoadReading>;
  readonly variant?: "labeled" | "tiny";
  readonly className?: string;
  readonly testId?: string;
}) {
  const shown = knownLoad(props.readings);
  if (shown.length === 0) return null;
  if (props.variant === "tiny") {
    return (
      <span
        className={cn("flex shrink-0 items-center gap-1", props.className)}
        title={loadTitle(props.readings)}
        aria-label={loadTitle(props.readings)}
        role="img"
        data-testid={props.testId}
      >
        {shown.map((reading) => (
          <Meter key={reading.label} value={reading.pct} className="h-1 w-4" />
        ))}
      </span>
    );
  }
  return (
    <span
      className={cn(
        "flex shrink-0 items-center gap-3 text-2xs text-muted-foreground tabular-nums",
        props.className,
      )}
      data-testid={props.testId}
    >
      {shown.map((reading) => (
        <MiniBar key={reading.label} label={reading.label} pct={reading.pct} />
      ))}
    </span>
  );
}

/** A connected computer's CPU and Memory, read live; nothing while it reports nothing. */
export function ComputerLoadBars(props: {
  readonly environmentId: EnvironmentId;
  readonly variant?: "labeled" | "tiny";
  readonly className?: string;
}) {
  const live = useLive(props.environmentId);
  if (!live.up) return null;
  return (
    <LoadBars
      readings={[
        { label: "CPU", pct: live.cpu },
        { label: "Memory", pct: live.mem },
      ]}
      variant={props.variant ?? "labeled"}
      {...(props.className ? { className: props.className } : {})}
      testId={`computer-load-${props.environmentId}`}
    />
  );
}
