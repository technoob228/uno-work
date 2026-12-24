/**
 * The bot opened something while the person was busy with something else on the
 * right: a word about it over the lower edge, one press away. It stands above
 * the box for words, or at the edge where there is none (its place is a
 * `relative` line there), covers nothing for long and moves nothing.
 *
 * @module components/uno2/tasks/PanelNews
 */
import { XIcon } from "lucide-react";
import { useEffect } from "react";

import { useBotReviewPanelStore } from "../../../uno2/botReviewPanelStore";
import { useFluidBots } from "../../../uno2/useUno2Data";
import { usePreviewPaneActions } from "../../preview/PreviewPaneContext";
import { TextAction } from "../uno2Layout";
import { forgetPanelNews, useTasksTabStore } from "./tasksTabStore";

/** Its tab, or its row in the list, stays; only the word about it goes. */
const SHOWN_MS = 45_000;

export function PanelNews(props: { readonly botId: string }) {
  const { botId } = props;
  const news = useTasksTabStore((state) => state.news[botId]);
  const { setActiveFile } = usePreviewPaneActions();
  const name = useFluidBots().data?.find((bot) => bot.id === botId)?.name ?? "The bot";

  useEffect(() => {
    if (!news) return;
    const timer = setTimeout(() => forgetPanelNews(botId), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [botId, news]);

  if (!news) return null;
  const show = () => {
    forgetPanelNews(botId);
    if (news.show.type === "tab") setActiveFile(news.show.id);
    else useBotReviewPanelStore.getState().openTask({ botId, taskId: news.show.taskId });
  };
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-full z-20 mb-1.5 flex justify-center px-3">
      <div
        role="status"
        data-testid="panel-news"
        className="pointer-events-auto flex max-w-full min-w-0 items-center gap-2 rounded-full border border-border bg-popover py-1 ps-3 pe-1.5 text-xs text-popover-foreground shadow-md motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2"
      >
        <span className="min-w-0 truncate">
          <span className="text-muted-foreground">{name} opened</span> {news.title}
        </span>
        <TextAction onClick={show} data-testid="panel-news-show" className="px-1 text-foreground">
          Show
        </TextAction>
        <button
          type="button"
          aria-label="Hide"
          onClick={() => forgetPanelNews(botId)}
          // ui-primitives-ok: the small cross of a passing word
          className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <XIcon className="size-3" />
        </button>
      </div>
    </div>
  );
}
