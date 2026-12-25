/**
 * Rich blocks a bot puts in its message (BOT_WORKSPACE_CANVAS_SPEC §2.2),
 * shown under the text and before cards:
 *
 * - `html` — a self-contained page in the sandboxed frame; what it sends goes
 *   to this bot. Expand opens it full screen.
 * - `sketch` — a diagram or a table of figures. In the chat a drawing with a
 *   `card_key` (this one or a page) stands in one place and is redrawn there
 *   (`BotSketchStage`).
 * - `form` — a few fields and Submit; the answers go to the bot as one message
 *   and the card turns into a calm summary.
 * - `board` — columns of small cards (Ready / In progress / Next).
 * - `gallery` — a grid of pictures, opened full screen with arrows.
 * - `artifact` — a doc the bot made or changed, one click from the right panel.
 * - `workspace_change` — the bot changed the sidebar, Home or look; one-click Undo.
 *
 * Monochrome, full borders only: no side stripes, no colored badges, no emoji.
 *
 * @module components/uno2/BotDynamicBlocks
 */
import { skipToken, useQuery } from "@tanstack/react-query";
import {
  CheckIcon,
  ChevronRightIcon,
  Code2Icon,
  FileCode2Icon,
  FileTextIcon,
  LayoutPanelLeftIcon,
  Maximize2Icon,
  PanelRightIcon,
  PinIcon,
  TableIcon,
} from "lucide-react";
import { type FormEvent, type ReactNode, useCallback, useMemo, useRef, useState } from "react";

import { cn } from "../../lib/utils";
import { isBotArtifactImagePath } from "../../uno2/botArtifactImage";
import { sketchKey } from "../../uno2/botSketches";
import { cardBlockRef, earlierCardBlockIds } from "../../uno2/cardVersions";
import { safeImageSrc } from "../../uno2/botMarkdown";
import type {
  BotArtifactBlock,
  BotBlock,
  BotBoardBlock,
  BotDocKind,
  BotFormBlock,
  BotFormField,
  BotGalleryBlock,
  BotHtmlBlock,
  BotStreamResponse,
  BotWorkspaceChangeBlock,
} from "../../uno2/types";
import { uno2QueryKeys } from "../../uno2/useUno2Data";
import { findPinnedItem } from "../../uno2/workspaceUiModel";
import { useWorkspaceUiStore } from "../../uno2/workspaceUiStore";
import type { ExpandedImagePreview } from "../chat/ExpandedImagePreview";
import { HtmlRenderDialog } from "../chat/HtmlRenderDialog";
import { HtmlRenderDocument } from "../chat/HtmlRenderDocument";
import { BotArtifactImage, BotImagePreview } from "./BotArtifactImage";
import type { BotPromptSender } from "./BotCards";
import { withContentKeys } from "./BotMessageContent";
import { botPageDocument, clampHtmlBlockHeight } from "./botPage";
import { BotSketchPlace, useHasSketchStage } from "./BotSketchStage";
import { PrimaryButton } from "./uno2Layout";

export { clampHtmlBlockHeight, HTML_BLOCK_MAX_HEIGHT, HTML_BLOCK_MIN_HEIGHT } from "./botPage";

const QUIET_ACTION =
  "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground [&_svg]:size-3.5";

/** "Open" on a phone: the panel covers the screen there, and the full words left no room for the title. */
function OpenInPanelLabel() {
  return (
    <span>
      Open<span className="max-sm:hidden"> in panel</span>
    </span>
  );
}

// ── html ─────────────────────────────────────────────────────────────────────

function HtmlBlockView(props: {
  readonly block: BotHtmlBlock;
  readonly onSendPrompt?: BotPromptSender | undefined;
  readonly onOpenDoc?: ((docId: string) => void) | undefined;
}) {
  const { block, onSendPrompt } = props;
  const styledHtml = botPageDocument(block.html);
  const [height, setHeight] = useState(() => clampHtmlBlockHeight(block.height));
  const [expanded, setExpanded] = useState(false);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const panelDocId = block.open_in_panel_doc_id;

  const handleSend = useCallback(
    async (text: string) => {
      if (!onSendPrompt || sendingRef.current) return;
      sendingRef.current = true;
      setSending(true);
      try {
        await onSendPrompt(text, { block_id: block.id });
      } catch {
        // Error toast is already surfaced by onSendPrompt.
      } finally {
        sendingRef.current = false;
        setSending(false);
      }
    },
    [block.id, onSendPrompt],
  );

  return (
    <section
      className="overflow-hidden rounded-xl border border-border bg-card"
      data-testid={`bot-block-html-${block.id}`}
    >
      <div className="flex items-center gap-2 border-b border-border px-3.5 py-2">
        <p className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">
          {block.title}
        </p>
        {sending ? (
          <span className="shrink-0 text-xs text-muted-foreground" role="status">
            Sending…
          </span>
        ) : null}
        {panelDocId && props.onOpenDoc ? (
          <button
            type="button"
            className={QUIET_ACTION}
            onClick={() => props.onOpenDoc?.(panelDocId)}
          >
            <PanelRightIcon />
            <OpenInPanelLabel />
          </button>
        ) : null}
        <button
          type="button"
          className={cn(QUIET_ACTION, "w-7 justify-center px-0")}
          onClick={() => setExpanded(true)}
          aria-label="Expand"
          title="Expand"
        >
          <Maximize2Icon />
        </button>
      </div>
      <div className="transition-[height] duration-200" style={{ height }}>
        <HtmlRenderDocument
          html={styledHtml}
          title={block.title}
          className="block size-full"
          onContentHeight={(next) => setHeight(clampHtmlBlockHeight(next))}
          {...(onSendPrompt ? { onSend: handleSend } : {})}
        />
      </div>
      {expanded ? (
        <HtmlRenderDialog
          html={styledHtml}
          title={block.title}
          onClose={() => setExpanded(false)}
          {...(onSendPrompt ? { onSend: handleSend } : {})}
        />
      ) : null}
    </section>
  );
}

// ── form ─────────────────────────────────────────────────────────────────────

type FormValues = Record<string, string | boolean>;

function initialFormValues(fields: readonly BotFormField[]): FormValues {
  const values: FormValues = {};
  for (const field of fields) {
    if (field.kind === "checkbox") values[field.name] = field.default_value === true;
    else if (typeof field.default_value === "string") values[field.name] = field.default_value;
    else if (field.kind === "select") values[field.name] = field.options?.[0] ?? "";
    else values[field.name] = "";
  }
  return values;
}

function displayValue(value: string | boolean | undefined): string {
  if (value === true) return "Yes";
  if (value === false) return "No";
  return value?.trim() ? value.trim() : "—";
}

/** The answers as one message: the form's title, then `Label: value` lines. */
export function formatFormSubmission(
  block: Pick<BotFormBlock, "title" | "fields">,
  values: Readonly<Record<string, string | boolean>>,
): string {
  const lines = block.fields.map(
    (field) => `- ${field.label}: ${displayValue(values[field.name])}`,
  );
  return [`**${block.title}**`, ...lines].join("\n");
}

const FIELD_CLASS =
  "w-full rounded-lg border border-border bg-background px-3 py-2 text-[13.5px] text-foreground outline-none transition-colors placeholder:text-muted-foreground/70 focus:border-foreground/40";

function FormFieldInput(props: {
  readonly field: BotFormField;
  readonly value: string | boolean;
  readonly onChange: (value: string | boolean) => void;
  readonly inputId: string;
}) {
  const { field } = props;
  const common = {
    id: props.inputId,
    name: field.name,
    required: field.required === true,
    ...(field.placeholder ? { placeholder: field.placeholder } : {}),
  };
  switch (field.kind) {
    case "textarea":
      return (
        <textarea
          {...common}
          rows={3}
          value={String(props.value)}
          onChange={(event) => props.onChange(event.target.value)}
          className={cn(FIELD_CLASS, "resize-y")}
        />
      );
    case "select":
      return (
        <select
          {...common}
          value={String(props.value)}
          onChange={(event) => props.onChange(event.target.value)}
          className={cn(FIELD_CLASS, "cursor-pointer")}
        >
          {(field.options ?? []).map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      );
    case "checkbox":
      return (
        <input
          id={props.inputId}
          name={field.name}
          type="checkbox"
          checked={props.value === true}
          onChange={(event) => props.onChange(event.target.checked)}
          className="size-4 cursor-pointer accent-foreground"
        />
      );
    case "number":
    case "text":
      return (
        <input
          {...common}
          type={field.kind === "number" ? "number" : "text"}
          value={String(props.value)}
          onChange={(event) => props.onChange(event.target.value)}
          className={FIELD_CLASS}
        />
      );
  }
}

function FormSummary(props: {
  readonly fields: readonly BotFormField[];
  readonly values: Readonly<Record<string, string | boolean>>;
}) {
  return (
    <dl className="divide-y divide-border rounded-lg border border-border">
      {props.fields.map((field) => (
        <div key={field.name} className="flex gap-4 px-3 py-2 text-[13px]">
          <dt className="w-2/5 shrink-0 truncate text-muted-foreground">{field.label}</dt>
          <dd className="min-w-0 flex-1 whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">
            {displayValue(props.values[field.name])}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function FormBlockView(props: {
  readonly block: BotFormBlock;
  readonly onSendPrompt?: BotPromptSender | undefined;
}) {
  const { block } = props;
  const [values, setValues] = useState<FormValues>(() => initialFormValues(block.fields));
  const [sent, setSent] = useState<FormValues | null>(null);
  const [busy, setBusy] = useState(false);
  const submitted = block.submitted ?? sent;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || submitted || !props.onSendPrompt) return;
    setBusy(true);
    try {
      await props.onSendPrompt(formatFormSubmission(block, values), { block_id: block.id });
      setSent(values);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      className="rounded-xl border border-border bg-card p-4"
      data-testid={`bot-block-form-${block.id}`}
    >
      <p className="text-[14px] font-medium text-foreground">{block.title}</p>
      {block.description ? (
        <p className="mt-0.5 text-[13px] leading-snug text-muted-foreground">{block.description}</p>
      ) : null}
      {submitted ? (
        <div className="mt-3 flex flex-col gap-2" data-testid="bot-form-submitted">
          <FormSummary fields={block.fields} values={submitted} />
          <p className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <CheckIcon className="size-3.5" />
            Sent
          </p>
        </div>
      ) : (
        <form className="mt-3 flex flex-col gap-3" onSubmit={(event) => void submit(event)}>
          {block.fields.map((field) => {
            const inputId = `bot-form-${block.id}-${field.name}`;
            const value = values[field.name] ?? "";
            const input = (
              <FormFieldInput
                field={field}
                value={value}
                inputId={inputId}
                onChange={(next) => setValues((prev) => ({ ...prev, [field.name]: next }))}
              />
            );
            return field.kind === "checkbox" ? (
              <label
                key={field.name}
                htmlFor={inputId}
                className="flex cursor-pointer items-center gap-2.5 text-[13.5px] text-foreground"
              >
                {input}
                {field.label}
              </label>
            ) : (
              <div key={field.name} className="flex flex-col gap-1.5">
                <label htmlFor={inputId} className="text-[13px] text-muted-foreground">
                  {field.label}
                  {field.required ? <span aria-hidden> *</span> : null}
                </label>
                {input}
              </div>
            );
          })}
          <div>
            <PrimaryButton type="submit" disabled={busy || !props.onSendPrompt}>
              {block.submit_label?.trim() || "Submit"}
            </PrimaryButton>
          </div>
        </form>
      )}
    </section>
  );
}

// ── board ────────────────────────────────────────────────────────────────────

function BoardBlockView(props: { readonly block: BotBoardBlock }) {
  const { block } = props;
  const wide = block.columns.length > 3;
  const [wrapped, setWrapped] = useState(false);
  return (
    <section
      className="overflow-hidden rounded-xl border border-border bg-card"
      data-testid={`bot-block-board-${block.id}`}
    >
      <div className="flex items-start gap-3 px-4 pt-3.5 pb-1">
        <div className="min-w-0 flex-1">
          <p className="text-[14px] font-medium text-foreground">{block.title}</p>
          {block.summary ? (
            <p className="mt-0.5 text-[13px] leading-snug text-muted-foreground">{block.summary}</p>
          ) : null}
        </div>
        {wide ? (
          <button type="button" className={QUIET_ACTION} onClick={() => setWrapped((v) => !v)}>
            {wrapped ? "Compact" : "Show all"}
          </button>
        ) : null}
      </div>
      <div
        className={cn(
          "gap-2.5 p-3",
          wide && !wrapped
            ? "grid auto-cols-[minmax(190px,1fr)] grid-flow-col overflow-x-auto"
            : "grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3",
        )}
      >
        {block.columns.map((column) => (
          <div
            key={column.id}
            className="flex min-w-0 flex-col gap-2 rounded-lg bg-muted p-2"
            data-testid={`bot-board-column-${column.id}`}
          >
            <p className="flex items-baseline justify-between gap-2 px-1 pt-0.5 text-xs">
              <span className="truncate font-medium text-foreground">{column.title}</span>
              <span className="tabular-nums text-muted-foreground">{column.items.length}</span>
            </p>
            {column.items.map((item) => (
              <div key={item.id} className="rounded-lg border border-border bg-background p-2.5">
                <p className="text-[13px] leading-snug text-foreground">{item.title}</p>
                {item.note ? (
                  <p className="mt-0.5 text-xs leading-snug text-muted-foreground">{item.note}</p>
                ) : null}
                {item.tag ? (
                  <p className="mt-1.5 text-[11px] text-muted-foreground">{item.tag}</p>
                ) : null}
              </div>
            ))}
          </div>
        ))}
      </div>
    </section>
  );
}

// ── gallery ──────────────────────────────────────────────────────────────────

function GalleryBlockView(props: { readonly block: BotGalleryBlock }) {
  const images = withContentKeys(
    props.block.images.flatMap((image) => {
      const src = isBotArtifactImagePath(image.url) ? image.url.trim() : safeImageSrc(image.url);
      return src ? [{ ...image, src }] : [];
    }),
    (image) => `${image.src}|${image.alt ?? ""}|${image.caption ?? ""}`,
  );
  const resolvedByRawRef = useRef<Map<string, string>>(new Map());
  const [preview, setPreview] = useState<ExpandedImagePreview | null>(null);
  if (images.length === 0) return null;
  const open = (index: number) =>
    setPreview({
      images: images.map(({ item: image }) => ({
        src: resolvedByRawRef.current.get(image.src) ?? image.src,
        name: image.caption ?? image.alt ?? "Image",
      })),
      index,
    });
  return (
    <section className="flex flex-col gap-2" data-testid={`bot-block-gallery-${props.block.id}`}>
      {props.block.title ? (
        <p className="text-[13px] font-medium text-foreground">{props.block.title}</p>
      ) : null}
      <div
        className={
          images.length === 1 ? "max-w-[460px]" : "grid grid-cols-2 gap-2.5 sm:grid-cols-3"
        }
      >
        {images.map(({ key, item: image }, index) => (
          <figure key={key} className="m-0 flex min-w-0 flex-col gap-1">
            <button
              type="button"
              onClick={() => open(index)}
              aria-label={image.alt ? `Open image: ${image.alt}` : "Open image"}
              className={cn(
                "cursor-zoom-in overflow-hidden rounded-xl border border-border bg-muted",
                images.length === 1 ? "aspect-[16/10] w-full" : "aspect-[4/3]",
              )}
            >
              <BotArtifactImage
                src={image.src}
                alt={image.alt ?? ""}
                className="size-full object-cover transition-opacity hover:opacity-90"
                loadingClassName="size-full rounded-none"
                onResolvedSrc={(resolved) => {
                  resolvedByRawRef.current.set(image.src, resolved);
                }}
              />
            </button>
            {image.caption ? (
              <figcaption className="truncate text-xs text-muted-foreground">
                {image.caption}
              </figcaption>
            ) : null}
          </figure>
        ))}
      </div>
      <BotImagePreview preview={preview} onClose={() => setPreview(null)} />
    </section>
  );
}

// ── artifact ─────────────────────────────────────────────────────────────────

export const BOT_DOC_KIND_LABEL: Readonly<Record<BotDocKind, string>> = {
  markdown: "Document",
  html: "Page",
  csv: "Table",
  code: "Code",
};

const BOT_DOC_KIND_ICON: Readonly<Record<BotDocKind, typeof FileTextIcon>> = {
  markdown: FileTextIcon,
  html: FileCode2Icon,
  csv: TableIcon,
  code: Code2Icon,
};

export function BotDocKindIcon(props: { readonly kind: BotDocKind; readonly className?: string }) {
  const Icon = BOT_DOC_KIND_ICON[props.kind] ?? FileTextIcon;
  return <Icon className={props.className} />;
}

/** `Document · v2 · Updated`: what it is, which version, what just happened. */
export function artifactMetaLine(
  block: Pick<BotArtifactBlock, "doc_kind" | "version" | "action">,
): string {
  return [
    BOT_DOC_KIND_LABEL[block.doc_kind] ?? "Document",
    block.version !== undefined ? `v${block.version}` : null,
    block.action === "created" ? "Created" : block.action === "updated" ? "Updated" : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Pin / Unpin a bot's doc in the account's "Pinned" (sidebar, Home). */
function ArtifactPinButton(props: { readonly botId: string; readonly block: BotArtifactBlock }) {
  const { botId, block } = props;
  const pinnedItems = useWorkspaceUiStore((state) => state.ui.pinned_items);
  const pinItem = useWorkspaceUiStore((state) => state.pinItem);
  const unpinItem = useWorkspaceUiStore((state) => state.unpinItem);
  const pinned = findPinnedItem(pinnedItems, { kind: "doc", bot_id: botId, doc_id: block.doc_id });
  return (
    <button
      type="button"
      onClick={() =>
        pinned
          ? unpinItem(pinned.id)
          : pinItem({ kind: "doc", bot_id: botId, doc_id: block.doc_id, label: block.title })
      }
      aria-pressed={Boolean(pinned)}
      aria-label={pinned ? `Unpin ${block.title}` : `Pin ${block.title}`}
      title={pinned ? "Unpin from sidebar" : "Pin to sidebar"}
      data-testid="bot-artifact-pin"
      className={cn(
        "inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg transition-colors [&_svg]:size-3.5",
        pinned
          ? "bg-accent text-foreground"
          : "text-muted-foreground hover:bg-muted hover:text-foreground",
      )}
    >
      <PinIcon className={cn(pinned && "fill-current")} />
    </button>
  );
}

function ArtifactBlockView(props: {
  readonly block: BotArtifactBlock;
  readonly botId?: string | undefined;
  readonly openDocId?: string | null | undefined;
  readonly onOpenDoc?: ((docId: string) => void) | undefined;
}) {
  const { block } = props;
  const onRight = props.openDocId === block.doc_id;
  const open = () => props.onOpenDoc?.(block.doc_id);
  return (
    <section
      className="flex items-center gap-3 rounded-xl border border-border bg-card px-4 py-3"
      data-testid={`bot-block-artifact-${block.id}`}
    >
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-background text-muted-foreground">
        <BotDocKindIcon kind={block.doc_kind} className="size-4" />
      </span>
      <button
        type="button"
        onClick={open}
        disabled={!props.onOpenDoc}
        className="min-w-0 flex-1 cursor-pointer text-left disabled:cursor-default"
      >
        <span className="block truncate text-[13.5px] font-medium text-foreground">
          {block.title}
        </span>
        <span className="block truncate text-xs text-muted-foreground">
          {artifactMetaLine(block)}
          {block.excerpt ? ` — ${block.excerpt}` : ""}
        </span>
      </button>
      {onRight ? (
        <span
          className="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground [&_svg]:size-3.5"
          data-testid="bot-artifact-open-on-right"
        >
          <PanelRightIcon />
          Open on right
        </span>
      ) : props.onOpenDoc ? (
        <button
          type="button"
          onClick={open}
          className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-[13px] font-medium text-foreground transition-colors hover:bg-muted [&_svg]:size-3.5"
          data-testid="bot-artifact-open"
        >
          <PanelRightIcon />
          <OpenInPanelLabel />
        </button>
      ) : null}
      {props.botId ? <ArtifactPinButton botId={props.botId} block={block} /> : null}
    </section>
  );
}

// ── workspace_change ─────────────────────────────────────────────────────────

function WorkspaceChangeBlockView(props: {
  readonly block: BotWorkspaceChangeBlock;
  readonly onUndo?: (() => Promise<unknown> | void) | undefined;
}) {
  const { block } = props;
  const [state, setState] = useState<"idle" | "pending" | "undone">("idle");
  const undone = block.undone === true || state === "undone";
  const undo = async () => {
    if (state !== "idle") return;
    setState("pending");
    try {
      await (props.onUndo ?? (() => useWorkspaceUiStore.getState().undo()))();
      setState("undone");
    } catch {
      setState("idle");
    }
  };
  const distinctChanges = block.changes.filter((line) => line.trim() !== block.summary.trim());
  const changes = withContentKeys(distinctChanges.slice(0, 4), (line) => line);
  return (
    <section
      className="rounded-xl border border-border bg-card px-4 py-3.5"
      data-testid={`bot-block-workspace-change-${block.id}`}
    >
      <div className="flex items-center gap-2.5">
        <LayoutPanelLeftIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <p className="min-w-0 flex-1 truncate text-[13.5px] font-medium text-foreground">
          {block.summary}
        </p>
        {undone ? (
          <span
            className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground"
            data-testid="bot-workspace-change-undone"
          >
            <CheckIcon className="size-3.5" />
            Undone
          </span>
        ) : (
          <button
            type="button"
            onClick={() => void undo()}
            disabled={state === "pending"}
            data-testid="bot-workspace-change-undo"
            className="inline-flex h-7 shrink-0 cursor-pointer items-center rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:cursor-default disabled:opacity-60"
          >
            Undo
          </button>
        )}
      </div>
      {changes.length > 0 ? (
        <ul className="mt-2 flex flex-col gap-0.5 ps-[26px] text-xs text-muted-foreground">
          {changes.map(({ key, item: line }) => (
            <li key={key} className="list-disc">
              {line}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

// ── Earlier versions of a card ───────────────────────────────────────────────

const NO_EARLIER: ReadonlySet<string> = new Set();

/**
 * The card blocks a later card of the same object replaces, read from the
 * bot's chat already in the cache (no fetch of its own: `skipToken`).
 */
function useEarlierCardBlocks(botId: string | undefined): ReadonlySet<string> {
  const stream = useQuery<BotStreamResponse>({
    queryKey: uno2QueryKeys.botStream(botId ?? ""),
    queryFn: skipToken,
  });
  const messages = stream.data?.messages;
  return useMemo(() => (messages ? earlierCardBlockIds(messages) : NO_EARLIER), [messages]);
}

/** An earlier version of a card: one quiet line, the card itself on click. */
function EarlierCardVersion(props: { readonly title: string; readonly children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        data-testid="bot-card-earlier-version"
        className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        <ChevronRightIcon className={cn("size-4 shrink-0 transition-transform", open && "rotate-90")} />
        <span className="min-w-0 truncate">{props.title}</span>
        <span className="shrink-0">· earlier version</span>
      </button>
      {open ? props.children : null}
    </div>
  );
}

// ── All blocks ───────────────────────────────────────────────────────────────

export function BotDynamicBlocks(props: {
  readonly blocks: readonly BotBlock[];
  /** The bot whose message this is: its docs can be pinned. */
  readonly botId?: string | undefined;
  /** The message the blocks belong to: places a card among its earlier versions. */
  readonly messageId?: string | undefined;
  readonly onSendPrompt?: BotPromptSender | undefined;
  readonly onOpenDoc?: ((docId: string) => void) | undefined;
  /** The doc shown in the right panel now: its card says so instead of offering to open. */
  readonly openDocId?: string | null | undefined;
  /** Undo for a `workspace_change` card; the account's workspace undo by default. */
  readonly onUndoWorkspaceChange?: (() => Promise<unknown> | void) | undefined;
}) {
  const earlierAll = useEarlierCardBlocks(props.botId);
  const messageId = props.messageId;
  const staged = useHasSketchStage() && messageId !== undefined;
  // Without its message a block can't be placed: it stays as it is.
  const isEarlier = (blockId: string) =>
    messageId !== undefined && earlierAll.has(cardBlockRef(messageId, blockId));
  if (props.blocks.length === 0) return null;
  return (
    <div className="mt-4 flex flex-col gap-3" data-testid="bot-blocks">
      {props.blocks.map((block, index) => {
        const drawing = sketchKey(block, messageId ?? "");
        if (drawing !== null && (staged || block.kind !== "html")) {
          // Two versions in one answer are still one drawing.
          const again = props.blocks
            .slice(index + 1)
            .some((later) => sketchKey(later, messageId ?? "") === drawing);
          return again ? null : (
            <BotSketchPlace
              key={block.id}
              block={block}
              messageId={messageId ?? ""}
              onSendPrompt={props.onSendPrompt}
              onOpenDoc={props.onOpenDoc}
            />
          );
        }
        switch (block.kind) {
          case "html": {
            const view = (
              <HtmlBlockView
                block={block}
                onSendPrompt={props.onSendPrompt}
                onOpenDoc={props.onOpenDoc}
              />
            );
            return isEarlier(block.id) ? (
              <EarlierCardVersion key={block.id} title={block.title}>
                {view}
              </EarlierCardVersion>
            ) : (
              <HtmlBlockView
                key={block.id}
                block={block}
                onSendPrompt={props.onSendPrompt}
                onOpenDoc={props.onOpenDoc}
              />
            );
          }
          case "form": {
            const view = <FormBlockView block={block} onSendPrompt={props.onSendPrompt} />;
            // A form still being filled in is never folded away (its input would go).
            return block.submitted && isEarlier(block.id) ? (
              <EarlierCardVersion key={block.id} title={block.title}>
                {view}
              </EarlierCardVersion>
            ) : (
              <FormBlockView key={block.id} block={block} onSendPrompt={props.onSendPrompt} />
            );
          }
          case "board":
            return <BoardBlockView key={block.id} block={block} />;
          case "gallery":
            return <GalleryBlockView key={block.id} block={block} />;
          case "artifact":
            return (
              <ArtifactBlockView
                key={block.id}
                block={block}
                botId={props.botId}
                openDocId={props.openDocId}
                onOpenDoc={props.onOpenDoc}
              />
            );
          case "workspace_change":
            return (
              <WorkspaceChangeBlockView
                key={block.id}
                block={block}
                onUndo={props.onUndoWorkspaceChange}
              />
            );
          default:
            // A block kind from a newer bot service: skip it, keep the message.
            return null;
        }
      })}
    </div>
  );
}
