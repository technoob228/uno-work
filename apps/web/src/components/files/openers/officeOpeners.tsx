/**
 * Word and PowerPoint in the browser — for looking, not (yet) for editing.
 * Word pages render with docx-preview using lightweight blob URLs (revoked on
 * unmount) with parsed documents cached per [environmentId, path, modifiedAt].
 * Slides render from the file's own XML with parallel media extraction, a
 * single container ResizeObserver setting `--slide-scale`, and
 * `content-visibility: auto` on slides.
 */
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { hardenLinks } from "../../../lib/safeHtml";
import { cn } from "../../../lib/utils";
import type { FileOpener, FileViewProps } from "../fileOpeners";
import { filesQueryKeys } from "../filesApi";
import { ViewerLoading, ViewerMessage, viewerErrorText } from "./common";
import {
  mediaObjectUrl,
  readPresentation,
  type Presentation,
  type Slide,
  type SlideItem,
} from "./pptxModel";

const OFFICE_MAX_BYTES = 60 * 1024 * 1024;
const EDIT_IN_APP =
  "To change it, download it, edit it in Word, then upload the new version here — it replaces this one.";

const DOCX_RENDER_OPTIONS = {
  className: "docx",
  inWrapper: true,
  breakPages: true,
  ignoreLastRenderedPageBreak: true,
  renderHeaders: true,
  renderFooters: true,
  renderFootnotes: true,
  useBase64URL: false,
  experimental: true,
} as const;

const BLOB_URL_PATTERN = /blob:[^\s"')]+/g;

function collectBlobUrls(body: HTMLElement, styles: HTMLElement): string[] {
  const found = new Set<string>();
  for (const img of body.querySelectorAll<HTMLImageElement>('img[src^="blob:"]')) {
    if (img.src) found.add(img.src);
  }
  const styleText = styles.textContent ?? "";
  for (const match of styleText.matchAll(BLOB_URL_PATTERN)) {
    found.add(match[0]);
  }
  return [...found];
}

// ── Word ───────────────────────────────────────────────────────────────────

function DocxView({ source }: FileViewProps) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const styleRef = useRef<HTMLDivElement | null>(null);
  const [renderState, setRenderState] = useState<"rendering" | "done" | Error>("rendering");

  // Parse the DOCX archive once and cache the AST per [env, path, mtime].
  const parsed = useQuery({
    queryKey: filesQueryKeys.docx(source.environmentId, source.path, source.modifiedAt),
    queryFn: async () => {
      const bytes = await source.readBytes();
      if (bytes.byteLength === 0) return { empty: true as const, doc: null };
      const { parseAsync } = await import("docx-preview");
      const doc = await parseAsync(bytes, DOCX_RENDER_OPTIONS);
      return { empty: false as const, doc };
    },
    staleTime: Infinity,
    gcTime: 5 * 60_000,
    retry: 1,
  });

  useEffect(() => {
    const body = bodyRef.current;
    const styles = styleRef.current;
    const data = parsed.data;
    if (!data || data.empty || !data.doc || !body || !styles) return;
    let cancelled = false;
    let blobUrls: string[] = [];
    setRenderState("rendering");
    body.replaceChildren();
    styles.replaceChildren();
    void import("docx-preview")
      .then(({ renderDocument }) => renderDocument(data.doc, body, styles, DOCX_RENDER_OPTIONS))
      .then(
        () => {
          blobUrls = collectBlobUrls(body, styles);
          if (cancelled) {
            for (const url of blobUrls) URL.revokeObjectURL(url);
            blobUrls = [];
            return;
          }
          // docx-preview copies hyperlink targets as-is (`javascript:` too).
          hardenLinks(body);
          setRenderState("done");
        },
        (error: unknown) => {
          blobUrls = collectBlobUrls(body, styles);
          if (cancelled) {
            for (const url of blobUrls) URL.revokeObjectURL(url);
            blobUrls = [];
            return;
          }
          setRenderState(error instanceof Error ? error : new Error(String(error)));
        },
      );
    return () => {
      cancelled = true;
      for (const url of blobUrls) URL.revokeObjectURL(url);
      body.replaceChildren();
      styles.replaceChildren();
    };
  }, [parsed.data]);

  if (parsed.isPending) {
    return <ViewerLoading label="Laying out pages…" />;
  }
  if (parsed.error) {
    return (
      <ViewerMessage kind="document" title="Couldn't open this document" tone="error">
        {viewerErrorText(parsed.error)}
      </ViewerMessage>
    );
  }
  if (parsed.data?.empty) {
    return (
      <ViewerMessage kind="document" title="This document is empty">
        Download it or upload a new version to add content.
      </ViewerMessage>
    );
  }
  if (renderState instanceof Error) {
    return (
      <ViewerMessage kind="document" title="This document can't be shown in the browser">
        {renderState.message}. Download it to open it in Word.
      </ViewerMessage>
    );
  }
  return (
    <div className="relative h-full overflow-auto bg-muted/40">
      {renderState === "rendering" ? (
        <div className="absolute inset-0 z-10 bg-background/60">
          <ViewerLoading label="Laying out pages…" />
        </div>
      ) : null}
      <div ref={styleRef} />
      {/* docx-preview draws white pages on its own grey desk; keep ours. */}
      <div
        ref={bodyRef}
        className="files-docx min-h-full [&_.docx-wrapper]:bg-transparent! [&_.docx-wrapper]:py-6!"
      />
    </div>
  );
}

// ── PowerPoint ─────────────────────────────────────────────────────────────

const SLIDE_VISIBILITY_STYLE = {
  contentVisibility: "auto",
  containIntrinsicSize: "auto 540px",
} as const;

function useMediaUrls(presentation: Presentation | null) {
  const [urls, setUrls] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    if (!presentation) {
      setUrls(new Map());
      return;
    }
    let cancelled = false;
    const created: string[] = [];
    const paths = [
      ...new Set(
        presentation.slides.flatMap((slide) =>
          slide.items.flatMap((item) => (item.type === "image" ? [item.mediaPath] : [])),
        ),
      ),
    ];
    void Promise.all(
      paths.map(async (path) => {
        const url = await mediaObjectUrl(presentation.zip, path);
        return url ? ([path, url] as const) : null;
      }),
    ).then((entries) => {
      const next = new Map<string, string>();
      for (const entry of entries) {
        if (!entry) continue;
        created.push(entry[1]);
        next.set(entry[0], entry[1]);
      }
      if (cancelled) {
        for (const url of created) URL.revokeObjectURL(url);
        return;
      }
      setUrls(next);
    });
    return () => {
      cancelled = true;
      for (const url of created) URL.revokeObjectURL(url);
    };
  }, [presentation]);
  return urls;
}

function SlideText({ item }: { item: Extract<SlideItem, { type: "text" }> }) {
  const baseSize = item.role === "title" ? 32 : item.role === "subtitle" ? 20 : 16;
  return (
    <div
      className={cn(
        "flex h-full w-full flex-col overflow-hidden",
        item.role === "title" ? "justify-center font-semibold" : "justify-start",
      )}
    >
      {item.paragraphs.map((paragraph, index) => (
        <p
          key={index}
          style={{
            textAlign: paragraph.align,
            paddingLeft: `${paragraph.level * 1.2}em`,
            fontSize: `calc(var(--slide-scale, 1) * ${paragraph.runs.find((run) => run.size)?.size ?? baseSize}px)`,
          }}
          className="m-0 leading-tight"
        >
          {paragraph.bullet ? "• " : ""}
          {paragraph.runs.map((run, runIndex) =>
            run.text === "\n" ? (
              <br key={runIndex} />
            ) : (
              <span
                key={runIndex}
                style={{
                  ...(run.color ? { color: run.color } : {}),
                  ...(run.size ? { fontSize: `calc(var(--slide-scale, 1) * ${run.size}px)` } : {}),
                }}
                className={cn(run.bold && "font-bold", run.italic && "italic")}
              >
                {run.text}
              </span>
            ),
          )}
        </p>
      ))}
    </div>
  );
}

function SlideCanvas({
  slide,
  aspect,
  media,
}: {
  slide: Slide;
  aspect: number;
  media: ReadonlyMap<string, string>;
}) {
  const positioned = slide.items.filter((item) => item.box !== null);
  const flowing = slide.items.filter((item) => item.box === null);
  return (
    <div
      className="relative w-full overflow-hidden rounded-lg border border-border/70 bg-white text-neutral-900 shadow-sm"
      style={{ aspectRatio: String(aspect) }}
    >
      {positioned.map((item, index) => (
        <div
          key={index}
          className="absolute"
          style={{
            left: `${item.box!.x * 100}%`,
            top: `${item.box!.y * 100}%`,
            width: `${item.box!.w * 100}%`,
            height: `${item.box!.h * 100}%`,
          }}
        >
          {item.type === "text" ? (
            <SlideText item={item} />
          ) : media.get(item.mediaPath) ? (
            <img src={media.get(item.mediaPath)} alt="" className="h-full w-full object-contain" />
          ) : null}
        </div>
      ))}
      {flowing.length > 0 ? (
        <div className="absolute inset-[6%] flex flex-col gap-3">
          {flowing.map((item, index) =>
            item.type === "text" ? (
              <SlideText key={index} item={item} />
            ) : media.get(item.mediaPath) ? (
              <img
                key={index}
                src={media.get(item.mediaPath)}
                alt=""
                className="max-h-40 object-contain"
              />
            ) : null,
          )}
        </div>
      ) : null}
    </div>
  );
}

function PptxView({ source }: FileViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const query = useQuery({
    queryKey: filesQueryKeys.pptx(source.environmentId, source.path, source.modifiedAt),
    queryFn: async () => {
      const bytes = await source.readBytes();
      if (bytes.byteLength === 0) return null;
      return readPresentation(bytes);
    },
    staleTime: Infinity,
    gcTime: 5 * 60_000,
    retry: 1,
  });
  const presentation = query.data ?? null;
  const media = useMediaUrls(presentation);

  // One single ResizeObserver on the deck container sets `--slide-scale`
  // directly on the DOM node (zero per-slide observers, zero React re-renders).
  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const updateScale = (width: number) => {
      if (width > 0) element.style.setProperty("--slide-scale", String(width / 960));
    };
    updateScale(element.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) updateScale(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [presentation]);

  if (query.isPending) return <ViewerLoading label="Reading slides…" />;
  if (query.error) {
    return (
      <ViewerMessage kind="presentation" title="This presentation can't be shown in the browser">
        {viewerErrorText(query.error)} Download it to open it in PowerPoint or Keynote.
      </ViewerMessage>
    );
  }
  if (!presentation || presentation.slides.length === 0) {
    return <ViewerMessage kind="presentation" title="This presentation has no slides" />;
  }
  return (
    <div className="h-full overflow-y-auto bg-muted/40">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-6 sm:px-8">
        <p className="rounded-lg border border-border/60 bg-card px-3 py-2 text-xs text-muted-foreground">
          Simplified preview: text and pictures are shown where they sit, but themes, charts and
          animations aren&apos;t. Download it to see it exactly as in PowerPoint.
        </p>
        <div
          ref={containerRef}
          className="flex w-full flex-col gap-6"
          style={{ ["--slide-scale" as string]: "1" }}
        >
          {presentation.slides.map((slide) => (
            <figure key={slide.index} className="m-0" style={SLIDE_VISIBILITY_STYLE}>
              <figcaption className="mb-1.5 text-xs text-muted-foreground">
                Slide {slide.index + 1}
              </figcaption>
              <SlideCanvas slide={slide} aspect={presentation.aspect} media={media} />
              {slide.notes ? (
                <p className="mt-2 text-xs whitespace-pre-wrap text-muted-foreground">
                  <span className="font-medium text-foreground">Notes:</span> {slide.notes}
                </p>
              ) : null}
            </figure>
          ))}
        </div>
      </div>
    </div>
  );
}

// ── Anything else ──────────────────────────────────────────────────────────

function NoPreview({ source }: FileViewProps) {
  const legacy = /\.(doc|ppt|xls|odt|odp|pages|key|numbers)$/i.test(source.name);
  return (
    <ViewerMessage
      kind={source.kind}
      title={legacy ? "This format opens in its own app" : "No preview for this kind of file"}
    >
      Download it to open it on your device.
      {legacy ? " Newer .docx, .xlsx and .pptx files open right here." : null}
    </ViewerMessage>
  );
}

export const officeOpeners: ReadonlyArray<FileOpener> = [
  {
    id: "builtin.docx",
    label: "Word viewer",
    match: (file) => (/\.docx$/i.test(file.name) ? 10 : 0),
    View: DocxView,
    editOutsideHint: EDIT_IN_APP,
    maxBytes: OFFICE_MAX_BYTES,
  },
  {
    id: "builtin.pptx",
    label: "Slides viewer",
    match: (file) => (/\.pptx$/i.test(file.name) ? 10 : 0),
    View: PptxView,
    editOutsideHint:
      "To change it, download it, edit it in PowerPoint or Keynote, then upload the new version here — it replaces this one.",
    maxBytes: OFFICE_MAX_BYTES,
  },
  {
    id: "builtin.fallback",
    label: "File",
    match: () => 1,
    View: NoPreview,
  },
];
