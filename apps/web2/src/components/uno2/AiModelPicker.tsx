/**
 * The one model picker of Work 2.0 — back to the simple original layout, with
 * provider logos, deduplicated model names, and a separate Reasoning selector
 * tucked cleanly at the bottom of the model menu:
 *
 * - {@link AiRolePicker}: one clean `[Logo] Model · Effort ▾` trigger opening
 *   the single-column model list + Reasoning strip (Settings → AI, Bot Settings,
 *   Onboarding);
 * - {@link AiSetupMenu}: one clean `[Logo] Model · Effort ▾` trigger under a
 *   bot's message box opening the 4-row role menu (`In chat`, `In quick bar`,
 *   `Does the work`, `Hard problems`), each row with a clean hover submenu;
 * - {@link AiSetupRows}: the routing rows in Settings → AI and Bot Settings.
 *
 * @module components/uno2/AiModelPicker
 */
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { Fragment, type ReactNode, useMemo, useRef, useState } from "react";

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
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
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

/** Keep each provider group crisp by default; older models fold under "Older models". */
const PRIMARY_MODELS_PER_GROUP = 3;

/** Compact provider logo shown on triggers, role rows, and group headers. */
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

/** Kept exported for callers/tests that filter model groups by query words. */
export const MODEL_SEARCH_FROM = 10;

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

/** Strip noisy "(personal)" suffix from plan and default captions. */
function cleanPlanText(label: string): string {
  return label.replace(/\s*\(personal\)/gi, "").trim();
}

/** Short label inside the compact horizontal Reasoning pill strip. */
function shortEffortLabel(label: string): string {
  if (/^medium$/i.test(label)) return "Med";
  return label;
}

function entryMatchesModelId(entry: BaseModelEntry, modelId: string): boolean {
  if (entry.defaultModelId === modelId) return true;
  return entry.variants.some((variant) => variant.modelId === modelId);
}

function activeVariantKeyOf(entry: BaseModelEntry, modelId: string): string | null {
  return entry.variants.find((variant) => variant.modelId === modelId)?.key ?? null;
}

const slotPick = (slot: AiSlot): AiPick => ({
  source: slot.source,
  model: slot.model.id,
  ...(slot.effort ? { effort: slot.effort } : {}),
});

/**
 * Simple single-column model list + separate Reasoning strip at the bottom:
 * shared by `AiRolePicker` (Settings / Bot Settings / Onboarding) and each role
 * submenu inside `AiSetupMenu` (under the bot message box).
 */
function SimpleModelMenuContent(props: {
  readonly groups: readonly ModelGroup[];
  readonly value: AiPick | null;
  readonly onPick: (pick: AiPick) => void;
  readonly onClose?: () => void;
  readonly disabled?: boolean | undefined;
  readonly defaultPick?: DefaultPick | null | undefined;
}) {
  const { defaultPick } = props;
  const [showMore, setShowMore] = useState(false);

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

  // Show top current models per plan by default, keeping any picked older model visible.
  const { visibleGroups, hiddenCount } = useMemo(() => {
    let hidden = 0;
    const list = groupedAll.map((item) => {
      if (showMore || item.entries.length <= PRIMARY_MODELS_PER_GROUP) {
        return item;
      }
      const primary = item.entries.slice(0, PRIMARY_MODELS_PER_GROUP);
      const rest = item.entries.slice(PRIMARY_MODELS_PER_GROUP);
      const selectedInRest =
        !isDefaultActive && props.value?.source === item.group.source
          ? rest.find((entry) => entryMatchesModelId(entry, props.value!.model))
          : undefined;
      const entries = selectedInRest ? [...primary, selectedInRest] : primary;
      hidden += item.entries.length - entries.length;
      return { ...item, entries };
    });
    return { visibleGroups: list, hiddenCount: hidden };
  }, [groupedAll, isDefaultActive, props.value, showMore]);

  const pickBaseModel = (source: string, entry: BaseModelEntry) => {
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
    props.onClose?.();
  };

  // Separate Reasoning selector at the bottom for non-Uno plans (variant-backed or rule-effort).
  const showReasoning =
    selectedMatch !== null &&
    props.value !== null &&
    (selectedMatch.entry.variants.length > 1 || selectedMatch.family !== "uno");
  const hasVariants = (selectedMatch?.entry.variants.length ?? 0) > 1;

  return (
    <>
      <div className="max-h-[min(24rem,56vh)] overflow-y-auto">
        {defaultPick ? (
          <>
            <MenuItem
              disabled={props.disabled === true}
              onClick={() => {
                defaultPick.onPick();
                props.onClose?.();
              }}
              data-testid="ai-model-default"
              className="flex items-center justify-between gap-2 text-xs"
            >
              <span className="min-w-0 truncate">Default · {cleanPlanText(defaultPick.model)}</span>
              {isDefaultActive ? <CheckIcon className="size-3.5 shrink-0 text-primary" /> : null}
            </MenuItem>
            <MenuSeparator />
          </>
        ) : null}

        {visibleGroups.map(({ group, family, entries }, index) => (
          <MenuGroup key={group.source}>
            {index > 0 ? <MenuSeparator /> : null}
            <MenuGroupLabel className="flex items-center gap-1.5 text-2xs font-medium text-muted-foreground">
              <AiSourceGlyph family={family} className="size-3" />
              <span className="truncate">{cleanPlanText(group.label)}</span>
              {(group.unavailable ?? group.note) ? (
                <span className="font-normal text-muted-foreground/80">
                  · {group.unavailable ?? group.note}
                </span>
              ) : null}
            </MenuGroupLabel>
            {entries.map((entry) => {
              const selected =
                !isDefaultActive &&
                props.value?.source === group.source &&
                entryMatchesModelId(entry, props.value.model);
              return (
                <MenuItem
                  key={`${group.source}|${entry.baseKey}`}
                  disabled={props.disabled === true || group.unavailable !== null}
                  onClick={() => pickBaseModel(group.source, entry)}
                  data-selected={selected ? "true" : undefined}
                  data-testid={`ai-model-${group.source}-${entry.defaultModelId || "default"}`}
                  className="flex items-center justify-between gap-2 text-[0.8125rem]"
                >
                  <span className="min-w-0 truncate">{entry.label}</span>
                  {selected ? <CheckIcon className="size-3.5 shrink-0 text-primary" /> : null}
                </MenuItem>
              );
            })}
          </MenuGroup>
        ))}

        {hiddenCount > 0 ? (
          <>
            <MenuSeparator />
            <MenuItem
              closeOnClick={false}
              onClick={() => setShowMore(true)}
              data-testid="ai-model-show-more"
              className="text-xs text-muted-foreground"
            >
              Older models ({hiddenCount})…
            </MenuItem>
          </>
        ) : null}
      </div>

      {showReasoning && selectedMatch && props.value ? (
        <>
          <MenuSeparator />
          <div className="px-2 py-1.5" data-testid="ai-model-reasoning">
            <div className="mb-1 flex items-center justify-between text-2xs font-medium text-muted-foreground">
              <span>Reasoning</span>
              <span className="truncate font-normal opacity-80">{selectedMatch.entry.label}</span>
            </div>
            <div
              role="radiogroup"
              aria-label="Reasoning"
              className="flex items-center gap-0.5 rounded-md bg-muted/60 p-0.5"
            >
              {hasVariants ? (
                selectedMatch.entry.variants.map((variant) => {
                  const active = props.value?.model === variant.modelId;
                  return (
                    <button
                      key={variant.key}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      disabled={props.disabled === true}
                      data-testid={`ai-reasoning-${variant.key}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        props.onPick({
                          source: selectedMatch.group.source,
                          model: variant.modelId,
                        });
                        props.onClose?.();
                      }}
                      className={cn(
                        "flex-1 cursor-pointer rounded-[5px] px-1.5 py-1 text-center text-2xs leading-none transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                        active
                          ? "bg-background font-medium text-foreground shadow-2xs"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {shortEffortLabel(variant.label)}
                    </button>
                  );
                })
              ) : (
                <>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={!activeRuleEffort}
                    disabled={props.disabled === true}
                    data-testid="ai-reasoning-auto"
                    onClick={(event) => {
                      event.stopPropagation();
                      props.onPick({
                        source: selectedMatch.group.source,
                        model: props.value!.model,
                      });
                      props.onClose?.();
                    }}
                    className={cn(
                      "flex-1 cursor-pointer rounded-[5px] px-1.5 py-1 text-center text-2xs leading-none transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                      !activeRuleEffort
                        ? "bg-background font-medium text-foreground shadow-2xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    Auto
                  </button>
                  {RULE_EFFORT_OPTIONS.map((opt) => {
                    const active = activeRuleEffort === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        disabled={props.disabled === true}
                        data-testid={`ai-reasoning-${opt.value}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          props.onPick({
                            source: selectedMatch.group.source,
                            model: props.value!.model,
                            effort: opt.value,
                          });
                          props.onClose?.();
                        }}
                        className={cn(
                          "flex-1 cursor-pointer rounded-[5px] px-1.5 py-1 text-center text-2xs leading-none transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                          active
                            ? "bg-background font-medium text-foreground shadow-2xs"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {shortEffortLabel(opt.label)}
                      </button>
                    );
                  })}
                </>
              )}
            </div>
          </div>
        </>
      ) : null}
    </>
  );
}

/**
 * Menu-compatible grouped list (kept for `ModelSourcePicker` on direct threads),
 * showing provider logos and clean model labels.
 */
export function ModelGroupItems(props: {
  readonly groups: readonly ModelGroup[];
  readonly value: AiPick | null;
  readonly onPick: (pick: AiPick) => void;
  readonly disabled?: boolean | undefined;
  readonly defaultPick?: DefaultPick | null | undefined;
}) {
  const { defaultPick } = props;
  const value = defaultPick?.on ? DEFAULT_VALUE : props.value ? pickValue(props.value) : "";
  return (
    <div className="max-h-[min(22rem,50vh)] overflow-y-auto">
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
              Default · {cleanPlanText(defaultPick.model)}
            </MenuRadioItem>
            <MenuSeparator />
          </>
        ) : null}
        {props.groups.map((group, index) => {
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
                <span>{cleanPlanText(group.label)}</span>
                {(group.unavailable ?? group.note) ? (
                  <span className="font-normal text-muted-foreground">
                    {" "}
                    · {group.unavailable ?? group.note}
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
  );
}

/** One role: single clean `[Logo] Model · Effort ▾` trigger + simple model & reasoning menu. */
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
  const currentPick = slotPick(props.slot);

  return (
    <Menu open={open} onOpenChange={setOpen}>
      <MenuTrigger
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
          <span className="shrink-0 text-xs text-muted-foreground">· {effortLabel}</span>
        ) : null}
        <ChevronDownIcon className="shrink-0 text-muted-foreground" />
      </MenuTrigger>
      <MenuPopup align="end" side="bottom" className="w-64">
        <SimpleModelMenuContent
          groups={props.groups}
          value={currentPick}
          onPick={props.onPick}
          onClose={() => setOpen(false)}
          disabled={props.disabled}
          defaultPick={props.defaultPick}
        />
      </MenuPopup>
    </Menu>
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

/** Compact label under a message box: model name (plus reasoning when present), logo sits beside it. */
export function modelCaption(setup: Pick<AiSetup, "chat">): string {
  const { modelName, effortLabel } = splitModelLabelAndEffort(
    setup.chat.model.label,
    setup.chat.effort,
  );
  return effortLabel ? `${modelName} · ${effortLabel}` : modelName;
}

/**
 * Where the caption's menu opens: `below` the caption (Home), or `above`
 * the message box the caption sits under (a conversation).
 */
export type AiSetupMenuPlacement = "below" | "above-box";

/**
 * Under a bot's message box: one clean trigger (`[Logo] Model · Effort ▾`)
 * opening the original 4-row role menu (`In chat`, `In quick bar`, `Does the
 * work`, `Hard problems`), each row with a simple hover submenu (provider
 * logos, deduplicated top models, and separate Reasoning strip).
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
  const [open, setOpen] = useState(false);
  const above = props.placement === "above-box";
  const chatSlot = props.setup.chat;
  const chatFamily = resolveAiSourceFamily({
    family: chatSlot.family,
    source: chatSlot.source,
    label: chatSlot.sourceLabel,
  });
  const { modelName, effortLabel } = splitModelLabelAndEffort(
    chatSlot.model.label,
    chatSlot.effort,
  );

  return (
    <Menu open={open} onOpenChange={setOpen}>
      <MenuTrigger
        render={
          <TextAction
            className="max-w-full gap-1.5 text-xs font-normal text-muted-foreground hover:text-foreground"
            title={`${slotLine(chatSlot)} — change models`}
            data-testid={props.testId}
          />
        }
      >
        <AiSourceGlyph family={chatFamily} className="size-3.5" />
        <span className="truncate font-medium text-foreground/85">{modelName}</span>
        {effortLabel ? (
          <span className="shrink-0 text-muted-foreground">· {effortLabel}</span>
        ) : null}
        <ChevronDownIcon className="size-3 opacity-65" />
      </MenuTrigger>
      <MenuPopup
        align="start"
        side={above ? "top" : "bottom"}
        sideOffset={above ? 8 : 4}
        {...(above && props.box ? { anchor: props.box } : {})}
        className="w-52"
      >
        {AI_ROLES.map((role) => {
          const slot = props.setup[role];
          const family = resolveAiSourceFamily({
            family: slot.family,
            source: slot.source,
            label: slot.sourceLabel,
          });
          const split = splitModelLabelAndEffort(slot.model.label, slot.effort);
          return (
            <MenuSub key={role}>
              <MenuSubTrigger data-testid={`${props.testId}-${role}`} className="py-1.5">
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-2xs leading-tight text-muted-foreground">
                    {AI_ROLE_LABEL[role]}
                  </span>
                  <span className="flex min-w-0 items-center gap-1.5 text-[0.8125rem] leading-tight text-foreground">
                    <AiSourceGlyph family={family} className="size-3.5" />
                    <span className="min-w-0 truncate">{split.modelName}</span>
                    {split.effortLabel ? (
                      <span className="shrink-0 text-xs text-muted-foreground">
                        · {split.effortLabel}
                      </span>
                    ) : null}
                  </span>
                </span>
              </MenuSubTrigger>
              <MenuSubPopup className="w-64">
                <SimpleModelMenuContent
                  groups={props.groupsFor(role)}
                  value={slotPick(slot)}
                  onPick={(pick) => props.onPick(role, pick)}
                  onClose={() => setOpen(false)}
                  disabled={props.disabled}
                  defaultPick={props.defaultFor?.(role)}
                />
              </MenuSubPopup>
            </MenuSub>
          );
        })}
        {props.footer}
      </MenuPopup>
    </Menu>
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
 * Under a bot's message box (Home and the bot's conversation): one quiet
 * `[Logo] Model · Effort ▾` trigger opening the 4-row role menu.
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
        box={() =>
          line.current?.previousElementSibling ??
          line.current?.parentElement?.previousElementSibling ??
          line.current
        }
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
 * grouped list with provider logos.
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
