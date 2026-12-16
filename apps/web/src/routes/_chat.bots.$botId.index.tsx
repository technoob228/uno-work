import { createFileRoute } from "@tanstack/react-router";

import { FluidBotView } from "../components/uno2/FluidBotView";

/**
 * `?doc=<id>` — open that doc in the right panel (a pinned doc block in the
 * sidebar or on Home); `?draft=<text>` — prefill the composer (the block
 * catalog's "Ask a bot to build a block"). Both are cleared once used.
 */
export interface FluidBotRouteSearch {
  readonly doc?: string;
  readonly draft?: string;
  readonly task?: string;
}

export function parseFluidBotRouteSearch(search: Record<string, unknown>): FluidBotRouteSearch {
  const out: { doc?: string; draft?: string; task?: string } = {};
  const doc = search["doc"];
  if (typeof doc === "string" && /^[A-Za-z0-9_.:-]{1,100}$/.test(doc)) out.doc = doc;
  const draft = search["draft"];
  if (typeof draft === "string" && draft.trim()) out.draft = draft.trim().slice(0, 2000);
  const task = search["task"];
  if (typeof task === "string" && /^[A-Za-z0-9_.:-]{1,100}$/.test(task)) out.task = task;
  return out;
}

export const Route = createFileRoute("/_chat/bots/$botId/")({
  validateSearch: parseFluidBotRouteSearch,
  component: FluidBotDetailRouteView,
});

function FluidBotDetailRouteView() {
  const { botId } = Route.useParams();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <FluidBotView
      botId={botId}
      initialDocId={search.doc}
      initialDraft={search.draft}
      initialTaskId={search.task}
      onInitialSearchConsumed={() =>
        void navigate({
          search: (previous) => {
            const { doc: _doc, draft: _draft, task: _task, ...rest } = previous;
            return rest;
          },
          replace: true,
        })
      }
    />
  );
}
