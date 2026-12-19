/**
 * SideReplyFeed — displays immediate mid-turn Side Reply Q&A at the end of the
 * chat feed while the main agent keeps running (Uno Work 2.0).
 *
 * Uses calm perimeter borders and subtle pills (no side stripes).
 */
import { ArrowUpRightIcon, Loader2Icon, XIcon } from "lucide-react";
import { memo } from "react";

import type { SideReplyEntry } from "../../lib/sideReplyStore";

const CYRILLIC_RE = /[\u0400-\u04FF]/;

function badgeToneClass(action: SideReplyEntry["action"]): string {
  switch (action) {
    case "stop":
      return "border-destructive/30 bg-destructive/10 text-destructive";
    case "enqueue":
      return "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300";
    case "answer":
    default:
      return "border-border bg-secondary/70 text-muted-foreground";
  }
}

export const SideReplyFeed = memo(function SideReplyFeed({
  entries,
  onPassToMainWork,
  onDismiss,
}: {
  readonly entries: ReadonlyArray<SideReplyEntry>;
  readonly onPassToMainWork: (entry: SideReplyEntry) => void;
  readonly onDismiss: (id: string) => void;
}) {
  if (entries.length === 0) return null;

  return (
    <div className="flex flex-col gap-2.5 pb-3" data-testid="side-reply-feed">
      {entries.map((entry) => {
        const isRu = CYRILLIC_RE.test(entry.userText);
        return (
          <div key={entry.id} className="flex flex-col gap-1.5" data-testid="side-reply-entry">
            <div className="flex justify-end">
              <div className="max-w-[80%] rounded-2xl rounded-br-sm border border-border bg-secondary/50 px-3.5 py-2 text-sm text-foreground/85">
                <p className="whitespace-pre-wrap wrap-break-word">{entry.userText}</p>
              </div>
            </div>

            <div className="flex justify-start">
              <div className="max-w-[85%] rounded-2xl rounded-bl-sm border border-border bg-card/80 px-3.5 py-2.5 text-sm text-foreground">
                {entry.status === "pending" ? (
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Loader2Icon className="size-3.5 animate-spin" />
                    <span>{isRu ? "Смотрю ход работы…" : "Checking progress…"}</span>
                  </div>
                ) : (
                  <>
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <span
                        className={`inline-flex items-center rounded-full border px-2 py-0.5 text-2xs font-medium ${badgeToneClass(entry.action)}`}
                        data-testid="side-reply-badge"
                      >
                        {entry.badge}
                      </span>
                      <button
                        type="button"
                        className="rounded p-0.5 text-muted-foreground hover:bg-secondary hover:text-foreground"
                        title={isRu ? "Скрыть" : "Dismiss"}
                        onClick={() => onDismiss(entry.id)}
                      >
                        <XIcon className="size-3.5" />
                      </button>
                    </div>
                    <p className="whitespace-pre-wrap wrap-break-word leading-relaxed text-foreground/90">
                      {entry.reply}
                    </p>
                    {entry.action === "answer" && !entry.passedToMainWork ? (
                      <div className="mt-2 flex items-center justify-end">
                        <button
                          type="button"
                          className="inline-flex items-center gap-1 text-2xs font-medium text-muted-foreground hover:text-foreground hover:underline"
                          onClick={() => onPassToMainWork(entry)}
                          data-testid="side-reply-pass-to-main"
                        >
                          <ArrowUpRightIcon className="size-3" />
                          {isRu ? "Передать в основную работу" : "Pass to main work"}
                        </button>
                      </div>
                    ) : null}
                    {entry.passedToMainWork ? (
                      <p className="mt-1.5 text-2xs text-muted-foreground">
                        {isRu ? "Добавлено в очередь основной работы" : "Added to Up next"}
                      </p>
                    ) : null}
                  </>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
});
