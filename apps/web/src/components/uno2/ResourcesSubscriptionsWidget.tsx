/**
 * Compact account-wide overview for Work 2.0 Home replacing the old single-VM
 * "This computer" card:
 *   1. Connected computers & their resources (real execution targets only —
 *      invisible base infrastructure like Sterile Token VMs stays out of sight)
 *   2. Subscriptions & AI resources (active Claude / ChatGPT / Uno AI sources
 *      and plan quota health)
 *
 * Zero colored side stripes; full borders and soft tinted status dots only.
 *
 * @module components/uno2/ResourcesSubscriptionsWidget
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ChevronRightIcon, CpuIcon, SparklesIcon } from "lucide-react";

import { aiHoursHeadline } from "../../account/aiHours";
import { cn } from "../../lib/utils";
import { AI_SOURCE_PROVIDER_SHORT, effectiveSourceStatus } from "../../uno2/aiSourcesClient";
import { useAISources, useConnectedComputersSummary } from "../../uno2/useUno2Data";
import { useAiHours } from "../computer/home/useHomeInfo";

function isInvisibleBaseHost(computer: {
  readonly name: string;
  readonly isHarnessHost?: boolean | undefined;
}): boolean {
  if (computer.isHarnessHost) return true;
  const lower = computer.name.toLowerCase();
  return lower.includes("token-vm") || lower.includes("sterile-token");
}

function statusToneClass(status: string): string {
  if (status === "online" || status === "ready") return "bg-emerald-500";
  if (status === "idle" || status === "sleeping" || status === "cooldown") return "bg-amber-500";
  return "bg-muted-foreground/45";
}

function computerStatusLabel(status: string): string {
  if (status === "online") return "Online";
  if (status === "idle") return "Idle";
  if (status === "sleeping") return "Sleeping";
  return "Offline";
}

function computerDetailLabel(detail: string | null | undefined, status: string): string {
  const clean = detail?.trim() ?? "";
  if (!clean || clean.toLowerCase().includes("the machine this app is running on")) {
    return computerStatusLabel(status);
  }
  return clean;
}

export function ResourcesSubscriptionsWidget(props: {
  readonly environmentId: EnvironmentId | null;
}) {
  const navigate = useNavigate();
  const { computers } = useConnectedComputersSummary();
  const { sources } = useAISources();
  const aiHours = useAiHours(props.environmentId);
  const nowMs = Date.now();

  const visibleComputers = computers.filter((entry) => !isInvisibleBaseHost(entry));
  const onlineCount = visibleComputers.filter((entry) => entry.status === "online").length;

  const enabledSources = sources.filter((entry) => entry.enabled);
  const readySources = enabledSources.filter(
    (entry) => effectiveSourceStatus(entry, nowMs) === "ready",
  );
  const cooldownSources = enabledSources.filter(
    (entry) => effectiveSourceStatus(entry, nowMs) === "cooldown",
  );

  const aiHeadline = aiHours ? aiHoursHeadline(aiHours) : null;

  return (
    <div
      className="grid grid-cols-1 gap-3 sm:grid-cols-2"
      data-testid="resources-subscriptions-widget"
    >
      {/* Connected computers & execution resources */}
      <button
        type="button"
        onClick={() => void navigate({ to: "/settings/computers" })}
        data-testid="resources-computers-card"
        className="group flex cursor-pointer flex-col gap-3 rounded-xl border border-border bg-card/70 p-4 text-left transition-colors hover:border-primary/35 hover:bg-card"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="grid size-7 place-items-center rounded-lg bg-primary/12 text-primary">
              <CpuIcon className="size-3.5" />
            </span>
            <div>
              <div className="text-[13px] font-medium text-foreground">Connected computers</div>
              <div className="text-[11px] text-muted-foreground">
                {visibleComputers.length === 0
                  ? "Cloud execution ready"
                  : `${onlineCount} of ${visibleComputers.length} online`}
              </div>
            </div>
          </div>
          <ChevronRightIcon className="size-3.5 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-foreground" />
        </div>
        {visibleComputers.length > 0 ? (
          <div className="flex flex-1 flex-col divide-y divide-border/60">
            {visibleComputers.slice(0, 3).map((entry) => (
              <div
                key={entry.id}
                className="flex items-center justify-between gap-2 py-2 first:pt-0.5 last:pb-0 text-xs"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    className={cn("size-1.5 shrink-0 rounded-full", statusToneClass(entry.status))}
                  />
                  <span className="truncate font-medium text-foreground">{entry.name}</span>
                </span>
                <span className="shrink-0 text-[11px] text-muted-foreground">
                  {computerDetailLabel(entry.detail, entry.status)}
                </span>
              </div>
            ))}
            {visibleComputers.length < 3 ? (
              <div className="mt-auto pt-2.5 text-[11.5px] text-muted-foreground transition-colors group-hover:text-foreground">
                + Connect Mac or server · serverless sandboxes active
              </div>
            ) : null}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            Serverless threads active. Connect a Mac or server anytime for local repos.
          </p>
        )}
      </button>

      {/* AI subscriptions & quota health */}
      <button
        type="button"
        onClick={() => void navigate({ to: "/settings/ai" })}
        data-testid="resources-subscriptions-card"
        className="group flex cursor-pointer flex-col gap-3 rounded-xl border border-border bg-card/70 p-4 text-left transition-colors hover:border-primary/35 hover:bg-card"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="grid size-7 place-items-center rounded-lg bg-emerald-500/14 text-emerald-600 dark:text-emerald-300">
              <SparklesIcon className="size-3.5" />
            </span>
            <div>
              <div className="text-[13px] font-medium text-foreground">Subscriptions &amp; AI</div>
              <div className="text-[11px] text-muted-foreground">
                {aiHeadline
                  ? aiHeadline
                  : enabledSources.length > 0
                    ? `${readySources.length} active${cooldownSources.length > 0 ? ` · ${cooldownSources.length} cooling down` : ""}`
                    : "Automatic base harness ready"}
              </div>
            </div>
          </div>
          <ChevronRightIcon className="size-3.5 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-foreground" />
        </div>
        {enabledSources.length > 0 ? (
          <div className="flex flex-col divide-y divide-border/60">
            {enabledSources.slice(0, 3).map((src) => {
              const st = effectiveSourceStatus(src, nowMs);
              return (
                <div
                  key={src.id}
                  className="flex items-center justify-between gap-2 py-2 first:pt-0.5 last:pb-0 text-xs"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span className={cn("size-1.5 shrink-0 rounded-full", statusToneClass(st))} />
                    <span className="truncate font-medium text-foreground">
                      {src.label || AI_SOURCE_PROVIDER_SHORT[src.provider]}
                    </span>
                  </span>
                  <span className="shrink-0 text-[11px] text-muted-foreground">
                    {st === "ready" ? "Ready" : st === "cooldown" ? "Cooling down" : "Paused"}
                  </span>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            Manage Claude, ChatGPT and Uno AI routing &amp; spillover.
          </p>
        )}
      </button>
    </div>
  );
}
