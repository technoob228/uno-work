/**
 * The one model picker of Work 2.0: two-step (Model, then Reasoning level)
 * with provider icons everywhere — never a flat 30-row wall of duplicated
 * `(Low)/(Medium)/(High)/(XHigh)` entries.
 *
 * Three ways to show it, one picker inside:
 * - {@link AiRolePicker}: one role's pick (a row of Settings → AI or Bot Settings → Role & AI);
 * - {@link AiSetupMenu}: one compact icon + model line under a message box
 *   (`[Icon] Gemini 4 Neon · XHigh ▾`) opening a single calm popover with
 *   Chat / Quick / Work / Hard tabs and the two-step picker;
 * - {@link AiSetupRows}: the routing rows in Settings → AI and Bot Settings.
 *
 * A bot's row starts with "Default · <the account's model>" — the one way
 * back to what Settings → AI says.
 *
 * @module components/uno2/AiModelPicker
 */
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { Fragment, type ReactNode, useEffect, useMemo, useRef, useState } from "react";

import {
  AI_ROLE_FULL_LABEL,
  AI_ROLE_LABEL,
  AI_ROLES,
  groupBaseModels,
  isTalkRole,
  type AiPick,
  type AiRole,
  type AiSetup,
  type AiSlot,
  type AiSourceFamily,
  type BaseModelEntry,
  type ModelGroup,
  modelGroupsForRole,
  parsePickValue,
  pickValue,
  resolveAiSourceFamily,
  RULE_EFFORT_OPTIONS,
  slotLine,
  splitModelLabelAndEffort,
} from "../../uno2/aiSetup.logic";
import type { BotProfile } from "../../uno2/types";
import { useBotAiSetup } from "../../uno2/useAiSetup";
import { AntigravityIcon, ClaudeAI, OpenAI, UnoIcon } from "../Icons";
import { Input } from "../ui/input";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { toastManager } from "../ui/toast";
import { cn } from "../../lib/utils";
import { TextAction, Uno2Row } from "./uno2Layout";

/**
 * A bot row's first item: the account's model (Settings → AI). Ticked while
 * the row follows the account; a pick below gives the row the bot's own.
 */
export interface DefaultPick {
  /** What Default runs on, model and source (`Fable 5.2 · Claude Max 20x`). */
  readonly model: string;
  readonly on: boolean;
  readonly onPick: () => void;
}

const DEFAULT_VALUE = "default";

/** Compact provider icon shown on triggers, source pills, and group headers. */
export function AiSourceGlyph(props: {
  readonly family: AiSourceFamily;
  readonly className?: string | undefined;
}) {
  const cls = cn("size-3.5 shrink-0", props.className);
  if (props.family === "claude") return <ClaudeAI aria-hidden className={cls} />;
  if (props.family === "chatgpt") return <OpenAI aria-hidden className={cls} />;
  if (props.family === "gemini") return <AntigravityIcon aria-hidden className={cls} />;
  return <UnoIcon aria-hidden className={cls} />;
}

/**
 * A model pick the bot service refused, in words (it may not take a talk row
 * yet): never the raw `HTTP 400: {…}`.
 */
export function modelSaveErrorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  if (/^HTTP 4\d\d\b/.test(text))
    return "The bot service doesn't take this choice yet. The bot keeps what it had.";
  if (/^HTTP 5\d\d\b|reach|timed out/i.test(text))
    return "Couldn't reach the bot service. Try again in a minute.";
  return text;
}

/** More models than this in a list: a search field on top. */
export const MODEL_SEARCH_FROM = 8;

/** The groups with only the models whose name or source has every word of `query`. */
export function filterModelGroups(
  groups: readonly ModelGroup[],
  query: string,
): readonly ModelGroup[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return groups;
  return groups
    .map((group) => ({
      ...group,
      models: group.models.filter((model) => {
        const text = `${model.label} ${model.id} ${group.label}`.toLowerCase();
        return words.every((word) => text.includes(word));
      }),
    }))
    .filter((group) => group.models.length > 0);
}

/** Short display label for a provider group ("Claude Max 20x (personal)" -> "Claude"). */
function shortGroupLabel(label: string): string {
  const clean = label.replace(/\s*\([^)]*\)\s*$/, "").trim();
  if (/^claude\b/i.test(clean)) return "Claude";
  if (/^chatgpt\b/i.test(clean)) return "ChatGPT";
  if (/^antigravity\b/i.test(clean)) return "Antigravity";
  if (/^uno ai\b/i.test(clean)) return "Uno AI";
  return clean.split(/\s+/).slice(0, 2).join(" ");
}

function entryMatchesModelId(entry: BaseModelEntry, modelId: string): boolean {
  if (entry.defaultModelId === modelId) return true;
  return entry.variants.some((variant) => variant.modelId === modelId);
}

function activeVariantKeyOf(entry: BaseModelEntry, modelId: string): string | null {
  return entry.variants.find((variant) => variant.modelId === modelId)?.key ?? null;
}

/**
 * Two-step Model + Reasoning picker body (used inside `AiRolePicker` and
 * `AiSetupMenu`). Collapses variant-suffixed models into one row each and puts
 * Reasoning levels cleanly beside the list.
 */
function TwoStepModelPicker(props: {
  readonly groups: readonly ModelGroup[];
  readonly value: AiPick | null;
  readonly onPick: (pick: AiPick) => void;
  readonly disabled?: boolean | undefined;
  readonly defaultPick?: DefaultPick | null | undefined;
  readonly onDone?: (() => void) | undefined;
}) {
  const { defaultPick } = props;
  const [query, setQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>('[data-selected="true"]');
    el?.scrollIntoView({ block: "nearest" });
  }, [sourceFilter]);

  const groupedAll = useMemo(
    () =>
      props.groups.map((group) => ({
        group,
        family: resolveAiSourceFamily({
          family: group.family,
          source: group.source,
          label: group.label,
        }),
        entries: groupBaseModels(group.models),
      })),
    [props.groups],
  );

  const totalBaseModels = groupedAll.reduce((sum, item) => sum + item.entries.length, 0);
  const searchable = totalBaseModels > MODEL_SEARCH_FROM;
  const showSourceTabs = props.groups.length > 1;

  const visibleGroups = useMemo(() => {
    const scoped =
      sourceFilter && groupedAll.some((item) => item.group.source === sourceFilter)
        ? groupedAll.filter((item) => item.group.source === sourceFilter)
        : groupedAll;
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0) return scoped;
    return scoped
      .map((item) => ({
        ...item,
        entries: item.entries.filter((entry) => {
          const text = `${entry.label} ${entry.defaultModelId} ${item.group.label}`.toLowerCase();
          return words.every((word) => text.includes(word));
        }),
      }))
      .filter((item) => item.entries.length > 0);
  }, [groupedAll, query, sourceFilter]);

  // Locate the currently selected base model to populate the Reasoning column.
  const selectedMatch = useMemo(() => {
    if (!props.value) return null;
    for (const item of groupedAll) {
      if (item.group.source !== props.value.source) continue;
      const entry = item.entries.find((candidate) =>
        entryMatchesModelId(candidate, props.value!.model),
      );
      if (entry) return { group: item.group, family: item.family, entry };
    }
    return null;
  }, [groupedAll, props.value]);

  const isDefaultActive = defaultPick?.on === true;
  const activeVariantKey =
    selectedMatch && props.value
      ? activeVariantKeyOf(selectedMatch.entry, props.value.model)
      : null;
  const activeRuleEffort = props.value?.effort;

  const pickBaseModel = (source: string, entry: BaseModelEntry) => {
    // Preserve matching reasoning level when switching between variant-equipped models.
    const desiredKey = activeVariantKey ?? activeRuleEffort ?? null;
    const matchedVariant =
      desiredKey && entry.variants.length > 0
        ? entry.variants.find((variant) => variant.key === desiredKey)
        : undefined;
    const modelId = matchedVariant?.modelId ?? entry.defaultModelId;
    const nextEffort = entry.variants.length > 0 ? undefined : activeRuleEffort;
    props.onPick({
      source,
      model: modelId,
      ...(nextEffort ? { effort: nextEffort } : {}),
    });
  };

  const hasVariantLevels = Boolean(selectedMatch && selectedMatch.entry.variants.length > 1);
  const canAdjustReasoning = Boolean(selectedMatch && !isDefaultActive && !props.disabled);

  return (
    <div className="flex flex-col" data-testid="ai-model-two-step">
      {showSourceTabs || searchable ? (
        <div className="flex flex-col gap-1.5 border-b border-border/60 p-2">
          {searchable ? (
            <Input
              size="sm"
              type="search"
              value={query}
              placeholder="Search models"
              aria-label="Search models"
              data-testid="ai-model-search"
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
          ) : null}
          {showSourceTabs ? (
            <div
              className="flex flex-wrap items-center gap-1"
              role="group"
              aria-label="Filter by AI plan"
              data-testid="ai-model-source-tabs"
            >
              <TextAction
                onClick={() => setSourceFilter(null)}
                data-testid="ai-model-filter-all"
                className={cn(
                  "px-2 py-1 text-2xs",
                  sourceFilter === null
                    ? "bg-muted font-medium text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                All
              </TextAction>
              {groupedAll.map(({ group, family }) => {
                const active = sourceFilter === group.source;
                return (
                  <TextAction
                    key={group.source}
                    onClick={() => setSourceFilter(active ? null : group.source)}
                    data-testid={`ai-model-filter-${group.source}`}
                    className={cn(
                      "px-2 py-1 text-2xs",
                      active
                        ? "bg-muted font-medium text-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <AiSourceGlyph family={family} className="size-3" />
                    {shortGroupLabel(group.label)}
                  </TextAction>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-col sm:flex-row">
        {/* Step 1: Model list */}
        <div
          ref={listRef}
          className="max-h-[min(18rem,48vh)] min-w-0 flex-1 overflow-y-auto p-1.5"
          role="listbox"
          aria-label="Models"
          data-testid="ai-model-list"
        >
          {defaultPick ? (
            <>
              <TextAction
                disabled={props.disabled === true}
                onClick={() => {
                  defaultPick.onPick();
                  props.onDone?.();
                }}
                title="What Settings → AI says"
                data-testid="ai-model-default"
                className={cn(
                  "flex w-full items-center justify-between gap-2 px-2 py-1.5 text-left text-xs",
                  isDefaultActive
                    ? "bg-accent font-medium text-foreground"
                    : "text-foreground/85 hover:bg-muted/60 hover:text-foreground",
                )}
              >
                <span className="min-w-0 truncate">Default · {defaultPick.model}</span>
                {isDefaultActive ? <CheckIcon className="size-3.5 shrink-0 text-primary" /> : null}
              </TextAction>
              <div className="my-1 border-t border-border/60" />
            </>
          ) : null}

          {visibleGroups.length === 0 ? (
            <p className="px-2 py-3 text-xs text-muted-foreground">No model matches</p>
          ) : null}

          {visibleGroups.map(({ group, family, entries }, index) => (
            <div key={group.source} className={cn(index > 0 && "mt-1.5 border-t border-border/50 pt-1.5")}>
              <div className="flex items-center gap-1.5 px-2 py-1 text-2xs font-medium text-muted-foreground">
                <AiSourceGlyph family={family} className="size-3" />
                <span className="truncate">{group.label}</span>
                {group.unavailable ? (
                  <span className="font-normal text-muted-foreground/80">
                    · {group.unavailable}
                  </span>
                ) : null}
              </div>
              <div className="flex flex-col gap-0.5">
                {entries.map((entry) => {
                  const selected =
                    !isDefaultActive &&
                    props.value?.source === group.source &&
                    entryMatchesModelId(entry, props.value.model);
                  const activeLevel = selected
                    ? (entry.variants.find((v) => v.modelId === props.value?.model)?.label ??
                      (activeRuleEffort
                        ? RULE_EFFORT_OPTIONS.find((opt) => opt.value === activeRuleEffort)?.label
                        : null))
                    : null;
                  return (
                    <TextAction
                      key={`${group.source}|${entry.baseKey}`}
                      disabled={props.disabled === true || group.unavailable !== null}
                      onClick={() => pickBaseModel(group.source, entry)}
                      data-selected={selected ? "true" : undefined}
                      data-testid={`ai-model-${group.source}-${entry.defaultModelId || "default"}`}
                      className={cn(
                        "flex w-full items-center justify-between gap-2 px-2 py-1.5 text-left text-[0.8125rem]",
                        selected
                          ? "bg-accent font-medium text-foreground"
                          : "text-foreground/90 hover:bg-muted/60 hover:text-foreground",
                      )}
                    >
                      <span className="min-w-0 truncate">{entry.label}</span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        {activeLevel ? (
                          <span className="text-2xs font-normal text-muted-foreground">
                            {activeLevel}
                          </span>
                        ) : null}
                        {selected ? <CheckIcon className="size-3.5 text-primary" /> : null}
                      </span>
                    </TextAction>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        {/* Step 2: Reasoning effort */}
        <div
          className="flex shrink-0 flex-col gap-1 border-t border-border/60 bg-muted/25 p-2 sm:w-36 sm:border-t-0 sm:border-s"
          data-testid="ai-model-reasoning"
        >
          <span className="px-1.5 py-0.5 text-2xs font-medium text-muted-foreground">
            Reasoning
          </span>
          {!selectedMatch || isDefaultActive ? (
            <p className="px-1.5 py-1 text-2xs leading-snug text-muted-foreground">
              {isDefaultActive ? "Follows account default" : "Pick a model to set reasoning"}
            </p>
          ) : hasVariantLevels ? (
            <div className="flex flex-wrap gap-1 sm:flex-col">
              {selectedMatch.entry.variants.map((variant) => {
                const on = props.value?.model === variant.modelId;
                return (
                  <TextAction
                    key={variant.key}
                    disabled={!canAdjustReasoning}
                    onClick={() => {
                      props.onPick({
                        source: selectedMatch.group.source,
                        model: variant.modelId,
                      });
                      props.onDone?.();
                    }}
                    data-testid={`ai-reasoning-${variant.key}`}
                    className={cn(
                      "flex items-center justify-between gap-2 px-2 py-1 text-xs sm:w-full",
                      on
                        ? "bg-accent font-medium text-foreground"
                        : "text-muted-foreground hover:bg-muted/70 hover:text-foreground",
                    )}
                  >
                    <span>{variant.label}</span>
                    {on ? <CheckIcon className="size-3 text-primary" /> : null}
                  </TextAction>
                );
              })}
            </div>
          ) : (
            <div className="flex flex-wrap gap-1 sm:flex-col">
              <TextAction
                disabled={!canAdjustReasoning}
                onClick={() => {
                  props.onPick({
                    source: selectedMatch.group.source,
                    model: props.value!.model,
                  });
                  props.onDone?.();
                }}
                data-testid="ai-reasoning-auto"
                className={cn(
                  "flex items-center justify-between gap-2 px-2 py-1 text-xs sm:w-full",
                  !activeRuleEffort
                    ? "bg-accent font-medium text-foreground"
                    : "text-muted-foreground hover:bg-muted/70 hover:text-foreground",
                )}
              >
                <span>Auto</span>
                {!activeRuleEffort ? <CheckIcon className="size-3 text-primary" /> : null}
              </TextAction>
              {RULE_EFFORT_OPTIONS.map((opt) => {
                const on = activeRuleEffort === opt.value;
                return (
                  <TextAction
                    key={opt.value}
                    disabled={!canAdjustReasoning}
                    onClick={() => {
                      props.onPick({
                        source: selectedMatch.group.source,
                        model: props.value!.model,
                        effort: opt.value,
                      });
                      props.onDone?.();
                    }}
                    data-testid={`ai-reasoning-${opt.value}`}
                    className={cn(
                      "flex items-center justify-between gap-2 px-2 py-1 text-xs sm:w-full",
                      on
                        ? "bg-accent font-medium text-foreground"
                        : "text-muted-foreground hover:bg-muted/70 hover:text-foreground",
                    )}
                  >
                    <span>{opt.label}</span>
                    {on ? <CheckIcon className="size-3 text-primary" /> : null}
                  </TextAction>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Menu-compatible grouped list (kept for `ModelSourcePicker` on direct threads),
 * now showing provider icons and clean deduplicated model labels.
 */
export function ModelGroupItems(props: {
  readonly groups: readonly ModelGroup[];
  readonly value: AiPick | null;
  readonly onPick: (pick: AiPick) => void;
  readonly disabled?: boolean | undefined;
  readonly defaultPick?: DefaultPick | null | undefined;
}) {
  const { defaultPick } = props;
  const [query, setQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>('[data-selected="true"]');
    el?.scrollIntoView({ block: "nearest" });
  }, [sourceFilter]);
  const total = props.groups.reduce((sum, group) => sum + group.models.length, 0);
  const searchable = total > MODEL_SEARCH_FROM;
  const scopedGroups =
    sourceFilter && props.groups.some((group) => group.source === sourceFilter)
      ? props.groups.filter((group) => group.source === sourceFilter)
      : props.groups;
  const groups = searchable ? filterModelGroups(scopedGroups, query) : scopedGroups;
  const value = defaultPick?.on ? DEFAULT_VALUE : props.value ? pickValue(props.value) : "";
  const showSourceTabs = searchable && props.groups.length > 1;
  return (
    <>
      {searchable ? (
        <div className="flex flex-col gap-1.5 px-1 pt-0.5 pb-1.5">
          <Input
            size="sm"
            type="search"
            value={query}
            placeholder="Search models"
            aria-label="Search models"
            data-testid="ai-model-search"
            onChange={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape" && event.key !== "ArrowDown") event.stopPropagation();
            }}
          />
          {showSourceTabs ? (
            <div
              className="flex flex-wrap items-center gap-1"
              role="group"
              aria-label="Filter by AI plan"
              data-testid="ai-model-source-tabs"
            >
              <TextAction
                onClick={() => setSourceFilter(null)}
                data-testid="ai-model-filter-all"
                className={cn(
                  "px-2 py-0.5 text-2xs",
                  sourceFilter === null
                    ? "bg-muted font-medium text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                All
              </TextAction>
              {props.groups.map((group) => {
                const active = sourceFilter === group.source;
                const family = resolveAiSourceFamily({
                  family: group.family,
                  source: group.source,
                  label: group.label,
                });
                return (
                  <TextAction
                    key={group.source}
                    onClick={() => setSourceFilter(active ? null : group.source)}
                    data-testid={`ai-model-filter-${group.source}`}
                    className={cn(
                      "px-2 py-0.5 text-2xs",
                      active
                        ? "bg-muted font-medium text-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <AiSourceGlyph family={family} className="size-3" />
                    {shortGroupLabel(group.label)}
                  </TextAction>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}
      <div className={cn(searchable && "max-h-[min(22rem,50vh)] overflow-y-auto")}>
        <MenuRadioGroup
          value={value}
          onValueChange={(next) => {
            if (String(next) === DEFAULT_VALUE) {
              defaultPick?.onPick();
              return;
            }
            const pick = parsePickValue(String(next));
            if (pick) props.onPick(pick);
          }}
        >
          {defaultPick ? (
            <>
              <MenuRadioItem
                value={DEFAULT_VALUE}
                disabled={props.disabled === true}
                title="What Settings → AI says"
                data-testid="ai-model-default"
              >
                Default · {defaultPick.model}
              </MenuRadioItem>
              <MenuSeparator />
            </>
          ) : null}
          {searchable && groups.length === 0 ? (
            <p className="px-2 py-1.5 text-xs text-muted-foreground">No model matches</p>
          ) : null}
          {groups.map((group, index) => {
            const family = resolveAiSourceFamily({
              family: group.family,
              source: group.source,
              label: group.label,
            });
            return (
              <MenuGroup key={group.source}>
                {index > 0 ? <MenuSeparator /> : null}
                <MenuGroupLabel className="flex items-center gap-1.5">
                  <AiSourceGlyph family={family} className="size-3" />
                  <span>{group.label}</span>
                  {group.unavailable ? (
                    <span className="font-normal text-muted-foreground">
                      {" "}
                      · {group.unavailable}
                    </span>
                  ) : null}
                </MenuGroupLabel>
                {group.models.map((model) => (
                  <MenuRadioItem
                    key={`${group.source}|${model.id}`}
                    value={pickValue({ source: group.source, model: model.id })}
                    disabled={props.disabled === true || group.unavailable !== null}
                    data-testid={`ai-model-${group.source}-${model.id || "default"}`}
                  >
                    {model.label}
                  </MenuRadioItem>
                ))}
              </MenuGroup>
            );
          })}
        </MenuRadioGroup>
      </div>
    </>
  );
}

const slotPick = (slot: AiSlot): AiPick => ({
  source: slot.source,
  model: slot.model.id,
  ...(slot.effort ? { effort: slot.effort } : {}),
});

/** One role: provider icon + model + reasoning badge on a quiet trigger, two-step picker in a popover. */
export function AiRolePicker(props: {
  readonly role: AiRole;
  readonly slot: AiSlot;
  readonly groups: readonly ModelGroup[];
  readonly onPick: (pick: AiPick) => void;
  readonly disabled?: boolean | undefined;
  readonly testId?: string | undefined;
  readonly defaultPick?: DefaultPick | null | undefined;
}) {
  const [open, setOpen] = useState(false);
  const family = resolveAiSourceFamily({
    family: props.slot.family,
    source: props.slot.source,
    label: props.slot.sourceLabel,
  });
  const { modelName, effortLabel } = splitModelLabelAndEffort(
    props.slot.model.label,
    props.slot.effort,
  );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <TextAction
            aria-label={`${AI_ROLE_FULL_LABEL[props.role]}: ${slotLine(props.slot)}`}
            className="min-w-0 max-w-full shrink text-right text-[0.8125rem] leading-snug text-foreground"
            data-testid={props.testId}
          />
        }
      >
        <AiSourceGlyph family={family} />
        <span className="min-w-0 truncate">{modelName}</span>
        {effortLabel ? (
          <span className="shrink-0 text-xs text-muted-foreground">{effortLabel}</span>
        ) : null}
        <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">
          · {shortGroupLabel(props.slot.sourceLabel)}
        </span>
        <ChevronDownIcon className="shrink-0 text-muted-foreground" />
      </PopoverTrigger>
      <PopoverPopup
        align="end"
        side="bottom"
        className="w-[min(27rem,calc(100vw-2rem))] p-0 *:data-[slot=popover-viewport]:p-0"
      >
        <TwoStepModelPicker
          groups={props.groups}
          value={slotPick(props.slot)}
          onPick={props.onPick}
          disabled={props.disabled}
          defaultPick={props.defaultPick}
          onDone={() => setOpen(false)}
        />
      </PopoverPopup>
    </Popover>
  );
}

/** The account's rows: who picked each one. */
const accountRowCaption = (slot: AiSlot) => (slot.auto ? "Picked by Uno" : "Set by you");

/**
 * The model routing rows: shared between Settings → AI and Bot Settings → Role & AI.
 */
export function AiSetupRows(props: {
  readonly setup: AiSetup;
  readonly groupsFor: (role: AiRole) => readonly ModelGroup[];
  readonly onPick: (role: AiRole, pick: AiPick) => void;
  readonly disabled?: boolean | undefined;
  readonly testIdPrefix: string;
  readonly caption?: ((role: AiRole) => string | null) | undefined;
  readonly defaultFor?: ((role: AiRole) => DefaultPick) | undefined;
  /** Which rows (all four by default; the account's Settings → AI: work and hard). */
  readonly roles?: readonly AiRole[] | undefined;
}) {
  const roles = props.roles ?? AI_ROLES;
  const captions = roles.map((role) =>
    props.caption ? props.caption(role) : accountRowCaption(props.setup[role]),
  );
  const even = captions.some((text) => text) && captions.some((text) => !text);
  return (
    <>
      {roles.map((role, index) => (
        <Fragment key={role}>
          {isTalkRole(role) && (index === 0 || !isTalkRole(roles[index - 1]!)) ? (
            <p
              className="px-5 pt-3 pb-0.5 text-xs text-muted-foreground"
              data-testid={`${props.testIdPrefix}-talk-heading`}
            >
              Talks to you
            </p>
          ) : null}
          <Uno2Row
            testId={`${props.testIdPrefix}-row-${role}`}
            title={AI_ROLE_LABEL[role]}
            description={captions[index]}
            wrapTrailing
            {...(even ? { className: "flex min-h-18 flex-col justify-center" } : {})}
            trailing={
              <AiRolePicker
                role={role}
                slot={props.setup[role]}
                groups={props.groupsFor(role)}
                onPick={(pick) => props.onPick(role, pick)}
                disabled={props.disabled}
                testId={`${props.testIdPrefix}-pick-${role}`}
                defaultPick={props.defaultFor?.(role)}
              />
            }
          />
        </Fragment>
      ))}
    </>
  );
}

/** Compact label under a message box: model name (plus reasoning when present), icon sits beside it. */
export function modelCaption(setup: Pick<AiSetup, "chat">): string {
  const { modelName, effortLabel } = splitModelLabelAndEffort(
    setup.chat.model.label,
    setup.chat.effort,
  );
  return effortLabel ? `${modelName} · ${effortLabel}` : modelName;
}

const COMPACT_ROLE_TAB_LABEL: Readonly<Record<AiRole, string>> = {
  chat: "Chat",
  quick: "Quick bar",
  work: "Work",
  hard: "Hard",
};

/**
 * Where the caption's popover opens: `below` the caption (Home), or `above`
 * the message box the caption sits under (a conversation).
 */
export type AiSetupMenuPlacement = "below" | "above-box";

/**
 * Compact icon + model line under a message box (`[Icon] Gemini 4 Neon · XHigh ▾`).
 * Opens one calm popover with role tabs and the two-step Model + Reasoning picker
 * (no nested cascading submenus).
 */
export function AiSetupMenu(props: {
  readonly setup: AiSetup;
  readonly groupsFor: (role: AiRole) => readonly ModelGroup[];
  readonly onPick: (role: AiRole, pick: AiPick) => void;
  /** A bot's menu: "Default" first in each role's list. */
  readonly defaultFor?: ((role: AiRole) => DefaultPick) | undefined;
  readonly disabled?: boolean | undefined;
  readonly footer?: ReactNode;
  readonly testId: string;
  readonly placement?: AiSetupMenuPlacement | undefined;
  /** The message box the caption sits under (`above-box`). */
  readonly box?: (() => Element | null) | undefined;
}) {
  const above = props.placement === "above-box";
  const [open, setOpen] = useState(false);
  const [role, setRole] = useState<AiRole>("chat");
  const chatFamily = resolveAiSourceFamily({
    family: props.setup.chat.family,
    source: props.setup.chat.source,
    label: props.setup.chat.sourceLabel,
  });
  const { modelName, effortLabel } = splitModelLabelAndEffort(
    props.setup.chat.model.label,
    props.setup.chat.effort,
  );
  const activeSlot = props.setup[role];

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setRole("chat");
      }}
    >
      <PopoverTrigger
        render={
          <TextAction
            className="max-w-full gap-1.5 text-xs font-normal text-muted-foreground hover:text-foreground"
            title={`In chat: ${slotLine(props.setup.chat)} — click to change model or reasoning`}
            data-testid={props.testId}
          />
        }
      >
        <AiSourceGlyph family={chatFamily} className="size-3.5" />
        <span className="truncate font-medium text-foreground/85">{modelName}</span>
        {effortLabel ? (
          <span className="shrink-0 text-2xs text-muted-foreground">{effortLabel}</span>
        ) : null}
        <ChevronDownIcon className="size-3 opacity-70" />
      </PopoverTrigger>
      <PopoverPopup
        align="start"
        side={above ? "top" : "bottom"}
        sideOffset={above ? 8 : 4}
        {...(above && props.box ? { anchor: props.box } : {})}
        className="w-[min(27rem,calc(100vw-2rem))] p-0 *:data-[slot=popover-viewport]:p-0"
      >
        <div
          className="flex items-center gap-1 border-b border-border/60 bg-muted/20 px-2 py-1.5"
          role="tablist"
          aria-label="Model role"
          data-testid={`${props.testId}-roles`}
        >
          {AI_ROLES.map((item) => {
            const active = role === item;
            return (
              <TextAction
                key={item}
                role="tab"
                aria-selected={active}
                onClick={() => setRole(item)}
                data-testid={`${props.testId}-${item}`}
                className={cn(
                  "px-2 py-1 text-2xs",
                  active
                    ? "bg-background font-medium text-foreground shadow-2xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {COMPACT_ROLE_TAB_LABEL[item]}
              </TextAction>
            );
          })}
        </div>
        <TwoStepModelPicker
          groups={props.groupsFor(role)}
          value={slotPick(activeSlot)}
          onPick={(pick) => props.onPick(role, pick)}
          disabled={props.disabled}
          defaultPick={props.defaultFor?.(role)}
          onDone={() => setOpen(false)}
        />
        {props.footer ? (
          <div className="border-t border-border/60 px-2 py-1.5">{props.footer}</div>
        ) : null}
      </PopoverPopup>
    </Popover>
  );
}

/** A bot row's "Default" item, from its setup hook. */
export function botDefaultPick(
  ai: ReturnType<typeof useBotAiSetup>,
  role: AiRole,
  run: (task: Promise<void>) => void,
): DefaultPick {
  return {
    model: ai.defaultLine(role),
    on: ai.isDefault(role),
    onPick: () => run(ai.resetToDefault(role)),
  };
}

/**
 * Under a bot's message box (Home and the bot's conversation): compact icon +
 * model + reasoning, changed right there and kept for the bot.
 */
export function BotModelLine(props: {
  readonly bot: BotProfile;
  /** Home: `below` (the default); a conversation: `above-box`. */
  readonly placement?: AiSetupMenuPlacement | undefined;
}) {
  const ai = useBotAiSetup(props.bot);
  const line = useRef<HTMLDivElement>(null);
  const run = (task: Promise<void>) =>
    void task.catch((error: unknown) =>
      toastManager.add({
        type: "error",
        title: "Not saved",
        description: modelSaveErrorText(error),
      }),
    );
  return (
    <div ref={line} className="flex min-h-5 items-center px-1 pt-1" data-testid="bot-model-line">
      <AiSetupMenu
        placement={props.placement ?? "below"}
        box={() => line.current?.previousElementSibling ?? line.current}
        setup={ai.setup}
        groupsFor={(role) => modelGroupsForRole(role, ai.account.plans)}
        onPick={(role, pick) => run(ai.pick(role, pick))}
        defaultFor={(role) => botDefaultPick(ai, role, run)}
        disabled={ai.pending}
        testId="home-bot-model"
      />
    </div>
  );
}

/**
 * A thread's model where it is written (Home's direct thread): the same
 * grouped list with provider icons.
 */
export function ModelSourcePicker(props: {
  readonly groups: readonly ModelGroup[];
  readonly value: AiPick | null;
  readonly line: string;
  /** What the button shows when room is short (`Opus 5.5 · Claude Max 20x`); the full line is its tooltip. */
  readonly shortLine?: string | null;
  readonly onPick: (pick: AiPick) => void;
  readonly testId: string;
  /** The picked model's level ("High"), shown after its name. */
  readonly effortWord?: string | null;
  /** Rows under the models: the picked model's effort. */
  readonly children?: ReactNode;
}) {
  const activeGroup = props.value
    ? props.groups.find((group) => group.source === props.value!.source)
    : undefined;
  const family = resolveAiSourceFamily({
    family: activeGroup?.family,
    source: activeGroup?.source ?? props.value?.source,
    label: activeGroup?.label ?? props.line,
  });
  return (
    <Menu>
      <MenuTrigger
        render={
          <TextAction
            className="h-8 min-w-0 shrink-[8] px-2 text-[0.8125rem] text-foreground"
            title={props.line}
            data-testid={props.testId}
          />
        }
      >
        <AiSourceGlyph family={family} />
        <span className="min-w-0 max-w-64 truncate">{props.shortLine ?? props.line}</span>
        {props.effortWord ? (
          <span className="max-w-24 shrink-0 truncate text-muted-foreground">
            {props.effortWord}
          </span>
        ) : null}
        <ChevronDownIcon className="text-muted-foreground" />
      </MenuTrigger>
      <MenuPopup align="start" side="top" className="min-w-60">
        <ModelGroupItems groups={props.groups} value={props.value} onPick={props.onPick} />
        {props.children}
      </MenuPopup>
    </Menu>
  );
}
