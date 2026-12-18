/**
 * Edits of a document that is open on screen, made as operations at the
 * cursor — never as key presses. Voice commands and dictation use them, so
 * they work in the web build and while hands on the Mac hold the keyboard.
 *
 * The open `MarkdownDocumentEditor` registers itself here (`registerLiveDocument`)
 * with its root; everything below edits that DOM the way typing would, then
 * tells the editor (`changed`) so the usual autosave (0.8 s / 4 s, offline
 * journal) takes it from there. The document keeps one cursor for voice: the
 * last place the person clicked or typed in it, or the end.
 *
 * Words not yet final ("draft" words) sit in one grey span at the cursor,
 * which is never saved (`stripDraftWords`).
 *
 * @module documentBuffer/liveDocumentEditor
 */

export const DRAFT_WORDS_ATTR = "data-dictation-draft";

export interface LiveDocumentRegistration {
  /** Buffer key (`botDocId` / `fsDocId`), when the host knows it. */
  readonly docId: string | null;
  readonly title: string;
  readonly root: HTMLElement;
  /** Tell the editor its DOM changed (dirty marks + autosave). */
  readonly changed: () => void;
}

export interface LiveDocument extends LiveDocumentRegistration {
  readonly token: symbol;
  focusedAt: number;
  caret: Range | null;
}

const live: LiveDocument[] = [];
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function subscribeLiveDocuments(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Last use per document, kept across re-registration: an editor that reloads (the bot
 * saved its version) is the same document, not a newly used one.
 */
const lastUseByDoc = new Map<string, number>();

function markUsed(entry: LiveDocument): void {
  entry.focusedAt = Date.now();
  if (entry.docId) lastUseByDoc.set(entry.docId, entry.focusedAt);
}

export function registerLiveDocument(
  input: LiveDocumentRegistration & {
    /** Opened with the cursor in it (a document just made): that is a use. */
    readonly focused?: boolean;
  },
): {
  readonly unregister: () => void;
  readonly noteCaret: () => void;
  /** The person picked this document for voice (its Dictate button). */
  readonly use: () => void;
} {
  const { focused, ...registration } = input;
  const entry: LiveDocument = {
    ...registration,
    token: Symbol(input.title),
    // Mounting is not using: only a click, typing, the cursor or Dictate make it the target.
    focusedAt: (input.docId ? lastUseByDoc.get(input.docId) : undefined) ?? 0,
    caret: null,
  };
  if (focused) markUsed(entry);
  live.push(entry);
  emit();
  return {
    unregister: () => {
      const index = live.indexOf(entry);
      if (index >= 0) live.splice(index, 1);
      emit();
    },
    // Called on selection changes inside the document: voice writes where the person last was.
    noteCaret: () => {
      const selection = typeof window === "undefined" ? null : window.getSelection();
      if (!selection || selection.rangeCount === 0) return;
      const range = selection.getRangeAt(0);
      if (!entry.root.contains(range.startContainer)) return;
      entry.caret = range.cloneRange();
      markUsed(entry);
    },
    use: () => markUsed(entry),
  };
}

/** On screen: attached and laid out (a hidden mounted tab has no boxes). */
function onScreen(root: HTMLElement): boolean {
  if (!root.isConnected) return false;
  return typeof root.getClientRects !== "function" || root.getClientRects().length > 0;
}

/**
 * The document voice edits: the visible one with the focus; else the visible one the
 * person used last (cursor, typing, Dictate); a fresh mount alone never wins over that.
 */
export function activeLiveDocument(): LiveDocument | null {
  const visible = live.filter((entry) => onScreen(entry.root));
  const active = typeof document === "undefined" ? null : document.activeElement;
  const focused = active ? visible.find((entry) => entry.root.contains(active)) : undefined;
  if (focused) return focused;
  let best: LiveDocument | null = null;
  for (const entry of visible) {
    if (!best || entry.focusedAt >= best.focusedAt) best = entry;
  }
  return best;
}

export function __resetLiveDocumentsForTests(): void {
  live.length = 0;
  lastUseByDoc.clear();
}

export function liveDocumentHasFocus(): boolean {
  const active = typeof document === "undefined" ? null : document.activeElement;
  return Boolean(active && live.some((entry) => entry.root.contains(active)));
}

// ---------------------------------------------------------------------------
// Cursor
// ---------------------------------------------------------------------------

const BLOCK_TAGS = new Set([
  "P",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "LI",
  "BLOCKQUOTE",
  "PRE",
  "DIV",
]);

function topBlockOf(root: HTMLElement, node: Node | null): HTMLElement | null {
  let current: Node | null = node;
  while (current && current.parentNode !== root) current = current.parentNode;
  return current instanceof HTMLElement && current.parentNode === root ? current : null;
}

/** The innermost block (a list item, not the whole list) holding the node. */
function innerBlockOf(root: HTMLElement, node: Node | null): HTMLElement | null {
  let current: Node | null = node;
  while (current && current !== root) {
    if (current instanceof HTMLElement && BLOCK_TAGS.has(current.tagName)) return current;
    current = current.parentNode;
  }
  return null;
}

function isEmptyBlock(block: HTMLElement): boolean {
  return stripDraftText(block).trim().length === 0 && block.querySelector("img,input,hr") === null;
}

function stripDraftText(element: HTMLElement): string {
  let text = "";
  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest(`[${DRAFT_WORDS_ATTR}]`)) continue;
    text += node.nodeValue ?? "";
  }
  return text;
}

function lastTextBlock(root: HTMLElement): HTMLElement {
  const blocks = Array.from(root.children).filter(
    (child): child is HTMLElement =>
      child instanceof HTMLElement && child.dataset.mdGenerated === undefined,
  );
  const last = blocks.at(-1);
  if (last) {
    // A list ends in its last item.
    if (last.tagName === "UL" || last.tagName === "OL") {
      const items = last.querySelectorAll("li");
      const item = items[items.length - 1];
      if (item) return item;
    }
    return last;
  }
  const line = root.ownerDocument.createElement("p");
  line.append(root.ownerDocument.createElement("br"));
  root.append(line);
  return line;
}

/** Where voice writes: the remembered cursor, or the end of the document. */
export function caretRange(doc: LiveDocument): Range {
  const range = doc.caret;
  if (range && doc.root.contains(range.startContainer) && range.startContainer.isConnected) {
    return range.cloneRange();
  }
  let block = lastTextBlock(doc.root);
  // A new document ends in its title: voice writes on a line under it, never into it.
  if (/^H[1-6]$/.test(block.tagName)) {
    const line = doc.root.ownerDocument.createElement("p");
    line.append(doc.root.ownerDocument.createElement("br"));
    block.after(line);
    block = line;
  }
  const end = doc.root.ownerDocument.createRange();
  end.selectNodeContents(block);
  end.collapse(false);
  return end;
}

function setCaret(doc: LiveDocument, node: Node, offset: number): void {
  const range = doc.root.ownerDocument.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  doc.caret = range;
  const selection = doc.root.ownerDocument.defaultView?.getSelection();
  // Only move the visible caret when the person is in the document; otherwise
  // (typing in the chat, the quick bar) their focus stays where it is.
  if (selection && doc.root.contains(doc.root.ownerDocument.activeElement)) {
    selection.removeAllRanges();
    selection.addRange(range.cloneRange());
  }
}

function caretAfter(doc: LiveDocument, node: Node): void {
  if (node.nodeType === Node.TEXT_NODE) setCaret(doc, node, node.nodeValue?.length ?? 0);
  else if (node.parentNode) {
    const index = Array.prototype.indexOf.call(node.parentNode.childNodes, node) as number;
    setCaret(doc, node.parentNode, index + 1);
  }
}

function caretInto(doc: LiveDocument, block: HTMLElement): void {
  const last = block.lastChild;
  if (last && last.nodeType === Node.TEXT_NODE) setCaret(doc, last, last.nodeValue?.length ?? 0);
  else if (last instanceof HTMLBRElement)
    setCaret(doc, block, Array.from(block.childNodes).indexOf(last));
  else setCaret(doc, block, block.childNodes.length);
}

// ---------------------------------------------------------------------------
// Draft words (grey)
// ---------------------------------------------------------------------------

function draftSpan(doc: LiveDocument): HTMLElement | null {
  return doc.root.querySelector<HTMLElement>(`[${DRAFT_WORDS_ATTR}]`);
}

/** Show not-yet-final words in grey at the cursor ("" removes them). */
export function setDraftWords(doc: LiveDocument, text: string): void {
  let span = draftSpan(doc);
  if (text.trim().length === 0) {
    span?.remove();
    return;
  }
  if (!span) {
    span = doc.root.ownerDocument.createElement("span");
    span.setAttribute(DRAFT_WORDS_ATTR, "");
    span.setAttribute("contenteditable", "false");
    span.className = "text-muted-foreground/70";
    const range = caretRange(doc);
    removeLonelyBreak(range);
    range.insertNode(span);
  }
  const before = textBeforeNode(span);
  span.textContent = withLeadingSpace(before, text.trim());
}

function removeDraftWords(doc: LiveDocument): ChildNode | null {
  const span = draftSpan(doc);
  if (!span) return null;
  // Its place is where final words go.
  const marker = doc.root.ownerDocument.createTextNode("");
  span.replaceWith(marker);
  return marker;
}

/** Saved markdown never carries draft words. */
export function stripDraftWords(element: HTMLElement): HTMLElement {
  if (!element.querySelector(`[${DRAFT_WORDS_ATTR}]`)) return element;
  const clone = element.cloneNode(true) as HTMLElement;
  for (const span of clone.querySelectorAll(`[${DRAFT_WORDS_ATTR}]`)) span.remove();
  return clone;
}

// ---------------------------------------------------------------------------
// Inserting words
// ---------------------------------------------------------------------------

function textBeforeNode(node: Node): string {
  const block = node.parentElement ? innerBlockOrSelf(node.parentElement) : null;
  if (!block) return "";
  const range = node.ownerDocument!.createRange();
  range.selectNodeContents(block);
  range.setEndBefore(node);
  return range.toString();
}

function innerBlockOrSelf(element: HTMLElement): HTMLElement {
  let current: HTMLElement | null = element;
  while (current) {
    if (BLOCK_TAGS.has(current.tagName)) return current;
    current = current.parentElement;
  }
  return element;
}

function withLeadingSpace(before: string, text: string): string {
  if (before.length === 0 || /\s$/.test(before) || /^[.,!?;:…)»”]/.test(text)) return text;
  return ` ${text}`;
}

/**
 * Spoken words as they sit in the text: no space before punctuation (the
 * stream sends a lone "." between segments) and no second full stop after one.
 */
export function fitSpokenText(before: string, text: string): string {
  let words = text.replace(/\s+([.,!?;:…)»”])/gu, "$1");
  if (/[.!?…]["»”)]*\s*$/u.test(before) || before.trim().length === 0) {
    // After a full stop, or at the start of a paragraph: no stray stop.
    words = words.replace(/^[.,]+\s*/u, "");
  }
  return words.length === 0 ? "" : withLeadingSpace(before, words);
}

/** A `<br>` that only keeps an empty line open goes once there is text. */
function removeLonelyBreak(range: Range): void {
  const container =
    range.startContainer.nodeType === Node.ELEMENT_NODE
      ? (range.startContainer as HTMLElement)
      : range.startContainer.parentElement;
  if (!container) return;
  const block = innerBlockOrSelf(container);
  if (block.childNodes.length === 1 && block.firstChild instanceof HTMLBRElement) {
    block.firstChild.remove();
    range.setStart(block, 0);
    range.collapse(true);
  }
}

/** Final words in at the cursor (replacing draft words), with one space before when needed. */
export function insertFinalText(doc: LiveDocument, text: string): void {
  const words = text.trim();
  const marker = removeDraftWords(doc);
  if (words.length === 0) {
    marker?.parentNode?.removeChild(marker);
    doc.changed();
    return;
  }
  let range: Range;
  if (marker) {
    range = doc.root.ownerDocument.createRange();
    range.setStartBefore(marker);
    range.collapse(true);
    marker.remove();
  } else {
    range = caretRange(doc);
  }
  removeLonelyBreak(range);
  const probe = doc.root.ownerDocument.createTextNode("");
  range.insertNode(probe);
  const piece = fitSpokenText(textBeforeNode(probe), words);
  if (piece.length === 0) {
    probe.remove();
    doc.changed();
    return;
  }
  const node = doc.root.ownerDocument.createTextNode(piece);
  probe.replaceWith(node);
  node.parentNode?.normalize();
  // `normalize` may merge it into a neighbour: find the end by the range again.
  caretAfterInsertedText(doc, node, piece.trim());
  doc.changed();
}

function caretAfterInsertedText(doc: LiveDocument, node: Text, words: string): void {
  if (node.isConnected) {
    caretAfter(doc, node);
    return;
  }
  // Merged into the previous text node: its end is ours when it ends with our words.
  const block = activeBlock(doc);
  const walker = doc.root.ownerDocument.createTreeWalker(block ?? doc.root, NodeFilter.SHOW_TEXT);
  let found: Node | null = null;
  for (let current = walker.nextNode(); current; current = walker.nextNode()) {
    if ((current.nodeValue ?? "").endsWith(words)) found = current;
  }
  if (found) caretAfter(doc, found);
}

function activeBlock(doc: LiveDocument): HTMLElement | null {
  const range = caretRange(doc);
  return innerBlockOf(doc.root, range.startContainer) ?? topBlockOf(doc.root, range.startContainer);
}

// ---------------------------------------------------------------------------
// Undo: a snapshot of the document and the cursor
// ---------------------------------------------------------------------------

export interface LiveSnapshot {
  readonly html: string;
  readonly caretPath: readonly number[] | null;
  readonly caretOffset: number;
}

function pathOf(root: Node, node: Node): number[] | null {
  const path: number[] = [];
  let current: Node | null = node;
  while (current && current !== root) {
    const parent: Node | null = current.parentNode;
    if (!parent) return null;
    path.unshift(Array.prototype.indexOf.call(parent.childNodes, current) as number);
    current = parent;
  }
  return current === root ? path : null;
}

function nodeAt(root: Node, path: readonly number[]): Node | null {
  let current: Node | null = root;
  for (const index of path) {
    current = current?.childNodes[index] ?? null;
    if (!current) return null;
  }
  return current;
}

export function takeSnapshot(doc: LiveDocument): LiveSnapshot {
  const span = draftSpan(doc);
  const html = span ? stripDraftWords(doc.root).innerHTML : doc.root.innerHTML;
  const range = span ? null : caretRange(doc);
  return {
    html,
    caretPath: range ? pathOf(doc.root, range.startContainer) : null,
    caretOffset: range?.startOffset ?? 0,
  };
}

export function restoreSnapshot(doc: LiveDocument, snapshot: LiveSnapshot): void {
  doc.root.innerHTML = snapshot.html;
  const node = snapshot.caretPath ? nodeAt(doc.root, snapshot.caretPath) : null;
  if (node) {
    const max =
      node.nodeType === Node.TEXT_NODE ? (node.nodeValue?.length ?? 0) : node.childNodes.length;
    setCaret(doc, node, Math.min(snapshot.caretOffset, max));
  } else {
    doc.caret = null;
  }
  doc.changed();
}

/** What a snapshot compares by: the saved document, not draft words or empty-line `<br>`s. */
function comparable(html: string): string {
  return html
    .replace(/<span[^>]*data-dictation-draft[^>]*>.*?<\/span>/g, "")
    .replace(/<br>/g, "")
    .replace(/\s+/g, " ");
}

export function currentComparable(doc: LiveDocument): string {
  return comparable(takeSnapshot(doc).html);
}

/**
 * Run an edit with a way back. The way back only restores the document when
 * it is still as the edit left it: words said or typed after the command are
 * never wiped by "отмени" (17.12 live check: an undo 43 s later took the
 * whole dictation with it).
 */
export function withUndo(
  doc: LiveDocument,
  edit: () => void,
): { readonly undo: () => void; readonly redo: () => void; readonly canUndo: () => boolean } {
  const before = takeSnapshot(doc);
  edit();
  const after = takeSnapshot(doc);
  const unchangedSince = (snapshot: LiveSnapshot) =>
    doc.root.isConnected && currentComparable(doc) === comparable(snapshot.html);
  return {
    canUndo: () => unchangedSince(after),
    undo: () => {
      if (unchangedSince(after)) restoreSnapshot(doc, before);
    },
    redo: () => {
      if (unchangedSince(before)) restoreSnapshot(doc, after);
    },
  };
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

function newParagraphAfter(doc: LiveDocument, block: HTMLElement): HTMLElement {
  const line = doc.root.ownerDocument.createElement(block.tagName === "LI" ? "li" : "p");
  line.append(doc.root.ownerDocument.createElement("br"));
  // Inside a list a new item; elsewhere a top-level paragraph after the block.
  if (block.tagName === "LI") block.after(line);
  else (topBlockOf(doc.root, block) ?? block).after(line);
  return line;
}

export function newParagraph(doc: LiveDocument): void {
  removeDraftWords(doc)?.remove();
  const block = activeBlock(doc) ?? lastTextBlock(doc.root);
  const line = newParagraphAfter(doc, block);
  setCaret(doc, line, 0);
  doc.changed();
}

/**
 * A heading at the cursor. Inside a heading it renames that heading (spec С2:
 * "Заголовок: цели на январь" renames the section); on an empty line it turns
 * the line into the heading; otherwise the heading goes after the current
 * block. The cursor lands on a fresh line under it, ready for dictation.
 */
export function heading(doc: LiveDocument, text: string, level: number): void {
  removeDraftWords(doc)?.remove();
  const tag = `H${Math.min(3, Math.max(1, Math.round(level)))}`;
  const ownerDocument = doc.root.ownerDocument;
  const current = activeBlock(doc);
  const top = current ? topBlockOf(doc.root, current) : null;
  const make = () => {
    const element = ownerDocument.createElement(tag);
    element.textContent = text;
    return element;
  };
  let headingElement: HTMLElement;
  if (top && /^H[1-6]$/.test(top.tagName)) {
    headingElement = make();
    top.replaceWith(headingElement);
    // Renaming keeps the cursor after it, where the section's text is.
    const next = headingElement.nextElementSibling;
    if (next instanceof HTMLElement) {
      caretInto(doc, next);
      doc.changed();
      return;
    }
  } else if (top && isEmptyBlock(top) && top.tagName === "P") {
    headingElement = make();
    top.replaceWith(headingElement);
  } else {
    headingElement = make();
    (top ?? lastTextBlock(doc.root)).after(headingElement);
  }
  const line = ownerDocument.createElement("p");
  line.append(ownerDocument.createElement("br"));
  headingElement.after(line);
  setCaret(doc, line, 0);
  doc.changed();
}

/** Character offsets of `text` → a DOM range inside `block` (text nodes only, draft words skipped). */
function rangeForOffsets(block: HTMLElement, start: number, end: number): Range | null {
  const ownerDocument = block.ownerDocument;
  const walker = ownerDocument.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  const range = ownerDocument.createRange();
  let seen = 0;
  let started = false;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest(`[${DRAFT_WORDS_ATTR}]`)) continue;
    const length = node.nodeValue?.length ?? 0;
    if (!started && start <= seen + length) {
      range.setStart(node, start - seen);
      started = true;
    }
    if (started && end <= seen + length) {
      range.setEnd(node, end - seen);
      return range;
    }
    seen += length;
  }
  return null;
}

/** Text of the block before the cursor (draft words skipped). */
function textBeforeCaret(doc: LiveDocument, block: HTMLElement): string {
  const range = caretRange(doc);
  if (!block.contains(range.startContainer)) return stripDraftText(block);
  const before = doc.root.ownerDocument.createRange();
  before.selectNodeContents(block);
  before.setEnd(range.startContainer, range.startOffset);
  const fragment = before.cloneContents();
  const holder = doc.root.ownerDocument.createElement("div");
  holder.append(fragment);
  for (const span of holder.querySelectorAll(`[${DRAFT_WORDS_ATTR}]`)) span.remove();
  return holder.textContent ?? "";
}

/** For the dictation trace: the text right around the voice cursor. */
export function caretContext(doc: LiveDocument): {
  readonly before: string;
  readonly after: string;
} {
  const range = caretRange(doc);
  const node = range.startContainer;
  const value =
    node.nodeType === Node.TEXT_NODE ? (node.nodeValue ?? "") : (node.textContent ?? "");
  const offset = node.nodeType === Node.TEXT_NODE ? range.startOffset : value.length;
  return {
    before: value.slice(Math.max(0, offset - 24), offset),
    after: value.slice(offset, offset + 12),
  };
}

export function lastUnitStart(text: string, unit: "word" | "sentence"): number {
  const trimmed = text.replace(/\s+$/, "");
  if (trimmed.length === 0) return 0;
  if (unit === "word") {
    const match = /\S+$/.exec(trimmed);
    return match ? match.index : 0;
  }
  // The end of the previous sentence: . ! ? … followed by space, before the last sentence's own end.
  const body = trimmed.replace(/[.!?…]+["»”)]*$/, "");
  const boundary = /[.!?…]+["»”)]*\s+(?=[^.!?…]*$)/.exec(body);
  return boundary ? boundary.index + boundary[0].length : 0;
}

function previousContentBlock(doc: LiveDocument, block: HTMLElement): HTMLElement | null {
  const blocks = Array.from(
    doc.root.querySelectorAll<HTMLElement>("p,h1,h2,h3,h4,h5,h6,li,blockquote,pre"),
  );
  const index = blocks.indexOf(block);
  for (let i = index - 1; i >= 0; i -= 1) {
    const candidate = blocks[i]!;
    if (candidate.contains(block)) continue;
    if (!isEmptyBlock(candidate)) return candidate;
  }
  return null;
}

/**
 * Delete the last word / sentence / paragraph before the cursor. On an empty
 * line it reaches back to the block above (dictation's "new paragraph" was the
 * last thing said). Returns false when there is nothing to delete.
 */
export function deleteLast(doc: LiveDocument, unit: "word" | "sentence" | "paragraph"): boolean {
  removeDraftWords(doc)?.remove();
  let block = activeBlock(doc);
  if (!block) return false;
  if (unit === "paragraph") {
    let target: HTMLElement | null = isEmptyBlock(block) ? previousContentBlock(doc, block) : block;
    if (!target) return false;
    const empty = isEmptyBlock(block) && block !== target ? block : null;
    const previous = previousContentBlock(doc, target);
    const container = target.tagName === "LI" ? target.parentElement : null;
    target.remove();
    empty?.remove();
    if (container && container.children.length === 0) container.remove();
    target = previous;
    if (target) caretInto(doc, target);
    else doc.caret = null;
    doc.changed();
    return true;
  }
  let before = textBeforeCaret(doc, block);
  if (before.trim().length === 0) {
    const previous = previousContentBlock(doc, block);
    if (!previous) return false;
    if (isEmptyBlock(block)) {
      const container = block.tagName === "LI" ? block.parentElement : null;
      block.remove();
      if (container && container.children.length === 0) container.remove();
    }
    block = previous;
    caretInto(doc, block);
    before = stripDraftText(block);
  }
  const start = lastUnitStart(before, unit);
  const range = rangeForOffsets(block, start, before.length);
  if (!range) return false;
  range.deleteContents();
  // No dangling space where the sentence was.
  const container = range.startContainer;
  if (container.nodeType === Node.TEXT_NODE) {
    const value = container.nodeValue ?? "";
    const trimmed = value.slice(0, range.startOffset).replace(/\s+$/, "");
    container.nodeValue = trimmed + value.slice(range.startOffset);
    setCaret(doc, container, trimmed.length);
  } else {
    setCaret(doc, container, range.startOffset);
  }
  if (isEmptyBlock(block) && block.childNodes.length === 0)
    block.append(doc.root.ownerDocument.createElement("br"));
  doc.changed();
  return true;
}
