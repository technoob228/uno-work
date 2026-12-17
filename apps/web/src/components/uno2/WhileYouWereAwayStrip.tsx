/**
 * "While you were away" compact 1-line calm summary strip for Home.
 * Behind the `proactivity` feature flag (off by default).
 *
 * Only rendered when there are new finished tasks, review items, or new
 * deliverables since the previous visit. Dismissible in one click; provides
 * direct jumps straight into Review or Ready.
 *
 * Zero colored side stripes; Light & Dark theme ready.
 *
 * @module components/uno2/WhileYouWereAwayStrip
 */
import { useNavigate } from "@tanstack/react-router";
import { ArrowUpRightIcon, XIcon } from "lucide-react";

import { useBotReviewPanelStore } from "../../uno2/botReviewPanelStore";
import { type AwaySummary, formatAwayCompactSummary } from "../../uno2/proactive/proactiveContract";
import { useWhileYouWereAway } from "../../uno2/proactive/useProactive";
import { readLastBotId, useFluidBots } from "../../uno2/useUno2Data";
import { StatusDot, TextAction } from "./uno2Layout";

/** Pure presentation strip — easily unit-tested without router/query mocks. */
export function WhileYouWereAwayStripView(props: {
  readonly summary: AwaySummary | null;
  readonly onOpenReview: () => void;
  readonly onOpenDeliverables: () => void;
  readonly onDismiss: () => void;
}) {
  if (!props.summary || !props.summary.has_updates) return null;
  const line = formatAwayCompactSummary(props.summary);
  if (!line) return null;

  return (
    <div
      role="status"
      data-testid="while-you-were-away-strip"
      className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl border border-border bg-card/85 px-3.5 py-2 text-xs text-foreground"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <StatusDot tone={props.summary.waiting_review_count > 0 ? "attention" : "ok"} />
        <span className="truncate">
          <strong className="font-medium text-foreground">While you were away:</strong>{" "}
          <span className="text-muted-foreground">{line}</span>
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-2.5">
        {props.summary.waiting_review_count > 0 || props.summary.done_count > 0 ? (
          <TextAction
            onClick={props.onOpenReview}
            data-testid="away-open-review"
            className="text-xs font-medium text-foreground hover:text-primary"
          >
            <span>Review</span>
            <ArrowUpRightIcon />
          </TextAction>
        ) : null}

        {props.summary.new_deliverables_count > 0 ? (
          <TextAction
            onClick={props.onOpenDeliverables}
            data-testid="away-open-deliverables"
            className="text-xs font-medium text-foreground hover:text-primary"
          >
            <span>Ready</span>
            <ArrowUpRightIcon />
          </TextAction>
        ) : null}

        <button
          type="button"
          aria-label="Dismiss"
          data-testid="away-dismiss"
          onClick={props.onDismiss}
          className="grid size-5 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <XIcon className="size-3" />
        </button>
      </div>
    </div>
  );
}

/** Connected "While you were away" strip for Home (Work 2.0 only). */
export function WhileYouWereAwayStrip(props: { readonly enabled?: boolean } = {}) {
  const enabled = props.enabled ?? true;
  const navigate = useNavigate();
  const { data: bots } = useFluidBots({ enabled });
  const away = useWhileYouWereAway({ enabled });
  const openReview = useBotReviewPanelStore((s) => s.openReview);
  const openDeliverables = useBotReviewPanelStore((s) => s.openDeliverables);

  const targetBotId = bots?.[0]?.id ?? readLastBotId();

  const jumpTo = (tab: "review" | "deliverables") => {
    if (tab === "review") openReview({ openedPane: true });
    else openDeliverables({ openedPane: true });
    void navigate({ to: "/bots/$botId", params: { botId: targetBotId } });
  };

  return (
    <WhileYouWereAwayStripView
      summary={away.summary}
      onOpenReview={() => jumpTo("review")}
      onOpenDeliverables={() => jumpTo("deliverables")}
      onDismiss={away.dismiss}
    />
  );
}
