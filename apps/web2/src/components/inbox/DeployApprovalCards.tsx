/**
 * Deploy-window requests at the top of the Inbox (the sidebar's list, the
 * rail's "Needs you", the bell) and in a compact banner above the chat
 * composer (`placement="composer"`): a separate kind of entry — they come from
 * the console's ops gate, not from a computer's Inbox (deployApprovals/).
 *
 * A waiting request: what is shipped, which machine asks, for how long —
 * «Открыть на N мин» (the console's Touch ID page in the browser) and
 * «Отказать», always both: when Touch ID is not bound yet, «Включить Touch ID»
 * sends a one-time enrollment link straight to the approver's Telegram DM and
 * polls fast until the passkey is ready. An open window: «Закрыть сейчас». And
 * «Заморозить всё» for the whole gate. Decided ones stay for a while in the
 * Inbox with the console's own line. The same card opens on its own from a
 * notification (DeployRequestDialog).
 */
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  ExternalLinkIcon,
  KeyRoundIcon,
  LockKeyholeOpenIcon,
  ShieldAlertIcon,
  SnowflakeIcon,
} from "lucide-react";
import { type ReactNode, memo, useState } from "react";

import {
  type DeployCardAction,
  type DeployRequest,
  composerDeployRequests,
  deployCardView,
  visibleRequests,
} from "../../deployApprovals/deployApprovals.logic";
import {
  closeDeployWindow,
  denyDeployRequest,
  freezeDeploys,
  openDeployApprovalPage,
  requestEnroll,
  useDeployApprovalsStore,
} from "../../deployApprovals/deployApprovalsStore";
import { useMinuteClock } from "../../hooks/useMinuteClock";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";

const ENROLL_SENT_TEXT =
  "Ссылка отправлена в твой Telegram (живёт 15 мин) — открой её и подтверди отпечатком";

export const DeployApprovalCards = memo(function DeployApprovalCards(props: {
  /** "Needs you" lists: only what waits or is open now. */
  readonly liveOnly?: boolean | undefined;
  /** "composer": compact single active card above the chat composer with an «ещё N» expander. */
  readonly placement?: "inbox" | "composer" | undefined;
  readonly className?: string | undefined;
}) {
  const gate = useDeployApprovalsStore((state) => state.gate);
  const busy = useDeployApprovalsStore((state) => state.busy);
  const [expanded, setExpanded] = useState(false);
  // Re-render every minute: "осталось N мин" and windows running out.
  useMinuteClock();
  const nowMs = Date.now();

  if (props.placement === "composer") {
    const active = composerDeployRequests(gate, nowMs);
    if (!gate?.approver || active.length === 0) return null;
    const extraCount = Math.max(0, active.length - 1);
    const shown = expanded ? active : active.slice(0, 1);

    return (
      <section
        aria-label="Окна в прод"
        className={cn("mb-2 flex flex-col gap-1.5", props.className)}
        data-testid="deploy-approvals-composer"
      >
        <ul className="flex flex-col gap-1.5">
          {shown.map((request, index) => (
            <DeployCard
              key={request.id}
              request={request}
              nowMs={nowMs}
              gate={gate}
              busy={busy[String(request.id)] === true}
              compact
              headerExtra={
                index === 0 ? (
                  <div className="flex shrink-0 items-center gap-1">
                    {gate.frozen ? (
                      <span className="inline-flex items-center gap-1 text-2xs text-info">
                        <SnowflakeIcon className="size-3" />
                        Заморожено
                      </span>
                    ) : null}
                    {extraCount > 0 ? (
                      <Button
                        size="xs"
                        variant="ghost"
                        aria-expanded={expanded}
                        onClick={() => setExpanded((prev) => !prev)}
                        data-testid="deploy-composer-more"
                      >
                        {expanded ? "Свернуть" : `ещё ${extraCount}`}
                        {expanded ? <ChevronUpIcon /> : <ChevronDownIcon />}
                      </Button>
                    ) : null}
                  </div>
                ) : null
              }
            />
          ))}
        </ul>
      </section>
    );
  }

  const requests = visibleRequests(gate, nowMs, props.liveOnly ? 0 : 3);
  if (!gate?.approver || requests.length === 0) return null;
  const anyLive = requests.some((q) => deployCardView(q, nowMs, gate).tone !== "done");

  return (
    <section
      aria-label="Окна в прод"
      className={cn("flex flex-col gap-1 px-1 pb-1.5", props.className)}
      data-testid="deploy-approvals"
    >
      <div className="flex h-6 items-center gap-1 pl-1">
        <span className="flex-1 text-[11px] font-medium tracking-wide text-muted-foreground/80 uppercase">
          Окна в прод
        </span>
        {gate.frozen ? (
          <span className="inline-flex items-center gap-1 pr-1 text-[11px] text-info">
            <SnowflakeIcon className="size-3" />
            Всё заморожено
          </span>
        ) : anyLive ? (
          <FreezeButton busy={busy.freeze === true} />
        ) : null}
      </div>
      <ul className="flex flex-col gap-1">
        {requests.map((request) => (
          <DeployCard
            key={request.id}
            request={request}
            nowMs={nowMs}
            gate={gate}
            busy={busy[String(request.id)] === true}
          />
        ))}
      </ul>
    </section>
  );
});

export function DeployCard(props: {
  request: DeployRequest;
  nowMs: number;
  gate: Parameters<typeof deployCardView>[2];
  busy: boolean;
  /** A dialog: a plain block, not a list item. */
  as?: "li" | "div";
  /** Compact banner layout above the chat composer. */
  compact?: boolean;
  /** Optional right-side header slot (e.g. «ещё N» expander in composer placement). */
  headerExtra?: ReactNode;
  /** After a press that decides it (Отказать, Закрыть сейчас, the Touch ID page opened). */
  onPressed?: () => void;
}) {
  const enrollBusy = useDeployApprovalsStore((state) => state.enrollBusy);
  const enrollSent = useDeployApprovalsStore((state) => state.enrollSent);
  const enrollError = useDeployApprovalsStore((state) => state.enrollError);
  const view = deployCardView(props.request, props.nowMs, props.gate);
  const Icon = view.tone === "open" ? LockKeyholeOpenIcon : ShieldAlertIcon;
  const needsPasskey = view.tone === "waiting" && view.openState === "no-passkey";
  // «Открыть» that can't open from here (frozen / touch-id-off) says why, in the card.
  const [whyShown, setWhyShown] = useState(false);
  const showWhy =
    !needsPasskey && view.openBlocked !== null && (whyShown || view.openState === "frozen");
  const press = (action: DeployCardAction) => {
    if (action === "open") {
      if (view.openBlocked !== null || !openDeployApprovalPage(props.request)) {
        setWhyShown(true);
        return;
      }
    } else if (action === "deny") void denyDeployRequest(props.request);
    else void closeDeployWindow(props.request);
    props.onPressed?.();
  };
  const Root = props.as ?? "li";
  return (
    <Root
      className={cn(
        "list-none border",
        props.compact ? "rounded-xl px-3 py-2" : "rounded-lg px-2.5 py-2",
        view.tone === "waiting" && "border-warning/40 bg-warning/5",
        view.tone === "open" && "border-destructive/40 bg-destructive/5",
        view.tone === "done" && "border-border/60 opacity-75",
      )}
      data-testid={`deploy-card-${props.request.id}`}
    >
      <div className="flex items-start gap-2">
        <Icon
          className={cn(
            "mt-0.5 size-4 shrink-0",
            view.tone === "waiting" && "text-warning",
            view.tone === "open" && "text-destructive",
            view.tone === "done" && "text-muted-foreground",
          )}
        />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex items-center justify-between gap-2">
            <span className={cn("truncate font-medium", props.compact ? "text-xs" : "text-sm")}>
              {view.title}
            </span>
            {props.headerExtra}
          </div>
          <span
            className={cn(
              "text-xs leading-snug break-words text-foreground/80",
              props.compact ? "line-clamp-2" : "line-clamp-3",
            )}
          >
            {view.summary}
          </span>
          <span className="text-[11px] text-muted-foreground/80">{view.meta}</span>
        </div>
      </div>
      {needsPasskey && enrollSent ? (
        <div
          className="mt-2 ml-6 flex items-start gap-1.5 rounded-lg border border-border/70 bg-background/70 px-2.5 py-1.5 text-2xs leading-snug text-foreground/90"
          role="status"
          data-testid={`deploy-enroll-sent-${props.request.id}`}
        >
          <CheckIcon className="mt-0.5 size-3.5 shrink-0 text-success" />
          <span>{ENROLL_SENT_TEXT}</span>
        </div>
      ) : null}
      {view.actions.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 pt-2 pl-6">
          {view.actions.map((action) =>
            action === "open" ? (
              needsPasskey ? (
                enrollSent ? (
                  <Button
                    key={action}
                    size="xs"
                    variant="ghost"
                    disabled={props.busy || enrollBusy}
                    onClick={() => void requestEnroll()}
                    data-testid={`deploy-enroll-retry-${props.request.id}`}
                  >
                    {enrollBusy ? "Отправляем…" : "Отправить снова"}
                  </Button>
                ) : (
                  <Button
                    key={action}
                    size="xs"
                    disabled={props.busy || enrollBusy}
                    onClick={() => void requestEnroll()}
                    title="Отправит одноразовую ссылку привязки Touch ID в ваш Telegram"
                    data-testid={`deploy-enroll-${props.request.id}`}
                  >
                    <KeyRoundIcon />
                    {enrollBusy ? "Отправляем…" : "Включить Touch ID"}
                  </Button>
                )
              ) : (
                <Button
                  key={action}
                  size="xs"
                  disabled={props.busy || view.openState === "frozen"}
                  onClick={() => press(action)}
                  title={view.openBlocked ?? "Откроется страница консоли — подтвердите Touch ID"}
                  data-testid={`deploy-open-${props.request.id}`}
                >
                  {view.openLabel}
                  {view.openState === "ready" ? <ExternalLinkIcon /> : null}
                </Button>
              )
            ) : action === "deny" ? (
              <Button
                key={action}
                size="xs"
                variant="outline"
                disabled={props.busy}
                onClick={() => press(action)}
                data-testid={`deploy-deny-${props.request.id}`}
              >
                Отказать
              </Button>
            ) : (
              <Button
                key={action}
                size="xs"
                variant="destructive-outline"
                disabled={props.busy}
                onClick={() => press(action)}
              >
                Закрыть сейчас
              </Button>
            ),
          )}
        </div>
      ) : null}
      {needsPasskey && enrollError ? (
        <p
          className="pt-1.5 pl-6 text-2xs leading-snug text-destructive-foreground"
          role="alert"
          data-testid={`deploy-enroll-error-${props.request.id}`}
        >
          {enrollError}
        </p>
      ) : null}
      {showWhy ? (
        <p
          className="pt-1.5 pl-6 text-[11px] leading-snug text-muted-foreground"
          role="status"
          data-testid={`deploy-open-why-${props.request.id}`}
        >
          {view.openBlocked}
        </p>
      ) : null}
    </Root>
  );
}

function FreezeButton({ busy }: { busy: boolean }) {
  const [confirming, setConfirming] = useState(false);
  if (!confirming) {
    return (
      <Button size="xs" variant="ghost" disabled={busy} onClick={() => setConfirming(true)}>
        <SnowflakeIcon />
        Заморозить всё
      </Button>
    );
  }
  return (
    <span className="inline-flex items-center gap-1">
      <span className="text-[11px] text-muted-foreground">Закрыть окна и отказать всем?</span>
      <Button
        size="xs"
        variant="destructive-outline"
        disabled={busy}
        onClick={() => {
          setConfirming(false);
          void freezeDeploys();
        }}
      >
        Да
      </Button>
      <Button size="xs" variant="ghost" onClick={() => setConfirming(false)}>
        Нет
      </Button>
    </span>
  );
}
