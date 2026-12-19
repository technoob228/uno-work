import { contextBridge, ipcRenderer } from "electron";
import type { DesktopBridge } from "@t3tools/contracts";
import { PAGE_TOOLS_PRELOAD_VERSION } from "@t3tools/contracts/pageTools";
import {
  FLUSH_UNSAVED_DRAFTS_ACK_CHANNEL,
  FLUSH_UNSAVED_DRAFTS_CHANNEL,
  UNO2_ACK_FIRST_ENABLE_CHANNEL,
  UNO2_CANCEL_PENDING_SWITCH_CHANNEL,
  UNO2_CHANGED_CHANNEL,
  UNO2_GET_ELIGIBILITY_CHANNEL,
  UNO2_GET_ENABLED_CHANNEL,
  UNO2_GET_STATE_CHANNEL,
  UNO2_PROBE_CLIENT_WORK_ACK_CHANNEL,
  UNO2_PROBE_CLIENT_WORK_CHANNEL,
  UNO2_REQUEST_SWITCH_CHANNEL,
  UNO2_SET_ENABLED_CHANNEL,
  UNO2_STATE_CHANGED_CHANNEL,
} from "./uno2Channels.ts";

const PICK_FOLDER_CHANNEL = "desktop:pick-folder";
const READ_SKILLS_FOLDER_CHANNEL = "desktop:read-skills-folder";
const CONFIRM_CHANNEL = "desktop:confirm";
const SET_THEME_CHANNEL = "desktop:set-theme";
const SET_BADGE_COUNT_CHANNEL = "desktop:set-badge-count";
const CONTEXT_MENU_CHANNEL = "desktop:context-menu";
const OPEN_EXTERNAL_CHANNEL = "desktop:open-external";
const FOCUS_WINDOW_CHANNEL = "desktop:focus-window";
const MENU_ACTION_CHANNEL = "desktop:menu-action";
const WINDOW_FULLSCREEN_STATE_CHANNEL = "desktop:window-fullscreen-state";
const WINDOW_FULLSCREEN_GET_STATE_CHANNEL = "desktop:window-fullscreen-get-state";
const UPDATE_STATE_CHANNEL = "desktop:update-state";
const UPDATE_GET_STATE_CHANNEL = "desktop:update-get-state";
const UPDATE_SET_CHANNEL_CHANNEL = "desktop:update-set-channel";
const UPDATE_CHECK_CHANNEL = "desktop:update-check";
const UPDATE_DOWNLOAD_CHANNEL = "desktop:update-download";
const UPDATE_INSTALL_CHANNEL = "desktop:update-install";
const UNO_CODE_STATE_CHANNEL = "desktop:uno-code-state";
const UNO_CODE_GET_STATE_CHANNEL = "desktop:uno-code-get-state";
const UNO_CODE_RETRY_INSTALL_CHANNEL = "desktop:uno-code-retry-install";
const GET_APP_BRANDING_CHANNEL = "desktop:get-app-branding";
const GET_LOCAL_ENVIRONMENT_BOOTSTRAP_CHANNEL = "desktop:get-local-environment-bootstrap";
const GET_CLIENT_SETTINGS_CHANNEL = "desktop:get-client-settings";
const UNO_ACCOUNT_STATUS_CHANNEL = "desktop:uno-account-status";
const UNO_ACCOUNT_SIGN_IN_CHANNEL = "desktop:uno-account-sign-in";
const UNO_ACCOUNT_SIGN_OUT_CHANNEL = "desktop:uno-account-sign-out";
const UNO_ACCOUNT_REQUEST_CHANNEL = "desktop:uno-account-request";
const UNO_ACCOUNT_STREAM_START_CHANNEL = "desktop:uno-account-stream-start";
const UNO_ACCOUNT_STREAM_EVENT_CHANNEL = "desktop:uno-account-stream-event";
const UNO_DRIVE_SHARE_FILE_CHANNEL = "desktop:uno-drive-share-file";
const CONNECT_HELPER_STATE_CHANNEL = "desktop:connect-helper-state";
const CONNECT_HELPER_INSTALL_CHANNEL = "desktop:connect-helper-install";
const SET_CLIENT_SETTINGS_CHANNEL = "desktop:set-client-settings";
const GET_SAVED_ENVIRONMENT_REGISTRY_CHANNEL = "desktop:get-saved-environment-registry";
const SET_SAVED_ENVIRONMENT_REGISTRY_CHANNEL = "desktop:set-saved-environment-registry";
const GET_SAVED_ENVIRONMENT_SECRET_CHANNEL = "desktop:get-saved-environment-secret";
const SET_SAVED_ENVIRONMENT_SECRET_CHANNEL = "desktop:set-saved-environment-secret";
const REMOVE_SAVED_ENVIRONMENT_SECRET_CHANNEL = "desktop:remove-saved-environment-secret";
const DISCOVER_SSH_HOSTS_CHANNEL = "desktop:discover-ssh-hosts";
const ENSURE_SSH_ENVIRONMENT_CHANNEL = "desktop:ensure-ssh-environment";
const DISCONNECT_SSH_ENVIRONMENT_CHANNEL = "desktop:disconnect-ssh-environment";
const FETCH_SSH_ENVIRONMENT_DESCRIPTOR_CHANNEL = "desktop:fetch-ssh-environment-descriptor";
const BOOTSTRAP_SSH_BEARER_SESSION_CHANNEL = "desktop:bootstrap-ssh-bearer-session";
const FETCH_SSH_SESSION_STATE_CHANNEL = "desktop:fetch-ssh-session-state";
const ISSUE_SSH_WEBSOCKET_TOKEN_CHANNEL = "desktop:issue-ssh-websocket-token";
const SSH_PASSWORD_PROMPT_CHANNEL = "desktop:ssh-password-prompt";
const RESOLVE_SSH_PASSWORD_PROMPT_CHANNEL = "desktop:resolve-ssh-password-prompt";
const SSH_TUNNEL_STATE_CHANNEL = "desktop:ssh-tunnel-state";
const GET_SERVER_EXPOSURE_STATE_CHANNEL = "desktop:get-server-exposure-state";
const SET_SERVER_EXPOSURE_MODE_CHANNEL = "desktop:set-server-exposure-mode";
const SET_TAILSCALE_SERVE_ENABLED_CHANNEL = "desktop:set-tailscale-serve-enabled";
const GET_ADVERTISED_ENDPOINTS_CHANNEL = "desktop:get-advertised-endpoints";
const BROWSER_CREDENTIALS_LIST_CHANNEL = "desktop:browser-credentials-list";
const SYSTEM_SUSPEND_CHANNEL = "desktop:system-suspend";
const BROWSER_CREDENTIALS_SAVE_CHANNEL = "desktop:browser-credentials-save";
const BROWSER_CREDENTIALS_DELETE_CHANNEL = "desktop:browser-credentials-delete";
const BROWSER_CREDENTIALS_REVEAL_CHANNEL = "desktop:browser-credentials-reveal";
const BROWSER_CLEAR_DATA_CHANNEL = "desktop:browser-clear-data";
const BROWSER_OPEN_URL_CHANNEL = "desktop:browser-open-url";
const PROMPT_LINK_CHANNEL = "desktop:prompt-link";
const PROMPT_LINK_TAKE_CHANNEL = "desktop:prompt-link-take";
const SUMMON_GET_STATE_CHANNEL = "desktop:summon-get-state";
const SUMMON_SET_SHORTCUTS_CHANNEL = "desktop:summon-set-shortcuts";
const SUMMON_OPEN_CHANNEL = "desktop:summon-open";
const SUMMON_HIDE_CHANNEL = "desktop:summon-hide";
const SUMMON_RESIZE_CHANNEL = "desktop:summon-resize";
const SUMMON_SET_PINNED_CHANNEL = "desktop:summon-set-pinned";
const SUMMON_SET_LISTENING_CHANNEL = "desktop:summon-set-listening";
const SUMMON_OPEN_IN_MAIN_CHANNEL = "desktop:summon-open-in-main";
const SUMMON_SHOW_VISUAL_IN_MAIN_CHANNEL = "desktop:summon-show-visual-in-main";
const SUMMON_CLEAR_ANNOTATIONS_CHANNEL = "desktop:summon-clear-annotations";
const SUMMON_OPEN_SETTINGS_CHANNEL = "desktop:summon-open-settings";
const SUMMON_NOTIFY_BOT_UPDATED_CHANNEL = "desktop:summon-notify-bot-updated";
const SUMMON_CAPTURE_SCREEN_CHANNEL = "desktop:summon-capture-screen";
const SUMMON_OPEN_PERMISSION_SETTINGS_CHANNEL = "desktop:summon-open-permission-settings";
const SUMMON_GET_FRONTMOST_APP_CHANNEL = "desktop:summon-get-frontmost-app";
const SUMMON_SET_PROJECT_ROOT_CHANNEL = "desktop:summon-set-project-root";
const SUMMON_EXECUTE_COMPUTER_ACTION_CHANNEL = "desktop:summon-execute-computer-action";
const SUMMON_CANCEL_COMPUTER_ACTION_CHANNEL = "desktop:summon-cancel-computer-action";
const SUMMON_SPEAK_CHANNEL = "desktop:summon-speak";
const SUMMON_SPEAK_STREAM_START_CHANNEL = "desktop:summon-speak-stream-start";
const SUMMON_SPEAK_STREAM_DELTA_CHANNEL = "desktop:summon-speak-stream-delta";
const SUMMON_SPEAK_STREAM_FINISH_CHANNEL = "desktop:summon-speak-stream-finish";
const SUMMON_STOP_SPEAKING_CHANNEL = "desktop:summon-stop-speaking";
const SUMMON_LOG_TELEMETRY_CHANNEL = "desktop:summon-log-telemetry";
const SUMMON_REPORT_READY_METRIC_CHANNEL = "desktop:summon-report-ready-metric";
const SUMMON_EVENT_CHANNEL = "desktop:summon-event";
const SUMMON_OPEN_BOT_IN_MAIN_CHANNEL = "desktop:summon-open-bot-in-main";
const SUMMON_SHOW_VISUAL_CHANNEL = "desktop:summon-show-visual";
const SUMMON_BOT_UPDATED_CHANNEL = "desktop:summon-bot-updated";
const SUMMON_WORK_DICTATION_CHANNEL = "desktop:summon-work-dictation";
const SUMMON_RUN_APP_COMMAND_CHANNEL = "desktop:summon-run-app-command";
const SUMMON_APP_COMMAND_CHANNEL = "desktop:summon-app-command";
const SUMMON_APP_COMMAND_RESULT_CHANNEL = "desktop:summon-app-command-result";
const SSH_PASSWORD_PROMPT_CANCELLED_RESULT = "ssh-password-prompt-cancelled";

const flushUnsavedDraftListeners = new Set<() => unknown | Promise<unknown>>();
ipcRenderer.on(FLUSH_UNSAVED_DRAFTS_CHANNEL, (_event, requestId: unknown) => {
  const id =
    typeof requestId === "string" && requestId.length > 0
      ? requestId
      : typeof requestId === "object" &&
          requestId !== null &&
          "requestId" in requestId &&
          typeof (requestId as { requestId?: unknown }).requestId === "string" &&
          (requestId as { requestId: string }).requestId.length > 0
        ? (requestId as { requestId: string }).requestId
        : null;
  if (!id) return;
  if (flushUnsavedDraftListeners.size === 0) {
    ipcRenderer.send(FLUSH_UNSAVED_DRAFTS_ACK_CHANNEL, { requestId: id, ok: true });
    return;
  }
  const tasks = Array.from(flushUnsavedDraftListeners, (listener) =>
    Promise.resolve().then(() => listener()),
  );
  void Promise.allSettled(tasks).then((results) => {
    let ok = true;
    let error: string | undefined;
    for (const result of results) {
      if (result.status === "rejected") {
        ok = false;
        error =
          result.reason instanceof Error && result.reason.message.trim().length > 0
            ? result.reason.message.trim()
            : typeof result.reason === "string" && result.reason.trim().length > 0
              ? result.reason.trim()
              : "Could not save open documents.";
        break;
      }
      if (result.value === false) {
        ok = false;
        error = "Could not save open documents.";
        break;
      }
    }
    ipcRenderer.send(
      FLUSH_UNSAVED_DRAFTS_ACK_CHANNEL,
      ok ? { requestId: id, ok: true } : { requestId: id, ok: false, error },
    );
  });
});

const UNO2_QUEUED_MAX_AGE_MS = 12 * 60 * 60_000;

function collectLocalStorageBusyThreadIds(localEnvironmentId: string | null): string[] {
  const ids = new Set<string>();
  const now = Date.now();
  let outboxRaw: string | null = null;
  let queuedRaw: string | null = null;
  try {
    outboxRaw = window.localStorage.getItem("uno.outbox.v1");
    queuedRaw = window.localStorage.getItem("uno.queued-messages.v1");
  } catch {
    return [];
  }
  if (outboxRaw) {
    try {
      const parsed = JSON.parse(outboxRaw) as {
        state?: { entries?: unknown };
        entries?: unknown;
      } | null;
      const entries = parsed?.state?.entries ?? parsed?.entries;
      if (Array.isArray(entries)) {
        for (const rawEntry of entries) {
          if (typeof rawEntry !== "object" || rawEntry === null) continue;
          const entry = rawEntry as {
            environmentId?: unknown;
            threadId?: unknown;
            status?: unknown;
          };
          if (entry.status !== "waiting" && entry.status !== "sending") continue;
          if (
            localEnvironmentId &&
            typeof entry.environmentId === "string" &&
            entry.environmentId !== localEnvironmentId
          ) {
            continue;
          }
          if (typeof entry.threadId === "string" && entry.threadId.length > 0) {
            ids.add(entry.threadId);
          }
        }
      }
    } catch {
      // ignore malformed storage
    }
  }
  if (queuedRaw) {
    try {
      const parsed = JSON.parse(queuedRaw) as {
        state?: { queuesByThreadKey?: unknown };
        queuesByThreadKey?: unknown;
      } | null;
      const queues = parsed?.state?.queuesByThreadKey ?? parsed?.queuesByThreadKey;
      if (typeof queues === "object" && queues !== null && !Array.isArray(queues)) {
        for (const [threadKey, rawMessages] of Object.entries(queues as Record<string, unknown>)) {
          if (!Array.isArray(rawMessages) || rawMessages.length === 0) continue;
          const sep = threadKey.indexOf(":");
          const envId = sep > 0 ? threadKey.slice(0, sep) : null;
          const threadId = sep > 0 ? threadKey.slice(sep + 1) : threadKey;
          if (!threadId) continue;
          if (localEnvironmentId && envId && envId !== localEnvironmentId) continue;
          const hasPending = rawMessages.some((rawMsg) => {
            if (typeof rawMsg !== "object" || rawMsg === null) return false;
            const msg = rawMsg as { hold?: unknown; createdAt?: unknown };
            if (msg.hold === true) return false;
            if (typeof msg.createdAt === "string") {
              const createdAtMs = Date.parse(msg.createdAt);
              if (Number.isFinite(createdAtMs) && now - createdAtMs >= UNO2_QUEUED_MAX_AGE_MS) {
                return false;
              }
            }
            return true;
          });
          if (hasPending) {
            ids.add(threadId);
          }
        }
      }
    } catch {
      // ignore malformed storage
    }
  }
  return Array.from(ids);
}

ipcRenderer.on(UNO2_PROBE_CLIENT_WORK_CHANNEL, (_event, payload: unknown) => {
  if (typeof payload !== "object" || payload === null) return;
  const rec = payload as { requestId?: unknown; localEnvironmentId?: unknown };
  if (typeof rec.requestId !== "string" || rec.requestId.length === 0) return;
  const localEnvironmentId =
    typeof rec.localEnvironmentId === "string" && rec.localEnvironmentId.length > 0
      ? rec.localEnvironmentId
      : null;
  ipcRenderer.send(UNO2_PROBE_CLIENT_WORK_ACK_CHANNEL, {
    requestId: rec.requestId,
    busyThreadIds: collectLocalStorageBusyThreadIds(localEnvironmentId),
  });
});

function unwrapEnsureSshEnvironmentResult(result: unknown) {
  if (
    typeof result === "object" &&
    result !== null &&
    "type" in result &&
    result.type === SSH_PASSWORD_PROMPT_CANCELLED_RESULT
  ) {
    const message =
      "message" in result && typeof result.message === "string"
        ? result.message
        : "SSH authentication cancelled.";
    throw new Error(message);
  }
  return result as Awaited<ReturnType<DesktopBridge["ensureSshEnvironment"]>>;
}

contextBridge.exposeInMainWorld("desktopBridge", {
  uno2: {
    getEnabled: () => ipcRenderer.invoke(UNO2_GET_ENABLED_CHANNEL),
    setEnabled: (enabled) => ipcRenderer.invoke(UNO2_SET_ENABLED_CHANNEL, enabled),
    requestSwitch: (enabled, options) =>
      ipcRenderer.invoke(UNO2_REQUEST_SWITCH_CHANNEL, enabled, options),
    cancelPendingSwitch: () => ipcRenderer.invoke(UNO2_CANCEL_PENDING_SWITCH_CHANNEL),
    getState: () => ipcRenderer.invoke(UNO2_GET_STATE_CHANNEL),
    getEligibility: () => ipcRenderer.invoke(UNO2_GET_ELIGIBILITY_CHANNEL),
    acknowledgeFirstEnable: () => ipcRenderer.invoke(UNO2_ACK_FIRST_ENABLE_CHANNEL),
    onChanged: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, enabled: unknown) => {
        if (typeof enabled === "boolean") listener(enabled);
      };
      ipcRenderer.on(UNO2_CHANGED_CHANNEL, wrappedListener);
      return () => {
        ipcRenderer.removeListener(UNO2_CHANGED_CHANNEL, wrappedListener);
      };
    },
    onStateChanged: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, state: unknown) => {
        if (typeof state === "object" && state !== null) {
          listener(state as Parameters<typeof listener>[0]);
        }
      };
      ipcRenderer.on(UNO2_STATE_CHANGED_CHANNEL, wrappedListener);
      return () => {
        ipcRenderer.removeListener(UNO2_STATE_CHANGED_CHANNEL, wrappedListener);
      };
    },
  },
  summon: {
    getState: () => ipcRenderer.invoke(SUMMON_GET_STATE_CHANNEL),
    setShortcuts: (config) => ipcRenderer.invoke(SUMMON_SET_SHORTCUTS_CHANNEL, config),
    open: (options) => ipcRenderer.invoke(SUMMON_OPEN_CHANNEL, options),
    hide: () => ipcRenderer.invoke(SUMMON_HIDE_CHANNEL),
    resize: (input) => ipcRenderer.invoke(SUMMON_RESIZE_CHANNEL, input),
    setPinned: (pinned) => ipcRenderer.invoke(SUMMON_SET_PINNED_CHANNEL, pinned),
    setListening: (listening) => ipcRenderer.invoke(SUMMON_SET_LISTENING_CHANNEL, listening),
    openInMainWindow: (botId, options) =>
      ipcRenderer.invoke(SUMMON_OPEN_IN_MAIN_CHANNEL, botId, options),
    showVisualInMainWindow: (payload) =>
      ipcRenderer.invoke(SUMMON_SHOW_VISUAL_IN_MAIN_CHANNEL, payload),
    runAppCommandInMain: (request) => ipcRenderer.invoke(SUMMON_RUN_APP_COMMAND_CHANNEL, request),
    clearAnnotations: () => ipcRenderer.invoke(SUMMON_CLEAR_ANNOTATIONS_CHANNEL),
    openSettings: (section) => ipcRenderer.invoke(SUMMON_OPEN_SETTINGS_CHANNEL, section),
    notifyBotUpdated: (botId) => ipcRenderer.invoke(SUMMON_NOTIFY_BOT_UPDATED_CHANNEL, botId),
    captureScreen: (mode) => ipcRenderer.invoke(SUMMON_CAPTURE_SCREEN_CHANNEL, mode),
    openPermissionSettings: (kind) =>
      ipcRenderer.invoke(SUMMON_OPEN_PERMISSION_SETTINGS_CHANNEL, kind),
    getFrontmostApp: () => ipcRenderer.invoke(SUMMON_GET_FRONTMOST_APP_CHANNEL),
    setProjectRoot: (projectRoot) =>
      ipcRenderer.invoke(
        SUMMON_SET_PROJECT_ROOT_CHANNEL,
        typeof projectRoot === "string" ? projectRoot : null,
      ),
    executeComputerAction: (action, options) =>
      ipcRenderer.invoke(
        SUMMON_EXECUTE_COMPUTER_ACTION_CHANNEL,
        action,
        options?.userConfirmed === true ? { userConfirmed: true } : undefined,
      ),
    cancelComputerAction: () => ipcRenderer.invoke(SUMMON_CANCEL_COMPUTER_ACTION_CHANNEL),
    speak: (text) => ipcRenderer.invoke(SUMMON_SPEAK_CHANNEL, text),
    speakStreamStart: () => ipcRenderer.invoke(SUMMON_SPEAK_STREAM_START_CHANNEL),
    speakStreamDelta: (input) => ipcRenderer.invoke(SUMMON_SPEAK_STREAM_DELTA_CHANNEL, input),
    speakStreamFinish: (sessionId) =>
      ipcRenderer.invoke(SUMMON_SPEAK_STREAM_FINISH_CHANNEL, sessionId),
    stopSpeaking: () => ipcRenderer.invoke(SUMMON_STOP_SPEAKING_CHANNEL),
    logTelemetry: (entry) => ipcRenderer.invoke(SUMMON_LOG_TELEMETRY_CHANNEL, entry),
    reportReadyMetric: (openMs) => ipcRenderer.invoke(SUMMON_REPORT_READY_METRIC_CHANNEL, openMs),
    onEvent: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, payload: unknown) => {
        if (typeof payload !== "object" || payload === null) return;
        listener(payload as Parameters<typeof listener>[0]);
      };
      ipcRenderer.on(SUMMON_EVENT_CHANNEL, wrappedListener);
      return () => {
        ipcRenderer.removeListener(SUMMON_EVENT_CHANNEL, wrappedListener);
      };
    },
    onOpenBotInMain: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, botId: unknown) => {
        if (typeof botId !== "string" || botId.length === 0) return;
        listener(botId);
      };
      ipcRenderer.on(SUMMON_OPEN_BOT_IN_MAIN_CHANNEL, wrappedListener);
      return () => {
        ipcRenderer.removeListener(SUMMON_OPEN_BOT_IN_MAIN_CHANNEL, wrappedListener);
      };
    },
    onShowVisualInMain: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, payload: unknown) => {
        if (typeof payload !== "object" || payload === null) return;
        listener(payload as Parameters<typeof listener>[0]);
      };
      ipcRenderer.on(SUMMON_SHOW_VISUAL_CHANNEL, wrappedListener);
      return () => {
        ipcRenderer.removeListener(SUMMON_SHOW_VISUAL_CHANNEL, wrappedListener);
      };
    },
    onAppCommand: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, payload: unknown) => {
        if (typeof payload !== "object" || payload === null) return;
        const { requestId, acceptBy, ...request } = payload as {
          requestId?: unknown;
          acceptBy?: unknown;
        } & Record<string, unknown>;
        if (typeof requestId !== "string" || typeof request.id !== "string") return;
        // Accepted only well before the pill gives up, so a command never runs twice.
        const accept = () => {
          if (typeof acceptBy !== "number" || Date.now() > acceptBy) return false;
          ipcRenderer.send(SUMMON_APP_COMMAND_RESULT_CHANNEL, requestId, { accepted: true });
          return true;
        };
        void listener(request as unknown as Parameters<typeof listener>[0], accept)
          .catch((error: unknown) => ({
            ok: false as const,
            reason: "failed" as const,
            message: error instanceof Error ? error.message : String(error),
          }))
          .then((result) => {
            ipcRenderer.send(SUMMON_APP_COMMAND_RESULT_CHANNEL, requestId, result);
          });
      };
      ipcRenderer.on(SUMMON_APP_COMMAND_CHANNEL, wrappedListener);
      return () => {
        ipcRenderer.removeListener(SUMMON_APP_COMMAND_CHANNEL, wrappedListener);
      };
    },
    onBotUpdated: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, botId: unknown) => {
        if (typeof botId !== "string" || botId.length === 0) return;
        listener(botId);
      };
      ipcRenderer.on(SUMMON_BOT_UPDATED_CHANNEL, wrappedListener);
      return () => {
        ipcRenderer.removeListener(SUMMON_BOT_UPDATED_CHANNEL, wrappedListener);
      };
    },
    onWorkDictation: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, payload: unknown) => {
        if (typeof payload !== "object" || payload === null) return;
        const action = (payload as { action?: unknown }).action;
        if (typeof action !== "string") return;
        listener(payload as Parameters<typeof listener>[0]);
      };
      ipcRenderer.on(SUMMON_WORK_DICTATION_CHANNEL, wrappedListener);
      return () => {
        ipcRenderer.removeListener(SUMMON_WORK_DICTATION_CHANNEL, wrappedListener);
      };
    },
  },
  unoAccount: {
    status: () => ipcRenderer.invoke(UNO_ACCOUNT_STATUS_CHANNEL),
    signIn: () => ipcRenderer.invoke(UNO_ACCOUNT_SIGN_IN_CHANNEL),
    signOut: () => ipcRenderer.invoke(UNO_ACCOUNT_SIGN_OUT_CHANNEL),
    request: (input) => ipcRenderer.invoke(UNO_ACCOUNT_REQUEST_CHANNEL, input),
    streamStart: (input) => ipcRenderer.invoke(UNO_ACCOUNT_STREAM_START_CHANNEL, input),
    onStreamEvent: (listener) => {
      const wrapped = (
        _event: Electron.IpcRendererEvent,
        payload: Parameters<typeof listener>[0],
      ) => {
        listener(payload);
      };
      ipcRenderer.on(UNO_ACCOUNT_STREAM_EVENT_CHANNEL, wrapped);
      return () => {
        ipcRenderer.removeListener(UNO_ACCOUNT_STREAM_EVENT_CHANNEL, wrapped);
      };
    },
  },
  // Comment / Debug in the panel browser come from our page preload (w0139).
  pageTools: { version: PAGE_TOOLS_PRELOAD_VERSION },
  unoDrive: {
    shareLocalFile: (input) => ipcRenderer.invoke(UNO_DRIVE_SHARE_FILE_CHANNEL, input),
    sharePassword: true,
    sharePeople: true,
  },
  // Computers lifecycle: this computer becomes one of the person's computers.
  connectHelper: {
    state: () => ipcRenderer.invoke(CONNECT_HELPER_STATE_CHANNEL),
    install: (input) => ipcRenderer.invoke(CONNECT_HELPER_INSTALL_CHANNEL, input),
  },
  getAppBranding: () => {
    const result = ipcRenderer.sendSync(GET_APP_BRANDING_CHANNEL);
    if (typeof result !== "object" || result === null) {
      return null;
    }
    return result as ReturnType<DesktopBridge["getAppBranding"]>;
  },
  getLocalEnvironmentBootstrap: () => {
    const result = ipcRenderer.sendSync(GET_LOCAL_ENVIRONMENT_BOOTSTRAP_CHANNEL);
    if (typeof result !== "object" || result === null) {
      return null;
    }
    return result as ReturnType<DesktopBridge["getLocalEnvironmentBootstrap"]>;
  },
  getClientSettings: () => ipcRenderer.invoke(GET_CLIENT_SETTINGS_CHANNEL),
  setClientSettings: (settings) => ipcRenderer.invoke(SET_CLIENT_SETTINGS_CHANNEL, settings),
  getSavedEnvironmentRegistry: () => ipcRenderer.invoke(GET_SAVED_ENVIRONMENT_REGISTRY_CHANNEL),
  setSavedEnvironmentRegistry: (records) =>
    ipcRenderer.invoke(SET_SAVED_ENVIRONMENT_REGISTRY_CHANNEL, records),
  getSavedEnvironmentSecret: (environmentId) =>
    ipcRenderer.invoke(GET_SAVED_ENVIRONMENT_SECRET_CHANNEL, environmentId),
  setSavedEnvironmentSecret: (environmentId, secret) =>
    ipcRenderer.invoke(SET_SAVED_ENVIRONMENT_SECRET_CHANNEL, environmentId, secret),
  removeSavedEnvironmentSecret: (environmentId) =>
    ipcRenderer.invoke(REMOVE_SAVED_ENVIRONMENT_SECRET_CHANNEL, environmentId),
  discoverSshHosts: () => ipcRenderer.invoke(DISCOVER_SSH_HOSTS_CHANNEL),
  ensureSshEnvironment: async (target, options) =>
    unwrapEnsureSshEnvironmentResult(
      await ipcRenderer.invoke(ENSURE_SSH_ENVIRONMENT_CHANNEL, target, options),
    ),
  disconnectSshEnvironment: (target) =>
    ipcRenderer.invoke(DISCONNECT_SSH_ENVIRONMENT_CHANNEL, target),
  fetchSshEnvironmentDescriptor: (httpBaseUrl) =>
    ipcRenderer.invoke(FETCH_SSH_ENVIRONMENT_DESCRIPTOR_CHANNEL, httpBaseUrl),
  bootstrapSshBearerSession: (httpBaseUrl, credential) =>
    ipcRenderer.invoke(BOOTSTRAP_SSH_BEARER_SESSION_CHANNEL, httpBaseUrl, credential),
  fetchSshSessionState: (httpBaseUrl, bearerToken) =>
    ipcRenderer.invoke(FETCH_SSH_SESSION_STATE_CHANNEL, httpBaseUrl, bearerToken),
  issueSshWebSocketToken: (httpBaseUrl, bearerToken) =>
    ipcRenderer.invoke(ISSUE_SSH_WEBSOCKET_TOKEN_CHANNEL, httpBaseUrl, bearerToken),
  onSshPasswordPrompt: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, request: unknown) => {
      if (typeof request !== "object" || request === null) return;
      listener(request as Parameters<typeof listener>[0]);
    };

    ipcRenderer.on(SSH_PASSWORD_PROMPT_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(SSH_PASSWORD_PROMPT_CHANNEL, wrappedListener);
    };
  },
  resolveSshPasswordPrompt: (requestId, password) =>
    ipcRenderer.invoke(RESOLVE_SSH_PASSWORD_PROMPT_CHANNEL, requestId, password),
  onSshTunnelState: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, state: unknown) => {
      if (typeof state !== "object" || state === null) return;
      listener(state as Parameters<typeof listener>[0]);
    };

    ipcRenderer.on(SSH_TUNNEL_STATE_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(SSH_TUNNEL_STATE_CHANNEL, wrappedListener);
    };
  },
  getServerExposureState: () => ipcRenderer.invoke(GET_SERVER_EXPOSURE_STATE_CHANNEL),
  setServerExposureMode: (mode) => ipcRenderer.invoke(SET_SERVER_EXPOSURE_MODE_CHANNEL, mode),
  setTailscaleServeEnabled: (input) =>
    ipcRenderer.invoke(SET_TAILSCALE_SERVE_ENABLED_CHANNEL, input),
  getAdvertisedEndpoints: () => ipcRenderer.invoke(GET_ADVERTISED_ENDPOINTS_CHANNEL),
  pickFolder: (options) => ipcRenderer.invoke(PICK_FOLDER_CHANNEL, options),
  readSkillsFolder: () => ipcRenderer.invoke(READ_SKILLS_FOLDER_CHANNEL),
  confirm: (message) => ipcRenderer.invoke(CONFIRM_CHANNEL, message),
  setTheme: (theme) => ipcRenderer.invoke(SET_THEME_CHANNEL, theme),
  setBadgeCount: (count) => ipcRenderer.invoke(SET_BADGE_COUNT_CHANNEL, count),
  showContextMenu: (items, position) => ipcRenderer.invoke(CONTEXT_MENU_CHANNEL, items, position),
  openExternal: (url: string) => ipcRenderer.invoke(OPEN_EXTERNAL_CHANNEL, url),
  focusWindow: () => ipcRenderer.invoke(FOCUS_WINDOW_CHANNEL),
  onMenuAction: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, action: unknown) => {
      if (typeof action !== "string") return;
      listener(action);
    };

    ipcRenderer.on(MENU_ACTION_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(MENU_ACTION_CHANNEL, wrappedListener);
    };
  },
  getWindowFullscreenState: () => {
    const result = ipcRenderer.sendSync(WINDOW_FULLSCREEN_GET_STATE_CHANNEL);
    return result === true;
  },
  onWindowFullscreenChange: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, isFullscreen: unknown) => {
      listener(isFullscreen === true);
    };

    ipcRenderer.on(WINDOW_FULLSCREEN_STATE_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(WINDOW_FULLSCREEN_STATE_CHANNEL, wrappedListener);
    };
  },
  getUpdateState: () => ipcRenderer.invoke(UPDATE_GET_STATE_CHANNEL),
  setUpdateChannel: (channel) => ipcRenderer.invoke(UPDATE_SET_CHANNEL_CHANNEL, channel),
  checkForUpdate: () => ipcRenderer.invoke(UPDATE_CHECK_CHANNEL),
  downloadUpdate: () => ipcRenderer.invoke(UPDATE_DOWNLOAD_CHANNEL),
  installUpdate: () => ipcRenderer.invoke(UPDATE_INSTALL_CHANNEL),
  onUpdateState: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, state: unknown) => {
      if (typeof state !== "object" || state === null) return;
      listener(state as Parameters<typeof listener>[0]);
    };

    ipcRenderer.on(UPDATE_STATE_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(UPDATE_STATE_CHANNEL, wrappedListener);
    };
  },
  listBrowserCredentials: () => ipcRenderer.invoke(BROWSER_CREDENTIALS_LIST_CHANNEL),
  saveBrowserCredential: (input) => ipcRenderer.invoke(BROWSER_CREDENTIALS_SAVE_CHANNEL, input),
  deleteBrowserCredential: (id) => ipcRenderer.invoke(BROWSER_CREDENTIALS_DELETE_CHANNEL, id),
  revealBrowserCredentialPassword: (id) =>
    ipcRenderer.invoke(BROWSER_CREDENTIALS_REVEAL_CHANNEL, id),
  clearBrowserData: (input) => ipcRenderer.invoke(BROWSER_CLEAR_DATA_CHANNEL, input),
  onPromptLink: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, appPath: unknown) => {
      if (typeof appPath !== "string" || appPath.length === 0) return;
      listener(appPath);
    };
    ipcRenderer.on(PROMPT_LINK_CHANNEL, wrappedListener);
    void ipcRenderer.invoke(PROMPT_LINK_TAKE_CHANNEL).then((appPath: unknown) => {
      if (typeof appPath === "string" && appPath.length > 0) listener(appPath);
    });
    return () => {
      ipcRenderer.removeListener(PROMPT_LINK_CHANNEL, wrappedListener);
    };
  },
  onFlushUnsavedDrafts: (listener) => {
    flushUnsavedDraftListeners.add(listener);
    return () => {
      flushUnsavedDraftListeners.delete(listener);
    };
  },
  onBrowserOpenUrlRequest: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, url: unknown) => {
      if (typeof url !== "string" || url.length === 0) return;
      listener(url);
    };

    ipcRenderer.on(BROWSER_OPEN_URL_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(BROWSER_OPEN_URL_CHANNEL, wrappedListener);
    };
  },
  getUnoCodeInstallState: () => ipcRenderer.invoke(UNO_CODE_GET_STATE_CHANNEL),
  retryUnoCodeInstall: () => ipcRenderer.invoke(UNO_CODE_RETRY_INSTALL_CHANNEL),
  onUnoCodeInstallState: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, state: unknown) => {
      if (typeof state !== "object" || state === null) return;
      listener(state as Parameters<typeof listener>[0]);
    };

    ipcRenderer.on(UNO_CODE_STATE_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(UNO_CODE_STATE_CHANNEL, wrappedListener);
    };
  },
  onSystemSuspend: (listener) => {
    const wrappedListener = () => {
      listener();
    };
    ipcRenderer.on(SYSTEM_SUSPEND_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(SYSTEM_SUSPEND_CHANNEL, wrappedListener);
    };
  },
} satisfies DesktopBridge);
