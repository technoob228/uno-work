/**
 * The quiet `+` on "Pinned" (sidebar, Home): one popover to pin something in
 * two clicks.
 *
 * - Quick pick — what is open on the right, recent bot docs, running apps,
 *   published sites; a click pins (a check when pinned), another unpins;
 * - Link or path — an address or a path, the kind guessed (Site / Folder /
 *   File, overridable), an optional label.
 *
 * Monochrome, full borders only. Escape and a click outside close it.
 *
 * @module blocks/QuickPinPopover
 */
import { CheckIcon, PlusIcon } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";

import { cn } from "../lib/utils";
import { useOptionalPreviewPane } from "../components/preview/PreviewPaneContext";
import { pinTargetOfPreviewFile } from "../components/preview/previewPinTarget";
import { siteRows } from "../components/sites/sitesModel";
import { useWorkSites } from "../components/sites/useWorkSites";
import { Popover, PopoverPopup, PopoverTrigger } from "../components/ui/popover";
import { useActiveMachine } from "../hooks/useActiveMachine";
import type { WorkspacePinItemOp } from "../uno2/types";
import { findPinnedItem, pinnedItemTargetKey } from "../uno2/workspaceUiModel";
import { selectPinnedItems, useWorkspaceUiStore } from "../uno2/workspaceUiStore";
import { liveAppUrl, useCatalogBotDocs, useConnectedMachineApps, usePinnableApps } from "./catalog";
import { PinnedItemIcon } from "./PinnedItemIcon";
import { SIDEBAR_ICON_BUTTON_CLASS } from "./sidebarRow";

export type QuickPinTab = "pick" | "link";

const SOURCE_LIMIT = 5;

interface QuickPickRow {
  readonly key: string;
  readonly op: WorkspacePinItemOp;
  readonly title: string;
  readonly source: string;
}

/** Everything the quick pick offers, once each (by target), in source order. */
function useQuickPickRows(): readonly QuickPickRow[] {
  const pane = useOptionalPreviewPane();
  const pinnableApps = usePinnableApps();
  const docs = useCatalogBotDocs();
  const apps = useConnectedMachineApps();
  const { environmentId } = useActiveMachine();
  const sites = useWorkSites(environmentId);
  const paneFiles = pane?.files;
  const siteList = sites.data?.availability === "ok" ? sites.data.sites : undefined;
  return useMemo(() => {
    const rows: QuickPickRow[] = [];
    const seen = new Set<string>();
    const push = (op: WorkspacePinItemOp, title: string, source: string) => {
      const key = pinnedItemTargetKey(op);
      if (seen.has(key)) return;
      seen.add(key);
      rows.push({ key, op, title, source });
    };
    for (const file of paneFiles ?? []) {
      const op = pinTargetOfPreviewFile(file, pinnableApps);
      if (op) push(op, file.name, "Open on the right");
    }
    for (const item of docs.slice(0, SOURCE_LIMIT)) {
      push(
        { kind: "doc", bot_id: item.botId, doc_id: item.doc.id, label: item.doc.title },
        item.doc.title,
        item.botName,
      );
    }
    let running = 0;
    for (const item of apps) {
      if (running >= SOURCE_LIMIT) break;
      if (item.app.status !== "running" || item.app.hidden === true) continue;
      const url = liveAppUrl(item);
      running += 1;
      push(
        {
          kind: "app",
          app_id: item.app.id,
          env_id: item.environmentId,
          label: item.app.name,
          ...(url ? { url } : {}),
        },
        item.app.name,
        item.computer,
      );
    }
    for (const row of siteRows(siteList ?? []).slice(0, SOURCE_LIMIT)) {
      push({ kind: "site", url: row.url, label: row.host }, row.host, "Your site");
    }
    return rows;
  }, [apps, docs, paneFiles, pinnableApps, siteList]);
}

function QuickPickList() {
  const rows = useQuickPickRows();
  const pinnedItems = useWorkspaceUiStore(selectPinnedItems);
  const pinItem = useWorkspaceUiStore((state) => state.pinItem);
  const unpinItem = useWorkspaceUiStore((state) => state.unpinItem);
  if (rows.length === 0) {
    return (
      <div className="px-2 py-4 text-center" data-testid="quick-pin-empty">
        <p className="text-xs text-muted-foreground">
          Open a file, bot doc, or site — or ask any bot to pin something here.
        </p>
      </div>
    );
  }
  return (
    <ul role="list" className="flex max-h-72 flex-col gap-px overflow-y-auto">
      {rows.map((row) => {
        const pinned = findPinnedItem(pinnedItems, row.op);
        return (
          <li key={row.key} className="list-none">
            <button
              type="button"
              aria-pressed={Boolean(pinned)}
              onClick={() => (pinned ? unpinItem(pinned.id) : pinItem(row.op))}
              data-testid={`quick-pin-row-${row.key}`}
              className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-accent"
            >
              <PinnedItemIcon
                kind={row.op.kind}
                className="size-4 shrink-0 text-muted-foreground"
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] text-foreground">{row.title}</span>
                <span className="block truncate text-[11px] text-muted-foreground">
                  {row.source}
                </span>
              </span>
              {pinned ? (
                <CheckIcon aria-label="Pinned" className="size-3.5 shrink-0 text-foreground" />
              ) : null}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** One-click pin picker: open files, bots' docs, running apps and sites (no manual raw path input). */
export function QuickPinPanel(_props: {
  readonly initialTab?: QuickPinTab;
  readonly onPinned?: () => void;
}) {
  return (
    <div className="flex w-full flex-col gap-2" data-testid="quick-pin-panel">
      <div className="px-1 text-[11px] font-medium uppercase tracking-[0.06em] text-muted-foreground">
        Quick pin
      </div>
      <QuickPickList />
    </div>
  );
}

/** The `+` and its popover. */
export function QuickPinPopover(props: {
  readonly testId?: string;
  readonly className?: string;
  readonly side?: "bottom" | "right";
  readonly children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            aria-label="Pin something"
            title="Pin a file, folder, site, doc or app"
            data-testid={props.testId ?? "pinned-quick-add"}
            className={cn(SIDEBAR_ICON_BUTTON_CLASS, props.className)}
          />
        }
      >
        {props.children ?? <PlusIcon className="size-3.5" />}
      </PopoverTrigger>
      <PopoverPopup
        side={props.side ?? "bottom"}
        align="start"
        className="w-80 rounded-xl border-border bg-popover shadow-lg"
      >
        <QuickPinPanel onPinned={() => setOpen(false)} />
      </PopoverPopup>
    </Popover>
  );
}
