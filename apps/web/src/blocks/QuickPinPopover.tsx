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
import type { PinnedItemKind, WorkspacePinItemOp } from "../uno2/types";
import { findPinnedItem, pinnedItemTargetKey } from "../uno2/workspaceUiModel";
import { selectPinnedItems, useWorkspaceUiStore } from "../uno2/workspaceUiStore";
import { liveAppUrl, useCatalogBotDocs, useConnectedMachineApps, usePinnableApps } from "./catalog";
import { PinnedItemIcon } from "./PinnedItemIcon";
import { type PinInputKind, pinFromInput, pinInputDefaultLabel } from "./pinInput";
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

function QuickPickList(props: { readonly onLink: () => void }) {
  const rows = useQuickPickRows();
  const pinnedItems = useWorkspaceUiStore(selectPinnedItems);
  const pinItem = useWorkspaceUiStore((state) => state.pinItem);
  const unpinItem = useWorkspaceUiStore((state) => state.unpinItem);
  if (rows.length === 0) {
    return (
      <div className="px-1 py-3 text-center" data-testid="quick-pin-empty">
        <p className="text-xs text-muted-foreground">Nothing open or running yet.</p>
        <button
          type="button"
          onClick={props.onLink}
          className="mt-1 cursor-pointer text-xs font-medium text-foreground hover:underline"
        >
          Pin a link or path
        </button>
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

const KIND_OPTIONS: ReadonlyArray<{ readonly id: PinInputKind; readonly label: string }> = [
  { id: "auto", label: "Auto" },
  { id: "site", label: "Site" },
  { id: "folder", label: "Folder" },
  { id: "file", label: "File" },
];

const KIND_WORD: Readonly<Record<PinnedItemKind, string>> = {
  site: "site",
  folder: "folder",
  file: "file",
  doc: "doc",
  app: "app",
};

function LinkOrPathForm(props: { readonly onPinned: () => void }) {
  const pinItem = useWorkspaceUiStore((state) => state.pinItem);
  const [value, setValue] = useState("");
  const [kind, setKind] = useState<PinInputKind>("auto");
  const [label, setLabel] = useState("");
  const [touched, setTouched] = useState(false);
  const result = pinFromInput(value, kind, label);
  const error = touched && !result.ok ? result.error : null;
  const submit = () => {
    setTouched(true);
    if (!result.ok) return;
    pinItem(result.op);
    setValue("");
    setLabel("");
    setKind("auto");
    setTouched(false);
    props.onPinned();
  };
  return (
    <form
      className="flex flex-col gap-2"
      data-testid="quick-pin-form"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <input
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onBlur={() => setTouched(value.trim() !== "")}
        placeholder="https://… or ~/projects/app"
        aria-label="Link or path"
        data-testid="quick-pin-input"
        className="h-8 w-full rounded-md border border-border bg-background px-2.5 text-xs outline-none focus:border-foreground/30"
      />
      <div
        className="flex items-center rounded-md border border-border bg-background p-px"
        role="radiogroup"
        aria-label="Kind"
      >
        {KIND_OPTIONS.map((option) => {
          const checked = kind === option.id;
          const guessed =
            option.id === "auto" && kind === "auto" && result.ok
              ? ` · ${KIND_WORD[result.kind]}`
              : "";
          return (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={checked}
              onClick={() => setKind(option.id)}
              data-testid={`quick-pin-kind-${option.id}`}
              className={cn(
                "h-6 flex-1 cursor-pointer truncate rounded-[5px] px-1.5 text-[11px] font-medium transition-colors",
                checked
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {option.label}
              {guessed}
            </button>
          );
        })}
      </div>
      <input
        value={label}
        onChange={(event) => setLabel(event.target.value)}
        placeholder={pinInputDefaultLabel(value, kind) || "Label (optional)"}
        aria-label="Label"
        data-testid="quick-pin-label"
        className="h-8 w-full rounded-md border border-border bg-background px-2.5 text-xs outline-none focus:border-foreground/30"
      />
      {error ? (
        <p className="text-[11px] text-destructive" role="alert" data-testid="quick-pin-error">
          {error}
        </p>
      ) : null}
      <button
        type="submit"
        disabled={!value.trim()}
        data-testid="quick-pin-submit"
        className="h-8 cursor-pointer rounded-md bg-foreground text-xs font-medium text-background hover:bg-foreground/90 disabled:cursor-default disabled:opacity-50"
      >
        Pin
      </button>
    </form>
  );
}

/** The popover's body: a two-way switch, then the quick pick or the form. */
export function QuickPinPanel(props: {
  readonly initialTab?: QuickPinTab;
  readonly onPinned?: () => void;
}) {
  const quickPickRows = useQuickPickRows();
  const [tab, setTab] = useState<QuickPinTab>(
    () => props.initialTab ?? (quickPickRows.length > 0 ? "pick" : "link"),
  );
  const tabs: ReadonlyArray<{ readonly id: QuickPinTab; readonly label: string }> = [
    { id: "pick", label: "Quick pick" },
    { id: "link", label: "Link or path" },
  ];
  return (
    <div className="flex w-full flex-col gap-2.5" data-testid="quick-pin-panel">
      <div
        className="flex items-center rounded-lg border border-border bg-background p-0.5"
        role="tablist"
        aria-label="Pin from"
      >
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            onClick={() => setTab(item.id)}
            data-testid={`quick-pin-tab-${item.id}`}
            className={cn(
              "h-7 flex-1 cursor-pointer rounded-md text-xs font-medium transition-colors",
              tab === item.id
                ? "bg-accent text-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {item.label}
          </button>
        ))}
      </div>
      {tab === "pick" ? (
        <QuickPickList onLink={() => setTab("link")} />
      ) : (
        <LinkOrPathForm onPinned={() => props.onPinned?.()} />
      )}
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
