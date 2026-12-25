/**
 * What a task handed over: pull requests, pages, files, the report. One press
 * opens the thing itself. As rows on the task's card, as small chips in the list.
 *
 * @module components/uno2/tasks/ArtifactList
 */
import {
  ArrowUpRightIcon,
  ChevronRightIcon,
  ClapperboardIcon,
  DownloadIcon,
  FileIcon,
  FileTextIcon,
  GitPullRequestIcon,
  GlobeIcon,
  ImageIcon,
  type LucideIcon,
  NotebookTextIcon,
  TableIcon,
} from "lucide-react";

import { cn } from "../../../lib/utils";
import { firstOf } from "../../../uno2/taskBoard.logic";
import {
  type ArtifactKind,
  pullRequestNumber,
  type TaskArtifact,
} from "../../../uno2/taskWork.logic";
import { MoreRows, useFirstRows } from "./MoreRows";
import { wayOf } from "./useOpenArtifact";

const KIND: Readonly<Record<ArtifactKind, { readonly icon: LucideIcon; readonly label: string }>> =
  {
    pr: { icon: GitPullRequestIcon, label: "Pull request" },
    report: { icon: NotebookTextIcon, label: "Report" },
    doc: { icon: FileTextIcon, label: "Document" },
    file: { icon: FileIcon, label: "File" },
    site: { icon: GlobeIcon, label: "Page" },
    image: { icon: ImageIcon, label: "Picture" },
    video: { icon: ClapperboardIcon, label: "Video" },
    other: { icon: FileIcon, label: "" },
  };

function iconOf({ kind, target }: TaskArtifact): LucideIcon {
  const table = target?.type === "file" && /\.(?:csv|xlsx?)$/i.test(target.fileName);
  return table ? TableIcon : KIND[kind].icon;
}

/** `Pull request #12`, `Page`: what it is, in a word or two. */
function kindLabel({ kind, target }: TaskArtifact): string {
  const number = kind === "pr" && target?.type === "page" ? pullRequestNumber(target.url) : null;
  return number ? `${KIND[kind].label} #${number}` : KIND[kind].label;
}

const WAY_ICON = { panel: ChevronRightIcon, browser: ArrowUpRightIcon, save: DownloadIcon };
const WAY_HINT = {
  panel: "Open here",
  browser: "Open in a new browser tab",
  save: "Save the file",
};

const TEST_ID: Readonly<Partial<Record<string, string>>> = {
  page: "task-proof-link",
  file: "task-proof-file",
  doc: "task-proof-doc",
  report: "task-report",
};

function ArtifactRow(props: {
  readonly artifact: TaskArtifact;
  /** Where a page is, when its name says something else. */
  readonly note?: string | undefined;
  readonly onOpen: () => void;
}) {
  const { artifact } = props;
  const { title, target } = artifact;
  const Glyph = iconOf(artifact);
  const label = kindLabel(artifact);
  const inside = (
    <>
      <Glyph className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[0.8125rem] font-medium text-foreground">{title}</span>
        {props.note ? (
          <span className="block truncate text-xs text-muted-foreground">{props.note}</span>
        ) : null}
      </span>
      {label && label !== title ? (
        <span className="shrink-0 text-xs text-muted-foreground">{label}</span>
      ) : null}
    </>
  );
  const row = "flex w-full min-w-0 items-center gap-2.5 px-3 py-2.5 text-left";
  if (!target) {
    return (
      <div className={cn(row, "opacity-70")} title="There is nothing to open here">
        {inside}
      </div>
    );
  }
  const way = wayOf(target);
  const Way = WAY_ICON[way];
  return (
    <button
      type="button"
      onClick={props.onOpen}
      title={WAY_HINT[way]}
      data-testid={TEST_ID[target.type]}
      data-way={way}
      // ui-primitives-ok: a whole row that opens the thing, not a button with its own look
      className={cn(
        row,
        "group cursor-pointer transition-colors hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none",
      )}
    >
      {inside}
      <Way className="size-3.5 shrink-0 text-muted-foreground/70 transition-colors group-hover:text-foreground" />
    </button>
  );
}

export function ArtifactList(props: {
  readonly artifacts: readonly TaskArtifact[];
  readonly noteOf?: ((artifact: TaskArtifact) => string | undefined) | undefined;
  readonly onOpen: (artifact: TaskArtifact) => void;
}) {
  // What matters most is first.
  const { seen, ...more } = useFirstRows(props.artifacts, firstOf);
  if (props.artifacts.length === 0) return null;
  return (
    <div className="flex min-w-0 flex-col">
      <ul
        className="overflow-hidden rounded-xl border border-border bg-card [&>*+*]:border-t [&>*+*]:border-border/70"
        data-testid="task-artifacts"
      >
        {seen.map((artifact) => (
          <li key={artifact.id} className="min-w-0">
            <ArtifactRow
              artifact={artifact}
              note={props.noteOf?.(artifact)}
              onOpen={() => props.onOpen(artifact)}
            />
          </li>
        ))}
      </ul>
      <MoreRows {...more} className="ms-3" />
    </div>
  );
}

/** More of them than this are a number: the row is about the work. */
const CHIPS_SHOWN = 4;

export function ArtifactChips(props: {
  readonly artifacts: readonly TaskArtifact[];
  readonly onOpen: (artifact: TaskArtifact) => void;
  /** The rest of them are on the card. */
  readonly onMore: () => void;
}) {
  const open = props.artifacts.filter(({ target }) => target !== null);
  if (open.length === 0) return null;
  const shown = open.length > CHIPS_SHOWN ? open.slice(0, CHIPS_SHOWN - 1) : open;
  const chip =
    "inline-flex h-6 min-w-0 max-w-44 cursor-pointer items-center gap-1.5 rounded-md border border-border bg-background px-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground";
  return (
    <div className="flex min-w-0 flex-wrap gap-1.5" data-testid="task-chips">
      {shown.map((artifact) => {
        const { kind, target, title } = artifact;
        const Glyph = iconOf(artifact);
        // A pull request and a report repeat the name of the task: what they are says more.
        const name = kind === "pr" || kind === "report" ? kindLabel(artifact) : title;
        return (
          <button
            key={artifact.id}
            type="button"
            onClick={() => props.onOpen(artifact)}
            title={`${title}\n${WAY_HINT[wayOf(target!)]}`}
            data-testid={`task-chip-${kind}`}
            // ui-primitives-ok: a small chip that opens a file or a page
            className={chip}
          >
            <Glyph className="size-3.5 shrink-0" />
            <span className="truncate">{name}</span>
          </button>
        );
      })}
      {open.length > shown.length ? (
        <button
          type="button"
          onClick={props.onMore}
          data-testid="task-chip-more"
          // ui-primitives-ok: the last chip of the row
          className={cn(chip, "tabular-nums")}
        >
          +{open.length - shown.length}
        </button>
      ) : null}
    </div>
  );
}
