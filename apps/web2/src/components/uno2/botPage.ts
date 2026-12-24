/**
 * A page a bot has written, as it stands in the conversation: with the app's
 * theme in it, and never too low or too tall to read around it.
 *
 * @module components/uno2/botPage
 */
import { injectHtmlRenderBootstrap } from "@t3tools/shared/htmlRender";

export const HTML_BLOCK_MIN_HEIGHT = 120;
export const HTML_BLOCK_MAX_HEIGHT = 560;
const HTML_BLOCK_DEFAULT_HEIGHT = 260;

/** The frame's height: what the page asks for, within calm bounds. */
export function clampHtmlBlockHeight(height: number | undefined): number {
  const wanted =
    height !== undefined && Number.isFinite(height) ? height : HTML_BLOCK_DEFAULT_HEIGHT;
  return Math.round(Math.min(HTML_BLOCK_MAX_HEIGHT, Math.max(HTML_BLOCK_MIN_HEIGHT, wanted)));
}

/**
 * Raw HTML with Uno Work's sandbox bootstrap, so that the theme's colors, dark
 * mode, the page's own height and `uno.send` work. One that has it already
 * stays as it is.
 */
export function botPageDocument(rawHtml: string): string {
  const html = rawHtml.trim();
  if (!html) return rawHtml;
  return html.includes('<style id="t3-theme">') ? html : injectHtmlRenderBootstrap(html);
}
