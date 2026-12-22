/**
 * Settings → App → Keyboard: global Quick Bar shortcuts (works over any app)
 * and per-bot hotkeys with live duplicate + macOS/OS conflict detection.
 *
 * Uses the shared Uno 2.0 & UI primitives (SettingsSection, Button, Switch,
 * Kbd, BotMonogram) — no native selects, no custom buttons, no side stripes.
 *
 * @module components/settings/SummonShortcutsSection
 */
import type {
  DesktopSummonBridge,
  DesktopSummonShortcutsConfig,
  DesktopSummonState,
  DesktopTtsProviderId,
} from "@t3tools/contracts";
import { SparklesIcon, TriangleAlertIcon, Volume2Icon, XIcon } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useDevMode } from "../../devMode";
import { isMacPlatform } from "../../lib/utils";
import { isElectron } from "../../env";
import {
  captureBareModifierFromKeyUp,
  captureSummonShortcutFromEvent,
  KEYBOARD_MONITORING_HINT,
  describeSummonRegistrationConflict,
  findSummonRegistration,
  listBotShortcutValues,
  patchSummonShortcutsFields,
  updateSummonShortcutsInQueue,
  useSummonShortcuts,
} from "../../uno2/useSummonShortcuts";
import { useFluidBots } from "../../uno2/useUno2Data";
import { BotShortcutPickerControl } from "../uno2/BotShortcutSection";
import {
  ELEVENLABS_VOICE_PRESETS,
  formatSummonShortcutLabel,
  VOICE_PREVIEW_SAMPLE,
} from "../uno2/summonBar.logic";
import { readSeesScreenPref } from "../uno2/SummonPrefs";
import { BotMonogram, QuietButton } from "../uno2/uno2Layout";
import { type EyesMode, readEyesMode, writeEyesMode } from "../uno2/useSummonEyes";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import type { KeyRow } from "./KeyboardSettings.logic";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";

type RecordingTarget = "toggle" | "voice" | "screen" | `bot:${string}`;

function defaultQuickBarShortcuts() {
  if (isMacPlatform(typeof navigator !== "undefined" ? navigator.platform : "")) {
    return {
      toggle: "right-option",
      voice: "",
      screen: "ctrl+shift+space",
    } as const;
  }
  return {
    toggle: "ctrl+space",
    voice: "alt+space",
    screen: "ctrl+shift+space",
  } as const;
}

/** When the bot sees the screen and the camera: with the second key, or on every take. */
export function EyesModeRow() {
  const [mode, setMode] = useState<EyesMode>(() => readEyesMode());
  return (
    <SettingsRow
      title="Screen and camera"
      description={
        mode === "always"
          ? "The bot sees them every time you talk."
          : readSeesScreenPref()
            ? "The bot sees them with the shortcut. It also looks at your screen when you say “on my screen”."
            : "The bot sees them only with the shortcut."
      }
      control={
        <div
          className="flex items-center gap-1"
          role="group"
          aria-label="Screen and camera"
          data-testid="summon-eyes-mode"
        >
          {(
            [
              { id: "shortcut", label: "With the shortcut" },
              { id: "always", label: "Always with voice" },
            ] as const
          ).map((option) => (
            <Button
              key={option.id}
              type="button"
              size="xs"
              variant={mode === option.id ? "secondary" : "ghost"}
              aria-pressed={mode === option.id}
              onClick={() => {
                writeEyesMode(option.id);
                setMode(option.id);
              }}
            >
              {option.label}
            </Button>
          ))}
        </div>
      }
    />
  );
}

function ShortcutCaptureRow(props: {
  readonly testId: string;
  readonly label: string;
  readonly description?: string;
  readonly leading?: ReactNode;
  readonly shortcut: string;
  readonly defaultShortcut?: string;
  readonly clearable?: boolean;
  readonly warning: string | null;
  /** Keyboard monitoring (Input Monitoring) is on: lone modifiers and hold-to-talk work. */
  readonly keyboardMonitoringGranted?: boolean;
  readonly disabled?: boolean;
  readonly recording: boolean;
  readonly onStartRecording: () => void;
  readonly onCancelRecording: () => void;
  readonly onChoose: (shortcut: string) => void;
  readonly onClear?: () => void;
  readonly onReset?: () => void;
}) {
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const sawNonModRef = useRef(false);
  const [hint, setHint] = useState<{
    readonly text: string;
    readonly needsKeyboardMonitoring?: boolean;
  } | null>(null);

  useEffect(() => {
    if (!props.recording) {
      setHint(null);
      return;
    }
    sawNonModRef.current = false;
    buttonRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const captured = captureSummonShortcutFromEvent(event);
      if (!captured.ok) {
        if (captured.reason === "cancel") {
          setHint(null);
          props.onCancelRecording();
        } else if (captured.reason === "needs-modifier") {
          sawNonModRef.current = true;
          setHint({ text: captured.message });
        }
        return;
      }
      sawNonModRef.current = true;
      setHint(null);
      props.onChoose(captured.shortcut);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (sawNonModRef.current) return;
      const bareMod = captureBareModifierFromKeyUp(event);
      if (!bareMod) return;
      event.preventDefault();
      event.stopPropagation();
      setHint(
        props.keyboardMonitoringGranted
          ? null
          : { text: KEYBOARD_MONITORING_HINT, needsKeyboardMonitoring: true },
      );
      props.onChoose(bareMod);
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
    };
  }, [props]);

  const displayLabel = props.shortcut ? formatSummonShortcutLabel(props.shortcut) : "";
  const isChanged = props.defaultShortcut !== undefined && props.shortcut !== props.defaultShortcut;

  return (
    <div
      className="border-t border-border/60 px-4 py-2.5 first:border-t-0 sm:px-5"
      data-testid={props.testId}
    >
      <div className="flex min-h-7 items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          {props.leading}
          <div className="min-w-0">
            <div className="truncate text-[0.8125rem] text-foreground">{props.label}</div>
            {props.description ? (
              <div className="truncate text-xs text-muted-foreground">{props.description}</div>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {isChanged && props.onReset ? (
            <SettingResetButton label={props.label} onClick={props.onReset} />
          ) : null}
          {props.clearable && props.shortcut && !props.recording && props.onClear ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={props.disabled}
              aria-label={`Clear shortcut for ${props.label}`}
              onClick={props.onClear}
            >
              <XIcon className="size-3.5" />
            </Button>
          ) : null}
          <Button
            ref={buttonRef}
            type="button"
            variant="ghost"
            size="xs"
            disabled={props.disabled}
            data-keybinding-capture
            aria-label={`Change shortcut for ${props.label}`}
            onClick={props.recording ? props.onCancelRecording : props.onStartRecording}
            onBlur={props.recording ? props.onCancelRecording : undefined}
          >
            {props.recording ? (
              <span className="text-xs text-muted-foreground">Press keys…</span>
            ) : displayLabel ? (
              <Kbd>{displayLabel}</Kbd>
            ) : (
              <span className="text-xs text-muted-foreground">Set shortcut</span>
            )}
          </Button>
        </div>
      </div>
      {hint ? (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 text-xs text-muted-foreground">
          <span className="flex min-w-0 items-center gap-1.5">
            <TriangleAlertIcon aria-hidden className="size-3 shrink-0 text-warning-foreground" />
            <span>{hint.text}</span>
          </span>
          {hint.needsKeyboardMonitoring && !props.keyboardMonitoringGranted ? (
            <QuietButton
              type="button"
              onClick={() =>
                void window.desktopBridge?.summon?.openPermissionSettings("input-monitoring")
              }
            >
              Allow in Settings
            </QuietButton>
          ) : null}
        </div>
      ) : !props.recording && props.warning ? (
        <p className="flex items-center gap-1.5 pt-1 text-xs text-muted-foreground">
          <TriangleAlertIcon aria-hidden className="size-3 shrink-0 text-destructive" />
          <span>{props.warning}</span>
        </p>
      ) : null}
    </div>
  );
}

/**
 * Persists a partial Settings → Keyboard patch by reading the freshest config
 * inside the shared shortcut queue and changing only the specified field(s).
 */
export function saveSummonSettingsPatch(
  bridge: Pick<DesktopSummonBridge, "getState" | "setShortcuts">,
  patch: Partial<DesktopSummonShortcutsConfig>,
  options?: { readonly timeoutMs?: number },
): Promise<DesktopSummonState> {
  return updateSummonShortcutsInQueue(bridge, patchSummonShortcutsFields(patch), options);
}

export function SummonShortcutsSection(props: {
  readonly inAppRows: readonly KeyRow[];
  readonly query: string;
}) {
  const devMode = useDevMode();
  const { available, state, saving, saveShortcuts } = useSummonShortcuts();
  const { bots } = useFluidBots({ enabled: available });
  const [recording, setRecording] = useState<RecordingTarget | null>(null);

  const persist = useCallback(
    async (patch: Partial<DesktopSummonShortcutsConfig>) => {
      try {
        await saveShortcuts(patchSummonShortcutsFields(patch));
      } catch {
        toastManager.add({
          type: "error",
          title: "Couldn't save global shortcut",
          description: "Try a different key combination.",
        });
      }
    },
    [saveShortcuts],
  );

  const inAppByKey = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const row of props.inAppRows) {
      for (const key of row.keys) {
        const clean = key.trim().toLowerCase();
        if (!clean) continue;
        const list = map.get(clean) ?? [];
        list.push(row.label);
        map.set(clean, list);
      }
    }
    return map;
  }, [props.inAppRows]);

  if (!isElectron || !available) {
    return null;
  }

  const defaults = defaultQuickBarShortcuts();
  const shortcuts = state?.shortcuts ?? {
    enabled: true,
    toggleShortcut: defaults.toggle,
    voiceShortcut: defaults.voice,
    screenShortcut: defaults.screen,
    botShortcuts: {},
  };
  const registrations = state?.registrations ?? [];
  const needle = props.query.trim().toLowerCase();

  const matches = (label: string, shortcut: string) => {
    if (!needle) return true;
    return (
      label.toLowerCase().includes(needle) ||
      shortcut.toLowerCase().includes(needle) ||
      formatSummonShortcutLabel(shortcut).toLowerCase().includes(needle) ||
      "quick bar".includes(needle) ||
      "global".includes(needle)
    );
  };

  const showToggle = matches("Open Quick Bar", shortcuts.toggleShortcut);
  const showVoice = matches("Hold to talk (voice)", shortcuts.voiceShortcut);
  const showScreen = matches("Talk with screen and camera", shortcuts.screenShortcut);
  const visibleBots = bots.filter((bot) =>
    matches(`Summon ${bot.name}`, listBotShortcutValues(shortcuts.botShortcuts[bot.id]).join(" ")),
  );

  if (!showToggle && !showVoice && !showScreen && visibleBots.length === 0) {
    return null;
  }

  const updateConfig = (patch: Partial<DesktopSummonShortcutsConfig>) => {
    void persist(patch);
  };

  const lastMs = state?.metrics.lastOpenMs;

  return (
    <>
      <SettingsSection
        title="Quick Bar (works over any app)"
        headerAction={
          <div className="flex items-center gap-2">
            {devMode && lastMs !== null && lastMs !== undefined ? (
              <span className="tabular-nums text-xs text-muted-foreground">
                Last open: {lastMs} ms
              </span>
            ) : null}
            <QuietButton
              type="button"
              onClick={() => void window.desktopBridge?.summon?.open({ mode: "type" })}
              data-testid="summon-test-open"
            >
              <SparklesIcon className="size-3.5" />
              Try now
            </QuietButton>
          </div>
        }
      >
        <div className="flex items-center justify-between gap-3 px-4 py-3 sm:px-5">
          <div className="min-w-0">
            <div className="text-[0.8125rem] font-medium text-foreground">
              Global Quick Bar shortcuts
            </div>
            <div className="text-xs text-muted-foreground">
              Summon any bot over any window on your Mac without switching apps.
            </div>
          </div>
          <Switch
            checked={shortcuts.enabled}
            disabled={saving}
            onCheckedChange={(checked) => updateConfig({ enabled: Boolean(checked) })}
            aria-label="Enable global Quick Bar shortcuts"
            data-testid="summon-shortcuts-enabled"
          />
        </div>
        {showToggle ? (
          <ShortcutCaptureRow
            testId="summon-row-toggle"
            label="Quick Bar: talk to the bot"
            description="Tap: talk until you press again · Hold: talk while held"
            shortcut={shortcuts.toggleShortcut}
            defaultShortcut={defaults.toggle}
            clearable
            warning={describeSummonRegistrationConflict(
              findSummonRegistration(registrations, { kind: "toggle" }),
              { bots, inAppConflicts: inAppByKey.get(shortcuts.toggleShortcut) ?? [] },
            )}
            keyboardMonitoringGranted={state?.permissions.inputMonitoring === "granted"}
            disabled={saving || !shortcuts.enabled}
            recording={recording === "toggle"}
            onStartRecording={() => setRecording("toggle")}
            onCancelRecording={() => setRecording(null)}
            onChoose={(key) => {
              setRecording(null);
              updateConfig({ toggleShortcut: key });
            }}
            onClear={() => updateConfig({ toggleShortcut: "" })}
            onReset={() => updateConfig({ toggleShortcut: defaults.toggle })}
          />
        ) : null}
        {showVoice ? (
          <ShortcutCaptureRow
            testId="summon-row-voice"
            label="Dedicated voice key (optional)"
            description="Optional second shortcut that starts listening right away"
            shortcut={shortcuts.voiceShortcut}
            defaultShortcut={defaults.voice}
            clearable
            warning={describeSummonRegistrationConflict(
              findSummonRegistration(registrations, { kind: "voice" }),
              { bots, inAppConflicts: inAppByKey.get(shortcuts.voiceShortcut) ?? [] },
            )}
            disabled={saving || !shortcuts.enabled}
            recording={recording === "voice"}
            onStartRecording={() => setRecording("voice")}
            onCancelRecording={() => setRecording(null)}
            onChoose={(key) => {
              setRecording(null);
              updateConfig({ voiceShortcut: key });
            }}
            onClear={() => updateConfig({ voiceShortcut: "" })}
            onReset={() => updateConfig({ voiceShortcut: defaults.voice })}
          />
        ) : null}
        {showScreen ? (
          <ShortcutCaptureRow
            testId="summon-row-screen"
            label="Talk with screen and camera"
            description="Same as talking, and the bot also sees your screen and camera. Works mid-sentence too."
            shortcut={shortcuts.screenShortcut}
            defaultShortcut={defaults.screen}
            warning={describeSummonRegistrationConflict(
              findSummonRegistration(registrations, { kind: "screen" }),
              { bots, inAppConflicts: inAppByKey.get(shortcuts.screenShortcut) ?? [] },
            )}
            disabled={saving || !shortcuts.enabled}
            recording={recording === "screen"}
            onStartRecording={() => setRecording("screen")}
            onCancelRecording={() => setRecording(null)}
            onChoose={(key) => {
              setRecording(null);
              updateConfig({ screenShortcut: key });
            }}
            onReset={() => updateConfig({ screenShortcut: defaults.screen })}
          />
        ) : null}
        {showScreen ? <EyesModeRow /> : null}
      </SettingsSection>

      {visibleBots.length > 0 ? (
        <SettingsSection title="Bot shortcuts">
          {visibleBots.map((bot) => (
            <div
              key={bot.id}
              className="border-t border-border/60 px-4 py-2.5 first:border-t-0 sm:px-5"
              data-testid={`summon-row-bot-${bot.id}`}
            >
              <div className="flex min-h-7 items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  <BotMonogram bot={bot} name={bot.name} size="sm" />
                  <div className="min-w-0">
                    <div className="truncate text-[0.8125rem] text-foreground">{bot.name}</div>
                    <div className="truncate text-xs text-muted-foreground">
                      {bot.role || "Tap to open on this bot; hold to speak"}
                    </div>
                  </div>
                </div>
                <BotShortcutPickerControl bot={bot} />
              </div>
            </div>
          ))}
        </SettingsSection>
      ) : null}

      {state?.ttsStatus ? (
        <SettingsSection title="Voice replies">
          <SettingsRow
            title="Voice provider"
            description={
              state.ttsStatus.elevenLabsConfigured
                ? "A natural voice; the Mac's own voice when offline."
                : "The Mac's own voice for now."
            }
            control={
              <div className="flex items-center gap-1" data-testid="summon-tts-provider-picker">
                {(
                  [
                    { id: "auto", label: "Auto" },
                    { id: "elevenlabs", label: "ElevenLabs" },
                    { id: "system", label: "macOS" },
                  ] as const satisfies ReadonlyArray<{
                    readonly id: DesktopTtsProviderId;
                    readonly label: string;
                  }>
                ).map((option) => {
                  const selected = (shortcuts.ttsProvider ?? "auto") === option.id;
                  return (
                    <Button
                      key={option.id}
                      type="button"
                      size="xs"
                      variant={selected ? "secondary" : "ghost"}
                      disabled={saving}
                      onClick={() => updateConfig({ ttsProvider: option.id })}
                    >
                      {option.label}
                    </Button>
                  );
                })}
              </div>
            }
          />
          <SettingsRow
            title="ElevenLabs voice"
            description="One multilingual voice for both Russian and English replies"
            control={
              <div className="flex flex-wrap items-center gap-1" data-testid="summon-tts-voice-picker">
                {ELEVENLABS_VOICE_PRESETS.map((preset) => {
                  const activeVoiceId = shortcuts.ttsVoiceId ?? state.ttsStatus?.voiceId ?? ELEVENLABS_VOICE_PRESETS[0].id;
                  const selected = activeVoiceId === preset.id;
                  return (
                    <Button
                      key={preset.id}
                      type="button"
                      size="xs"
                      variant={selected ? "secondary" : "ghost"}
                      disabled={saving}
                      title={preset.note}
                      onClick={() => updateConfig({ ttsVoiceId: preset.id })}
                    >
                      {preset.label}
                    </Button>
                  );
                })}
                <QuietButton
                  type="button"
                  data-testid="summon-tts-preview"
                  onClick={() => void window.desktopBridge?.summon?.speak?.(VOICE_PREVIEW_SAMPLE)}
                >
                  <Volume2Icon className="size-3" />
                  Preview
                </QuietButton>
              </div>
            }
          />
        </SettingsSection>
      ) : null}

      {state?.permissions ? (
        <SettingsSection
          title={
            state.permissions.appNameForPermissions &&
            state.permissions.appNameForPermissions !== "Uno Work"
              ? `Permissions for “${state.permissions.appNameForPermissions}” in macOS`
              : "Permissions"
          }
        >
          {(
            [
              {
                kind: "microphone" as const,
                label: "Microphone",
                description: "Voice input and hold-to-talk in Quick Bar",
                status: state.permissions.microphone,
              },
              {
                kind: "screen" as const,
                label: "Screen Recording",
                description: "Attach the active window or screen to a question",
                status: state.permissions.screen,
              },
              {
                kind: "accessibility" as const,
                label: "Accessibility",
                description: "Click buttons and type text in other apps on command",
                status: state.permissions.accessibility ?? "unknown",
              },
              {
                kind: "input-monitoring" as const,
                label: "Keyboard monitoring",
                description: "Allow keyboard monitoring for hold-to-talk and Right ⌘ / Right ⌥ hotkeys",
                status: state.permissions.inputMonitoring ?? "unknown",
              },
            ] as const
          ).map((perm) => {
            const granted = perm.status === "granted";
            return (
              <SettingsRow
                key={perm.kind}
                title={perm.label}
                description={perm.description}
                control={
                  granted ? (
                    <span className="text-xs font-medium text-muted-foreground">Allowed</span>
                  ) : perm.status === "unavailable" ? (
                    <span className="text-xs text-muted-foreground">Not available in this build</span>
                  ) : (
                    <QuietButton
                      type="button"
                      data-testid={`summon-perm-${perm.kind}`}
                      onClick={() =>
                        void window.desktopBridge?.summon?.openPermissionSettings(perm.kind)
                      }
                    >
                      Allow in Settings
                    </QuietButton>
                  )
                }
              />
            );
          })}
        </SettingsSection>
      ) : null}
    </>
  );
}
