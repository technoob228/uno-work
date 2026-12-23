/**
 * Unsent work, above the chats: words and files left in another chat's box and
 * messages set aside with ⌘S (upstream `SidebarDraftBlock`). Nothing shows when there
 * is nothing unsent.
 */
import { parseScopedThreadKey, scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate, useParams } from "@tanstack/react-router";
import { ArchiveIcon, SquarePenIcon, XIcon } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";

import {
  DraftId,
  useComposerDraftStore,
  type ComposerThreadDraftState,
  type DraftThreadState,
} from "../../composerDraftStore";
import {
  restoreStashedMessage,
  stashedMessagePreview,
  useComposerStashStore,
} from "../../composerStashStore";
import { buildThreadRouteParams, resolveThreadRouteTarget } from "../../threadRoutes";
import { hydrateChatBoxFiles, useChatBoxFiles } from "../chat/chatBoxFiles";
import { goneFilesText } from "../chat/GoneFilesNote";
import { discardBox, useWaitingBesideWords } from "../chat/waitingInBox";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";

/** This many of each kind before "Show N more". */
const MAX_DRAFT_ROWS = 5;

export interface UnsentDraft {
  readonly key: string;
  readonly preview: string;
  /** Names of files that were here and have to be attached again. */
  readonly gone?: ReadonlyArray<string>;
  readonly open:
    | { readonly kind: "draft"; readonly draftId: string }
    | { readonly kind: "chat"; readonly ref: ScopedThreadRef };
}

function moveKey<T>(map: Map<string, T>, from: string, to: string): void {
  const value = map.get(from);
  if (value === undefined) return;
  map.delete(from);
  map.set(to, value);
}

/** Boxes with something in them, except the one on screen and drafts already on their way. */
export function unsentDrafts(input: {
  readonly drafts: Readonly<Record<string, ComposerThreadDraftState>>;
  readonly sessions: Readonly<Record<string, DraftThreadState>>;
  /** What lies there beside words and pictures, by chat (`useWaitingBesideWords`). */
  readonly attached?: Readonly<Record<string, string>>;
  /** Names of what was attached and didn't stay, by chat (`chatBoxFiles`). */
  readonly gone?: Readonly<Record<string, ReadonlyArray<string>>>;
  readonly onScreenKey: string | null;
}): UnsentDraft[] {
  const attached = new Map(Object.entries(input.attached ?? {}));
  const gone = new Map(Object.entries(input.gone ?? {}));
  for (const [key, session] of Object.entries(input.sessions)) {
    const chat = scopedThreadKey(scopeThreadRef(session.environmentId, session.threadId));
    moveKey(attached, chat, key);
    moveKey(gone, chat, key);
  }
  const keys = new Set([...Object.keys(input.drafts), ...attached.keys()]);
  return [...keys].flatMap((key): UnsentDraft[] => {
    if (key === input.onScreenKey) return [];
    const draft = input.drafts[key];
    const line = draft?.prompt.trim().split("\n", 1)[0] ?? "";
    const pictures = draft ? Math.max(draft.images.length, draft.persistedAttachments.length) : 0;
    const preview =
      line ||
      (pictures > 0 ? `${pictures} picture${pictures === 1 ? "" : "s"}` : attached.get(key));
    if (!preview) return [];
    const names = gone.get(key);
    const row = { key, preview, ...(names ? { gone: names } : {}) };
    const session = input.sessions[key];
    if (session) {
      if (session.promotedTo) return [];
      return [{ ...row, open: { kind: "draft", draftId: key } }];
    }
    const ref = parseScopedThreadKey(key);
    return ref ? [{ ...row, open: { kind: "chat", ref } }] : [];
  });
}

function DraftRow(props: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly mark?: string | undefined;
  readonly title: string;
  readonly onOpen: () => void;
  readonly onDiscard: () => void;
}) {
  return (
    <li className="group/draft relative list-none">
      <button
        type="button"
        className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-md pr-7 pl-2.5 text-left text-sidebar-muted-foreground text-sm hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
        title={props.title}
        onClick={props.onOpen}
      >
        {props.icon}
        <span className="min-w-0 truncate">{props.label}</span>
        {props.mark ? <span className="ml-auto shrink-0 text-xs">{props.mark}</span> : null}
      </button>
      <Button
        variant="ghost"
        size="icon-xs"
        className="absolute top-1.5 right-1 opacity-0 group-hover/draft:opacity-100 focus-visible:opacity-100"
        aria-label={`Discard ${props.label}`}
        onClick={props.onDiscard}
      >
        <XIcon />
      </Button>
    </li>
  );
}

/** What waits unsent, but for the box on screen. The box started last is first: it is the one just left. */
function useUnsent() {
  useEffect(() => {
    void hydrateChatBoxFiles();
  }, []);
  const route = useParams({ strict: false, select: (params) => resolveThreadRouteTarget(params) });
  const onScreenKey = route
    ? route.kind === "draft"
      ? route.draftId
      : scopedThreadKey(route.threadRef)
    : null;
  const drafts = useComposerDraftStore((store) => store.draftsByThreadKey);
  const sessions = useComposerDraftStore((store) => store.draftThreadsByThreadKey);
  const stashed = useComposerStashStore((store) => store.entries);
  const attached = useWaitingBesideWords();
  const gone = useChatBoxFiles((store) => store.gone);
  const unsent = useMemo(
    () => unsentDrafts({ drafts, sessions, attached, gone, onScreenKey }).toReversed(),
    [attached, drafts, gone, onScreenKey, sessions],
  );
  return { unsent, stashed };
}

/** "2 drafts" on the folded Threads row, where the list itself is out of sight. */
export function UnsentCount() {
  const { unsent, stashed } = useUnsent();
  const count = unsent.length + stashed.length;
  if (count === 0) return null;
  return (
    <span className="shrink-0 text-xs text-muted-foreground" data-testid="uno2-threads-drafts">
      {count === 1 ? "1 draft" : `${count} drafts`}
    </span>
  );
}

export function SidebarDraftsBlock() {
  const navigate = useNavigate();
  const { unsent, stashed } = useUnsent();
  const removeStashed = useComposerStashStore((store) => store.remove);
  const [showAll, setShowAll] = useState(false);
  if (unsent.length === 0 && stashed.length === 0) return null;
  const limit = showAll ? Number.POSITIVE_INFINITY : MAX_DRAFT_ROWS;
  const hiddenCount =
    Math.max(0, stashed.length - limit) + Math.max(0, unsent.length - limit);
  const canFold = stashed.length > MAX_DRAFT_ROWS || unsent.length > MAX_DRAFT_ROWS;

  const openDraft = (draft: UnsentDraft) => {
    if (draft.open.kind === "draft") {
      void navigate({ to: "/draft/$draftId", params: { draftId: draft.open.draftId } });
      return;
    }
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(draft.open.ref),
    });
  };

  return (
    <section className="shrink-0 pb-1" data-testid="sidebar-drafts">
      <h3 className="px-2.5 pt-1 pb-0.5 text-[11px] text-sidebar-muted-foreground">Drafts</h3>
      <ul role="list" className="flex flex-col gap-px">
        {stashed.slice(0, limit).map((entry) => {
          const label = stashedMessagePreview(entry);
          return (
            <DraftRow
              key={entry.id}
              icon={<ArchiveIcon className="size-3.5 shrink-0" aria-hidden />}
              label={label}
              title="Set aside. Click to bring it into this chat"
              onOpen={() => {
                if (!restoreStashedMessage(entry.id)) {
                  toastManager.add({ type: "info", title: "Open a chat first" });
                }
              }}
              onDiscard={() => removeStashed(entry.id)}
            />
          );
        })}
        {unsent.slice(0, limit).map((draft) => (
          <DraftRow
            key={draft.key}
            icon={<SquarePenIcon className="size-3.5 shrink-0" aria-hidden />}
            label={draft.preview}
            mark={draft.gone ? "Attach again" : undefined}
            title={draft.gone ? goneFilesText(draft.gone) : "Not sent yet. Click to open"}
            onOpen={() => openDraft(draft)}
            onDiscard={() => {
              const target =
                draft.open.kind === "draft"
                  ? DraftId.make(draft.open.draftId)
                  : parseScopedThreadKey(draft.key);
              if (target) discardBox(target);
            }}
          />
        ))}
        {canFold ? (
          <li className="list-none">
            <Button
              variant="ghost"
              size="xs"
              className="w-full justify-start font-normal text-sidebar-muted-foreground"
              data-testid="sidebar-drafts-more"
              onClick={() => setShowAll(!showAll)}
            >
              {hiddenCount > 0 ? `Show ${hiddenCount} more` : "Show less"}
            </Button>
          </li>
        ) : null}
      </ul>
    </section>
  );
}
