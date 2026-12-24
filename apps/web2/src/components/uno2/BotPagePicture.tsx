/**
 * A page somebody else wrote, only to look at: drawn at the width it is made
 * for and made smaller to fit. It sits in the same sandbox as any page in the
 * chat, and it can do less: nothing it asks for is heard (no message to the
 * bot, no link, no picture, no keys), it takes no click and no focus. The one
 * thing read from it is how tall it is, when it is shown whole.
 *
 * @module components/uno2/BotPagePicture
 */
import {
  HTML_RENDER_SANDBOX,
  htmlRenderFrameDocument,
  injectHtmlRenderBootstrap,
  readHtmlRenderContentHeight,
  withHtmlRenderTheme,
} from "@t3tools/shared/htmlRender";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";

import { useHtmlRenderTheme } from "../../hooks/useHtmlRenderTheme";
import { cn } from "../../lib/utils";
import { keepFocusOut } from "./lookOnlyFrames";

const WHOLE_MIN = 160;
const WHOLE_MAX = 8_000;

/** Raw HTML with the app's theme variables in it; a page that has them already stays as it is. */
export function botPageDocument(rawHtml: string): string {
  const html = rawHtml.trim();
  if (!html) return rawHtml;
  return html.includes('<style id="t3-theme">') ? html : injectHtmlRenderBootstrap(html);
}

/** The size of a box on screen, kept up to date. Zero before the first look. */
function useBoxSize() {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const box = ref.current;
    if (!box || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() =>
      setSize({ width: box.clientWidth, height: box.clientHeight }),
    );
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  return [ref, size] as const;
}

export function BotPagePicture(props: {
  readonly html: string;
  readonly title: string;
  /** The width the page is made for. */
  readonly width: number;
  /** All of the page, as tall as it is; else the top of it, as much as the box holds. */
  readonly whole?: { readonly height: number } | undefined;
}) {
  const theme = useHtmlRenderTheme();
  const [boxRef, box] = useBoxSize();
  const [stopped, setStopped] = useState(false);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const holdFrame = useCallback((frame: HTMLIFrameElement | null) => {
    frameRef.current = frame;
    return frame ? keepFocusOut(frame, () => setStopped(true)) : undefined;
  }, []);
  const [loaded, setLoaded] = useState(false);
  const [tall, setTall] = useState(props.whole?.height ?? 0);
  const { html } = props;
  const page = useMemo(
    () => htmlRenderFrameDocument(withHtmlRenderTheme(botPageDocument(html), theme)),
    [html, theme],
  );

  const scale = props.whole ? Math.min(1, box.width / props.width) : box.width / props.width;
  const height = props.whole ? tall : scale > 0 ? box.height / scale : 0;

  const onMessage = useEffectEvent((event: MessageEvent) => {
    if (!props.whole || event.source !== frameRef.current?.contentWindow) return;
    const wanted = readHtmlRenderContentHeight(event.data);
    if (wanted !== undefined) setTall(Math.min(WHOLE_MAX, Math.max(WHOLE_MIN, Math.ceil(wanted))));
  });
  useEffect(() => {
    const listen = (event: MessageEvent) => onMessage(event);
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, []);

  if (stopped) {
    return (
      <p className="grid size-full place-items-center px-3 text-center text-xs text-muted-foreground">
        This page was stopped
      </p>
    );
  }
  return (
    <div
      ref={boxRef}
      className={cn("overflow-hidden", props.whole ? "w-full" : "size-full")}
      style={props.whole ? { height: Math.ceil(tall * (scale || 1)) } : undefined}
    >
      {scale > 0 ? (
        <iframe
          ref={holdFrame}
          srcDoc={page}
          title={props.title}
          // Never allow-same-origin: the opaque origin keeps the page out of the app.
          sandbox={HTML_RENDER_SANDBOX}
          referrerPolicy="no-referrer"
          inert
          tabIndex={-1}
          onLoad={() => setLoaded(true)}
          className={cn(
            "pointer-events-none border-0 bg-transparent transition-opacity duration-200 motion-reduce:transition-none",
            loaded ? "opacity-100" : "opacity-0",
          )}
          style={{
            width: props.width,
            height,
            transform: `scale(${scale})`,
            transformOrigin: "0 0",
            marginInlineStart: Math.max(0, (box.width - props.width * scale) / 2),
            // Match the blank document's scheme to avoid a white flash, then follow the app.
            colorScheme: loaded ? theme.appearance : "normal",
          }}
          data-testid="bot-page-picture"
        />
      ) : null}
    </div>
  );
}
