/**
 * Per-bot global hotkey row inside Bot Settings (`/bots/$botId/settings` and
 * Bot Settings drawer via `BotShortcutSlot`).
 *
 * Supports:
 * - Multiple shortcuts per bot (e.g. `⌥C` + `F18`), displayed as compact chips
 *   with individual remove buttons and `+ Add` capture.
 * - Any single key, bare modifier (`Right ⌥`, `Right ⌘`, `Right ⌃`, `Fn`), or
 *   modifier combination (`⌥C`, `⌥M`, `⌘/`).
 * - One gesture per shortcut (default: tap talks until you press again, hold
 *   talks while held; optional "hold to talk" or "open to type").
 * - A one-line "allow keyboard monitoring" row when macOS hasn't allowed it:
 *   without it only combos work, tap-to-talk only.
 *
 * Writes directly to the same Quick Bar shortcut store as Settings → App →
 * Keyboard (`useSummonShortcuts`).
 *
 * @module components/uno2/BotShortcutSection
 */
import type {
  DesktopSummonBridge,
  DesktopSummonShortcutGesture,
  DesktopSummonState,
} from "@t3tools/contracts";
import { PlusIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { BotProfile } from "../../uno2/types";
import {
  addBotShortcutToConfig,
  captureBareModifierFromKeyUp,
  captureSummonShortcutFromEvent,
  KEYBOARD_MONITORING_HINT,
  describeSummonRegistrationConflict,
  findSummonRegistration,
  listBotShortcutValues,
  removeBotShortcutFromConfig,
  setShortcutGestureInConfig,
  updateSummonShortcutsInQueue,
  useSummonShortcuts,
} from "../../uno2/useSummonShortcuts";
import { useFluidBots } from "../../uno2/useUno2Data";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { toastManager } from "../ui/toast";
import { formatSummonShortcutLabel } from "./summonBar.logic";
import { Uno2Row, Uno2Section } from "./uno2Layout";

const GESTURE_CYCLE: readonly DesktopSummonShortcutGesture[] = ["smart", "listen", "open"];
const GESTURE_LABELS: Readonly<Record<DesktopSummonShortcutGesture, string>> = {
  smart: "Tap: talk until you press again · Hold: talk while held",
  listen: "Hold to talk",
  open: "Open to type",
};

export function saveBotShortcutAddition(
  bridge: Pick<DesktopSummonBridge, "getState" | "setShortcuts">,
  botId: string,
  shortcut: string,
  options?: { readonly timeoutMs?: number },
): Promise<DesktopSummonState> {
  return updateSummonShortcutsInQueue(bridge, addBotShortcutToConfig(botId, shortcut), options);
}

export function saveBotShortcutRemoval(
  bridge: Pick<DesktopSummonBridge, "getState" | "setShortcuts">,
  botId: string,
  shortcutToRemove: string,
  options?: { readonly timeoutMs?: number },
): Promise<DesktopSummonState> {
  return updateSummonShortcutsInQueue(
    bridge,
    removeBotShortcutFromConfig(botId, shortcutToRemove),
    options,
  );
}

export function BotShortcutPickerControl(props: { readonly bot: BotProfile }) {
  const { bot } = props;
  const { bots } = useFluidBots();
  const { available, state, saving, saveShortcuts } = useSummonShortcuts();
  const [recording, setRecording] = useState(false);
  const [hint, setHint] = useState<{
    readonly text: string;
    readonly needsKeyboardMonitoring?: boolean;
  } | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const sawNonModifierKeyRef = useRef(false);

  const shortcuts = listBotShortcutValues(state?.shortcuts.botShortcuts[bot.id]);

  const firstConflict =
    shortcuts
      .map((sc) => {
        const reg = state
          ? findSummonRegistration(state.registrations, { kind: "bot", botId: bot.id }, sc)
          : undefined;
        return describeSummonRegistrationConflict(reg, { bots });
      })
      .find((msg): msg is string => Boolean(msg)) ?? null;

  useEffect(() => {
    if (!recording) return;
    sawNonModifierKeyRef.current = false;
    buttonRef.current?.focus();

    const commitShortcut = (shortcut: string, needsKeyboardMonitoring?: boolean) => {
      setRecording(false);
      setHint(
        needsKeyboardMonitoring
          ? { text: KEYBOARD_MONITORING_HINT, needsKeyboardMonitoring: true }
          : null,
      );
      if (!state) return;
      void saveShortcuts(addBotShortcutToConfig(bot.id, shortcut)).catch((error) => {
        toastManager.add({
          type: "error",
          title: "Couldn't save shortcut",
          description: error instanceof Error ? error.message : String(error),
        });
      });
    };

    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const captured = captureSummonShortcutFromEvent(event);
      if (!captured.ok) {
        if (captured.reason === "cancel") {
          setRecording(false);
          setHint(null);
        } else if (captured.reason === "needs-modifier") {
          sawNonModifierKeyRef.current = true;
          setHint({ text: captured.message });
        }
        return;
      }
      sawNonModifierKeyRef.current = true;
      commitShortcut(captured.shortcut);
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (sawNonModifierKeyRef.current) return;
      const bareMod = captureBareModifierFromKeyUp(event);
      if (!bareMod) return;
      event.preventDefault();
      event.stopPropagation();
      commitShortcut(bareMod, state?.permissions.inputMonitoring !== "granted");
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
    };
  }, [bot.id, recording, saveShortcuts, state]);

  if (!available) return null;

  const message = hint?.text ?? (!recording ? firstConflict : null);
  const showPermissionButton =
    Boolean(hint?.needsKeyboardMonitoring) && state?.permissions.inputMonitoring !== "granted";

  const handleRemove = (shortcutToRemove: string) => {
    if (!state || saving) return;
    setRecording(false);
    setHint(null);
    void saveShortcuts(removeBotShortcutFromConfig(bot.id, shortcutToRemove)).catch((error) => {
      toastManager.add({
        type: "error",
        title: "Couldn't remove shortcut",
        description: error instanceof Error ? error.message : String(error),
      });
    });
  };

  const handleCycleGesture = (shortcut: string) => {
    if (!state || saving) return;
    const current = state.shortcuts.shortcutGestures?.[shortcut] ?? "smart";
    const next = GESTURE_CYCLE[(GESTURE_CYCLE.indexOf(current) + 1) % GESTURE_CYCLE.length]!;
    void saveShortcuts(setShortcutGestureInConfig(shortcut, next)).catch(() => undefined);
  };

  return (
    <div className="flex shrink-0 flex-col items-end gap-1.5">
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        {shortcuts.map((sc) => {
          const gesture = state?.shortcuts.shortcutGestures?.[sc] ?? "smart";
          return (
            <div
              key={sc}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-border bg-background px-1.5 py-0.5"
              data-testid={`bot-shortcut-chip-${sc}`}
            >
              <Kbd>{formatSummonShortcutLabel(sc)}</Kbd>
              <button
                type="button"
                disabled={saving}
                onClick={() => handleCycleGesture(sc)}
                title="Click to switch: tap or hold to talk · hold to talk · open to type"
                className="whitespace-nowrap text-xs text-muted-foreground transition-colors hover:text-foreground"
              >
                {GESTURE_LABELS[gesture]}
              </button>
              <button
                type="button"
                disabled={saving}
                aria-label={`Remove ${formatSummonShortcutLabel(sc)} for ${bot.name}`}
                data-testid="bot-shortcut-clear"
                onClick={() => handleRemove(sc)}
                className="inline-flex size-4 items-center justify-center rounded text-muted-foreground transition-colors hover:text-foreground"
              >
                <XIcon className="size-3" />
              </button>
            </div>
          );
        })}

        <Button
          ref={buttonRef}
          type="button"
          variant="outline"
          size="xs"
          disabled={saving || !state}
          data-keybinding-capture
          data-testid="bot-shortcut-capture"
          aria-label={`Add shortcut for ${bot.name}`}
          onClick={() => {
            setHint(null);
            setRecording((prev) => !prev);
          }}
          onBlur={() => {
            setRecording(false);
          }}
        >
          {recording ? (
            <span className="text-xs text-muted-foreground">Press any key…</span>
          ) : shortcuts.length > 0 ? (
            <>
              <PlusIcon className="size-3" />
              <span>Add</span>
            </>
          ) : (
            <span className="text-xs text-muted-foreground">Set shortcut</span>
          )}
        </Button>
      </div>

      {message ? (
        <div
          className="flex max-w-80 flex-col items-end gap-1.5 text-right text-xs text-warning-foreground"
          role="status"
          data-testid="bot-shortcut-warning"
        >
          <div className="flex items-start gap-1">
            <TriangleAlertIcon className="mt-0.5 size-3 shrink-0" />
            <span>{message}</span>
          </div>
          {showPermissionButton ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              data-testid="bot-shortcut-open-input-monitoring"
              onClick={() =>
                void window.desktopBridge?.summon?.openPermissionSettings("input-monitoring")
              }
            >
              Allow in Settings
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function BotShortcutSection(props: { readonly bot: BotProfile }) {
  const { bot } = props;
  const { available, state } = useSummonShortcuts();
  if (!available) return null;
  const monitoring = state?.permissions.inputMonitoring;
  const askMonitoring = monitoring === "denied" || monitoring === "unknown";

  return (
    <Uno2Section label="Shortcuts" testId="bot-settings-shortcut">
      <Uno2Row
        title={`Call ${bot.name} from anywhere`}
        description="Right ⌘, Right ⌥, an F-key or a combo like ⌥C. Press to talk, press again to send — or hold and let go. Inside Uno Work it opens this chat."
        testId="bot-shortcut-row"
        trailing={<BotShortcutPickerControl bot={bot} />}
      />
      {askMonitoring ? (
        <Uno2Row
          title="Allow keyboard monitoring for hold-to-talk"
          description="Also needed for Right ⌘ / Right ⌥ alone. Without it: combos only, tap to talk."
          testId="bot-shortcut-input-monitoring"
          trailing={
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() =>
                void window.desktopBridge?.summon?.openPermissionSettings("input-monitoring")
              }
            >
              Allow in Settings
            </Button>
          }
        />
      ) : null}
    </Uno2Section>
  );
}
