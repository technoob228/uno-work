/**
 * Calm «Фокус» mode toggle for the bot header / Home header.
 *
 * When OFF: quiet muted button (`Фокус`) — zero visual noise.
 * Clicking opens a crisp menu with 3 presets (`На 1 час`, `На 2 часа`,
 * `До выключения`) that fold non-urgent pings into the Review queue.
 * When ON: calm accent-tinted pill showing remaining time (`Фокус · 58 мин`)
 * with 1-click turn-off.
 *
 * Zero colored side stripes; Light & Dark theme ready.
 *
 * @module components/uno2/FocusModeToggle
 */
import { BellOffIcon, CheckIcon, ClockIcon, MoonIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import type { FocusModePreset } from "../../uno2/proactive/proactiveContract";
import { useFocusMode } from "../../uno2/proactive/useProactive";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { toastManager } from "../ui/toast";

const PRESETS: readonly {
  readonly id: Exclude<FocusModePreset, "off">;
  readonly label: string;
}[] = [
  { id: "1h", label: "На 1 час" },
  { id: "2h", label: "На 2 часа" },
  { id: "until_off", label: "До выключения" },
];

/** Menu items inside the Focus dropdown — exported for Base UI MenuGroup regression tests. */
export function FocusModeMenuItems(props: {
  readonly active: boolean;
  readonly onSelect: (preset: FocusModePreset) => void;
}) {
  return (
    <>
      <MenuGroup>
        <MenuGroupLabel className="text-2xs font-normal leading-snug text-muted-foreground">
          Несрочные уведомления ботов уйдут в очередь Приёмки
        </MenuGroupLabel>
        <MenuSeparator />
        {PRESETS.map((preset) => (
          <MenuItem
            key={preset.id}
            data-testid={`focus-preset-${preset.id}`}
            onClick={() => props.onSelect(preset.id)}
          >
            <ClockIcon className="size-3.5 text-muted-foreground" />
            <span>{preset.label}</span>
          </MenuItem>
        ))}
      </MenuGroup>
      {props.active ? (
        <>
          <MenuSeparator />
          <MenuItem
            data-testid="focus-preset-off"
            onClick={() => props.onSelect("off")}
            className="font-medium"
          >
            <CheckIcon className="size-3.5 text-primary" />
            <span>Выключить Фокус</span>
          </MenuItem>
        </>
      ) : null}
    </>
  );
}

/** Pure presentation control — used by both `FocusModeToggle` and Vitest tests. */
export function FocusModeToggleView(props: {
  readonly active: boolean;
  readonly remainingLabel: string | null;
  readonly pending?: boolean;
  readonly onSelect: (preset: FocusModePreset) => void;
}) {
  return (
    <Menu>
      <MenuTrigger
        disabled={props.pending === true}
        aria-pressed={props.active}
        data-testid="focus-mode-toggle"
        title={
          props.active
            ? "Режим Фокус включён — несрочные уведомления уходят в Приёмку"
            : "Включить режим Фокус — убрать несрочные пинги в Приёмку"
        }
        className={cn(
          "no-drag inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-xs transition-colors disabled:opacity-50",
          props.active
            ? "border-primary/35 bg-primary/10 font-medium text-primary hover:bg-primary/15"
            : "border-border/70 bg-transparent text-muted-foreground hover:bg-muted/60 hover:text-foreground",
        )}
      >
        {props.active ? (
          <BellOffIcon className="size-3 shrink-0" />
        ) : (
          <MoonIcon className="size-3 shrink-0" />
        )}
        <span>Фокус</span>
        {props.active && props.remainingLabel ? (
          <span className="tabular-nums opacity-85" data-testid="focus-mode-remaining">
            · {props.remainingLabel}
          </span>
        ) : null}
      </MenuTrigger>

      <MenuPopup align="end" side="bottom" className="w-56">
        <FocusModeMenuItems active={props.active} onSelect={props.onSelect} />
      </MenuPopup>
    </Menu>
  );
}

/** Connected «Фокус» toggle wired to `uno-proactive` (with silent local fallback). */
export function FocusModeToggle(props: { readonly enabled?: boolean } = {}) {
  const focus = useFocusMode({ enabled: props.enabled ?? true });

  const handleSelect = (preset: FocusModePreset) => {
    void focus
      .setFocus(preset)
      .then(() => {
        if (preset === "off") {
          toastManager.add({ type: "info", title: "Режим Фокус выключен" });
        } else {
          const label =
            preset === "1h" ? "на 1 час" : preset === "2h" ? "на 2 часа" : "до выключения";
          toastManager.add({
            type: "success",
            title: `Фокус включён ${label}`,
            description: "Несрочные уведомления складываются в Приёмку.",
          });
        }
      })
      .catch(() => undefined);
  };

  return (
    <FocusModeToggleView
      active={focus.active}
      remainingLabel={focus.remainingLabel}
      pending={focus.isPending}
      onSelect={handleSelect}
    />
  );
}
