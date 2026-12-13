/**
 * The Work 2.0 sidebar's row look, shared by Uno2SidebarNav and the blocks:
 * one height token (`--uno-row-h`: 2rem, 1.625rem compact — `lookCss`), calm
 * monochrome states, no side stripes.
 *
 * @module blocks/sidebarRow
 */
export const SIDEBAR_ROW_CLASS =
  "flex h-[var(--uno-row-h,2rem)] w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 text-left text-[13px] transition-colors";

export function sidebarRowStateClass(active: boolean): string {
  return active
    ? "bg-sidebar-row-active font-medium text-foreground"
    : "bg-transparent text-sidebar-foreground/80 hover:bg-sidebar-row-hover hover:text-foreground";
}

export const SIDEBAR_SECTION_LABEL_CLASS =
  "text-[11px] font-medium uppercase tracking-[0.06em] text-muted-foreground";

export const SIDEBAR_ICON_BUTTON_CLASS =
  "inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-foreground data-[popup-open]:bg-sidebar-row-hover";
