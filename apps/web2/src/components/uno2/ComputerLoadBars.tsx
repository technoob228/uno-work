/**
 * A computer's load in two small bars — CPU and Memory — wherever Work 2.0
 * lists computers (Misha 15.12: "почему не показываются ресурсы, которые на
 * компьютерах задействованы… хотя бы шкалы какие-нибудь небольшие"): Home's
 * Resources, Settings → Computers, the Threads menu's computers and the
 * direct thread's computer picker. One source of readings (`useLive`, the
 * same query Home's Resources reads, so the lists share it); a computer that
 * reports nothing gets no bars — never an empty or made-up one.
 *
 * - `labeled`: "CPU ▬ 92%  Memory ▬ 58%" (a row with room: Resources,
 *   Settings) — each reading the same width, so the bars of rows one under
 *   another stand in the same columns;
 * - `compact`: "CPU ▬  Memory ▬" in small type, the numbers in the tooltip (a
 *   menu row: the direct thread's computer picker, the Threads menu);
 * - `tiny`: two short bars without words, the numbers in the tooltip (the
 *   sidebar, where a line is shortest).
 *
 * A bar's track is a visible tint of the text color, so a calm reading (the
 * accent) is easy to see on the dark theme too; getting high is orange, at the
 * limit red (`meterTone`).
 *
 * @module components/uno2/ComputerLoadBars
 */
import type { EnvironmentId } from "@t3tools/contracts";

import { cn } from "../../lib/utils";
import { Meter } from "../computer/computerUi";
import { useLive } from "../computer/home/ComputersOverview";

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

export type LoadBarsVariant = "labeled" | "compact" | "tiny";

/** The track every load bar sits on: a tint of the text, seen on both themes. */
const TRACK_CLASS = "bg-foreground/12";

/** "CPU ▬ 92%": fixed widths, so a reading under another lines up with it. */
function LabeledReading(props: { readonly label: string; readonly pct: number }) {
  return (
    <span
      className="flex items-center gap-1.5"
      data-testid={`load-reading-${props.label}`}
      data-pct={props.pct}
    >
      <span className="w-10 text-right">{props.label}</span>
      <Meter value={props.pct} className={cn("h-1.5 w-9", TRACK_CLASS)} />
      <span className="w-8 text-right text-foreground/80">{props.pct}%</span>
    </span>
  );
}

/** Bars for readings already at hand (Home's Plan row, a row that reads `useLive` itself). */
export function LoadBars(props: {
  readonly readings: ReadonlyArray<LoadReading>;
  readonly variant?: LoadBarsVariant;
  readonly className?: string;
  readonly testId?: string;
}) {
  const shown = knownLoad(props.readings);
  if (shown.length === 0) return null;
  if (props.variant === "compact") {
    return (
      <span
        className={cn(
          "flex shrink-0 items-center gap-2 text-[0.625rem] leading-none text-muted-foreground",
          props.className,
        )}
        title={loadTitle(props.readings)}
        aria-label={loadTitle(props.readings)}
        role="img"
        data-testid={props.testId}
      >
        {shown.map((reading) => (
          <span key={reading.label} className="flex items-center gap-1">
            {reading.label}
            <Meter value={reading.pct} className={cn("h-1 w-5", TRACK_CLASS)} />
          </span>
        ))}
      </span>
    );
  }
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
          <Meter key={reading.label} value={reading.pct} className={cn("h-1 w-4", TRACK_CLASS)} />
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
        <LabeledReading key={reading.label} label={reading.label} pct={reading.pct} />
      ))}
    </span>
  );
}

/** A connected computer's CPU and Memory, read live; nothing while it reports nothing. */
export function ComputerLoadBars(props: {
  readonly environmentId: EnvironmentId;
  readonly variant?: LoadBarsVariant;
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
