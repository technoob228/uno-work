import type { DesktopAppBranding } from "@t3tools/contracts";

function readInjectedDesktopAppBranding(): DesktopAppBranding | null {
  if (typeof window === "undefined") {
    return null;
  }

  return window.desktopBridge?.getAppBranding?.() ?? null;
}

const injectedDesktopAppBranding = readInjectedDesktopAppBranding();

export const APP_BASE_NAME = injectedDesktopAppBranding?.baseName ?? "Uno Work";
export const APP_STAGE_LABEL =
  injectedDesktopAppBranding?.stageLabel ?? (import.meta.env.DEV ? "Dev" : "Alpha");
// The web shows no stage ("Alpha") anywhere, the tab title included (Misha
// 14.12: one look across Work 2.0); the desktop build names its own stage.
export const APP_DISPLAY_NAME = injectedDesktopAppBranding?.displayName ?? APP_BASE_NAME;
export const APP_VERSION = import.meta.env.APP_VERSION || "0.0.0";
/** Interface delivered over the air: its version (empty in the built-in UI). */
export const UI_VERSION: string = import.meta.env.UNO_UI_VERSION || "";
/** "0.0.217" or "0.0.217 · interface 2026.12.21.2". */
export const VERSION_LABEL = UI_VERSION ? `${APP_VERSION} · interface ${UI_VERSION}` : APP_VERSION;
