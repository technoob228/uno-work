/** One plan's limits: what each is, how much is used, when it resets. */
import type {
  PlanLimitsAccount,
  PlanLimitsHarness,
  PlanLimitsWindow,
  ProviderDriverKind,
} from "@t3tools/contracts";

import { cn } from "../../../lib/utils";
import { ProviderInstanceIcon } from "../../chat/ProviderInstanceIcon";
import { ClaudeAI, OpenAI } from "../../Icons";
import {
  harnessProblemText,
  harnessStaleText,
  harnessSubtitle,
  harnessUnavailableText,
  harnessWindowTitle,
  planAccountTitle,
  planHasNoLimits,
  planProblemText,
  planResetText,
  planStaleText,
  planUsageTone,
  planUsedPercent,
  planWindowTitle,
  type PlanUsageTone,
} from "./planLimitsModel";

const PLAN_TONE_CLASS: Record<PlanUsageTone, string> = {
  ok: "bg-sky-500",
  high: "bg-amber-500",
  full: "bg-destructive",
};

/** One limit: what it is and when it resets, then a bar with the percent used. */
function PlanLimitRow({
  window,
  now,
  scoped,
  title,
}: {
  window: PlanLimitsWindow;
  now: number;
  scoped: boolean;
  /** Defaults to the Claude/ChatGPT wording ({@link planWindowTitle}). */
  title?: string;
}) {
  const percent = planUsedPercent(window);
  const reset = planResetText(window.resetsAt, now);
  return (
    <div className="flex flex-col gap-1" data-testid={`home-plan-limit-${window.id}`}>
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className={cn("truncate", scoped ? "text-muted-foreground" : "font-medium")}>
          {title ?? planWindowTitle(window)}
        </span>
        {reset ? <span className="shrink-0 text-[11px] text-muted-foreground">{reset}</span> : null}
      </div>
      <div className="flex items-center gap-2">
        <div
          className={cn("w-full overflow-hidden rounded-full bg-muted", scoped ? "h-1" : "h-1.5")}
        >
          <div
            className={cn("h-full rounded-full", PLAN_TONE_CLASS[planUsageTone(window)])}
            style={{ width: `${Math.max(2, percent)}%` }}
          />
        </div>
        <span className="w-16 shrink-0 whitespace-nowrap text-right text-[11px] tabular-nums text-muted-foreground">
          {percent}% used
        </span>
      </div>
    </div>
  );
}

export function PlanLimitsAccountBlock({
  account,
  now,
}: {
  account: PlanLimitsAccount;
  now: number;
}) {
  const Icon = account.provider === "claude" ? ClaudeAI : OpenAI;
  const stale = planStaleText(account, now);
  const problem = planProblemText(account);
  const note = [stale, problem].filter(Boolean).join(". ");
  return (
    <section className="flex flex-col gap-2" data-testid={`home-plan-account-${account.provider}`}>
      <div className="flex min-w-0 items-center gap-2">
        <Icon className="size-3.5 shrink-0" aria-hidden />
        <span className="shrink-0 text-sm font-medium">{planAccountTitle(account)}</span>
        {account.email ? (
          <span className="min-w-0 truncate text-[11px] text-muted-foreground">
            {account.email}
          </span>
        ) : null}
      </div>
      {account.windows.length > 0 ? (
        <div className={cn("flex flex-col gap-2", account.stale && "opacity-60")}>
          {account.windows.map((window) => (
            <PlanLimitRow
              key={window.id}
              window={window}
              now={now}
              scoped={window.scope !== undefined}
            />
          ))}
        </div>
      ) : null}
      {planHasNoLimits(account) ? (
        <p className="text-xs text-muted-foreground">No usage limits to show for this plan.</p>
      ) : note ? (
        <p className="text-xs text-muted-foreground">{note}</p>
      ) : null}
    </section>
  );
}

/**
 * Another harness signed in here (Antigravity, Cursor, Gemini CLI, Grok,
 * Hermes, a custom one): its limits in its own words, or why there are none.
 */
export function PlanLimitsHarnessBlock({
  harness,
  now,
}: {
  harness: PlanLimitsHarness;
  now: number;
}) {
  const subtitle = harnessSubtitle(harness);
  const unavailable = harnessUnavailableText(harness);
  const note = [harnessStaleText(harness, now), harnessProblemText(harness)]
    .filter(Boolean)
    .join(". ");
  return (
    <section
      className="flex flex-col gap-2"
      data-testid={`home-plan-harness-${harness.instanceId}`}
    >
      <div className="flex min-w-0 items-center gap-2">
        <ProviderInstanceIcon
          driverKind={harness.driver as ProviderDriverKind}
          displayName={harness.name}
          iconText={harness.iconText}
          className="size-3.5"
          iconClassName="size-3.5 text-xs"
        />
        <span className="shrink-0 text-sm font-medium">{harness.name}</span>
        {subtitle ? (
          <span className="min-w-0 truncate text-[11px] text-muted-foreground">{subtitle}</span>
        ) : null}
      </div>
      {harness.windows.length > 0 ? (
        <div className={cn("flex flex-col gap-2", harness.stale && "opacity-60")}>
          {harness.windows.map((window) => (
            <PlanLimitRow
              key={window.id}
              window={window}
              now={now}
              scoped={false}
              title={harnessWindowTitle(window)}
            />
          ))}
        </div>
      ) : null}
      {unavailable ? (
        <p className="text-xs text-muted-foreground">Limits not available. {unavailable}</p>
      ) : note ? (
        <p className="text-xs text-muted-foreground">{note}</p>
      ) : harness.windows.length === 0 && harness.checkedAt ? (
        <p className="text-xs text-muted-foreground">No usage limits to show right now.</p>
      ) : harness.windows.length === 0 ? (
        <p className="text-xs text-muted-foreground">Reading limits…</p>
      ) : null}
    </section>
  );
}
