/**
 * Per-bot global hotkey row inside Bot Settings (`/bots/$botId/settings` and
 * Bot Settings drawer via `BotShortcutSlot`).
 *
 * Supports:
 * - Multiple shortcuts per bot (e.g. `⌥C` + `F18`), displayed as compact chips
 *   with individual remove buttons and `+ Add` capture.
 * - Any single key, bare modifier (`Right ⌥`, `Right ⌘`, `Right ⌃`, `Fn`), or
 *   modifier combination (`⌥C`, `⌥M`, `⌘/`).
 * - Unified gesture per shortcut (default: tap opens Quick Bar, hold listens &
 *   sends on release; optional override to always listen or open only).
 *
 * Writes directly to the same Quick Bar shortcut store as Settings → App →
 * Keyboard (`useSummonShortcuts`).
 *
 * @module components/uno2/BotShortcutSection
 */
import type { DesktopSummonShortcutGesture } from "@t3tools/contracts";
import { PlusIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { BotProfile } from "../../uno2/types";
import {
  captureBareModifierFromKeyUp,
  captureSummonShortcutFromEvent,
  describeSummonRegistrationConflict,
  findSummonRegistration,
  listBotShortcutValues,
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
  smart: "Tap open · Hold talk",
  listen: "Always listen",
  open: "Open only",
};

export function BotShortcutPickerControl(props: { readonly bot: BotProfile }) {
  const { bot } = props;
  const { bots } = useFluidBots();
  const { available, state, saving, saveShortcuts } = useSummonShortcuts();
  const [recording, setRecording] = useState(false);
  const [hint, setHint] = useState<{ readonly text: string; readonly needsAccessibility?: boolean } | null>(null);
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

    const commitShortcut = (shortcut: string, warning?: string, needsAccessibility?: boolean) => {
      setRecording(false);
      setHint(warning ? { text: warning, ...(needsAccessibility ? { needsAccessibility: true } : {}) } : null);
      if (!state) return;
      const existing = listBotShortcutValues(state.shortcuts.botShortcuts[bot.id]);
      if (existing.includes(shortcut)) return;
      const nextList = [...existing, shortcut];
      const nextBotShortcuts = {
        ...state.shortcuts.botShortcuts,
        [bot.id]: nextList,
      };
      void saveShortcuts({
        ...state.shortcuts,
        enabled: true,
        botShortcuts: nextBotShortcuts,
      }).catch((error) => {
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
      const captured = captureSummonShortcutFromEvent(event, undefined, {
        accessibilityGranted: state?.permissions.accessibility === "granted",
        ...(state?.permissions.appNameForPermissions
          ? { permissionAppName: state.permissions.appNameForPermissions }
          : {}),
      });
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
      commitShortcut(captured.shortcut, captured.warning, captured.needsAccessibility);
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (sawNonModifierKeyRef.current) return;
      const bareMod = captureBareModifierFromKeyUp(event);
      if (!bareMod) return;
      event.preventDefault();
      event.stopPropagation();
      commitShortcut(bareMod);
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
  const showAccessibilityButton =
    Boolean(hint?.needsAccessibility) && state?.permissions.accessibility !== "granted";

  const handleRemove = (shortcutToRemove: string) => {
    if (!state || saving) return;
    setRecording(false);
    setHint(null);
    const nextList = shortcuts.filter((s) => s !== shortcutToRemove);
    const nextBotShortcuts = { ...state.shortcuts.botShortcuts };
    if (nextList.length > 0) {
      nextBotShortcuts[bot.id] = nextList;
    } else {
      delete nextBotShortcuts[bot.id];
    }
    void saveShortcuts({ ...state.shortcuts, botShortcuts: nextBotShortcuts }).catch((error) => {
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
    void saveShortcuts({
      ...state.shortcuts,
      shortcutGestures: {
        ...state.shortcuts.shortcutGestures,
        [shortcut]: next,
      },
    }).catch(() => undefined);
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
                title="Click to switch gesture (Tap open / Hold talk, Always listen, Open only)"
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
          {showAccessibilityButton ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              data-testid="bot-shortcut-open-accessibility"
              onClick={() =>
                void window.desktopBridge?.summon?.openPermissionSettings("accessibility")
              }
            >
              Открыть настройки macOS
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function BotShortcutSection(props: { readonly bot: BotProfile }) {
  const { bot } = props;
  const { available } = useSummonShortcuts();
  if (!available) return null;

  return (
    <Uno2Section label="Shortcuts" testId="bot-settings-shortcut">
      <Uno2Row
        title={`Call ${bot.name} from anywhere`}
        description="Assign one or more keys (any single key, modifier, or combo). Tap opens; hold listens."
        testId="bot-shortcut-row"
        trailing={<BotShortcutPickerControl bot={bot} />}
      />
    </Uno2Section>
  );
}
