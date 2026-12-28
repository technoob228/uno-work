/**
 * Single global «Закрыть выкатки» button for ops-gate approvers (Misha 28.12):
 * zero per-deploy nag cards — only one calm control that freezes all cloud
 * deploys in 1 click (with quick inline confirmation) via
 * `POST /api/v1/ops-gate/inbox/freeze`.
 *
 * Invisible (`null`) for regular customers (`gate?.approver !== true`).
 */
import { SnowflakeIcon } from "lucide-react";
import { memo, useState } from "react";

import { freezeDeploys, useDeployApprovalsStore } from "../../deployApprovals/deployApprovalsStore";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export const DEPLOY_FREEZE_LABEL = "Закрыть выкатки";
export const DEPLOY_FREEZE_CONFIRM_TEXT = "Остановить все выкатки?";
export const DEPLOY_FROZEN_LABEL = "Выкатки закрыты";
export const DEPLOY_FROZEN_TOOLTIP = "Выкатки остановлены. Разморозить — в Telegram";

export type DeployFreezeVariant = "panel" | "header" | "rail";

export function DeployFreezeConfirmContent(props: {
  readonly busy: boolean;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
  readonly emphasizePrompt?: boolean;
}) {
  return (
    <>
      <span
        className={cn(
          "text-xs",
          props.emphasizePrompt ? "font-medium text-foreground" : "text-muted-foreground",
        )}
        data-testid="deploy-freeze-confirm-text"
      >
        {DEPLOY_FREEZE_CONFIRM_TEXT}
      </span>
      <span className="inline-flex shrink-0 items-center gap-1">
        <Button
          size="xs"
          variant="destructive-outline"
          disabled={props.busy}
          onClick={props.onConfirm}
          data-testid="deploy-freeze-confirm-yes"
        >
          Да
        </Button>
        <Button
          size="xs"
          variant="ghost"
          disabled={props.busy}
          onClick={props.onCancel}
          data-testid="deploy-freeze-confirm-no"
        >
          Нет
        </Button>
      </span>
    </>
  );
}

export const DeployFreezeControl = memo(function DeployFreezeControl(props: {
  /** `panel`: inline bar inside InboxBell; `header`: sidebar header icon; `rail`: collapsed rail icon. */
  readonly variant?: DeployFreezeVariant;
  readonly className?: string;
}) {
  const approver = useDeployApprovalsStore((state) => state.gate?.approver === true);
  const frozen = useDeployApprovalsStore((state) => state.gate?.frozen === true);
  const busy = useDeployApprovalsStore((state) => state.busy.freeze === true);
  const [confirming, setConfirming] = useState(false);

  if (!approver) return null;

  const variant = props.variant ?? "panel";
  const confirmFreeze = () => {
    setConfirming(false);
    void freezeDeploys();
  };

  if (variant === "panel") {
    return (
      <div
        className={cn(
          "flex items-center justify-between gap-2 border-b border-border/60 px-3 py-1.5",
          props.className,
        )}
        data-testid="deploy-freeze-control"
      >
        {frozen ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <span
                  tabIndex={0}
                  role="status"
                  aria-label={DEPLOY_FROZEN_LABEL}
                  data-testid="deploy-freeze-status"
                  className="inline-flex items-center gap-1.5 rounded-full border border-info/30 bg-info/10 px-2.5 py-0.5 text-xs font-medium text-info outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                />
              }
            >
              <SnowflakeIcon className="size-3.5 shrink-0" />
              {DEPLOY_FROZEN_LABEL}
            </TooltipTrigger>
            <TooltipPopup side="bottom">{DEPLOY_FROZEN_TOOLTIP}</TooltipPopup>
          </Tooltip>
        ) : confirming ? (
          <DeployFreezeConfirmContent
            busy={busy}
            onConfirm={confirmFreeze}
            onCancel={() => setConfirming(false)}
          />
        ) : (
          <Button
            size="xs"
            variant="ghost"
            disabled={busy}
            onClick={() => setConfirming(true)}
            data-testid="deploy-freeze-trigger"
          >
            <SnowflakeIcon />
            {DEPLOY_FREEZE_LABEL}
          </Button>
        )}
      </div>
    );
  }

  const rail = variant === "rail";
  const side = rail ? "right" : "bottom";

  if (frozen) {
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <span
              tabIndex={0}
              role="status"
              aria-label={DEPLOY_FROZEN_LABEL}
              data-testid={rail ? "deploy-freeze-rail-status" : "deploy-freeze-header-status"}
              className={cn(
                "no-drag inline-flex shrink-0 items-center justify-center border border-info/30 bg-info/10 text-info outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
                rail ? "size-9 rounded-lg" : "size-6 rounded-md",
                props.className,
              )}
            />
          }
        >
          <SnowflakeIcon className={rail ? "size-[18px]" : "size-3.5"} />
        </TooltipTrigger>
        <TooltipPopup side={side}>{DEPLOY_FROZEN_TOOLTIP}</TooltipPopup>
      </Tooltip>
    );
  }

  return (
    <Popover open={confirming} onOpenChange={setConfirming}>
      <Tooltip disabled={confirming}>
        <TooltipTrigger
          render={
            <PopoverTrigger
              aria-label={DEPLOY_FREEZE_LABEL}
              disabled={busy}
              data-testid={rail ? "deploy-freeze-rail-trigger" : "deploy-freeze-header-trigger"}
              className={cn(
                "no-drag relative shrink-0 cursor-pointer text-muted-foreground outline-hidden transition-colors hover:bg-sidebar-row-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 data-[popup-open]:bg-sidebar-row-hover data-[popup-open]:text-foreground",
                rail
                  ? "grid size-9 place-items-center rounded-lg"
                  : "inline-flex size-6 items-center justify-center rounded-md",
                props.className,
              )}
            />
          }
        >
          <SnowflakeIcon className={rail ? "size-[18px]" : "size-3.5"} />
        </TooltipTrigger>
        <TooltipPopup side={side}>{DEPLOY_FREEZE_LABEL}</TooltipPopup>
      </Tooltip>
      <PopoverPopup
        side={side}
        align="start"
        className="w-auto [--viewport-inline-padding:0px]"
        data-testid="deploy-freeze-popover"
      >
        <div className="-my-4 flex items-center gap-2 px-3 py-2 whitespace-nowrap">
          <DeployFreezeConfirmContent
            busy={busy}
            emphasizePrompt
            onConfirm={confirmFreeze}
            onCancel={() => setConfirming(false)}
          />
        </div>
      </PopoverPopup>
    </Popover>
  );
});
