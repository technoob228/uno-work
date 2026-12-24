/**
 * The card of an access a bot lacks, for what only the app can do: one press turns on the person's own
 * computer (its switch and its folders) and the bot's side, and the bot goes on with the request by itself.
 * For a subscription it takes the person to the sign-in, then tells the bot to go on.
 *
 * @module components/uno2/AccessCard
 */
import { useQueryClient } from "@tanstack/react-query";
import { CheckIcon } from "lucide-react";
import { Fragment, useEffect, useRef, useState } from "react";

import type { BotChoiceCard, BotChoiceOption } from "../../uno2/types";
import { useFluidBots } from "../../uno2/useUno2Data";
import {
  listWorkComputersPolicy,
  updateWorkComputerPolicy,
  useWorkComputersPolicy,
  WORK_COMPUTERS_POLICY_KEY,
} from "../../uno2/workComputersPolicy";
import { Input } from "../ui/input";
import {
  ACCESS_TEXT,
  type AccessCardAsk,
  type AccessProblem,
  ALLOW_ACCESS,
  DENY_ACCESS,
  foldersAfter,
  openOwnComputer,
  otherBotsThere,
  validFolder,
} from "./accessCard.logic";
import { allowOwnComputer, CLOUD_READY_TEXT } from "./cloudReady.logic";
import { PrimaryButton, QuietButton } from "./uno2Layout";
import { useCloudReady } from "./useCloudReady";

export function AccessCard(props: {
  readonly card: BotChoiceCard;
  readonly ask: AccessCardAsk;
  /** The bot of the chat where this card appeared; must match `ask.botId`. */
  readonly chatBotId?: string | null | undefined;
  readonly onAnswer: (card: BotChoiceCard, option: BotChoiceOption) => Promise<void>;
  /** Goes to the sign-in of subscriptions. Absent where there is nowhere to go (the Quick Bar). */
  readonly onOpenAiSettings?: (() => void) | undefined;
}) {
  const { card, ask } = props;
  const text = ACCESS_TEXT[ask.lang];
  const cloudText = CLOUD_READY_TEXT[ask.lang];
  const ownComputer = ask.need === "own_computer";
  const queryClient = useQueryClient();
  const { bots, isPending: botsPending } = useFluidBots();
  const policy = useWorkComputersPolicy(ownComputer);
  const readyCloud = useCloudReady();
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  // Two clicks in one frame see the ref, not the state.
  const pressed = useRef(false);
  // Already opened on an earlier press: a cloud-update retry must not open it again.
  const openedRef = useRef(false);
  const [opened, setOpened] = useState(false);
  // Local state only: closing the window mid-update and reopening never leaves it stuck in "Updating".
  const [cloudStatus, setCloudStatus] = useState<
    null | "updating" | "waiting" | "failed" | "no_cloud"
  >(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [problem, setProblem] = useState<AccessProblem | null>(null);
  const [answered, setAnswered] = useState<string | null>(null);

  const chatBotId = props.chatBotId?.trim() || null;
  const bot = bots.find((entry) => entry.id === ask.botId) ?? null;
  const wrongBot = !chatBotId || chatBotId !== ask.botId || (!botsPending && bot === null);
  const record = policy.computers.find((computer) => computer.id === ask.computerId) ?? null;
  const verifiedName = ownComputer ? (record?.name ?? null) : ask.computerName;
  const botName = bot?.name ?? "";
  const checking = ownComputer && policy.isLoading;
  const unverifiedComputer = ownComputer && !checking && record === null;
  const known = foldersAfter(record, ask.askedFolders, "");
  const folders = foldersAfter(record, ask.askedFolders, typed);
  const others = otherBotsThere(bots, ask);
  const selected = card.selected ?? answered;

  // The app's own words go back, and never into a task.
  const answer = async (value: string, label: string) => {
    const { task_id: _task, ...plain } = card;
    await props.onAnswer(plain, { value, label });
  };

  const press = async (value: string, label: string) => {
    if (pressed.current) return;
    pressed.current = true;
    setBusy(true);
    setProblem(null);
    setCloudStatus(null);
    try {
      if (value === ALLOW_ACCESS && ownComputer) {
        const open = openedRef.current
          ? undefined
          : async () => {
              const failed = await openOwnComputer(
                ask,
                folders,
                { list: listWorkComputersPolicy, update: updateWorkComputerPolicy },
                record?.botAllowedFolders,
              );
              void queryClient.invalidateQueries({ queryKey: WORK_COMPUTERS_POLICY_KEY });
              if (failed === null) {
                openedRef.current = true;
                if (mounted.current) setOpened(true);
              }
              return failed;
            };
        const result = await allowOwnComputer({
          open,
          readyCloud: () =>
            readyCloud(() => {
              if (mounted.current) setCloudStatus("updating");
            }),
          tellBot: () => answer(value, label),
        });
        if (!mounted.current) return;
        if (result.kind === "not_opened") {
          setCloudStatus(null);
          setProblem(result.problem);
          return;
        }
        if (result.kind === "held") {
          setCloudStatus(result.cloud);
          return;
        }
        setCloudStatus(result.cloud === "waiting" ? "waiting" : null);
        return;
      }
      await answer(value, label);
      // Whether it is open says the bot's own answer (`card.selected`): what it can't see yet is pressed again.
      if (value === DENY_ACCESS && mounted.current) setAnswered(value);
    } catch {
      if (mounted.current) {
        setCloudStatus((current) => (current === "updating" ? null : current));
        setProblem("offline");
      }
    } finally {
      pressed.current = false;
      if (mounted.current) {
        setBusy(false);
        setCloudStatus((current) => (current === "updating" ? null : current));
      }
    }
  };

  if (wrongBot) {
    return (
      <section
        className="rounded-xl border border-border bg-muted/35 px-4 py-3 text-[0.8125rem] text-muted-foreground"
        data-testid="access-card-wrong-bot"
      >
        {text.wrongBot}
      </section>
    );
  }

  if (selected !== null || card.closed === true) {
    const allowed = selected === ALLOW_ACCESS;
    const settledName = verifiedName ?? `#${ask.computerId}`;
    const line = ownComputer
      ? (allowed ? text.opened : text.notOpened)(settledName)
      : (allowed ? text.signedInDone : text.notSignedIn)(settledName);
    return (
      <div
        className="flex items-center gap-2.5 rounded-xl border border-border/80 bg-muted/35 px-3.5 py-2 text-xs"
        data-testid="access-card-settled"
      >
        {allowed ? (
          <CheckIcon className="size-3.5 shrink-0 text-primary" />
        ) : (
          <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground/50" />
        )}
        <span className="min-w-0 flex-1 break-words text-foreground">
          {line}
          {ownComputer && allowed && cloudStatus === "waiting" ? (
            <span className="block text-muted-foreground" data-testid="access-card-cloud-status">
              {cloudText.waiting}
            </span>
          ) : null}
        </span>
      </div>
    );
  }

  const rows: ReadonlyArray<readonly [string, string]> = ownComputer
    ? [
        ...(ask.said ? [[text.said, ask.said] as const] : []),
        ...(checking || known.length > 0
          ? [[text.folders, checking ? text.checking : known.join(", ")] as const]
          : []),
        ...(others.length > 0 ? [[text.others, others.join(", ")] as const] : []),
        [text.closed, text.alwaysClosed],
      ]
    : ask.said
      ? [[text.said, ask.said]]
      : [];

  return (
    <section
      className="rounded-xl border border-border bg-card p-4 shadow-2xs"
      data-testid="access-card"
      data-read-from-top
    >
      <p className="break-words text-sm font-medium leading-snug text-foreground">
        {ownComputer
          ? verifiedName
            ? text.openQuestion(botName, verifiedName)
            : text.unverifiedOpenQuestion(botName)
          : text.signInQuestion(ask.computerName)}
      </p>
      {ownComputer ? (
        <p className="mt-0.5 break-words text-[0.8125rem] text-muted-foreground">
          {text.openSummary}
        </p>
      ) : (
        <p className="mt-0.5 break-words text-[0.8125rem] text-muted-foreground">
          {text.signInWhy(botName)}
          {props.onOpenAiSettings ? null : ` ${text.signInWhere}`}
        </p>
      )}
      {rows.length > 0 ? (
        <dl
          className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[0.8125rem]"
          data-testid="access-card-rows"
        >
          {rows.map(([label, value]) => (
            <Fragment key={label}>
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="min-w-0 break-words text-foreground">{value}</dd>
            </Fragment>
          ))}
        </dl>
      ) : null}
      {unverifiedComputer ? (
        <p className="mt-3 text-[0.8125rem] text-muted-foreground" data-testid="access-card-unverified">
          {text.cantVerify}
        </p>
      ) : null}
      {ownComputer && !checking && record !== null && known.length === 0 ? (
        <Input
          size="sm"
          value={typed}
          placeholder="~/projects"
          aria-label={text.typeFolder}
          className="mt-3 font-mono text-xs"
          data-testid="access-card-folder"
          onChange={(event) => setTyped(event.target.value)}
        />
      ) : null}
      {problem ? (
        <p role="alert" className="mt-3 text-[0.8125rem] text-destructive">
          {text.problem[problem]}
        </p>
      ) : null}
      {cloudStatus === "updating" || cloudStatus === "waiting" ? (
        <p
          role="status"
          className="mt-3 text-[0.8125rem] text-muted-foreground"
          data-testid="access-card-cloud-status"
        >
          {cloudStatus === "updating" ? cloudText.updating : cloudText.waiting}
        </p>
      ) : null}
      {cloudStatus === "failed" || cloudStatus === "no_cloud" ? (
        <p
          role="alert"
          className="mt-3 text-[0.8125rem] text-destructive"
          data-testid="access-card-cloud-status"
        >
          {cloudStatus === "failed" ? cloudText.failed : cloudText.noCloud}
        </p>
      ) : null}
      <div className="mt-3 flex flex-wrap gap-2">
        {ownComputer ? (
          <PrimaryButton
            disabled={
              busy ||
              (!opened &&
                (checking ||
                  botsPending ||
                  record === null ||
                  (known.length === 0 && validFolder(typed) === null)))
            }
            onClick={() => void press(ALLOW_ACCESS, text.allow)}
            data-testid="access-card-allow"
          >
            {busy
              ? text.allowing
              : cloudStatus === "failed" || cloudStatus === "no_cloud"
                ? cloudText.retry
                : text.allow}
          </PrimaryButton>
        ) : (
          <>
            {props.onOpenAiSettings ? (
              <PrimaryButton onClick={props.onOpenAiSettings} data-testid="access-card-sign-in">
                {text.signIn}
              </PrimaryButton>
            ) : null}
            <QuietButton
              disabled={busy || botsPending}
              onClick={() => void press(ALLOW_ACCESS, text.signedIn)}
              data-testid="access-card-allow"
            >
              {text.signedIn}
            </QuietButton>
          </>
        )}
        <QuietButton
          disabled={busy}
          onClick={() => void press(DENY_ACCESS, text.decline)}
          data-testid="access-card-decline"
        >
          {text.decline}
        </QuietButton>
      </div>
    </section>
  );
}
