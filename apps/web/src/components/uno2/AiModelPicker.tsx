/**
 * The one model picker of Work 2.0 (Misha 14.12: "я выбираю модель, но не
 * понимаю, откуда я её выбираю"): models grouped by where they come from —
 * each AI plan with its account name, and Uno AI — in a menu that opens in
 * place. Three ways to show it, one list inside:
 *
 * - {@link AiRolePicker}: one role's pick (a row of "How Uno uses them");
 * - {@link AiSetupMenu}: one small line under a message box — "Talking to
 *   you · Opus 5.5" (Misha 15.12: "не надо писать здесь слишком много") — and
 *   in its menu all three rows with model and plan, each changed right there;
 * - {@link AiSetupRows}: the three rows Chatting / Doing the work / Hard
 *   problems — the only routing editor in the product (the account's in
 *   Settings → AI, a bot's in its settings).
 *
 * A bot's row menu starts with "Default · <the account's model>" (Misha
 * 15.12: no separate "Same as account" anywhere): the one way back to what
 * Settings → AI says.
 *
 * @module components/uno2/AiModelPicker
 */
import { ChevronDownIcon } from "lucide-react";
import { Fragment, type ReactNode, useRef, useState } from "react";

import {
  AI_ROLE_FULL_LABEL,
  AI_ROLE_LABEL,
  AI_ROLES,
  isTalkRole,
  type AiPick,
  type AiRole,
  type AiSetup,
  type AiSlot,
  type ModelGroup,
  modelGroupsForRole,
  parsePickValue,
  pickValue,
  slotLine,
} from "../../uno2/aiSetup.logic";
import type { BotProfile } from "../../uno2/types";
import { useBotAiSetup } from "../../uno2/useAiSetup";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import { Input } from "../ui/input";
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

/** Short display chip for a provider group ("Claude Max 20x (personal)" -> "Claude", "Antigravity (personal)" -> "Antigravity"). */
function shortGroupLabel(label: string): string {
  const clean = label.replace(/\s*\([^)]*\)\s*$/, "").trim();
  if (/^claude\b/i.test(clean)) return "Claude";
  if (/^chatgpt\b/i.test(clean)) return "ChatGPT";
  if (/^antigravity\b/i.test(clean)) return "Antigravity";
  if (/^uno ai\b/i.test(clean)) return "Uno AI";
  return clean.split(/\s+/).slice(0, 2).join(" ");
}

/**
 * The grouped list: "Default" first (a bot's row), a radio per model, a label
 * per source; a long one gets a search field + one-click source jump pills and
 * scrolls inside the menu, so the menu never runs past the window.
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
            // Typing is for the field, not the menu's type-to-jump.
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
          {groups.map((group, index) => (
            <MenuGroup key={group.source}>
              {index > 0 ? <MenuSeparator /> : null}
              <MenuGroupLabel>
                {group.label}
                {group.unavailable ? (
                  <span className="font-normal text-muted-foreground"> · {group.unavailable}</span>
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
          ))}
        </MenuRadioGroup>
      </div>
    </>
  );
}

const slotPick = (slot: AiSlot): AiPick => ({ source: slot.source, model: slot.model.id });

/** One role: its model and source on a quiet trigger, the grouped list in a menu. */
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
        <span className="min-w-0 break-words whitespace-normal text-right">
          {slotLine(props.slot)}
        </span>
        <ChevronDownIcon className="shrink-0 text-muted-foreground" />
      </MenuTrigger>
      <MenuPopup align="end" side="bottom" className="min-w-60">
        <ModelGroupItems
          groups={props.groups}
          value={slotPick(props.slot)}
          onPick={(pick) => {
            props.onPick(pick);
            setOpen(false);
          }}
          disabled={props.disabled}
          defaultPick={
            props.defaultPick
              ? {
                  ...props.defaultPick,
                  onPick: () => {
                    props.defaultPick?.onPick();
                    setOpen(false);
                  },
                }
              : props.defaultPick
          }
        />
      </MenuPopup>
    </Menu>
  );
}

/** The account's rows: who picked each one. */
const accountRowCaption = (slot: AiSlot) => (slot.auto ? "Picked by Uno" : "Set by you");

/**
 * The three rows: the only place a setup is edited. `caption` is the quiet
 * line under a row's title (null — none); by default, who picked it. A bot's
 * rows pass `defaultFor` — "Default" first in each row's menu.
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
  // Some rows with a caption, some without: the same height for all.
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

/** The caption under a message box: who answers in it, by model only. */
export function modelCaption(setup: Pick<AiSetup, "chat">): string {
  return `Talking to you · ${setup.chat.model.label}`;
}

/**
 * Where the caption's menu opens: `below` the caption (Home — the box and
 * the bots above stay in view), or `above` the message box the caption sits
 * under (a conversation, whose box is at the bottom of the screen — the menu
 * covers the history, never the box).
 */
export type AiSetupMenuPlacement = "below" | "above-box";

/**
 * The caption under a message box ("Talking to you · Opus 5.5"). A click
 * opens the three rows — Talks to you, Does the work, Hard problems, each
 * with its model and plan — and a pick applies at once.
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
  return (
    <Menu>
      <MenuTrigger
        render={
          <TextAction
            className="max-w-full text-2xs font-normal text-muted-foreground/80"
            title={`${slotLine(props.setup.chat)} — change the models here`}
            data-testid={props.testId}
          />
        }
      >
        <span className="truncate">{modelCaption(props.setup)}</span>
        <ChevronDownIcon className="opacity-70" />
      </MenuTrigger>
      <MenuPopup
        align="start"
        side={above ? "top" : "bottom"}
        sideOffset={above ? 8 : 4}
        {...(above && props.box ? { anchor: props.box } : {})}
        className="min-w-64"
      >
        {AI_ROLES.map((role) => (
          <MenuSub key={role}>
            <MenuSubTrigger data-testid={`${props.testId}-${role}`}>
              <span className="flex min-w-0 flex-col">
                <span className="text-xs text-muted-foreground">{AI_ROLE_FULL_LABEL[role]}</span>
                <span className="truncate">{slotLine(props.setup[role])}</span>
              </span>
            </MenuSubTrigger>
            <MenuSubPopup className="min-w-60">
              <ModelGroupItems
                groups={props.groupsFor(role)}
                value={slotPick(props.setup[role])}
                onPick={(pick) => props.onPick(role, pick)}
                disabled={props.disabled}
                defaultPick={props.defaultFor?.(role)}
              />
            </MenuSubPopup>
          </MenuSub>
        ))}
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
 * Under a bot's message box (Home and the bot's conversation): what it runs
 * on, changed right there and kept for the bot (Misha 14.12: "должен менять
 * её сразу, и этот выбор должен сохраняться").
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
        // The message box is the element right before the line.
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
 * grouped list, each source by its plan and account.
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
