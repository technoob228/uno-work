/**
 * Pure IPC channel name constants shared between Electron preload and main.
 *
 * IMPORTANT: This module MUST NOT import any Node.js built-in modules (`fs`,
 * `path`, `crypto`, etc.) or main-process code so the sandboxed preload bundle
 * stays strictly IPC-only.
 *
 * @module uno2Channels
 */

export const UNO2_RESTART_CHANNEL = "desktop:uno2-restart";
export const UNO2_SET_ENABLED_CHANNEL = "desktop:uno2-set-enabled";
export const UNO2_GET_STATE_CHANNEL = "desktop:uno2-get-state";
export const UNO2_GET_ELIGIBILITY_CHANNEL = "desktop:uno2-get-eligibility";
export const UNO2_ACK_FIRST_ENABLE_CHANNEL = "desktop:uno2-ack-first-enable";

export const FLUSH_UNSAVED_DRAFTS_CHANNEL = "uno:flush-unsaved-drafts";
export const FLUSH_UNSAVED_DRAFTS_ACK_CHANNEL = "uno:flush-unsaved-drafts-ack";

/** "Window first": the state of this computer's server, and what a person can do about it. */
export const HANDS_GET_STATE_CHANNEL = "desktop:hands-get-state";
export const HANDS_STATE_CHANNEL = "desktop:hands-state";
export const HANDS_RETRY_CHANNEL = "desktop:hands-retry";
export const HANDS_OPEN_CLASSIC_CHANNEL = "desktop:hands-open-classic";
export const HANDS_CHECK_CHANNEL = "desktop:hands-check";
/** Passed to the page's preload when "window first" is on. */
export const WINDOW_FIRST_PAGE_ARG = "--uno-window-first";

export const UNO2_RUNTIME_IPC_HANDLE_CHANNELS = [
  "desktop:hands-retry",
  "desktop:hands-open-classic",
  "desktop:hands-check",
  "desktop:uno-account-stream-start",
  "desktop:summon-get-state",
  "desktop:summon-set-shortcuts",
  "desktop:summon-open",
  "desktop:summon-hide",
  "desktop:summon-resize",
  "desktop:summon-set-pinned",
  "desktop:summon-set-listening",
  "desktop:summon-open-in-main",
  "desktop:summon-show-visual-in-main",
  "desktop:summon-run-app-command",
  "desktop:summon-clear-annotations",
  "desktop:summon-open-settings",
  "desktop:summon-notify-bot-updated",
  "desktop:summon-capture-screen",
  "desktop:summon-open-permission-settings",
  "desktop:summon-get-frontmost-app",
  "desktop:summon-set-project-root",
  "desktop:summon-execute-computer-action",
  "desktop:summon-cancel-computer-action",
  "desktop:summon-speak",
  "desktop:summon-speak-stream-start",
  "desktop:summon-speak-stream-delta",
  "desktop:summon-speak-stream-finish",
  "desktop:summon-stop-speaking",
  "desktop:summon-log-telemetry",
  "desktop:summon-report-ready-metric",
] as const;

export const UNO2_RUNTIME_IPC_ON_CHANNELS = [
  "desktop:hands-get-state",
  "desktop:summon-app-command-result",
] as const;
