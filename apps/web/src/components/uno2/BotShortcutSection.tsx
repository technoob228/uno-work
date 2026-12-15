/**
 * Per-bot global hotkey row inside Bot Settings (`/bots/$botId/settings`).
 *
 * Writes directly to the same Quick Bar shortcut store as Settings → App →
 * Keyboard (`useSummonShortcuts`): click the button → press any single safe
 * key (F1–F19, numpad, Home/End/PgUp/PgDn) or modifier combo → saved at once.
 *
 * @module components/uno2/BotShortcutSection
 */
import { TriangleAlertIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { BotProfile } from "../../uno2/types";
import {
  captureSummonShortcutFromEvent,
  describeSummonRegistrationConflict,
  findSummonRegistration,
  useSummonShortcuts,
} from "../../uno2/useSummonShortcuts";
import { useFluidBots } from "../../uno2/useUno2Data";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { toastManager } from "../ui/toast";
import { formatSummonShortcutLabel } from "./summonBar.logic";
import { Uno2Row, Uno2Section } from "./uno2Layout";

export function BotShortcutSection(props: { readonly bot: BotProfile }) {
  const { bot } = props;
  const { bots } = useFluidBots();
  const { available, state, saving, saveShortcuts } = useSummonShortcuts();
  const [recording, setRecording] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);

  const shortcut = state?.shortcuts.botShortcuts[bot.id] ?? "";
  const registration = state
    ? findSummonRegistration(state.registrations, { kind: "bot", botId: bot.id })
    : undefined;
  const conflict = describeSummonRegistrationConflict(registration, { bots });

  useEffect(() => {
    if (!recording) return;
    buttonRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const captured = captureSummonShortcutFromEvent(event);
      if (!captured.ok) {
        if (captured.reason === "cancel") {
          setRecording(false);
          setHint(null);
        } else if (captured.reason === "needs-modifier") {
          setHint(captured.message);
        }
        return;
      }
      setRecording(false);
      setHint(null);
      if (!state) return;
      const nextBotShortcuts = { ...state.shortcuts.botShortcuts, [bot.id]: captured.shortcut };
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
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [bot.id, recording, saveShortcuts, state]);

  if (!available) return null;

  const displayLabel = shortcut ? formatSummonShortcutLabel(shortcut) : "";
  const message = hint ?? (!recording ? conflict : null);

  const handleClear = () => {
    if (!state || saving) return;
    setRecording(false);
    setHint(null);
    const nextBotShortcuts = { ...state.shortcuts.botShortcuts };
    delete nextBotShortcuts[bot.id];
    void saveShortcuts({ ...state.shortcuts, botShortcuts: nextBotShortcuts }).catch((error) => {
      toastManager.add({
        type: "error",
        title: "Couldn't clear shortcut",
        description: error instanceof Error ? error.message : String(error),
      });
    });
  };

  return (
    <Uno2Section label="Shortcut" testId="bot-settings-shortcut">
      <div className="flex flex-col">
        <Uno2Row
          title="Shortcut"
          description={`Tap to open Quick Bar on ${bot.name}; hold to speak.`}
          testId="bot-shortcut-row"
          trailing={
            <div className="flex shrink-0 items-center gap-1.5">
              {shortcut && !recording ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  disabled={saving}
                  aria-label={`Remove shortcut for ${bot.name}`}
                  data-testid="bot-shortcut-clear"
                  onClick={handleClear}
                >
                  <XIcon className="size-3.5" />
                </Button>
              ) : null}
              <Button
                ref={buttonRef}
                type="button"
                variant="outline"
                size="xs"
                disabled={saving || !state}
                data-keybinding-capture
                data-testid="bot-shortcut-capture"
                aria-label={`Set shortcut for ${bot.name}`}
                onClick={() => {
                  setHint(null);
                  setRecording((prev) => !prev);
                }}
                onBlur={() => {
                  setRecording(false);
                }}
              >
                {recording ? (
                  <span className="text-xs text-muted-foreground">Press a key…</span>
                ) : displayLabel ? (
                  <Kbd>{displayLabel}</Kbd>
                ) : (
                  <span className="text-xs text-muted-foreground">Set shortcut</span>
                )}
              </Button>
            </div>
          }
        />
        {message ? (
          <div
            className="flex items-center gap-1.5 px-5 pb-3 text-xs text-warning-foreground"
            role="status"
            data-testid="bot-shortcut-warning"
          >
            <TriangleAlertIcon className="size-3.5 shrink-0" />
            <span>{message}</span>
          </div>
        ) : null}
      </div>
    </Uno2Section>
  );
}
