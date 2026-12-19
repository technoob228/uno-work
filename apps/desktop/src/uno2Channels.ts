/**
 * Pure IPC channel name constants shared between Electron preload and main.
 *
 * IMPORTANT: This module MUST NOT import any Node.js built-in modules (`fs`,
 * `path`, `crypto`, etc.) or main-process code so the sandboxed preload bundle
 * stays strictly IPC-only.
 *
 * @module uno2Channels
 */

export const UNO2_GET_ENABLED_CHANNEL = "desktop:uno2-get-enabled";
export const UNO2_SET_ENABLED_CHANNEL = "desktop:uno2-set-enabled";
export const UNO2_REQUEST_SWITCH_CHANNEL = "desktop:uno2-request-switch";
export const UNO2_CANCEL_PENDING_SWITCH_CHANNEL = "desktop:uno2-cancel-pending-switch";
export const UNO2_CHANGED_CHANNEL = "desktop:uno2-changed";
export const UNO2_STATE_CHANGED_CHANNEL = "desktop:uno2-state-changed";
export const UNO2_GET_STATE_CHANNEL = "desktop:uno2-get-state";
export const UNO2_GET_ELIGIBILITY_CHANNEL = "desktop:uno2-get-eligibility";
export const UNO2_ACK_FIRST_ENABLE_CHANNEL = "desktop:uno2-ack-first-enable";

export const UNO2_PROBE_CLIENT_WORK_CHANNEL = "uno:uno2-probe-client-work";
export const UNO2_PROBE_CLIENT_WORK_ACK_CHANNEL = "uno:uno2-probe-client-work-ack";

export const FLUSH_UNSAVED_DRAFTS_CHANNEL = "uno:flush-unsaved-drafts";
export const FLUSH_UNSAVED_DRAFTS_ACK_CHANNEL = "uno:flush-unsaved-drafts-ack";

export const UNO2_SWITCH_IPC_HANDLE_CHANNELS = [
  UNO2_GET_ENABLED_CHANNEL,
  UNO2_SET_ENABLED_CHANNEL,
  UNO2_REQUEST_SWITCH_CHANNEL,
  UNO2_CANCEL_PENDING_SWITCH_CHANNEL,
  UNO2_GET_STATE_CHANNEL,
  UNO2_GET_ELIGIBILITY_CHANNEL,
  UNO2_ACK_FIRST_ENABLE_CHANNEL,
] as const;

export const UNO2_RUNTIME_IPC_HANDLE_CHANNELS = [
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

export const UNO2_RUNTIME_IPC_ON_CHANNELS = ["desktop:summon-app-command-result"] as const;
