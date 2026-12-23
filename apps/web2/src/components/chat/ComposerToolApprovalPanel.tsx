/**
 * ComposerToolApprovalPanel - "Allow this?" for an action of the uno-work MCP
 * server (show an app on the internet, publish a site, create a share link…).
 *
 * Renders above the composer of the chat that asked, like the secret panel.
 * The answer is POSTed to the environment's `/api/uno-work/approval/result`
 * with the request's one-time response token; the agent waits for it.
 */

import { memo, useState } from "react";
import { ShieldQuestionIcon } from "lucide-react";

import { useQueryClient } from "@tanstack/react-query";

import { environmentFetchJson, isEnvironmentHttpError } from "../../environments/http/target";
import {
  type ActiveToolApproval,
  markToolApprovalExpired,
  removeToolApproval,
  useToolApprovals,
} from "../../toolApprovalStore";
import { usePreviewPane } from "../preview/PreviewPaneContext";
import { tabsShowingSite } from "../sites/sitesModel";
import { unpublishSiteAsPerson } from "../sites/unpublishSite";
import { Button } from "../ui/button";

const APPROVAL_RESULT_PATH = "/api/uno-work/approval/result";
/** A site name as hosting spells it; anything else is not acted on. */
const SITE_SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;

export const ComposerToolApprovalPanel = memo(function ComposerToolApprovalPanel({
  threadId,
}: {
  threadId: string | undefined;
}) {
  const approvals = useToolApprovals();
  const matching = approvals.filter((approval) => {
    const approvalThreadId = approval.event.context?.threadId;
    return approvalThreadId === undefined || approvalThreadId === threadId;
  });
  const active = matching[0];
  if (!active) return null;
  return (
    <ToolApprovalCard
      key={active.event.requestId}
      approval={active}
      pendingCount={matching.length}
    />
  );
});

const ToolApprovalCard = memo(function ToolApprovalCard({
  approval,
  pendingCount,
}: {
  approval: ActiveToolApproval;
  pendingCount: number;
}) {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const { files: previewFiles, closeFile: closePreviewFile } = usePreviewPane();
  const { event } = approval;
  // What this app itself does on Allow comes from the computer: say it in the
  // app's own words, so the card can't name one site and take down another.
  const unpublishSlug =
    event.clientAction?.kind === "site-unpublish" && SITE_SLUG.test(event.clientAction.slug)
      ? event.clientAction.slug
      : null;

  const answer = async (approved: boolean) => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    setError(null);
    try {
      await environmentFetchJson<{ ok: boolean }>({
        environmentId: approval.environmentId,
        pathname: APPROVAL_RESULT_PATH,
        method: "POST",
        body: { requestId: event.requestId, responseToken: event.responseToken, approved },
      });
      removeToolApproval(event.requestId);
      // Allow of the agent's site_unpublish, accepted by the computer (a card
      // answered elsewhere or timed out never gets here): the person's own
      // Uno session takes the site down — a computer's token may not. The
      // tool waits a few seconds and checks; without a session here it says
      // so itself.
      if (approved && unpublishSlug !== null) {
        const siteUrl = event.clientAction?.url;
        void unpublishSiteAsPerson(unpublishSlug)
          .then((done) => {
            // The tab the agent opened would keep showing a page that is gone.
            if (!done || !siteUrl) return;
            for (const tabId of tabsShowingSite(previewFiles, siteUrl)) closePreviewFile(tabId);
          })
          .finally(() => void queryClient.invalidateQueries({ queryKey: ["uno-sites"] }));
      }
    } catch (cause) {
      if (isEnvironmentHttpError(cause) && cause.status === 404) {
        // Server no longer holds this request (restart, timeout, or answered elsewhere):
        // dim the card instead of pretending the click worked.
        markToolApprovalExpired(event.requestId);
        setIsSubmitting(false);
        return;
      }
      setError(cause instanceof Error ? cause.message : String(cause));
      setIsSubmitting(false);
    }
  };

  if (approval.expired === true) {
    return (
      <div
        data-testid="tool-approval-card"
        data-expired="true"
        className="rounded-t-[19px] border-b border-border/65 bg-muted/15 px-4 py-3 opacity-75 sm:px-5"
      >
        <div className="flex items-center gap-2">
          <ShieldQuestionIcon className="size-3.5 text-muted-foreground/50" />
          <span className="text-xs font-semibold tracking-widest text-muted-foreground/60 uppercase">
            Request expired
          </span>
        </div>
        <p className="mt-1.5 text-sm text-muted-foreground">{event.title}</p>
        <p className="mt-1 text-xs text-muted-foreground">
          This request expired. The agent will ask again if needed.
        </p>
        <div className="mt-3 flex items-center justify-end">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => removeToolApproval(event.requestId)}
          >
            Dismiss
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="tool-approval-card"
      className="rounded-t-[19px] border-b border-border/65 bg-muted/20 px-4 py-3 sm:px-5"
    >
      <div className="flex items-center gap-2">
        <ShieldQuestionIcon className="size-3.5 text-muted-foreground/60" />
        <span className="text-[11px] font-semibold tracking-widest text-muted-foreground/50 uppercase">
          {event.sensitive ? "Allow this?" : "Allow this change?"}
        </span>
        {pendingCount > 1 ? (
          <span className="flex h-5 items-center rounded-md bg-muted/60 px-1.5 text-[10px] font-medium tabular-nums text-muted-foreground/60">
            1/{pendingCount}
          </span>
        ) : null}
      </div>
      <p className="mt-1.5 text-sm text-foreground/90">{event.title}</p>
      {unpublishSlug !== null ? (
        <p className="mt-1 text-xs font-medium text-foreground/80" data-testid="approval-unpublish">
          Allow takes your site “{unpublishSlug}” off the internet.
        </p>
      ) : null}
      {event.detail ? <ApprovalDetail detail={event.detail} /> : null}
      <div className="mt-3 flex items-center justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={isSubmitting}
          onClick={() => void answer(false)}
        >
          Don't allow
        </Button>
        <Button type="button" size="sm" disabled={isSubmitting} onClick={() => void answer(true)}>
          Allow
        </Button>
      </div>
      {error ? <p className="mt-2 text-xs text-red-400">{error}</p> : null}
    </div>
  );
});

/** What Allow does: two lines, the rest on "More". */
function ApprovalDetail({ detail }: { detail: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-1 text-xs text-muted-foreground/75">
      <p className={open ? "whitespace-pre-wrap" : "line-clamp-2"}>{detail}</p>
      {detail.length > 140 ? (
        <button
          type="button"
          onClick={() => setOpen(!open)}
          className="mt-0.5 cursor-pointer font-medium text-foreground/80 hover:underline"
        >
          {open ? "Less" : "More"}
        </button>
      ) : null}
    </div>
  );
}
