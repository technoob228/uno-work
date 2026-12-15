/**
 * AI connections and bots in Settings → Network → "Who uses what", and the
 * same picker for a subscription's ⋯ menu (Settings → AI) and a bot's
 * Advanced.
 *
 * What is real: an AI connection on a computer keeps its own exit in Uno
 * Work (`networkExitId`, 0.0.207+), the daemon pins it fail-closed — that is
 * what Uno Work's own chats and threads use. A bot's task on a computer does
 * not go through Uno Work: the console's gateway hands it to
 * `uno-harness-bridge` there, which knows only the plan kind. So a bot goes
 * online the way its computer does (in Uno cloud — through Uno). The bot's
 * own connection pick and its exit row wait behind `BOT_OWN_AI_CONNECTION`.
 *
 * @module components/uno2/NetworkConnectionRows
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { BotIcon, ChevronDownIcon, SparklesIcon } from "lucide-react";
import { type ReactNode, useMemo } from "react";

import { cn } from "../../lib/utils";
import { BOT_OWN_AI_CONNECTION } from "../../uno2/botRouting.logic";
import {
  type BotConnectionChoice,
  botConnectionChoices,
  type ConnectionExitOption,
  type ConnectionExitRow,
} from "../../uno2/connectionExits.logic";
import type { BotProfile, ConnectedComputer } from "../../uno2/types";
import { type ConnectionExits, useConnectionExits } from "../../uno2/useConnectionExits";
import { handIdForComputer, isInvisibleBaseHost } from "../../uno2/useUno2Computers";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";
import { botFaceText } from "./botProfile.logic";

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Save, and say so only when it didn't work. */
export function pickConnectionExit(
  exits: ConnectionExits,
  row: Pick<ConnectionExitRow, "instanceId" | "driver" | "value">,
  value: string,
): void {
  if (value === row.value) return;
  void exits
    .setExit(row, value)
    .catch((error: unknown) =>
      toastManager.add({ type: "error", title: "Exit not changed", description: errorText(error) }),
    );
}

export function ExitPicker(props: {
  readonly value: string;
  readonly valueLabel: string;
  readonly options: ReadonlyArray<ConnectionExitOption>;
  readonly disabled: boolean;
  readonly warn?: boolean;
  readonly label: string;
  readonly testId: string;
  readonly onPick: (value: string) => void;
}) {
  return (
    <Menu>
      <MenuTrigger
        disabled={props.disabled}
        data-testid={props.testId}
        aria-label={props.label}
        className={cn(
          "inline-flex h-7 max-w-56 shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-border bg-background px-2.5 text-xs font-medium transition-colors hover:bg-muted/50 disabled:opacity-50 data-[popup-open]:bg-muted/50",
          props.warn ? "text-warning-foreground" : "text-foreground",
        )}
      >
        <span className="truncate">{props.valueLabel}</span>
        <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
      </MenuTrigger>
      <MenuPopup align="end" side="bottom" className="min-w-52">
        <MenuRadioGroup value={props.value} onValueChange={(value) => props.onPick(String(value))}>
          {props.options.map((option) => (
            <MenuRadioItem key={option.value} value={option.value}>
              {option.label}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

function Row(props: {
  readonly icon: ReactNode;
  readonly name: string;
  readonly note: string | null;
  readonly testId: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex items-center gap-3 px-5 py-3" data-testid={props.testId}>
      <span className="grid size-6 shrink-0 place-items-center text-muted-foreground [&_svg]:size-4">
        {props.icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm text-foreground">{props.name}</span>
        {props.note ? (
          <span className="block truncate text-xs text-muted-foreground">{props.note}</span>
        ) : null}
      </span>
      {props.children}
    </div>
  );
}

/** The AI connections of the computer the Network screen talks to. */
export function AiConnectionExitRows(props: {
  readonly exits: ConnectionExits;
  readonly computerName: string;
}) {
  const { exits } = props;
  return (
    <>
      {exits.rows.map((row) => (
        <Row
          key={row.instanceId}
          icon={<SparklesIcon />}
          name={row.name}
          note={
            row.state === "missing"
              ? "Its exit is gone, so it's paused. Pick another one."
              : `AI on ${props.computerName}`
          }
          testId={`network-ai-${row.instanceId}`}
        >
          <ExitPicker
            value={row.value}
            valueLabel={row.valueLabel}
            options={exits.options}
            disabled={!exits.canChange || exits.pending}
            warn={row.state === "missing"}
            label={`Exit for ${row.name}`}
            testId={`network-ai-pick-${row.instanceId}`}
            onPick={(value) => pickConnectionExit(exits, row, value)}
          />
        </Row>
      ))}
    </>
  );
}

/** The computer a bot works on (its default hand), when it's one of the person's. */
export function botComputer(
  bot: Pick<BotProfile, "default_hand">,
  computers: ReadonlyArray<ConnectedComputer>,
): ConnectedComputer | null {
  const hand = bot.default_hand?.trim();
  if (!hand?.startsWith("computer:")) return null;
  // The account's service machine is Uno cloud, not a computer to show.
  return (
    computers.find(
      (computer) => handIdForComputer(computer) === hand && !isInvisibleBaseHost(computer),
    ) ?? null
  );
}

/**
 * A bot's AI exit on its computer: the connection it runs on there (its own
 * pick, else the default one for its harness). `rows` empty — the bot works
 * in Uno cloud, or the computer isn't connected.
 */
export function useBotConnectionExit(
  bot: Pick<BotProfile, "default_hand" | "routing_rules">,
  computers: ReadonlyArray<ConnectedComputer>,
): {
  readonly computer: ConnectedComputer | null;
  readonly exits: ConnectionExits;
  readonly choices: ReadonlyArray<BotConnectionChoice>;
  readonly rows: ReadonlyArray<ConnectionExitRow>;
} {
  const computer = botComputer(bot, computers);
  const environmentId = (computer?.environmentId ?? null) as EnvironmentId | null;
  const exits = useConnectionExits(environmentId);
  const choices = useMemo(
    () => (computer ? botConnectionChoices(bot.routing_rules, exits.rows) : []),
    [computer, bot.routing_rules, exits.rows],
  );
  const rows = useMemo(
    () => choices.flatMap((choice) => (choice.selected ? [choice.selected] : [])),
    [choices],
  );
  return { computer, exits, choices, rows };
}

/**
 * A bot as it goes online today (`BOT_OWN_AI_CONNECTION` off): its tasks on
 * a computer run there and go out the way that computer does; in Uno cloud,
 * through Uno. Nothing to pick on the bot's row.
 */
function BotComputerExitRow(props: {
  readonly bot: BotProfile;
  readonly computers: ReadonlyArray<ConnectedComputer>;
}) {
  const { bot } = props;
  const computer = botComputer(bot, props.computers);
  const name = `${botFaceText(bot) ? `${botFaceText(bot)} ` : ""}${bot.name}`;
  return (
    <Row
      icon={<BotIcon />}
      name={name}
      note={computer ? `Works on ${computer.name}` : "Works in Uno cloud"}
      testId={`network-bot-${bot.id}`}
    >
      <span className="shrink-0 text-xs text-muted-foreground">
        {computer ? `Same as ${computer.name}` : "Through Uno"}
      </span>
    </Row>
  );
}

function BotExitRow(props: {
  readonly bot: BotProfile;
  readonly computers: ReadonlyArray<ConnectedComputer>;
}) {
  if (!BOT_OWN_AI_CONNECTION) return <BotComputerExitRow {...props} />;
  return <BotConnectionExitRow {...props} />;
}

function BotConnectionExitRow(props: {
  readonly bot: BotProfile;
  readonly computers: ReadonlyArray<ConnectedComputer>;
}) {
  const { bot } = props;
  const { computer, exits, choices, rows } = useBotConnectionExit(bot, props.computers);
  const main = rows[0] ?? null;
  const name = `${botFaceText(bot) ? `${botFaceText(bot)} ` : ""}${bot.name}`;
  if (computer && choices.some((choice) => choice.missing)) {
    return (
      <Row
        icon={<BotIcon />}
        name={name}
        note={`Its AI plan is gone from ${computer.name}. Pick another in its settings.`}
        testId={`network-bot-${bot.id}`}
      >
        <span className="shrink-0 text-xs text-warning-foreground">Plan removed</span>
      </Row>
    );
  }
  if (!computer || !main) {
    return (
      <Row icon={<BotIcon />} name={name} note={null} testId={`network-bot-${bot.id}`}>
        <span className="shrink-0 text-xs text-muted-foreground">
          {computer ? `Same as ${computer.name}` : "Automatic"}
        </span>
      </Row>
    );
  }
  return (
    <Row
      icon={<BotIcon />}
      name={name}
      note={`Uses ${main.name} on ${computer.name} — changes it there too`}
      testId={`network-bot-${bot.id}`}
    >
      <ExitPicker
        value={main.value}
        valueLabel={main.valueLabel}
        options={exits.options}
        disabled={!exits.canChange || exits.pending}
        warn={main.state === "missing"}
        label={`Exit for ${bot.name}`}
        testId={`network-bot-pick-${bot.id}`}
        onPick={(value) => pickConnectionExit(exits, main, value)}
      />
    </Row>
  );
}

export function BotExitRows(props: {
  readonly bots: ReadonlyArray<BotProfile>;
  readonly computers: ReadonlyArray<ConnectedComputer>;
}) {
  return (
    <>
      {props.bots.map((bot) => (
        <BotExitRow key={bot.id} bot={bot} computers={props.computers} />
      ))}
    </>
  );
}
