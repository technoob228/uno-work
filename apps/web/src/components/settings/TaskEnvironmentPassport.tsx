import { CpuIcon, GlobeIcon, ShieldCheckIcon, SparklesIcon } from "lucide-react";
import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import {
  formatTaskEnvironmentPassport,
  type TaskEnvironmentPassportInput,
} from "./instantVmProfile";

interface TaskEnvironmentPassportProps extends TaskEnvironmentPassportInput {
  readonly title?: string;
  readonly className?: string;
}

export function TaskEnvironmentPassport({
  title = "Task environment passport",
  vmMode = "instant",
  vmName,
  profile,
  networkExit,
  aiExecutionMode,
  botProtected,
  className,
}: TaskEnvironmentPassportProps) {
  const passport = formatTaskEnvironmentPassport({
    vmMode,
    vmName,
    profile,
    networkExit,
    aiExecutionMode,
    botProtected,
  });

  return (
    <div
      className={cn(
        "rounded-lg border border-border/80 bg-muted/25 px-3.5 py-3 text-xs",
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-foreground">{title}</span>
        <Badge variant={vmMode === "persistent" && botProtected ? "warning" : "outline"} size="sm">
          {vmMode === "persistent" ? "Persistent VM" : "Instant VM"}
        </Badge>
      </div>

      <div className="mt-2.5 flex flex-wrap gap-1.5">
        <span className="inline-flex items-center gap-1.5 rounded-md border border-border/70 bg-background px-2 py-1 text-[11px] text-foreground">
          <CpuIcon className="size-3 text-muted-foreground" aria-hidden />
          {profile.shortLabel}
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-md border border-border/70 bg-background px-2 py-1 text-[11px] text-foreground">
          <GlobeIcon className="size-3 text-muted-foreground" aria-hidden />
          {passport.networkLabel}
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-md border border-border/70 bg-background px-2 py-1 text-[11px] text-foreground">
          <SparklesIcon className="size-3 text-muted-foreground" aria-hidden />
          {passport.aiLabel}
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-md border border-border/70 bg-background px-2 py-1 text-[11px] text-foreground">
          <ShieldCheckIcon className="size-3 text-muted-foreground" aria-hidden />
          {passport.protectionLabel}
        </span>
      </div>

      <p className="mt-2 text-[11px] text-muted-foreground">{profile.reason}</p>
    </div>
  );
}
