/**
 * Settings → App → Appearance (WORKSPACE_CUSTOMIZATION_SPEC.md, ported from
 * T55): mode (this device), accent with a custom `#RRGGBB`, the sidebar's
 * surface, density, text size — each change shows at once and syncs across
 * devices — and the way into the sidebar's edit mode.
 *
 * `<LookApplier />` puts the account's look on the page; it is mounted once,
 * at the root.
 *
 * @module blocks/LookSettings
 */
import { useNavigate } from "@tanstack/react-router";
import { CheckIcon, RotateCcwIcon } from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { SettingsRow, SettingsSection } from "../components/settings/settingsLayout";
import { syncBrowserChromeTheme, useTheme } from "../hooks/useTheme";
import { cn } from "../lib/utils";
import type { WorkspaceLook } from "../uno2/types";
import { useAppliedWorkspaceLook } from "../uno2/useWorkspaceLook";
import {
  contrastForegroundForHex,
  DEFAULT_WORKSPACE_LOOK,
  lookCss,
  normalizeCustomCss,
  normalizeHexColor,
  resolveAccentHex,
  WORKSPACE_ACCENTS,
  workspaceAccentPreset,
} from "../uno2/workspaceUiModel";
import { useWorkspaceUiStore } from "../uno2/workspaceUiStore";

export const LOOK_STYLE_ID = "uno-look";
export const CUSTOM_CSS_STYLE_ID = "uno-workspace-custom-css";
export const HEX_INPUT_HINT = "Use #RRGGBB, e.g. #2563EB";

/** The bits of `document` the look touches (a fake one in tests). */
export interface LookDocument {
  readonly head: { append: (node: HTMLStyleElement) => void };
  readonly documentElement: { readonly dataset: DOMStringMap };
  getElementById: (id: string) => HTMLElement | null;
  createElement: (tag: "style") => HTMLStyleElement;
}

/**
 * Puts a look on a document: `<style id="uno-look">` with its tokens and
 * `data-uno-density` / `data-uno-sidebar` on `<html>`. Null takes it all off
 * (the classic app keeps its own tokens).
 */
export function applyLookToDocument(doc: LookDocument, look: WorkspaceLook | null): void {
  const root = doc.documentElement;
  if (!look) {
    doc.getElementById(LOOK_STYLE_ID)?.remove();
    doc.getElementById(CUSTOM_CSS_STYLE_ID)?.remove();
    delete root.dataset["unoDensity"];
    delete root.dataset["unoSidebar"];
    return;
  }
  let style = doc.getElementById(LOOK_STYLE_ID) as HTMLStyleElement | null;
  if (!style) {
    style = doc.createElement("style");
    style.id = LOOK_STYLE_ID;
    doc.head.append(style);
  }
  const css = lookCss(look);
  if (style.textContent !== css) style.textContent = css;
  const customCss = normalizeCustomCss(look.custom_css);
  const existingCustom = doc.getElementById(CUSTOM_CSS_STYLE_ID) as HTMLStyleElement | null;
  if (customCss) {
    const customEl = existingCustom ?? doc.createElement("style");
    if (!existingCustom) {
      customEl.id = CUSTOM_CSS_STYLE_ID;
      doc.head.append(customEl);
    }
    if (customEl.textContent !== customCss) customEl.textContent = customCss;
  } else {
    existingCustom?.remove();
  }
  root.dataset["unoDensity"] = look.density;
  root.dataset["unoSidebar"] = look.sidebar;
}

/** Puts the account's look on the page and reads it from the account once. */
export function LookApplier() {
  const look = useAppliedWorkspaceLook();
  const on = look !== null;

  useLayoutEffect(() => {
    applyLookToDocument(document, look);
    // The window's title bar follows the sidebar's surface.
    const frame = window.requestAnimationFrame(() => syncBrowserChromeTheme());
    return () => window.cancelAnimationFrame(frame);
  }, [look]);

  useLayoutEffect(() => () => applyLookToDocument(document, null), []);

  useEffect(() => {
    if (on) void useWorkspaceUiStore.getState().hydrate();
  }, [on]);

  return null;
}

// ── Controls ─────────────────────────────────────────────────────────────────

function Segmented<T extends string>(props: {
  readonly value: T;
  readonly options: ReadonlyArray<{ readonly value: T; readonly label: ReactNode }>;
  readonly onChange: (value: T) => void;
  readonly label: string;
  readonly testId: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={props.label}
      data-testid={props.testId}
      className="inline-flex rounded-lg border border-border bg-muted/60 p-0.5"
    >
      {props.options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={props.value === option.value}
          data-value={option.value}
          onClick={() => props.onChange(option.value)}
          className={cn(
            "h-7 min-w-9 rounded-md px-2.5 text-xs font-medium",
            props.value === option.value
              ? "bg-background text-foreground shadow-xs"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** A small picture of Work in a mode: sidebar, two rows, a card. */
function ModePreview(props: { readonly dark: boolean; readonly half?: boolean }) {
  const pane = (dark: boolean) => (
    <div className={cn("flex h-full w-full", dark ? "bg-neutral-900" : "bg-white")}>
      <div className={cn("w-[34%] space-y-1 p-1.5", dark ? "bg-neutral-950" : "bg-neutral-100")}>
        <div className="h-1.5 w-3/4 rounded-full bg-primary" />
        <div className={cn("h-1.5 rounded-full", dark ? "bg-white/15" : "bg-black/10")} />
        <div className={cn("h-1.5 w-2/3 rounded-full", dark ? "bg-white/15" : "bg-black/10")} />
      </div>
      <div className="flex-1 space-y-1.5 p-2">
        <div className={cn("h-2 w-2/3 rounded-full", dark ? "bg-white/25" : "bg-black/15")} />
        <div
          className={cn(
            "h-5 rounded-md border",
            dark ? "border-white/15 bg-white/5" : "border-black/10 bg-white",
          )}
        />
      </div>
    </div>
  );
  if (props.half) {
    return (
      <div className="relative h-full w-full">
        {pane(false)}
        <div className="absolute inset-0 [clip-path:polygon(100%_0,100%_100%,0_100%)]">
          {pane(true)}
        </div>
      </div>
    );
  }
  return pane(props.dark);
}

const MODES = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" },
] as const;

function ModePicker() {
  const { theme, setTheme } = useTheme();
  return (
    <div className="px-4 py-4 sm:px-5" data-testid="look-modes">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-[13px] font-semibold tracking-[-0.01em] text-foreground">Mode</h3>
        <span className="text-[11px] text-muted-foreground">Only here</span>
      </div>
      <div className="mt-2.5 grid grid-cols-3 gap-3" role="radiogroup" aria-label="Mode">
        {MODES.map((option) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={theme === option.value}
            onClick={() => setTheme(option.value)}
            className="group text-left"
            data-testid={`look-mode-${option.value}`}
          >
            <div
              className={cn(
                "h-[74px] overflow-hidden rounded-xl border-2",
                theme === option.value
                  ? "border-primary"
                  : "border-border group-hover:border-primary/40",
              )}
            >
              <ModePreview dark={option.value === "dark"} half={option.value === "system"} />
            </div>
            <span className="mt-1.5 flex items-center gap-1 text-xs font-medium">
              {theme === option.value ? <CheckIcon className="size-3 text-primary" /> : null}
              {option.label}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** The native picker fires on every drag step: send the colour once it settles. */
const PICKER_SETTLE_MS = 150;

export type HexInput =
  | { readonly kind: "empty" }
  | { readonly kind: "hex"; readonly hex: string }
  | { readonly kind: "invalid" };

/** What the custom accent field holds: `2563eb` and `#2563EB` are both `#2563EB`. */
export function parseHexInput(raw: string): HexInput {
  const trimmed = raw.trim();
  if (!trimmed) return { kind: "empty" };
  const hex = normalizeHexColor(trimmed.startsWith("#") ? trimmed : `#${trimmed}`);
  return hex ? { kind: "hex", hex } : { kind: "invalid" };
}

function AccentPicker(props: {
  readonly accent: string;
  readonly onChange: (accent: string) => void;
}) {
  const { accent, onChange } = props;
  const preset = workspaceAccentPreset(accent);
  const customHex = preset ? null : normalizeHexColor(accent);
  // What the field shows while typing; null — the saved colour.
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [pickerHex, setPickerHex] = useState<string | null>(null);
  const settle = useRef<{ timer: ReturnType<typeof setTimeout>; hex: string } | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(
    () => () => {
      // Leaving the page mid-drag still keeps the last colour.
      const pending = settle.current;
      if (!pending) return;
      clearTimeout(pending.timer);
      settle.current = null;
      onChangeRef.current(pending.hex);
    },
    [],
  );

  const commit = (raw: string) => {
    const input = parseHexInput(raw);
    if (input.kind === "invalid") {
      setError(true);
      return;
    }
    setError(false);
    setDraft(null);
    if (input.kind === "hex" && input.hex !== accent) onChange(input.hex);
  };

  const onType = (raw: string) => {
    setDraft(raw);
    setError(false);
    const input = parseHexInput(raw);
    if (input.kind === "hex" && input.hex !== accent) onChange(input.hex);
  };

  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") commit(event.currentTarget.value);
    if (event.key === "Escape") {
      setDraft(null);
      setError(false);
    }
  };

  const onPick = (raw: string) => {
    const hex = normalizeHexColor(raw);
    if (!hex) return;
    setPickerHex(hex);
    setDraft(null);
    setError(false);
    if (settle.current) clearTimeout(settle.current.timer);
    settle.current = {
      hex,
      timer: setTimeout(() => {
        settle.current = null;
        setPickerHex(null);
        onChangeRef.current(hex);
      }, PICKER_SETTLE_MS),
    };
  };

  const shownCustom = pickerHex ?? customHex;
  const fieldValue = draft ?? pickerHex ?? customHex ?? "";

  return (
    <div className="flex flex-col items-start gap-1.5 sm:items-end">
      <div className="flex flex-wrap items-center gap-1.5">
        <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Accent">
          {WORKSPACE_ACCENTS.map((item) => {
            const active = preset?.id === item.id && pickerHex === null;
            return (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={active}
                aria-label={item.label}
                title={item.label}
                data-testid={`look-accent-${item.id}`}
                onClick={() => {
                  setDraft(null);
                  setError(false);
                  if (item.id !== accent) onChange(item.id);
                }}
                className={cn(
                  "inline-flex size-7 items-center justify-center rounded-full ring-offset-2 ring-offset-card",
                  active && "ring-2 ring-foreground/70",
                )}
                style={{ background: item.hex }}
              >
                {active ? (
                  <CheckIcon
                    className="size-3.5"
                    style={{
                      color:
                        item.id === "graphite" ? "#ffffff" : contrastForegroundForHex(item.hex),
                    }}
                  />
                ) : null}
              </button>
            );
          })}
        </div>
        <label
          className={cn(
            "relative inline-flex size-7 cursor-pointer items-center justify-center rounded-full ring-offset-2 ring-offset-card",
            shownCustom
              ? "ring-2 ring-foreground/70"
              : "border border-dashed border-muted-foreground/50 hover:border-foreground/60",
          )}
          style={shownCustom ? { background: shownCustom } : undefined}
          title="Custom color"
          data-testid="look-accent-custom-swatch"
        >
          {shownCustom ? (
            <CheckIcon
              className="size-3.5"
              style={{ color: contrastForegroundForHex(shownCustom) }}
            />
          ) : null}
          <input
            type="color"
            aria-label="Pick custom accent"
            value={(shownCustom ?? resolveAccentHex(accent)).toLowerCase()}
            onChange={(event) => onPick(event.currentTarget.value)}
            className="absolute inset-0 size-full cursor-pointer opacity-0"
          />
        </label>
        <input
          type="text"
          inputMode="text"
          spellCheck={false}
          autoComplete="off"
          maxLength={7}
          placeholder="#2563EB"
          aria-label="Custom accent hex"
          aria-invalid={error}
          data-testid="look-accent-hex"
          value={fieldValue}
          onChange={(event) => onType(event.currentTarget.value)}
          onBlur={(event) => commit(event.currentTarget.value)}
          onKeyDown={onKey}
          className={cn(
            "h-7 w-[5.5rem] rounded-md border bg-background px-2 font-mono text-xs uppercase placeholder:normal-case placeholder:text-muted-foreground/60",
            error ? "border-destructive/70" : "border-input",
          )}
        />
      </div>
      {error ? (
        <p className="text-[11px] text-destructive" role="alert" data-testid="look-accent-error">
          {HEX_INPUT_HINT}
        </p>
      ) : null}
    </div>
  );
}

// ── Section ──────────────────────────────────────────────────────────────────

export function lookDiffersFromDefault(look: WorkspaceLook): boolean {
  return (
    Boolean(look.custom_css) ||
    (Object.keys(DEFAULT_WORKSPACE_LOOK) as Array<keyof WorkspaceLook>).some(
      (key) => look[key] !== DEFAULT_WORKSPACE_LOOK[key],
    )
  );
}

function CustomCssRow(props: {
  readonly customCss: string;
  readonly onSave: (css: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(props.customCss);
  const hasCss = props.customCss.trim().length > 0;

  useEffect(() => {
    setDraft(props.customCss);
  }, [props.customCss]);

  return (
    <div className="px-4 py-3.5 sm:px-5" data-testid="look-custom-css">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h3 className="text-[13px] font-medium text-foreground">Agent &amp; custom CSS</h3>
            {hasCss ? (
              <span className="rounded-full bg-primary/12 px-2 py-0.5 text-[10.5px] font-medium text-primary">
                Active
              </span>
            ) : null}
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Ask any bot to restyle the sidebar, cards or layout — or edit CSS directly.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {hasCss ? (
            <button
              type="button"
              onClick={() => {
                props.onSave("");
                setDraft("");
              }}
              data-testid="look-custom-css-clear"
              className="inline-flex h-7 cursor-pointer items-center rounded-md border border-border bg-background px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
            >
              Clear
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => setOpen((prev) => !prev)}
            data-testid="look-custom-css-toggle"
            className="inline-flex h-7 cursor-pointer items-center rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:border-primary/50"
          >
            {open ? "Close" : hasCss ? "Edit CSS" : "Add CSS"}
          </button>
        </div>
      </div>
      {open ? (
        <div className="mt-3 flex flex-col gap-2">
          <textarea
            value={draft}
            onChange={(event) => setDraft(event.currentTarget.value)}
            rows={5}
            spellCheck={false}
            placeholder={`:root { --radius: 0.75rem; }\n[data-testid="uno2-sidebar-nav"] { letter-spacing: -0.01em; }`}
            data-testid="look-custom-css-input"
            className="w-full rounded-lg border border-input bg-background px-3 py-2 font-mono text-xs text-foreground outline-none focus:border-primary/60"
          />
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                props.onSave(draft);
                setOpen(false);
              }}
              data-testid="look-custom-css-save"
              className="inline-flex h-7 cursor-pointer items-center rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90"
            >
              Apply CSS
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Settings → App → Appearance. */
export function LookSection() {
  const { theme, setTheme } = useTheme();
  const look = useWorkspaceUiStore((state) => state.ui.look);
  const setLook = useWorkspaceUiStore((state) => state.setLook);
  const resetLook = useWorkspaceUiStore((state) => state.resetLook);
  const navigate = useNavigate();
  const changed = lookDiffersFromDefault(look) || theme !== "system";

  return (
    <div className="space-y-2" data-testid="look-section">
      <SettingsSection
        title="Look"
        headerAction={
          changed ? (
            <button
              type="button"
              onClick={() => {
                resetLook();
                setTheme("system");
              }}
              className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
              data-testid="look-reset"
            >
              <RotateCcwIcon className="size-3" />
              Reset look
            </button>
          ) : null
        }
      >
        <ModePicker />
        <SettingsRow
          title="Accent"
          description="Buttons, links and app widgets."
          control={<AccentPicker accent={look.accent} onChange={(accent) => setLook({ accent })} />}
        />
        <SettingsRow
          title="Sidebar"
          description="Plain, or tinted with the accent."
          control={
            <Segmented
              label="Sidebar surface"
              testId="look-sidebar"
              value={look.sidebar}
              onChange={(sidebar) => setLook({ sidebar })}
              options={[
                { value: "plain", label: "Plain" },
                { value: "tinted", label: "Tinted" },
              ]}
            />
          }
        />
        <SettingsRow
          title="Density"
          description="Compact fits more on the screen."
          control={
            <Segmented
              label="Density"
              testId="look-density"
              value={look.density}
              onChange={(density) => setLook({ density })}
              options={[
                { value: "normal", label: "Normal" },
                { value: "compact", label: "Compact" },
              ]}
            />
          }
        />
        <SettingsRow
          title="Text size"
          description="Scales the whole app."
          control={
            <Segmented
              label="Text size"
              testId="look-text-size"
              value={look.text_size}
              onChange={(text_size) => setLook({ text_size })}
              options={[
                { value: "s", label: <span className="text-[11px]">Aa</span> },
                { value: "m", label: <span className="text-[13px]">Aa</span> },
                { value: "l", label: <span className="text-[15px]">Aa</span> },
              ]}
            />
          }
        />
        <SettingsRow
          title="Sidebar blocks"
          description="Reorder, hide, or pin apps and bot docs."
          control={
            <button
              type="button"
              onClick={() => {
                useWorkspaceUiStore.getState().setEditingSidebar(true);
                void navigate({ to: "/" });
              }}
              className="inline-flex h-8 cursor-pointer items-center rounded-lg border border-border bg-background px-3 text-xs font-medium hover:border-primary/50"
              data-testid="look-customize-sidebar"
            >
              Customize sidebar blocks →
            </button>
          }
        />
        <CustomCssRow
          customCss={look.custom_css ?? ""}
          onSave={(css) => setLook({ custom_css: css })}
        />
      </SettingsSection>
      <p className="px-1 text-[11px] text-muted-foreground">
        Accent, sidebar surface, density, text size and custom CSS sync across your devices — and
        any bot can restyle or rebuild your workspace via API.
      </p>
    </div>
  );
}

/** The same section under the name Settings pages use. */
export const LookSettingsSection = LookSection;
