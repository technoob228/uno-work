/**
 * Compact "Results" deliverables shelf preview shown inside the Tasks/Review
 * scroll so reports, docs, sites, media and PRs are always one click away —
 * never buried three screens up in chat.
 *
 * Zero colored side stripes; semantic tokens only.
 *
 * @module components/uno2/tasks/ResultsShelfPreview
 */
import {
  ChevronRightIcon,
  Code2Icon,
  FileBarChart2Icon,
  FileTextIcon,
  FilmIcon,
  GlobeIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import {
  DELIVERABLE_KIND_LABELS,
  type DeliverableItem,
  type DeliverableKind,
} from "../../../uno2/proactive/proactiveContract";
import { shortAgo } from "../../computer/home/homeModel";
import { decodeDeliverableText } from "../DeliverablesShelfPanel";
import { TextAction } from "../uno2Layout";

const PREVIEW_LIMIT = 3;

function kindIcon(kind: DeliverableKind): ReactNode {
  switch (kind) {
    case "doc":
      return <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />;
    case "site":
      return <GlobeIcon className="size-3.5 shrink-0 text-muted-foreground" />;
    case "report":
      return <FileBarChart2Icon className="size-3.5 shrink-0 text-muted-foreground" />;
    case "media":
      return <FilmIcon className="size-3.5 shrink-0 text-muted-foreground" />;
    case "code":
      return <Code2Icon className="size-3.5 shrink-0 text-muted-foreground" />;
  }
}

export function ResultsShelfPreview(props: {
  readonly items: readonly DeliverableItem[];
  readonly showBot: boolean;
  readonly onOpenItem: (item: DeliverableItem) => void;
  readonly onViewAll: () => void;
}) {
  if (props.items.length === 0) return null;
  const shown = props.items.slice(0, PREVIEW_LIMIT);
  const nowMs = Date.now();

  return (
    <section data-testid="tasks-results-shelf">
      <div className="flex min-w-0 items-baseline justify-between gap-2 px-2 pb-1.5">
        <h4 className="truncate text-xs font-medium text-foreground">Results</h4>
        <TextAction
          onClick={props.onViewAll}
          data-testid="tasks-results-view-all"
          className="text-2xs font-normal"
        >
          {props.items.length > PREVIEW_LIMIT ? `Show all ${props.items.length}` : "Browse all"}
          <ChevronRightIcon />
        </TextAction>
      </div>

      <ul className="overflow-hidden rounded-xl border border-border bg-card [&>*+*]:border-t [&>*+*]:border-border/70">
        {shown.map((item) => {
          const ts = Date.parse(item.updated_at || item.created_at);
          const ago = Number.isFinite(ts) ? shortAgo(ts, nowMs) : null;
          const metaParts = [
            DELIVERABLE_KIND_LABELS[item.kind],
            props.showBot && item.bot_name ? item.bot_name : null,
            item.project ?? null,
          ].filter(Boolean);
          return (
            <li key={item.id} className="min-w-0">
              <button
                type="button"
                onClick={() => props.onOpenItem(item)}
                data-testid={`results-preview-item-${item.id}`}
                // ui-primitives-ok: full-width clickable shelf row
                className="group flex w-full min-w-0 cursor-pointer items-center gap-2.5 px-3 py-2 text-left transition-colors hover:bg-muted/55"
              >
                {kindIcon(item.kind)}
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-center gap-1.5">
                    {!item.reviewed ? (
                      <span
                        aria-label="New"
                        className="size-1.5 shrink-0 rounded-full bg-primary"
                      />
                    ) : null}
                    <span className="min-w-0 flex-1 truncate text-[0.8125rem] font-medium text-foreground">
                      {decodeDeliverableText(item.title)}
                    </span>
                  </span>
                  <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground">
                    <span className="truncate">{metaParts.join(" · ")}</span>
                  </span>
                </span>
                {ago ? (
                  <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
                    {ago}
                  </span>
                ) : null}
                <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground/60 transition-colors group-hover:text-foreground" />
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
