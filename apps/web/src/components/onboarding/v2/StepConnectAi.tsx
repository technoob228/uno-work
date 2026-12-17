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
  const hasActivePlan =
    subscription?.status === "active" || subscription?.status === "trialing";

  if (hours) {
    if (hours.unlimited) return "Включён в тариф · безлимитное AI-время";
    if (hours.leftMinutes !== null && hours.leftMinutes > 0) {
      return `Включён в тариф · осталось ${formatAiMinutes(hours.leftMinutes)}`;
    }
    if (activeUsd > 0) return `Готово · баланс ${formatUsd(activeUsd)}`;
    if (hours.fastUnlimited) return "Включён в тариф · Fast безлимитный";
    if (hasActivePlan) return "Включён в ваш тариф Uno";
    return "Готово";
  }

  if (activeUsd > 0) return `Готово · баланс ${formatUsd(activeUsd)}`;
  if (hasActivePlan) return "Включён в ваш тариф Uno";
  return "Доступен на вашем аккаунте Uno";
}

export function StepConnectAi(props: { readonly readiness: StepConnectAiReadiness }) {
  const nowMs = useNowTick();
  const yourAi = useYourAi(nowMs);
  const reachable = accountReachable();
  const subscription = useQuery({ ...subscriptionQuery(), enabled: reachable }).data ?? null;
  const balance = useQuery({ ...balanceQuery(), enabled: reachable }).data ?? null;
  const hours = aiHoursSummary({ subscription, balance });

  const [dialogChoice, setDialogChoice] = useState<ConnectChoice | null>(null);

  const unoAiLine = formatUnoAiStatusLine({ hours, balance, subscription });

  const hasClaude = yourAi.plans.some((p) => p.family === "claude" && p.state === "ready");
  const hasChatgpt = yourAi.plans.some((p) => p.family === "chatgpt" && p.state === "ready");
  const hasGemini = yourAi.plans.some((p) => p.family === "gemini" && p.state === "ready");
  const hasPersonalSub = props.readiness.readyPlansCount > 0;

  return (
    <div className="flex flex-col gap-6" data-testid="onboarding-step-ai">
      <div>
        <h2 className="text-lg font-semibold tracking-tight text-foreground">
          Подключите ИИ для вашей команды
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Uno AI уже работает на тарифе. Подключите личные подписки Claude, ChatGPT или Antigravity
          — боты смогут использовать их для сложных задач и кода.
        </p>
      </div>

      <Uno2Section label="Включено в аккаунт" testId="onboarding-ai-uno">
        <Uno2Row
          leading={<ProviderLogo family="uno" />}
          title="Uno AI"
          description={unoAiLine}
          trailing={
            <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/40 px-2.5 py-0.5 text-xs font-medium text-foreground">
              <StatusDot tone={props.readiness.unoAiReady ? "ok" : "off"} />
              <span>{props.readiness.unoAiReady ? "Готово" : "Ожидает тариф"}</span>
            </span>
          }
        />
      </Uno2Section>

      <Uno2Section
        label="Личные подписки"
        aside={
          hasPersonalSub
            ? `Подключено: ${props.readiness.readyPlansCount}`
            : "Рекомендуем добавить хотя бы одну"
        }
        testId="onboarding-ai-plans"
      >
        <Uno2Row
          leading={<ProviderLogo family="claude" />}
          title="Claude"
          description={
            hasClaude
              ? "Подписка подключена и готова к работе"
              : "Подключите Claude Pro / Max для глубокого кода и текстов"
          }
          trailing={
            hasClaude ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
                <CheckCircle2Icon className="size-3.5 text-success" />
                Готово
              </span>
            ) : (
              <QuietButton
                onClick={() => setDialogChoice("claude")}
                data-testid="onboarding-connect-claude"
              >
                <PlusIcon />
                Подключить
              </QuietButton>
            )
          }
        />
        <Uno2Row
          leading={<ProviderLogo family="chatgpt" />}
          title="ChatGPT (Codex)"
          description={
            hasChatgpt
              ? "Подписка подключена и готова к работе"
              : "Подключите ChatGPT Plus / Pro для Codex и быстрого ревью"
          }
          trailing={
            hasChatgpt ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
                <CheckCircle2Icon className="size-3.5 text-success" />
                Готово
              </span>
            ) : (
              <QuietButton
                onClick={() => setDialogChoice("chatgpt")}
                data-testid="onboarding-connect-chatgpt"
              >
                <PlusIcon />
                Подключить
              </QuietButton>
            )
          }
        />
        <Uno2Row
          leading={<ProviderLogo family="gemini" />}
          title="Antigravity (Gemini)"
          description={
            hasGemini
              ? "Подписка подключена и готова к работе"
              : "Подключите Google AI / Antigravity для длинного контекста и медиа"
          }
          trailing={
            hasGemini ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
                <CheckCircle2Icon className="size-3.5 text-success" />
                Готово
              </span>
            ) : (
              <QuietButton
                onClick={() => setDialogChoice("gemini")}
                data-testid="onboarding-connect-gemini"
              >
                <PlusIcon />
                Подключить
              </QuietButton>
            )
          }
        />
      </Uno2Section>

      {yourAi.plans.length > 0 || yourAi.keys.length > 0 ? (
        <Uno2Section label="Уже подключено в аккаунте" testId="onboarding-ai-connected">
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
                description={planStateLine(plan, nowMs)}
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
                      Войти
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
            Можно продолжить только с Uno AI, но с личной подпиской Claude, ChatGPT или Antigravity
            боты быстрее справляются со сложным кодом. Подключить подписку можно и позже в
            Настройках.
          </span>
        </div>
      ) : null}

      {!props.readiness.canContinue ? (
        <div
          className="rounded-xl border border-warning/40 bg-warning/10 px-4 py-3 text-xs text-foreground"
          data-testid="onboarding-ai-gate-warning"
        >
          Чтобы продолжить, нужен хотя бы один готовый источник ИИ — подключите подписку выше или
          добавьте API-ключ.
        </div>
      ) : null}

      <div className="flex items-center justify-between pt-1">
        <TextAction onClick={() => setDialogChoice("api")} data-testid="onboarding-connect-apikey">
          <KeyRoundIcon />
          Использовать свой API-ключ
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
