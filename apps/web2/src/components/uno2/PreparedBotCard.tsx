/**
 * The card of a bot that another bot has prepared: what it will be and everything it will reach, then Create.
 * The app draws all of it and creates the bot itself (`preparedBot.logic.ts`); the conversation only gets
 * the answer. Works wherever the conversation is shown: the bot's chat and the Quick Bar.
 *
 * @module components/uno2/PreparedBotCard
 */
import { useQueryClient } from "@tanstack/react-query";
import { CheckIcon } from "lucide-react";
import { Fragment, useRef, useState } from "react";

import { type AiRole, botRulesFromSetup, isTalkRole } from "../../uno2/aiSetup.logic";
import { getSharedFluidBotsClient } from "../../uno2/fluidBotsClient";
import type { BotChoiceCard, BotChoiceOption } from "../../uno2/types";
import { useAccountAiSetup } from "../../uno2/useAiSetup";
import { uno2QueryKeys, useBotMutations, useFluidBots } from "../../uno2/useUno2Data";
import { useWorkComputersPolicy } from "../../uno2/workComputersPolicy";
import { useCloudProjects } from "../files2/useCloudProjects";
import { newBotAvatar } from "./botProfile.logic";
import {
  botNamed,
  CARD_TEXT,
  CREATE_BOT_CARD,
  type CreateProblem,
  createInputOf,
  createProblem,
  type PreparedBot,
  projectsOf,
} from "./preparedBot.logic";
import { OwnComputersChoice, useWaitedEnough } from "./OwnComputersChoice";
import { PrimaryButton, QuietButton, TextAction } from "./uno2Layout";

const NONE_OFF: ReadonlySet<string> = new Set();

export function PreparedBotCard(props: {
  readonly card: BotChoiceCard;
  readonly bot: PreparedBot;
  /** Tells the conversation what was pressed; the bot is already created by then. */
  readonly onAnswer: (card: BotChoiceCard, option: BotChoiceOption) => Promise<void>;
  readonly onOpenBot?: ((botId: string) => void) | undefined;
}) {
  const { card, bot } = props;
  const text = CARD_TEXT[bot.lang];
  const queryClient = useQueryClient();
  const { createBot } = useBotMutations();
  const { bots, isPending: botsPending } = useFluidBots();
  const accountAi = useAccountAiSetup();
  const cloud = useCloudProjects();
  const own = useWorkComputersPolicy();
  const [busy, setBusy] = useState(false);
  // The state of a press is set after this click is over; two clicks in one frame see the ref.
  const pressed = useRef(false);
  const [problem, setProblem] = useState<CreateProblem | null>(null);
  const [createdId, setCreatedId] = useState<string | null>(null);
  const [answered, setAnswered] = useState<string | null>(null);
  const [shown, setShown] = useState(false);

  const projects = projectsOf(bot, cloud.projects);
  // A busy account answers for up to two minutes; the card doesn't hold Create that long.
  const waitingProjects = cloud.isPending && bot.askedProjects.length > 0;
  const waitedEnough = useWaitedEnough(waitingProjects || own.isLoading);
  const checkingProjects = waitingProjects && !waitedEnough;
  const checkingComputers = own.isLoading && !waitedEnough;
  const [off, setOff] = useState(NONE_OFF);
  const selected = card.selected ?? answered;
  const there = botNamed(bots, bot.name);
  const openId = createdId ?? there?.id ?? null;

  // The app's own words go back, and never into a task: the card's own options are not used at all.
  const answer = async (value: string, label: string) => {
    const { task_id: _task, ...plain } = card;
    await props.onAnswer(plain, { value, label });
  };

  const create = async () => {
    if (pressed.current) return;
    pressed.current = true;
    setBusy(true);
    setProblem(null);
    const readBots = () => getSharedFluidBotsClient().listBots();
    try {
      // The list on screen may be old: the bot could be made a moment ago in another window.
      const now = await readBots();
      queryClient.setQueryData(uno2QueryKeys.bots, now);
      if (botNamed(now, bot.name)) return;
      const made = await createBot.mutateAsync(
        createInputOf(
          card,
          bot,
          projects,
          {
            emoji: newBotAvatar(Math.random, now),
            // As New bot does: the account's work rows; talking stays on Default.
            routing_rules: botRulesFromSetup(accountAi.setup, accountAi.plans, {
              followsAccount: true,
            }).filter((rule) => !isTalkRole(rule.task_type as AiRole)),
          },
          own.computers.filter((computer) => !off.has(computer.id)),
        ),
      );
      setCreatedId(made.id);
      // The bot is there whatever happens to this line; it only closes the card in the conversation.
      await answer(CREATE_BOT_CARD, text.create).catch(() => undefined);
      props.onOpenBot?.(made.id);
    } catch (error) {
      setProblem(createProblem(error));
      // Only the answer may have been lost: then the bot is in the list, and the card says so.
      const now = await readBots().catch(() => null);
      if (now) queryClient.setQueryData(uno2QueryKeys.bots, now);
      const made = now ? botNamed(now, bot.name) : undefined;
      if (made) setCreatedId(made.id);
    } finally {
      pressed.current = false;
      setBusy(false);
    }
  };

  const decline = async () => {
    if (pressed.current) return;
    pressed.current = true;
    setBusy(true);
    setAnswered("cancel");
    try {
      await answer("cancel", text.decline);
    } catch {
      setAnswered(null);
    } finally {
      pressed.current = false;
      setBusy(false);
    }
  };

  if (openId !== null || card.closed === true || (selected !== null && !shown)) {
    const line =
      openId === null
        ? text.notCreated(bot.name)
        : createdId !== null || selected === CREATE_BOT_CARD
          ? text.created(bot.name)
          : text.exists(bot.name);
    return (
      <div
        className="flex items-center gap-2.5 rounded-xl border border-border/80 bg-muted/35 px-3.5 py-2 text-xs"
        data-testid="prepared-bot-settled"
      >
        {openId !== null ? (
          <CheckIcon className="size-3.5 shrink-0 text-primary" />
        ) : (
          <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground/50" />
        )}
        <span className="min-w-0 flex-1 break-words text-foreground">
          {/* Before the list is here nobody knows whether the bot is there. */}
          {botsPending && openId === null ? text.question(bot.name) : line}
        </span>
        {openId !== null && props.onOpenBot ? (
          <TextAction onClick={() => props.onOpenBot?.(openId)}>{text.open}</TextAction>
        ) : openId === null && !botsPending && card.closed !== true ? (
          <TextAction onClick={() => setShown(true)}>{text.show}</TextAction>
        ) : null}
      </div>
    );
  }

  const rows = [
    [
      text.projects,
      checkingProjects
        ? text.checking
        : projects.found
            .map(({ ref, title }) => (title === ref ? ref : `${title} (${ref})`))
            .join(", ") || text.noProjects,
    ],
    [text.computers, checkingComputers ? text.checking : text.cloud],
    [text.connections, text.noConnections],
  ] as const;

  return (
    <section
      className="rounded-xl border border-border bg-card p-4 shadow-2xs"
      data-testid="prepared-bot-card"
      data-read-from-top
    >
      <p className="break-words text-sm font-medium leading-snug text-foreground">
        {text.question(bot.name)}
      </p>
      <p className="mt-0.5 break-words text-[0.8125rem] text-muted-foreground">{bot.role}</p>
      {/* Accesses stand before the bot's own words: no length of text can push them away. */}
      <dl
        className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[0.8125rem]"
        data-testid="prepared-bot-access"
      >
        {rows.map(([label, value]) => (
          <Fragment key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 break-words text-foreground">{value}</dd>
          </Fragment>
        ))}
      </dl>
      {own.computers.length > 0 ? (
        <div className="mt-2.5">
          <OwnComputersChoice
            lang={bot.lang}
            computers={own.computers}
            off={off}
            onChange={setOff}
            disabled={busy}
          />
        </div>
      ) : null}
      {!checkingProjects && projects.unknown.length > 0 ? (
        <p className="mt-1 break-words text-xs text-muted-foreground">
          {(cloud.projects === null ? text.uncheckedProject : text.unknownProject)(
            projects.unknown.join(", "),
          )}
        </p>
      ) : null}
      {bot.instruction ? (
        <p className="mt-3 max-h-36 overflow-y-auto whitespace-pre-wrap break-words border-t border-border pt-3 text-[0.8125rem] leading-relaxed text-muted-foreground">
          {bot.instruction}
        </p>
      ) : null}
      {problem ? (
        <p role="alert" className="mt-3 text-[0.8125rem] text-destructive">
          {text.problem[problem]}
        </p>
      ) : null}
      <div className="mt-3 flex flex-wrap gap-2">
        <PrimaryButton
          disabled={busy || botsPending || checkingProjects || checkingComputers}
          onClick={() => void create()}
          data-testid="prepared-bot-create"
        >
          {busy ? text.creating : text.create}
        </PrimaryButton>
        <QuietButton
          disabled={busy}
          onClick={() => void decline()}
          data-testid="prepared-bot-decline"
        >
          {text.decline}
        </QuietButton>
      </div>
    </section>
  );
}
