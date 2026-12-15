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
import { type ReactNode, useRef } from "react";

import {
  AI_ROLE_LABEL,
  AI_ROLES,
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
import { toastManager } from "../ui/toast";
import { TextAction, Uno2Row } from "./uno2Layout";

/**
 * Why "Talks to you" lists Uno AI only: the bot service sends the
 * conversation to the Uno AI router, never through a person's plan (see
 * `aiSetup.logic`). One quiet line under the list, so a missing plan isn't a
 * mystery.
 */
export const CHAT_ROLE_NOTE = "Plans do the work; talking runs on Uno AI";

/** The quiet line under a role's list, when there is one. */
function RoleNote(props: { readonly role: AiRole }) {
  if (props.role !== "chat") return null;
  return (
    <>
      <MenuSeparator />
      <p
        className="max-w-56 px-2 pt-1 pb-1.5 text-xs text-balance text-muted-foreground"
        data-testid="ai-model-chat-note"
      >
        {CHAT_ROLE_NOTE}
      </p>
    </>
  );
}

/**
 * A bot row's first item: the account's model (Settings → AI). Ticked while
 * the row follows the account; a pick below gives the row the bot's own.
 */
export interface DefaultPick {
  /** The account's model for the role (`Opus 5.5`). */
  readonly model: string;
  readonly on: boolean;
  readonly onPick: () => void;
}

const DEFAULT_VALUE = "default";

/** The grouped list: "Default" first (a bot's row), a radio per model, a label per source. */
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
      {props.groups.map((group, index) => (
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
  return (
    <Menu>
      <MenuTrigger
        render={
          <TextAction
            aria-label={`${AI_ROLE_LABEL[props.role]}: ${slotLine(props.slot)}`}
            className="max-w-72 text-[0.8125rem] text-foreground"
            data-testid={props.testId}
          />
        }
      >
        <span className="truncate">{slotLine(props.slot)}</span>
        <ChevronDownIcon className="text-muted-foreground" />
      </MenuTrigger>
      <MenuPopup align="end" side="bottom" className="min-w-60">
        <ModelGroupItems
          groups={props.groups}
          value={slotPick(props.slot)}
          onPick={props.onPick}
          disabled={props.disabled}
          defaultPick={props.defaultPick}
        />
        <RoleNote role={props.role} />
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
}) {
  const captions = AI_ROLES.map((role) =>
    props.caption ? props.caption(role) : accountRowCaption(props.setup[role]),
  );
  // Some rows with a caption, some without: the same height for all three.
  const even = captions.some((text) => text) && captions.some((text) => !text);
  return (
    <>
      {AI_ROLES.map((role, index) => (
        <Uno2Row
          key={role}
          testId={`${props.testIdPrefix}-row-${role}`}
          title={AI_ROLE_LABEL[role]}
          description={captions[index]}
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
                <span className="text-xs text-muted-foreground">{AI_ROLE_LABEL[role]}</span>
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
              <RoleNote role={role} />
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
    model: ai.account.setup[role].model.label,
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
        description: error instanceof Error ? error.message : String(error),
      }),
    );
  return (
    <div ref={line} className="flex px-1 pt-1" data-testid="bot-model-line">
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
