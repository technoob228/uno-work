/**
 * Step 1 of Canonical Onboarding: Connect AI (Mandatory Gate).
 *
 * Shows Uno AI included in the account's plan, any already-connected
 * subscriptions/API keys, and 1-click connect actions opening the inline
 * `AddAISourceDialog` for Claude, ChatGPT (Codex), Antigravity (Gemini), or
 * an API key.
 *
 * Hard gate: user can proceed once `unoAiReady || readyPlans >= 1 || readyKeys >= 1`.
 *
 * @module components/onboarding/v2/StepConnectAi
 */
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2Icon, KeyRoundIcon, PlusIcon, SparklesIcon } from "lucide-react";
import { useState } from "react";

import type { AccountBalance, AccountSubscription } from "../../../account/accountOverview";
import { type AiHoursSummary, aiHoursSummary, formatAiMinutes } from "../../../account/aiHours";
import { formatUsd } from "../../../account/billingModel";
import { planAccount } from "../../../uno2/aiSetup.logic";
import { useYourAi } from "../../../uno2/useAiSetup";
import { Skeleton } from "../../ui/skeleton";
import { accountReachable, balanceQuery, subscriptionQuery } from "../../myuno/myUnoQueries";
import { AddAISourceDialog, type ConnectChoice } from "../../uno2/AddAISourceDialog";
import { planStateLine, ProviderLogo, useNowTick } from "../../uno2/AISourcesView";
import { QuietButton, StatusDot, TextAction, Uno2Row, Uno2Section } from "../../uno2/uno2Layout";

export interface StepConnectAiReadiness {
  readonly unoAiReady: boolean;
  readonly readyPlansCount: number;
  readonly readyKeysCount: number;
  readonly canContinue: boolean;
}

export function formatUnoAiStatusLine(input: {
  readonly hours: AiHoursSummary | null;
  readonly balance: AccountBalance | null;
  readonly subscription: AccountSubscription | null;
}): string {
  const { hours, balance, subscription } = input;
  const activeUsd =
    balance && balance.aiBalanceUsd > 0
      ? balance.aiBalanceUsd
      : balance && balance.balanceUsd > 0
        ? balance.balanceUsd
        : 0;
  const hasActivePlan = subscription?.status === "active" || subscription?.status === "trialing";

  if (hours) {
    if (hours.unlimited) return "Included in your plan · unlimited AI time";
    if (hours.leftMinutes !== null && hours.leftMinutes > 0) {
      return `Included in your plan · ${formatAiMinutes(hours.leftMinutes)} left`;
    }
    if (activeUsd > 0) return `Ready · balance ${formatUsd(activeUsd)}`;
    if (hours.fastUnlimited) return "Included in your plan · unlimited Fast";
    if (hasActivePlan) return "Included in your Uno plan";
    return "Ready";
  }

  if (activeUsd > 0) return `Ready · balance ${formatUsd(activeUsd)}`;
  if (hasActivePlan) return "Included in your Uno plan";
  return "Available on your Uno account";
}

const PLAN_ROWS = [
  { family: "claude", title: "Claude", pitch: "Claude Pro or Max, for deep coding and writing" },
  {
    family: "chatgpt",
    title: "ChatGPT (Codex)",
    pitch: "ChatGPT Plus or Pro, for Codex and quick reviews",
  },
  {
    family: "gemini",
    title: "Antigravity (Gemini)",
    pitch: "Google AI or Antigravity, for long context and media",
  },
] as const;

export function StepConnectAi(props: { readonly readiness: StepConnectAiReadiness }) {
  const nowMs = useNowTick();
  const yourAi = useYourAi(nowMs);
  const reachable = accountReachable();
  const subscription = useQuery({ ...subscriptionQuery(), enabled: reachable }).data ?? null;
  const balance = useQuery({ ...balanceQuery(), enabled: reachable }).data ?? null;
  const hours = aiHoursSummary({ subscription, balance });

  const [dialogChoice, setDialogChoice] = useState<ConnectChoice | null>(null);

  const unoAiLine = formatUnoAiStatusLine({ hours, balance, subscription });

  const hasPersonalSub = props.readiness.readyPlansCount > 0;

  return (
    <div className="flex flex-col gap-6" data-testid="onboarding-step-ai">
      <div>
        <h2 className="text-lg font-semibold tracking-tight text-foreground">
          Connect AI for your bots
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Uno AI comes with your plan. Add your Claude, ChatGPT, or Antigravity subscription and
          bots can use it for hard tasks and code.
        </p>
      </div>

      <Uno2Section label="Included" testId="onboarding-ai-uno">
        <Uno2Row
          leading={<ProviderLogo family="uno" />}
          title="Uno AI"
          description={unoAiLine}
          trailing={
            <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/40 px-2.5 py-0.5 text-xs font-medium text-foreground">
              <StatusDot tone={props.readiness.unoAiReady ? "ok" : "off"} />
              <span>{props.readiness.unoAiReady ? "Ready" : "Needs a plan"}</span>
            </span>
          }
        />
      </Uno2Section>

      <Uno2Section
        label="Your subscriptions"
        aside={
          yourAi.isLoading
            ? null
            : hasPersonalSub ? `${props.readiness.readyPlansCount} connected` : "We suggest adding one"
        }
        testId="onboarding-ai-plans"
      >
        {PLAN_ROWS.map((row) => {
          const ready = yourAi.plans.some((p) => p.family === row.family && p.state === "ready");
          return (
            <Uno2Row
              key={row.family}
              leading={<ProviderLogo family={row.family} />}
              title={row.title}
              description={ready ? "Connected and ready" : row.pitch}
              trailing={
                yourAi.waits[row.family] === "loading" ? (
                  // Not known yet: neither "Ready" nor "Connect".
                  <Skeleton
                    className="h-7 w-20 rounded-lg"
                    data-testid={`onboarding-ai-loading-${row.family}`}
                  />
                ) : yourAi.waits[row.family] ? (
                  <span className="text-xs text-muted-foreground" title={yourAi.checkingText}>
                    Still checking
                  </span>
                ) : ready ? (
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
                    <CheckCircle2Icon className="size-3.5 text-success" />
                    Ready
                  </span>
                ) : (
                  <QuietButton
                    onClick={() => setDialogChoice(row.family)}
                    data-testid={`onboarding-connect-${row.family}`}
                  >
                    <PlusIcon />
                    Connect
                  </QuietButton>
                )
              }
            />
          );
        })}
      </Uno2Section>

      {yourAi.plans.length > 0 || yourAi.keys.length > 0 ? (
        <Uno2Section label="Already connected" testId="onboarding-ai-connected">
          {yourAi.plans.map((plan) => {
            const account = planAccount(plan.title, plan.account);
            return (
              <Uno2Row
                key={plan.key}
                leading={<ProviderLogo family={plan.family} />}
                title={plan.title}
                titleAddon={
                  account ? (
                    <span className="truncate text-xs text-muted-foreground">{account}</span>
                  ) : null
                }
                description={planStateLine(plan, nowMs, yourAi.waits[plan.family] === "checking")}
                trailing={
                  plan.state === "signin" &&
                  (plan.family === "claude" ||
                    plan.family === "chatgpt" ||
                    plan.family === "gemini") ? (
                    <TextAction
                      onClick={() =>
                        setDialogChoice(plan.family as "claude" | "chatgpt" | "gemini")
                      }
                    >
                      Sign in
                    </TextAction>
                  ) : (
                    <StatusDot tone={plan.state === "ready" ? "ok" : "attention"} />
                  )
                }
              />
            );
          })}
          {yourAi.keys.map((keyItem) => (
            <Uno2Row
              key={keyItem.sourceId}
              leading={<ProviderLogo family="key" />}
              title={keyItem.title}
              description={keyItem.hint}
              trailing={<StatusDot tone={keyItem.state === "ready" ? "ok" : "off"} />}
            />
          ))}
        </Uno2Section>
      ) : null}

      {!hasPersonalSub && props.readiness.unoAiReady ? (
        <div
          className="flex items-start gap-2.5 rounded-xl border border-border bg-muted/35 px-4 py-3 text-xs text-muted-foreground"
          data-testid="onboarding-ai-recommend-note"
        >
          <SparklesIcon className="mt-0.5 size-3.5 shrink-0 text-foreground/75" />
          <span>
            You can continue with Uno AI alone. With your own Claude, ChatGPT, or Antigravity
            subscription, bots handle hard code faster. You can add one later in Settings.
          </span>
        </div>
      ) : null}

      {!props.readiness.canContinue ? (
        <div
          className="rounded-xl border border-warning/40 bg-warning/10 px-4 py-3 text-xs text-foreground"
          data-testid="onboarding-ai-gate-warning"
        >
          To continue, connect a subscription above or add an API key.
        </div>
      ) : null}

      <div className="flex items-center justify-between pt-1">
        <TextAction onClick={() => setDialogChoice("api")} data-testid="onboarding-connect-apikey">
          <KeyRoundIcon />
          Use your own API key
        </TextAction>
      </div>

      <AddAISourceDialog
        open={dialogChoice !== null}
        initialChoice={dialogChoice ?? "claude"}
        onOpenChange={(open) => {
          if (!open) {
            setDialogChoice(null);
            yourAi.refetch();
          }
        }}
      />
    </div>
  );
}
