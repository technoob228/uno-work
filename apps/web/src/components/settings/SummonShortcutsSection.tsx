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
  DesktopSummonShortcutsConfig,
} from "@t3tools/contracts";
import { SparklesIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { isMacPlatform } from "../../lib/utils";
import { isElectron } from "../../env";
import {
  captureSummonShortcutFromEvent,
  describeSummonRegistrationConflict,
  findSummonRegistration,
  useSummonShortcuts,
} from "../../uno2/useSummonShortcuts";
import { useFluidBots } from "../../uno2/useUno2Data";
import { formatSummonShortcutLabel } from "../uno2/summonBar.logic";
import { BotMonogram, QuietButton } from "../uno2/uno2Layout";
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
      toggle: "alt+space",
      voice: "alt+shift+space",
      screen: "ctrl+shift+space",
    } as const;
  }
  return {
    toggle: "ctrl+space",
    voice: "alt+space",
    screen: "ctrl+shift+space",
  } as const;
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
  readonly disabled?: boolean;
  readonly recording: boolean;
  readonly onStartRecording: () => void;
  readonly onCancelRecording: () => void;
  readonly onChoose: (shortcut: string) => void;
  readonly onClear?: () => void;
  readonly onReset?: () => void;
}) {
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const [hint, setHint] = useState<string | null>(null);

  useEffect(() => {
    if (!props.recording) {
      setHint(null);
      return;
    }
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
          setHint(captured.message);
        }
        return;
      }
      setHint(null);
      props.onChoose(captured.shortcut);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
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
        <p className="flex items-center gap-1.5 pt-1 text-xs text-muted-foreground">
          <TriangleAlertIcon aria-hidden className="size-3 shrink-0 text-warning-foreground" />
          <span>{hint}</span>
        </p>
      ) : !props.recording && props.warning ? (
        <p className="flex items-center gap-1.5 pt-1 text-xs text-muted-foreground">
          <TriangleAlertIcon aria-hidden className="size-3 shrink-0 text-destructive" />
          <span>{props.warning}</span>
        </p>
      ) : null}
    </div>
  );
}

export function SummonShortcutsSection(props: {
  readonly inAppRows: readonly KeyRow[];
  readonly query: string;
}) {
  const { available, state, saving, saveShortcuts } = useSummonShortcuts();
  const { bots } = useFluidBots({ enabled: available });
  const [recording, setRecording] = useState<RecordingTarget | null>(null);

  const persist = useCallback(
    async (nextConfig: DesktopSummonShortcutsConfig) => {
      try {
        await saveShortcuts(nextConfig);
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
  const showScreen = matches("Ask about screen", shortcuts.screenShortcut);
  const visibleBots = bots.filter((bot) =>
    matches(`Summon ${bot.name}`, shortcuts.botShortcuts[bot.id] ?? ""),
  );

  if (!showToggle && !showVoice && !showScreen && visibleBots.length === 0) {
    return null;
  }

  const updateConfig = (patch: Partial<DesktopSummonShortcutsConfig>) => {
    void persist({
      ...shortcuts,
      ...patch,
    });
  };

  const setBotShortcut = (botId: string, shortcut: string) => {
    const nextBots = { ...shortcuts.botShortcuts };
    if (shortcut.trim()) {
      nextBots[botId] = shortcut.trim().toLowerCase();
    } else {
      delete nextBots[botId];
    }
    updateConfig({ botShortcuts: nextBots });
  };

  const lastMs = state?.metrics.lastOpenMs;

  return (
    <>
      <SettingsSection
        title="Quick Bar (works over any app)"
        headerAction={
          <div className="flex items-center gap-2">
            {lastMs !== null && lastMs !== undefined ? (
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
            label="Open Quick Bar"
            description="Toggle the floating bar at the top of your screen"
            shortcut={shortcuts.toggleShortcut}
            defaultShortcut={defaults.toggle}
            warning={describeSummonRegistrationConflict(
              findSummonRegistration(registrations, { kind: "toggle" }),
              { bots, inAppConflicts: inAppByKey.get(shortcuts.toggleShortcut) ?? [] },
            )}
            disabled={saving || !shortcuts.enabled}
            recording={recording === "toggle"}
            onStartRecording={() => setRecording("toggle")}
            onCancelRecording={() => setRecording(null)}
            onChoose={(key) => {
              setRecording(null);
              updateConfig({ toggleShortcut: key });
            }}
            onReset={() => updateConfig({ toggleShortcut: defaults.toggle })}
          />
        ) : null}
        {showVoice ? (
          <ShortcutCaptureRow
            testId="summon-row-voice"
            label="Hold to talk (voice)"
            description="Hold to dictate, release to send straight to your bot"
            shortcut={shortcuts.voiceShortcut}
            defaultShortcut={defaults.voice}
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
            onReset={() => updateConfig({ voiceShortcut: defaults.voice })}
          />
        ) : null}
        {showScreen ? (
          <ShortcutCaptureRow
            testId="summon-row-screen"
            label="Ask about screen"
            description="Open the Quick Bar with your active window attached"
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
      </SettingsSection>

      {visibleBots.length > 0 ? (
        <SettingsSection title="Bot shortcuts">
          {visibleBots.map((bot) => {
            const shortcut = shortcuts.botShortcuts[bot.id] ?? "";
            const targetKey: RecordingTarget = `bot:${bot.id}`;
            return (
              <ShortcutCaptureRow
                key={bot.id}
                testId={`summon-row-bot-${bot.id}`}
                label={bot.name}
                description={bot.role || "Opens Quick Bar directly on this bot"}
                leading={<BotMonogram bot={bot} name={bot.name} size="sm" />}
                shortcut={shortcut}
                clearable
                warning={
                  shortcut
                    ? describeSummonRegistrationConflict(
                        findSummonRegistration(registrations, { kind: "bot", botId: bot.id }),
                        { bots, inAppConflicts: inAppByKey.get(shortcut) ?? [] },
                      )
                    : null
                }
                disabled={saving || !shortcuts.enabled}
                recording={recording === targetKey}
                onStartRecording={() => setRecording(targetKey)}
                onCancelRecording={() => setRecording(null)}
                onChoose={(key) => {
                  setRecording(null);
                  setBotShortcut(bot.id, key);
                }}
                onClear={() => setBotShortcut(bot.id, "")}
              />
            );
          })}
        </SettingsSection>
      ) : null}

      {state?.permissions ? (
        <SettingsSection title="Permissions">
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
