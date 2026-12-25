/**
 * The agent's page in its frame. The frame is `srcdoc`, sandboxed, in an
 * opaque origin, with a policy of its own (`htmlRenderFrameDocument`): the page
 * can't reach the app's session, storage or DOM, and no network but public
 * libraries. All it can do is ask, by message, for a height, a link or a
 * picture. Those messages may be forged by the page's script, so a link and a
 * picture need the frame focused and a recent gesture, and a key only counts
 * for commands that change what the reader sees.
 *
 * A page may also answer the agent (`uno.send`), with the same focus and
 * gesture, at a pace and with a cap per page (`htmlRenderPageMessages`): a
 * show_card card as the person's visible message at once, any other page only
 * into this chat's message box, sent when the person presses Enter.
 */
import type { KeybindingCommand, KeybindingShortcut } from "@t3tools/contracts";
import {
  type HtmlRenderShortcut,
  htmlRenderFrameDocument,
  htmlRenderMessageResult,
  htmlRenderResult,
  htmlRenderSentMessage,
  htmlRenderShortcutsMessage,
  htmlRenderThemeMessage,
  HTML_RENDER_SANDBOX,
  readHtmlRenderContentHeight,
  readHtmlRenderFocus,
  readHtmlRenderImageRequest,
  readHtmlRenderKeyDown,
  readHtmlRenderLinkRequest,
  readHtmlRenderMessageRequest,
  withHtmlRenderTheme,
} from "@t3tools/shared/htmlRender";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import { useHtmlRenderTheme } from "../../hooks/useHtmlRenderTheme";
import { useComposerHandleContext } from "../../composerHandleContext";
import {
  deliverPageMessage,
  pageMessagesSent,
  type PageMessageOrigin,
} from "../../htmlRenderPageMessages";
import { chatLinkTarget, openUntrustedLinkExternally } from "../../lib/externalLinks";
import { useServerKeybindings } from "../../rpc/serverState";
import { cn, isMacPlatform } from "../../lib/utils";
import { useOptionalPreviewPane } from "../preview/PreviewPaneContext";
import { ExpandedImageDialog } from "./ExpandedImageDialog";
import type { ExpandedImagePreview } from "./ExpandedImagePreview";
import { watchPageFocus } from "./pageFocus";

/**
 * The page reports the keys, and a page script can report any key it likes,
 * so only commands that change what the reader sees are here, never one that
 * changes a thread.
 */
const PAGE_SHORTCUT_COMMANDS: ReadonlySet<KeybindingCommand> = new Set<KeybindingCommand>([
  "commandPalette.toggle",
  "sidebar.toggle",
  "rightPanel.toggle",
  "terminal.toggle",
  "navigation.back",
  "navigation.forward",
  "thread.previous",
  "thread.next",
]);

const pageShortcut = (shortcut: KeybindingShortcut, mac: boolean): HtmlRenderShortcut => ({
  key: shortcut.key,
  metaKey: shortcut.metaKey || (shortcut.modKey && mac),
  ctrlKey: shortcut.ctrlKey || (shortcut.modKey && !mac),
  shiftKey: shortcut.shiftKey,
  altKey: shortcut.altKey,
});

const sameShortcut = (
  left: HtmlRenderShortcut,
  right: Pick<HtmlRenderShortcut, "metaKey" | "ctrlKey" | "shiftKey" | "altKey"> & { key: string },
) =>
  left.key === right.key.toLowerCase() &&
  left.metaKey === right.metaKey &&
  left.ctrlKey === right.ctrlKey &&
  left.shiftKey === right.shiftKey &&
  left.altKey === right.altKey;

export function HtmlRenderDocument(props: {
  /** The stored page; read once, a new theme reaches a live page as a message. */
  readonly html: string;
  readonly title: string;
  readonly className?: string;
  readonly onContentHeight?: (height: number) => void;
  /** The chat the page is in and who drew it: what it sends goes there. Without it the page can't send. */
  readonly messages?: PageMessageOrigin;
  /**
   * Somewhere else to send what the page says (a bot's stream): used instead of
   * `messages`, with the same focus-and-gesture rule.
   */
  readonly onSend?: (text: string) => void | Promise<unknown>;
}) {
  const theme = useHtmlRenderTheme();
  const composerRef = useComposerHandleContext();
  // The panel when there is one (a bot block, a test without it: links open outside).
  const pane = useOptionalPreviewPane();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [srcDoc] = useState(() => htmlRenderFrameDocument(withHtmlRenderTheme(props.html, theme)));
  const [loaded, setLoaded] = useState(false);
  const [expandedImage, setExpandedImage] = useState<ExpandedImagePreview | null>(null);

  const post = useCallback((message: unknown) => {
    frameRef.current?.contentWindow?.postMessage(message, "*");
  }, []);
  const postTheme = useEffectEvent(() => post(htmlRenderThemeMessage(theme)));
  useEffect(() => {
    postTheme();
  }, [theme]);

  const keybindings = useServerKeybindings();
  const { shortcuts, blocked } = useMemo(() => {
    const mac = isMacPlatform(navigator.platform);
    const allowed: HtmlRenderShortcut[] = [];
    const others: HtmlRenderShortcut[] = [];
    for (const { command, shortcut } of keybindings) {
      if (
        PAGE_SHORTCUT_COMMANDS.has(command) &&
        (shortcut.metaKey || shortcut.ctrlKey || shortcut.modKey)
      ) {
        allowed.push(pageShortcut(shortcut, mac));
      } else {
        others.push(pageShortcut(shortcut, mac));
      }
    }
    return { shortcuts: allowed, blocked: others };
  }, [keybindings]);
  const postShortcuts = useEffectEvent(() => post(htmlRenderShortcutsMessage(shortcuts, blocked)));
  useEffect(() => {
    postShortcuts();
  }, [shortcuts, blocked]);
  const postSent = useEffectEvent(() => {
    if (props.messages) post(htmlRenderSentMessage(pageMessagesSent(props.messages.attachmentId)));
  });

  const onFrameMessage = useEffectEvent((frame: HTMLIFrameElement, event: MessageEvent) => {
    const height = readHtmlRenderContentHeight(event.data);
    if (height !== undefined) {
      props.onContentHeight?.(height);
      return;
    }
    const message = readHtmlRenderMessageRequest(event.data);
    if (message !== undefined) {
      // Stricter than a link: no activation API, no message. Chromium keeps an
      // activation about 5 s after a press anywhere in the window, so the frame
      // must hold focus too; the page's own 2 s check is a courtesy only.
      const gesture =
        document.activeElement === frame && navigator.userActivation?.isActive === true;
      if (props.onSend) {
        if (!gesture) {
          post(
            htmlRenderMessageResult(message.id, {
              ok: false,
              reason: "Click inside the card to send.",
            }),
          );
          return;
        }
        void props.onSend(message.text);
        post(htmlRenderMessageResult(message.id, { ok: true }));
        return;
      }
      const origin = props.messages;
      const delivery = origin
        ? deliverPageMessage({
            ...origin,
            text: message.text,
            gesture,
            // Only the box of the chat the page is in: never another chat's.
            toComposer: (text) => {
              const composer = composerRef?.current;
              if (!composer?.attachFromPanel || composer.threadKey?.() !== origin.threadKey) {
                return false;
              }
              composer.attachFromPanel({ text });
              return true;
            },
          })
        : ({ ok: false, reason: "This page can't send messages here." } as const);
      post(htmlRenderMessageResult(message.id, delivery));
      if (delivery.ok && delivery.queued === undefined) postSent();
      return;
    }
    // A page can take focus by script; this stops opens on load, though not a
    // page that waits for the reader's next input.
    if (document.activeElement !== frame || navigator.userActivation?.isActive === false) return;
    const link = readHtmlRenderLinkRequest(event.data);
    if (link !== undefined) {
      if (chatLinkTarget(link.url) === "own" && pane) pane.openUrl(link.url);
      else openUntrustedLinkExternally(link.url);
      post(htmlRenderResult(link.id));
      return;
    }
    const key = readHtmlRenderKeyDown(event.data);
    if (key !== undefined) {
      if (shortcuts.some((shortcut) => sameShortcut(shortcut, key))) {
        frame.dispatchEvent(
          new KeyboardEvent("keydown", { ...key, bubbles: true, cancelable: true }),
        );
      }
      return;
    }
    const image = readHtmlRenderImageRequest(event.data);
    if (image !== undefined) {
      setExpandedImage({ images: [{ src: image.src, name: image.name }], index: 0 });
    }
  });

  // At commit: a fast page may post its first height before passive effects run.
  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (frame === null) return;
    const focus = watchPageFocus(frame);
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.contentWindow) return;
      const about = readHtmlRenderFocus(event.data);
      if (about) focus.heard(about);
      else onFrameMessage(frame, event);
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      focus.stop();
    };
  }, []);

  return (
    <>
      <iframe
        ref={frameRef}
        srcDoc={srcDoc}
        title={props.title}
        // Never allow-same-origin: the opaque origin keeps the page out of the app.
        sandbox={HTML_RENDER_SANDBOX}
        referrerPolicy="no-referrer"
        onLoad={() => {
          setLoaded(true);
          // Covers a theme change that landed while the page was loading.
          postTheme();
          postShortcuts();
          postSent();
        }}
        // Match the blank document's scheme to avoid a white flash, then follow the app.
        className={cn("border-0 bg-transparent", props.className)}
        style={{ colorScheme: loaded ? theme.appearance : "normal" }}
        data-testid="html-render-frame"
      />
      {expandedImage !== null
        ? createPortal(
            <ExpandedImageDialog preview={expandedImage} onClose={() => setExpandedImage(null)} />,
            document.body,
          )
        : null}
    </>
  );
}
