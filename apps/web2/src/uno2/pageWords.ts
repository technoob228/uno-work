/**
 * Words the person sent by a press in something a bot has drawn: a button of
 * its page (`data-uno-send`, `uno.send`), a form, a button of a report. The bot
 * is told where, so that it takes them for an answer to that page.
 *
 * @module uno2/pageWords
 */

/** In `ui_can`: this app says itself where words were pressed; the rest is typed. */
export const PAGE_WORDS = "page_words";

/** The drawing pressed in: its message and the drawing itself. */
export interface BotPageRef {
  readonly message_id?: string;
  readonly block_id?: string;
}
