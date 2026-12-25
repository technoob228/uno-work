/**
 * "Your AI" (Settings → AI, part A; Misha 14.12: "здесь не было вообще моих
 * AI, хотя они были авторизованы"): what the person has, one row each —
 * Uno AI (comes with the plan), every AI plan with its account name, its
 * limits and its state (Ready / Sign in needed / Starting / Resting), and any
 * API keys. Plans already signed in on the person's computers in Work v1 are
 * here at once, without "Connect" (`uno2/aiSetup.logic.ts` `buildYourAi`).
 *
 * Nothing about routing lives here: which plan does what is "How Uno uses
 * them" (`UnifiedAiSettings`). One way in: "Add AI plan".
 *
 * @module components/uno2/AISourcesView
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { useQuery } from "@tanstack/react-query";
import { ExternalLinkIcon, KeyRoundIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useEffect, useState } from "react";

import { aiHoursSummary, unoAiPlanLine } from "../../account/aiHours";
import { formatUsd } from "../../account/billingModel";
import { UNO_WORK_URL } from "../../account/unoAccount";
import { cn } from "../../lib/utils";
import { openInNewTab } from "../../navigation/useOpenApp";
import { planUntilText } from "../../planRoom/planRoom.logic";
import {
  type AiFamily,
  planAccount,
  planLimitName,
  type YourAiKey,
  type YourAiPlan,
} from "../../uno2/aiSetup.logic";
import { samplesOnly } from "../../uno2/sampleData";
import { useYourAi } from "../../uno2/useAiSetup";
import { useAISourcesMutations } from "../../uno2/useUno2Data";
import { AntigravityIcon, ClaudeAI, OpenAI, UnoIcon } from "../Icons";
import { Meter } from "../computer/computerUi";
import { accountReachable, balanceQuery, subscriptionQuery } from "../myuno/myUnoQueries";
import { SettingsSection } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator } from "../ui/menu";
import { Skeleton } from "../ui/skeleton";
import { toastManager } from "../ui/toast";
import {
  AddAISourceDialog,
  type ConnectChoice,
  SignInOnComputerDialog,
  type SignInPlaceOnComputer,
} from "./AddAISourceDialog";
import { MoreMenuTrigger, TextAction, Uno2Page, Uno2PageHeader, Uno2Row } from "./uno2Layout";

export {
  AddAISourceBody,
  AddAISourceDialog,
  aiSourceKindPostsRecord,
  SIGN_IN_PROVIDERS,
  SignInProviderPanel,
} from "./AddAISourceDialog";

/** The family's mark on a calm tile (a key for an API key). */
export function ProviderLogo(props: { readonly family: AiFamily | "uno" | "key" }) {
  const glyph =
    props.family === "claude" ? (
      <ClaudeAI className="size-4" />
    ) : props.family === "chatgpt" ? (
      <OpenAI className="size-4" />
    ) : props.family === "gemini" ? (
      <AntigravityIcon className="size-4" />
    ) : props.family === "uno" ? (
      <UnoIcon className="size-4" />
    ) : (
      <KeyRoundIcon className="size-4 text-muted-foreground" />
    );
  return (
    <span
      aria-hidden
      className="grid size-8 shrink-0 place-items-center rounded-lg border border-border bg-background"
    >
      {glyph}
    </span>
  );
}

/** Resting countdowns stay live; 15 seconds is enough for "14m". */
export function useNowTick(): number {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, []);
  return nowMs;
}

/**
 * `Ready · In your cloud session`, `Sign in needed`, `Resting until 9:40 PM`,
 * `On MacBook Air · bots can use it only through that computer`. While the
 * row isn't settled, only where it was found: `On MacBook Air`.
 */
export function planStateLine(plan: YourAiPlan, nowMs: number, checking = false): string {
  if (checking && plan.place.kind === "computer") return `On ${ownComputerName(plan.place.name)}`;
  const where =
    plan.place.kind === "cloud" ? "In your cloud session" : `Signed in on ${plan.place.name}`;
  switch (plan.state) {
    case "ready":
      return `Ready · ${where}`;
    case "local":
      return `On ${plan.place.kind === "computer" ? ownComputerName(plan.place.name) : "your computer"} · bots can use it only through that computer`;
    case "signin":
      return plan.place.kind === "computer"
        ? `Sign in needed on ${ownComputerName(plan.place.name)}`
        : "Sign in needed";
    case "starting":
      return "Starting";
    case "paused":
      return "Paused";
    case "resting": {
      const until = plan.restingUntil ? planUntilText(plan.restingUntil, nowMs) : null;
      return until ? `Resting until ${until}` : "Resting";
    }
  }
}

/** Plans saved before 0.0.225 call every Mac "Mac": say whose. */
const ownComputerName = (name: string) => (name === "Mac" ? "your Mac" : name);

/** Where a plan that lost its sign-in gets it back: the computer it is signed in on, never another one. */
function signInPlaceOf(plan: YourAiPlan): SignInPlaceOnComputer | null {
  if (plan.family !== "gemini" || plan.place.kind !== "computer" || !plan.place.environmentId) {
    return null;
  }
  return {
    environmentId: plan.place.environmentId as EnvironmentId,
    computerName: ownComputerName(plan.place.name),
    driver: "antigravity",
    planTitle: plan.title,
    sourceId: plan.sourceId,
  };
}

/** The plan "Add AI plan" opens on for a family; Grok has none yet. */
const CONNECT_CHOICE: Readonly<Partial<Record<AiFamily, ConnectChoice>>> = {
  claude: "claude",
  chatgpt: "chatgpt",
  gemini: "gemini",
};

/** Holds a plan's place until the account's list is here. */
export function PlansLoadingRow() {
  return (
    <div
      className="flex items-center gap-3.5 px-5 py-3.5"
      aria-busy="true"
      aria-label="Loading your AI plans"
      data-testid="your-ai-loading"
    >
      <Skeleton className="size-8 rounded-lg" />
      <div className="flex flex-col gap-1.5">
        <Skeleton className="h-4 w-32 rounded" />
        <Skeleton className="h-3 w-48 rounded" />
      </div>
    </div>
  );
}

/**
 * The plan's limits, as small meters: `Weekly 71%`, `Gemini 5-hour 18%`. The
 * names take the room they need: a cut one doesn't say which limit it is.
 */
function PlanLimits(props: { readonly plan: YourAiPlan }) {
  const windows = props.plan.windows.slice(0, 2);
  if (windows.length === 0) return null;
  return (
    <span
      className="grid grid-cols-[auto_5rem_2rem] items-center gap-x-2 gap-y-1 text-2xs text-muted-foreground tabular-nums"
      data-testid={`your-ai-limits-${props.plan.key}`}
    >
      {windows.map((window) => (
        <span
          key={window.label}
          className="contents"
          title={`${window.label}: ${window.usedPercent}% used`}
        >
          <span className="max-w-40 truncate">{planLimitName(window.label)}</span>
          <Meter value={window.usedPercent} className="h-1" />
          <span className="text-right">{window.usedPercent}%</span>
        </span>
      ))}
    </span>
  );
}

function PlanRow(props: {
  readonly plan: YourAiPlan;
  readonly nowMs: number;
  /** Not settled: another source may still turn it into a plan bots use. */
  readonly checking: boolean;
  readonly busy: boolean;
  readonly onSignIn: (family: AiFamily) => void;
  /** Signs in anew on the computer the plan lives on. */
  readonly onSignInThere: (place: SignInPlaceOnComputer) => void;
  readonly onPause: (paused: boolean) => void;
  readonly onRemove: () => void;
}) {
  const { plan } = props;
  const there = signInPlaceOf(plan);
  const attention = plan.state === "signin" || plan.state === "resting";
  const account = planAccount(plan.title, plan.account);
  return (
    <Uno2Row
      testId={`your-ai-plan-${plan.key}`}
      leading={<ProviderLogo family={plan.family} />}
      title={plan.title}
      titleAddon={
        account ? <span className="truncate text-xs text-muted-foreground">{account}</span> : null
      }
      description={
        <span className={cn(attention && "text-warning-foreground")}>
          {planStateLine(plan, props.nowMs, props.checking)}
        </span>
      }
      trailing={
        <>
          {plan.state === "signin" ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => (there ? props.onSignInThere(there) : props.onSignIn(plan.family))}
              data-testid={`your-ai-sign-in-${plan.key}`}
            >
              Sign in
            </Button>
          ) : (
            <PlanLimits plan={plan} />
          )}
          {plan.state === "local" && !props.checking && CONNECT_CHOICE[plan.family] ? (
            <TextAction
              onClick={() => props.onSignIn(plan.family)}
              data-testid={`your-ai-add-for-bots-${plan.key}`}
            >
              Add for bots
            </TextAction>
          ) : null}
          {plan.sourceId ? (
            <Menu>
              <MoreMenuTrigger label={`${plan.title} options`} />
              <MenuPopup align="end" side="bottom" className="min-w-44">
                <MenuItem
                  disabled={props.busy}
                  onClick={() => props.onPause(plan.state !== "paused")}
                >
                  {plan.state === "paused" ? "Resume" : "Pause"}
                </MenuItem>
                <MenuSeparator />
                <MenuItem variant="destructive" onClick={props.onRemove}>
                  <Trash2Icon />
                  Remove
                </MenuItem>
              </MenuPopup>
            </Menu>
          ) : null}
        </>
      }
    />
  );
}

function KeyRow(props: {
  readonly item: YourAiKey;
  readonly busy: boolean;
  readonly onPause: (paused: boolean) => void;
  readonly onRemove: () => void;
}) {
  const { item } = props;
  return (
    <Uno2Row
      testId={`your-ai-key-${item.sourceId}`}
      leading={<ProviderLogo family="key" />}
      title={item.title}
      description={item.state === "paused" ? `${item.hint} · Paused` : item.hint}
      trailing={
        <Menu>
          <MoreMenuTrigger label={`${item.title} options`} />
          <MenuPopup align="end" side="bottom" className="min-w-44">
            <MenuItem disabled={props.busy} onClick={() => props.onPause(item.state !== "paused")}>
              {item.state === "paused" ? "Resume" : "Pause"}
            </MenuItem>
            <MenuSeparator />
            <MenuItem variant="destructive" onClick={props.onRemove}>
              <Trash2Icon />
              Remove
            </MenuItem>
          </MenuPopup>
        </Menu>
      }
    />
  );
}

/** Uno AI: always there with an Uno account, with the AI time left and the account's balance. */
function UnoAiRow() {
  const reachable = accountReachable();
  const balance = useQuery({ ...balanceQuery(), enabled: reachable }).data ?? null;
  const plan = useQuery({ ...subscriptionQuery(), enabled: reachable });
  const subscription = plan.data ?? null;
  // Until the plan is read, the neutral words: never "no plan" to someone who has one.
  const hours = plan.isSuccess ? aiHoursSummary({ subscription, balance }) : null;
  return (
    <Uno2Row
      testId="your-ai-uno"
      leading={<ProviderLogo family="uno" />}
      title="Uno AI"
      description={unoAiPlanLine(hours, subscription !== null || !plan.isSuccess)}
      trailing={
        balance ? (
          <span
            className="text-xs text-muted-foreground tabular-nums"
            data-testid="your-ai-uno-balance"
          >
            {balance.balanceUsd >= 1000
              ? `$${balance.balanceUsd.toLocaleString("en-US", {
                  minimumFractionDigits: Number.isInteger(Math.round(balance.balanceUsd * 100) / 100) ? 0 : 2,
                  maximumFractionDigits: 2,
                })}`
              : formatUsd(balance.balanceUsd)}{" "}
            balance
          </span>
        ) : null
      }
    />
  );
}

/** Part A: Uno AI, the plans, the keys — one list. */
export function YourAISection(props: { readonly onAdd: (choice: ConnectChoice) => void }) {
  const nowMs = useNowTick();
  const yourAi = useYourAi(nowMs);
  const { updateSource, deleteSource } = useAISourcesMutations();
  const busy = updateSource.isPending || deleteSource.isPending;
  const [signInAt, setSignInAt] = useState<SignInPlaceOnComputer | null>(null);
  const waits = Object.values(yourAi.waits);
  const nothingYet = yourAi.plans.length === 0 && yourAi.keys.length === 0;
  const grey = nothingYet && waits.includes("loading");
  const pause = (sourceId: string, paused: boolean) =>
    void updateSource.mutateAsync({ id: sourceId, patch: { enabled: !paused } });
  const remove = (sourceId: string, title: string) =>
    void deleteSource
      .mutateAsync(sourceId)
      .then(() => toastManager.add({ type: "info", title: `${title} removed` }));

  return (
    <div data-testid="your-ai-section">
      <SettingsSection
        title="Your AI"
        // In the header, so the list doesn't move when the last source answers.
        headerAction={
          waits.length > 0 && !grey ? (
            <span data-testid="your-ai-still-checking">{yourAi.checkingText}</span>
          ) : null
        }
      >
        <div className="divide-y divide-border/60">
          <UnoAiRow />
          {yourAi.plans.map((plan) => (
            <PlanRow
              key={plan.key}
              plan={plan}
              nowMs={nowMs}
              checking={yourAi.waits[plan.family] === "checking"}
              busy={busy}
              onSignIn={(family) =>
                props.onAdd(CONNECT_CHOICE[family] ?? "claude")
              }
              onSignInThere={setSignInAt}
              onPause={(paused) => plan.sourceId && pause(plan.sourceId, paused)}
              onRemove={() => plan.sourceId && remove(plan.sourceId, plan.title)}
            />
          ))}
          {yourAi.keys.map((item) => (
            <KeyRow
              key={item.key}
              item={item}
              busy={busy}
              onPause={(paused) => pause(item.sourceId, paused)}
              onRemove={() => remove(item.sourceId, item.title)}
            />
          ))}
          {grey ? <PlansLoadingRow /> : null}
          {!accountReachable() && !samplesOnly() ? (
            <Uno2Row
              testId="your-ai-sign-in"
              title="Sign in to Uno to see your saved AI plans"
              description="Plans on your computers are shown."
              trailing={
                <TextAction onClick={() => openInNewTab(UNO_WORK_URL)}>
                  <ExternalLinkIcon />
                  Sign in to Uno
                </TextAction>
              }
            />
          ) : yourAi.isError ? (
            <Uno2Row
              testId="your-ai-load-error"
              title="Couldn't load your saved AI plans"
              description="Plans on your computers are shown. Nothing was changed."
              trailing={
                <TextAction disabled={yourAi.isRefetching} onClick={yourAi.refetch}>
                  Try again
                </TextAction>
              }
            />
          ) : nothingYet && waits.length === 0 ? (
            <Uno2Row
              testId="your-ai-empty"
              title="Have Claude, ChatGPT or Antigravity? Add it and Uno uses it first."
              trailing={
                <TextAction onClick={() => props.onAdd("claude")} data-testid="your-ai-empty-add">
                  <PlusIcon />
                  Add AI plan
                </TextAction>
              }
            />
          ) : null}
        </div>
      </SettingsSection>
      <SignInOnComputerDialog place={signInAt} onClose={() => setSignInAt(null)} />
    </div>
  );
}

// ── Old screen (`/ai-sources`, redirects to Settings → AI in 2.0) ─────────────

export function AISourcesView() {
  const add = useAddAiPlanDialog();
  return (
    <Uno2Page testId="ai-sources-view" overlay={add.dialog}>
      <Uno2PageHeader title="AI" description="Your AI plans and how Uno uses them." />
      <YourAISection onAdd={add.open} />
    </Uno2Page>
  );
}

/** "Add AI plan" and its dialog, remembering the choice through the fade-out. */
export function useAddAiPlanDialog() {
  const [isOpen, setIsOpen] = useState(false);
  const [choice, setChoice] = useState<ConnectChoice>("claude");
  return {
    open: (next: ConnectChoice = "claude") => {
      setChoice(next);
      setIsOpen(true);
    },
    dialog: <AddAISourceDialog open={isOpen} initialChoice={choice} onOpenChange={setIsOpen} />,
  };
}
