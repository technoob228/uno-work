/**
 * The card of an access a bot lacks, for what only the app can do: one press turns on the person's own
 * computer (its switch and its folders) and the bot's side, and the bot goes on with the request by itself.
 * For a subscription it takes the person to the sign-in, then tells the bot to go on.
 *
 * @module components/uno2/AccessCard
 */
import { useQueryClient } from "@tanstack/react-query";
import { CheckIcon } from "lucide-react";
import { Fragment, useRef, useState } from "react";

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
import { PrimaryButton, QuietButton } from "./uno2Layout";

export function AccessCard(props: {
  readonly card: BotChoiceCard;
  readonly ask: AccessCardAsk;
  readonly onAnswer: (card: BotChoiceCard, option: BotChoiceOption) => Promise<void>;
  /** Goes to the sign-in of subscriptions. Absent where there is nowhere to go (the Quick Bar). */
  readonly onOpenAiSettings?: (() => void) | undefined;
}) {
  const { card, ask } = props;
  const text = ACCESS_TEXT[ask.lang];
  const ownComputer = ask.need === "own_computer";
  const queryClient = useQueryClient();
  const { bots } = useFluidBots();
  const policy = useWorkComputersPolicy(ownComputer);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  // Two clicks in one frame see the ref, not the state.
  const pressed = useRef(false);
  const [problem, setProblem] = useState<AccessProblem | null>(null);
  const [answered, setAnswered] = useState<string | null>(null);

  const record = policy.computers.find((computer) => computer.id === ask.computerId) ?? null;
  const name = record?.name ?? ask.computerName;
  const botName = bots.find((bot) => bot.id === ask.botId)?.name ?? "Uno";
  const checking = ownComputer && policy.isLoading;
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
    try {
      if (value === ALLOW_ACCESS && ownComputer) {
        const failed = await openOwnComputer(ask, folders, {
          list: listWorkComputersPolicy,
          update: updateWorkComputerPolicy,
        });
        void queryClient.invalidateQueries({ queryKey: WORK_COMPUTERS_POLICY_KEY });
        if (failed) return setProblem(failed);
      }
      await answer(value, label);
      // Whether it is open says the bot's own answer (`card.selected`): what it can't see yet is pressed again.
      if (value === DENY_ACCESS) setAnswered(value);
    } catch {
      setProblem("offline");
    } finally {
      pressed.current = false;
      setBusy(false);
    }
  };

  if (selected !== null || card.closed === true) {
    const allowed = selected === ALLOW_ACCESS;
    const line = ownComputer
      ? (allowed ? text.opened : text.notOpened)(name)
      : (allowed ? text.signedInDone : text.notSignedIn)(name);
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
        <span className="min-w-0 flex-1 break-words text-foreground">{line}</span>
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
        {ownComputer ? text.openQuestion(botName, name) : text.signInQuestion(name)}
      </p>
      {ownComputer ? null : (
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
      {ownComputer && !checking && known.length === 0 ? (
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
      <div className="mt-3 flex flex-wrap gap-2">
        {ownComputer ? (
          <PrimaryButton
            disabled={busy || checking || (known.length === 0 && validFolder(typed) === null)}
            onClick={() => void press(ALLOW_ACCESS, text.allow)}
            data-testid="access-card-allow"
          >
            {busy ? text.allowing : text.allow}
          </PrimaryButton>
        ) : (
          <>
            {props.onOpenAiSettings ? (
              <PrimaryButton onClick={props.onOpenAiSettings} data-testid="access-card-sign-in">
                {text.signIn}
              </PrimaryButton>
            ) : null}
            <QuietButton
              disabled={busy}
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
