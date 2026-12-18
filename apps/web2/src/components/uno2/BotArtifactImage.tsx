/**
 * Authenticated bot artifact image components:
 * - `BotArtifactImage` loads `/v1/artifacts/...` and `/_bots/v1/artifacts/...`
 *   using authenticated `fetch` + cached Blob object URLs (because `<img>` tags
 *   cannot attach `X-Uno-Account: 1` or `Authorization: Bearer`), while letting
 *   regular `https://` and `data:image/...` URLs pass straight through.
 * - `BotInlineArtifactImage` wraps `BotArtifactImage` in a click-to-zoom button
 *   opening v1's `ExpandedImageDialog` with the resolved (already-cached) URL.
 *
 * @module components/uno2/BotArtifactImage
 */
import { ImageOffIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { cn } from "../../lib/utils";
import {
  fetchBotArtifactImageUrl,
  getCachedBotArtifactImageUrl,
  resolveBotArtifactFetchUrl,
  useBotArtifactImageSrc,
} from "../../uno2/botArtifactImage";
import { getSharedFluidBotsClient } from "../../uno2/fluidBotsClient";
import { ExpandedImageDialog } from "../chat/ExpandedImageDialog";
import type { ExpandedImagePreview } from "../chat/ExpandedImagePreview";

/** A picture full screen, over everything (portal to `<body>`; nothing on the server). */
export function BotImagePreview(props: {
  readonly preview: ExpandedImagePreview | null;
  readonly onClose: () => void;
}) {
  const { preview, onClose } = props;
  const [resolvedPreview, setResolvedPreview] = useState<ExpandedImagePreview | null>(null);

  useEffect(() => {
    if (!preview) {
      setResolvedPreview(null);
      return;
    }
    let cancelled = false;
    const baseUrl = getSharedFluidBotsClient().getBaseUrl();
    const initialImages = preview.images.map((img) => ({
      ...img,
      src: getCachedBotArtifactImageUrl(img.src) ?? img.src,
    }));
    const needsFetch = initialImages.some((img) =>
      Boolean(resolveBotArtifactFetchUrl(img.src, baseUrl)),
    );
    if (!needsFetch) {
      setResolvedPreview({ ...preview, images: initialImages });
      return;
    }
    void Promise.all(
      initialImages.map(async (img) => {
        if (!resolveBotArtifactFetchUrl(img.src, baseUrl)) return img;
        try {
          const url = await fetchBotArtifactImageUrl(img.src);
          return { ...img, src: url };
        } catch {
          return img;
        }
      }),
    ).then((images) => {
      if (!cancelled) setResolvedPreview({ ...preview, images });
    });
    return () => {
      cancelled = true;
    };
  }, [preview]);

  if (preview === null || resolvedPreview === null || typeof document === "undefined") return null;
  return createPortal(
    <ExpandedImageDialog preview={resolvedPreview} onClose={onClose} />,
    document.body,
  );
}

export function BotArtifactImage(props: {
  readonly src: string;
  readonly alt: string;
  readonly className?: string;
  readonly loadingClassName?: string;
  readonly onResolvedSrc?: ((resolvedSrc: string) => void) | undefined;
}) {
  const { src, loading, error } = useBotArtifactImageSrc(props.src);
  const { onResolvedSrc } = props;

  useEffect(() => {
    if (src && onResolvedSrc) onResolvedSrc(src);
  }, [src, onResolvedSrc]);

  if (loading) {
    return (
      <span
        aria-label={props.alt ? `Loading image: ${props.alt}` : "Loading image"}
        data-testid="bot-artifact-image-loading"
        className={cn(
          "block min-h-24 min-w-32 animate-pulse rounded-lg bg-muted",
          props.loadingClassName,
        )}
      />
    );
  }

  if (error || !src) {
    return (
      <span
        data-testid="bot-artifact-image-error"
        className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-muted px-3 py-2 text-xs text-muted-foreground"
      >
        <ImageOffIcon className="size-3.5 shrink-0" />
        <span>{props.alt || "Image unavailable"}</span>
      </span>
    );
  }

  return (
    <img
      src={src}
      alt={props.alt}
      loading="lazy"
      referrerPolicy="no-referrer"
      className={props.className}
    />
  );
}

export function BotInlineArtifactImage(props: { readonly src: string; readonly alt: string }) {
  const { src, loading, error } = useBotArtifactImageSrc(props.src);
  const [preview, setPreview] = useState<ExpandedImagePreview | null>(null);

  if (loading) {
    return (
      <span
        aria-label={props.alt ? `Loading image: ${props.alt}` : "Loading image"}
        data-testid="bot-inline-image"
        className="my-2 block h-40 w-64 max-w-full animate-pulse rounded-xl border border-border bg-muted"
      />
    );
  }

  if (error || !src) {
    return (
      <span
        data-testid="bot-inline-image"
        className="my-2 inline-flex items-center gap-1.5 rounded-xl border border-border bg-muted px-3 py-2 text-xs text-muted-foreground"
      >
        <ImageOffIcon className="size-3.5 shrink-0" />
        <span>{props.alt || "Image unavailable"}</span>
      </span>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setPreview({ images: [{ src, name: props.alt || "Image" }], index: 0 })}
        aria-label={props.alt ? `Open image: ${props.alt}` : "Open image"}
        data-testid="bot-inline-image"
        className="my-2 inline-block max-w-full cursor-zoom-in overflow-hidden rounded-xl border border-border bg-muted align-top"
      >
        <img
          src={src}
          alt={props.alt}
          loading="lazy"
          referrerPolicy="no-referrer"
          className="block max-h-[520px] max-w-full object-contain"
        />
      </button>
      <BotImagePreview preview={preview} onClose={() => setPreview(null)} />
    </>
  );
}
