/**
 * Which tabs of a bot's panel stand in the row and how wide they are. A tab is
 * either there with a readable name or not there at all: the row never cuts one
 * at its edge. Those that don't fit are in the list of all tabs beside the row.
 *
 * @module components/preview/botPanelTabs.logic
 */

export interface TabsFit {
  /** The tabs in the row: `[start, end)`. */
  readonly start: number;
  readonly end: number;
  /** Widths of the tabs in the row, from `start` on. */
  readonly widths: readonly number[];
  /** Some tabs are only in the list. */
  readonly listed: boolean;
}

export const TAB_GAP = 4;
export const TAB_LIST_BUTTON = 36;
/** A tab that isn't open: its icon and the first word or two. */
export const TAB_MIN = 108;
export const TAB_MAX = 200;
/** The open tab keeps its name for as long as the row has room for it. */
export const TAB_ACTIVE_MAX = 320;
/** Everything of a tab but its name: padding, icon, gaps, ×. */
export const TAB_CHROME = 58;

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

/** `names`: how wide each name is when nothing cuts it. */
export function fitPanelTabs(input: {
  readonly available: number;
  readonly names: readonly number[];
  readonly activeIndex: number;
}): TabsFit {
  const { names, activeIndex } = input;
  const count = names.length;
  const available = Math.max(0, Math.floor(input.available));
  const wanted = names.map((name, index) =>
    Math.min(Math.ceil(name) + TAB_CHROME, index === activeIndex ? TAB_ACTIVE_MAX : TAB_MAX),
  );
  const least = wanted.map((width, index) =>
    index === activeIndex ? width : Math.min(width, TAB_MIN),
  );
  const need = (widths: readonly number[], start: number, end: number) =>
    sum(widths.slice(start, end)) + TAB_GAP * Math.max(0, end - start - 1);

  let start = 0;
  let end = count;
  let room = available;
  if (count > 0 && need(least, 0, count) > available) {
    room = Math.max(0, available - TAB_LIST_BUTTON - TAB_GAP);
    const anchor = Math.min(Math.max(activeIndex, 0), count - 1);
    // Tabs keep their places: the row moves on only when the open one wouldn't fit.
    while (start < anchor && need(least, start, anchor + 1) > room) start += 1;
    end = anchor + 1;
    while (end < count && need(least, start, end + 1) <= room) end += 1;
  }

  const widths = least.slice(start, end);
  // The room left over goes to the names still cut, evenly.
  let left = room - need(least, start, end);
  while (left >= 1) {
    const cut = widths.flatMap((width, i) => (width < wanted[start + i]! ? [i] : []));
    if (cut.length === 0) break;
    const share = Math.max(1, Math.floor(left / cut.length));
    for (const i of cut) {
      if (left < 1) break;
      const more = Math.min(share, wanted[start + i]! - widths[i]!, left);
      widths[i]! += more;
      left -= more;
    }
  }
  // A row narrower than one name: the open tab takes all of it.
  if (widths.length === 1 && widths[0]! > room) widths[0] = room;
  return { start, end, widths, listed: end - start < count };
}
