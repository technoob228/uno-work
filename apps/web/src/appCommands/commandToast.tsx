/**
 * "Done: … · Undo" after a voice or quick-bar command: one small line at the
 * top centre of the window. Not the app's toaster (top right): that corner is
 * the document panel's toolbar and its Dictate button (live run 18.12).
 *
 * @module appCommands/commandToast
 */
import { useEffect } from "react";
import { create } from "zustand";

import { cn } from "../lib/utils";

export interface CommandToast {
  readonly id: number;
  readonly title: string;
  readonly tone: "done" | "info" | "error";
  readonly action: { readonly label: string; readonly run: () => void } | null;
  readonly timeoutMs: number;
}

interface CommandToastState {
  readonly toast: CommandToast | null;
}

const useCommandToastStore = create<CommandToastState>(() => ({ toast: null }));
let seq = 0;

/** Shows one line; a newer one replaces it. */
export function showCommandToast(input: Omit<CommandToast, "id">): void {
  seq += 1;
  useCommandToastStore.setState({ toast: { ...input, id: seq } });
}

export function closeCommandToast(): void {
  useCommandToastStore.setState({ toast: null });
}

export function CommandToastHost() {
  const toast = useCommandToastStore((state) => state.toast);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => {
      if (useCommandToastStore.getState().toast?.id === toast.id) closeCommandToast();
    }, toast.timeoutMs);
    return () => window.clearTimeout(timer);
  }, [toast]);
  if (!toast) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="command-toast"
      className={cn(
        "-translate-x-1/2 pointer-events-auto fixed top-3 left-1/2 z-100 flex max-w-[min(32rem,calc(100vw-2rem))] items-center gap-2 rounded-full border border-border bg-popover px-3 py-1.5 text-xs text-popover-foreground shadow-md",
        toast.tone === "error" && "text-destructive",
      )}
    >
      <span className="min-w-0 truncate">{toast.title}</span>
      {toast.action ? (
        <button
          type="button"
          data-testid="command-toast-action"
          onClick={() => {
            closeCommandToast();
            toast.action?.run();
          }}
          className="shrink-0 cursor-pointer rounded-full px-1.5 font-medium text-foreground hover:bg-accent"
        >
          {toast.action.label}
        </button>
      ) : null}
    </div>
  );
}
