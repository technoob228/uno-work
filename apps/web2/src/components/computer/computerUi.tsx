/**
 * Small building blocks shared by the "This computer" sections: a section
 * card, the calm "coming soon" and "asleep" states, and a copy button.
 */
import type { UnoComputerAvailability } from "@t3tools/contracts";
import { CheckIcon, CopyIcon, SparklesIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";

export function SectionCard({
  title,
  icon,
  action,
  className,
  children,
}: {
  title: string;
  icon: ReactNode;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      className={cn(
        "flex min-w-0 flex-col gap-4 rounded-2xl border border-border/60 bg-card/40 p-5",
        className,
      )}
    >
      <header className="flex items-center gap-2">
        <span className="flex size-7 items-center justify-center rounded-lg bg-primary/10 text-primary [&_svg]:size-3.5">
          {icon}
        </span>
        <h2 className="text-sm font-semibold text-foreground">{title}</h2>
        {action ? <div className="ml-auto flex items-center gap-1">{action}</div> : null}
      </header>
      {children}
    </section>
  );
}

/**
 * What a section says when it has nothing live to show. Never red: a route
 * that is not deployed yet is "coming soon", a sleeping computer is asleep.
 */
export function QuietState({
  availability,
  message,
  soon,
  offline,
}: {
  availability: UnoComputerAvailability;
  message: string | null;
  soon: string;
  offline: string;
}) {
  if (availability === "unavailable") {
    return (
      <div className="flex items-start gap-2.5 rounded-xl bg-muted/40 px-3.5 py-3 text-xs leading-relaxed text-muted-foreground">
        <SparklesIcon className="mt-0.5 size-3.5 shrink-0 text-primary" />
        <span>
          <span className="font-medium text-foreground">Coming soon.</span> {soon}
        </span>
      </div>
    );
  }
  if (availability === "offline") {
    return <p className="text-xs leading-relaxed text-muted-foreground">{offline}</p>;
  }
  return (
    <p className="text-xs leading-relaxed text-muted-foreground">
      {message ?? "Couldn't read this just now. It will try again in a moment."}
    </p>
  );
}

export function CopyButton({ value, label }: { value: string; label: string }) {
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  return (
    <Button
      size="xs"
      variant="ghost"
      onClick={() => copyToClipboard(value)}
      aria-label={`Copy ${label}`}
    >
      {isCopied ? <CheckIcon /> : <CopyIcon />}
      {isCopied ? "Copied" : "Copy"}
    </Button>
  );
}

/** The one palette for every usage bar: normal (accent) / getting high / at the limit. */
export type MeterTone = "ok" | "high" | "full";

/** 90 % and up is the limit, 70 % and up is getting high. */
export function meterTone(value: number): MeterTone {
  if (value >= 90) return "full";
  if (value >= 70) return "high";
  return "ok";
}

export const METER_TONE_CLASS: Record<MeterTone, string> = {
  ok: "bg-primary",
  high: "bg-warning",
  full: "bg-destructive",
};

/**
 * A usage bar (computers, plan, AI plan limits). `tone` overrides the tone
 * picked from `value` when the caller knows better (a limit that already hit).
 */
export function Meter({
  value,
  tone,
  className,
}: {
  value: number;
  tone?: MeterTone | undefined;
  className?: string | undefined;
}) {
  return (
    <div className={cn("h-1.5 w-full overflow-hidden rounded-full bg-muted", className)}>
      <div
        className={cn(
          "h-full rounded-full transition-[width] duration-500",
          METER_TONE_CLASS[tone ?? meterTone(value)],
        )}
        style={{ width: `${Math.max(2, value)}%` }}
      />
    </div>
  );
}
