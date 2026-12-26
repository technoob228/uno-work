/**
 * The entry on one screen: which bots there will be and which open chats each
 * takes, what leaves for the cloud with them, and one button. It reads the
 * chats by itself; nothing is asked, nothing is confirmed twice.
 *
 * A pure view: everything comes in as props, so tests and screenshots show
 * the same screens.
 *
 * @module components/onboarding/pickup/PickupView
 */
import { CheckIcon, ChevronDownIcon, CornerDownRightIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";

import { cn } from "../../../lib/utils";
import {
  type LiveChat,
  needsPerson,
  type PickupBot,
  type PickupPlan,
} from "../../../uno2/onboarding/pickup/pickupPlan";
import type { CarryPlan } from "../../../uno2/onboarding/pickup/pickupCarry";
import {
  asideChats,
  asideLine,
  botLine,
  type ChatRow,
  chatRows,
  cloudLine,
  countOf,
  assistantLine,
  learnsLine,
  stayLine,
  pickedChats,
  type PickupScreenId,
  pickupScreen,
  pressLabel,
  restLines,
  shownBots,
  startedLines,
  stateWords,
} from "../../../uno2/onboarding/pickup/pickupScreen";
import { countAll, type KeysDraft, type KeysProject, keysReading } from "../../../projectKeys/keysDraft";
import { KeysChoice } from "../../projectKeys/KeysChoice";
import { Checkbox } from "../../ui/checkbox";
import { BotMonogram, TextAction } from "../../uno2/uno2Layout";
import { AccessChip } from "../canon/AccessChip";
import {
  CanonList,
  CanonScreen,
  CanonShell,
  type CanonShellPrimary,
  CanonTitle,
} from "../canon/CanonShell";

export interface PickupViewProps {
  readonly desktop: boolean;
  /** Null while the computers are being read. */
  readonly plan: PickupPlan | null;
  /** Chats the person keeps for themselves. */
  readonly kept: ReadonlySet<string>;
  readonly onKeepChat: (key: string, keep: boolean) => void;
  /** The name of a chat on a computer that wasn't read, when the app remembers it. */
  readonly titleOf?: ((threadId: string) => string | null) | undefined;
  readonly projects: readonly {
    readonly key: string;
    readonly title: string;
    readonly on: boolean;
    /** It has a copy in the cloud from before. */
    readonly inCloud?: boolean | undefined;
  }[];
  readonly onToggleProject: (key: string, on: boolean) => void;
  /** Which of their keys go along. */
  readonly keys: {
    readonly projects: readonly KeysProject[];
    readonly draft: KeysDraft;
    readonly onChange: (draft: KeysDraft) => void;
  };
  /** Computers that didn't answer, and those with an Uno Work too old for it. */
  readonly later: readonly string[];
  readonly outdated: readonly string[];
  /** What the assistant of Uno 1.x hands over. */
  readonly carry?: CarryPlan | null | undefined;
  /** Apps the main bot may use. */
  readonly apps: readonly string[];
  /** "none": no plan and no Uno AI, bots would have nothing to think with. */
  readonly ai: "ready" | "none";
  readonly going: boolean;
  /** Chats that have their bot by now. */
  readonly given: ReadonlySet<string>;
  /** What went wrong, and the way on. Takes the button's place. */
  readonly problem: {
    readonly text: string;
    readonly label: string;
    /** The press goes on, nothing on the screen changes it any more, and they needn’t stay. */
    readonly wayOut?: boolean | undefined;
    readonly onPress: () => void;
  } | null;
  readonly onPress: () => void;
  readonly onConnectAi: () => void;
  readonly onLater: () => void;
}

const TITLES: Readonly<Record<PickupScreenId, { readonly title: string; readonly lead: string }>> = {
  reading: {
    title: "Your bots take it from here.",
    lead: "Each one runs the open chats of its project and comes to you only when it needs you.",
  },
  chats: {
    title: "Your bots take it from here.",
    lead: "Each one runs the open chats of its project and comes to you only when it needs you.",
  },
  bots: {
    title: "Meet your bots.",
    lead: "Give them any task. They do the work and come to you only when they need you.",
  },
  meet: {
    title: "Meet Uno.",
    lead: "Give it any task, big or small. It does the work and comes back with the result.",
  },
  nothing: {
    title: "Nothing left to hand over.",
    lead: "Your bots already run every open chat.",
  },
};

export function PickupView(props: PickupViewProps) {
  const { plan, kept, going, problem } = props;
  const screen = pickupScreen(plan);
  const count = plan ? pickedChats(plan, kept).length : 0;
  const needsAi = props.ai === "none" && screen !== "reading" && screen !== "nothing";

  const primary: CanonShellPrimary = problem
    ? {
        label: problem.label,
        disabled: going && !problem.wayOut,
        testId: "pickup-problem-action",
        onPress: problem.onPress,
        onReturn: false,
      }
    : {
        label: needsAi ? "Connect your AI" : pressLabel(screen, count, going),
        disabled: screen === "reading" || going || keysReading(goingKeys(props)),
        testId: needsAi ? "pickup-connect-ai" : "pickup-press",
        onPress: needsAi ? props.onConnectAi : props.onPress,
        onReturn: false,
      };
  const hint = problem
    ? null
    : needsAi
      ? "Bots think with your Claude, ChatGPT or Gemini plan, or with Uno AI."
      : screen === "reading"
        ? "Uno reads chat titles and last messages to see what’s still open."
        : screen === "chats"
          ? "Nothing is deleted. You can take any chat back."
          : null;

  return (
    <CanonShell
      // Reading turns into the list in place; the other states are other screens.
      screen={screen === "reading" ? "chats" : screen}
      dots={<span />}
      centered={screen === "meet" || screen === "nothing"}
      desktop={props.desktop}
      later={going || screen === "nothing" ? null : { label: "Later", onPress: props.onLater }}
      onBack={null}
      primary={primary}
      terms={
        plan ? (
          <Terms {...props} plan={plan} projects={screen === "nothing" ? [] : props.projects} />
        ) : null
      }
      hint={hint}
    >
      <CanonScreen testId={`pickup-${screen}`}>
        {screen === "meet" && plan ? (
          <Face bot={plan.bots[0]!} className="mx-auto size-16" />
        ) : null}
        <CanonTitle {...TITLES[screen]} />
        {problem ? (
          <p
            role="alert"
            className="rounded-2xl border border-warning/40 bg-warning/8 px-5 py-4 text-center text-sm text-foreground"
            data-testid="pickup-problem"
          >
            {problem.text}
          </p>
        ) : null}
        {screen === "reading" ? <ReadingRows /> : null}
        {plan && (screen === "chats" || screen === "bots") ? (
          <HandOverList {...props} plan={plan} />
        ) : null}
        {plan && screen !== "nothing" ? (
          <StaysBehind later={props.later} outdated={props.outdated} plansWaiting={plan.plansWaiting} />
        ) : null}
      </CanonScreen>
    </CanonShell>
  );
}

function Face(props: { readonly bot: PickupBot; readonly className?: string }) {
  const { bot } = props;
  return (
    <BotMonogram
      name={bot.name}
      bot={{ id: bot.botId ?? bot.key, emoji: bot.emoji || null }}
      size="lg"
      className={cn("size-9", props.className)}
    />
  );
}

/** The list before it is known: the rows are there, the words are not. */
function ReadingRows() {
  return (
    <CanonList testId="pickup-reading-rows">
      {["w-28", "w-40", "w-24"].map((width) => (
        <div key={width} className="flex items-center gap-3.5 px-5 py-4" aria-hidden>
          <span className="uno-onb-breathe size-9 shrink-0 rounded-full bg-muted" />
          <span className="flex flex-1 flex-col gap-2">
            <span className={cn("uno-onb-breathe h-3 rounded-full bg-muted", width)} />
            <span className="uno-onb-breathe h-2.5 w-3/5 rounded-full bg-muted/70" />
          </span>
        </div>
      ))}
    </CanonList>
  );
}

function BotRow(
  props: TickProps & {
    readonly bot: PickupBot;
    readonly apps: readonly string[];
    readonly alone: boolean;
    readonly fresh: boolean;
    readonly given: ReadonlySet<string>;
    readonly titleOf: PickupViewProps["titleOf"];
    readonly open: boolean;
  },
) {
  const { bot, kept, disabled: going } = props;
  const [open, setOpen] = useState(props.open);
  const listId = useId();
  const rows = chatRows(bot, props.titleOf);
  const has = rows.length > 0;
  const ticks = { kept, disabled: going, onKeepChat: props.onKeepChat };
  const taken = bot.chats.filter((chat) => !kept.has(chat.key));
  const done = going && taken.length > 0 && taken.every((chat) => props.given.has(chat.key));
  const count = countOf(bot, kept);

  const body = (
    <>
      <Face bot={bot} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5 text-left">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="truncate text-[0.9375rem] font-medium text-foreground">{bot.name}</span>
          {props.fresh ? (
            <span className="shrink-0 text-xs text-muted-foreground">New bot</span>
          ) : null}
        </span>
        <span
          className={cn(
            "text-[0.8125rem] leading-snug text-muted-foreground",
            has ? "truncate" : "text-pretty",
          )}
        >
          {botLine(bot, { alone: props.alone, apps: props.apps })}
        </span>
      </span>
      {has ? (
        <span className="flex shrink-0 items-center gap-2 text-[0.8125rem] text-muted-foreground">
          {done ? (
            <CheckIcon className="uno-onb-enter size-4 text-success" aria-label="Handed over" />
          ) : (
            <span className="flex flex-col items-end leading-snug tabular-nums">
              <span>{count.chats || "None"}</span>
              {count.needYou ? <span className="text-foreground">{count.needYou}</span> : null}
            </span>
          )}
          <ChevronDownIcon
            aria-hidden
            className={cn("size-4 transition-transform duration-200", open && "rotate-180")}
          />
        </span>
      ) : null}
    </>
  );
  const row = "flex w-full items-center gap-3.5 px-5 py-4";
  if (!has) {
    return (
      <div className={row} data-testid={`pickup-bot-${bot.key}`}>
        {body}
      </div>
    );
  }
  return (
    <div data-testid={`pickup-bot-${bot.key}`}>
      {/* ui-primitives-ok: the whole row opens its list */}
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((was) => !was)}
        className={cn(
          row,
          "cursor-pointer transition-colors hover:bg-muted/40 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
        )}
      >
        {body}
      </button>
      <ul id={listId} hidden={!open} className="flex flex-col pr-5 pb-3 pl-[4.375rem]">
        {rows.map((row) =>
          "chat" in row ? (
            <ChatLine key={row.key} chat={row.chat} {...ticks} />
          ) : (
            <GroupLine key={row.key} row={row} {...ticks} />
          ),
        )}
      </ul>
    </div>
  );
}

const LINE = "flex min-h-8 cursor-pointer items-center gap-2.5 py-1 text-[0.8125rem]";

/** Opens and closes what is under a line. */
function More(props: {
  readonly open: boolean;
  readonly controls: string;
  readonly onToggle: () => void;
  readonly testId: string;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return (
    // ui-primitives-ok: a quiet line of text that opens the list under it
    <button
      type="button"
      aria-expanded={props.open}
      aria-controls={props.controls}
      onClick={props.onToggle}
      data-testid={props.testId}
      className={cn(
        "flex min-h-6 cursor-pointer items-center gap-1.5 rounded-sm text-left text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring",
        props.className,
      )}
    >
      {props.children}
      <ChevronDownIcon
        aria-hidden
        className={cn("size-3.5 transition-transform duration-200", props.open && "rotate-180")}
      />
    </button>
  );
}

interface TickProps {
  readonly kept: ReadonlySet<string>;
  readonly disabled: boolean;
  readonly onKeepChat: (key: string, keep: boolean) => void;
}

/** Several chats one other chat has started, on a computer nobody has read: one tick for all. */
function GroupLine(
  props: TickProps & {
    readonly row: Extract<ChatRow, { readonly chats: readonly LiveChat[] }>;
  },
) {
  const { row, kept } = props;
  const [open, setOpen] = useState(false);
  const listId = useId();
  const on = row.chats.filter((chat) => !kept.has(chat.key)).length;
  return (
    <li>
      <label className={LINE} data-testid={`pickup-group-${row.key}`}>
        <Checkbox
          checked={on === row.chats.length}
          indeterminate={on > 0 && on < row.chats.length}
          disabled={props.disabled}
          onCheckedChange={() => {
            for (const chat of row.chats) props.onKeepChat(chat.key, on === row.chats.length);
          }}
        />
        <span
          className={cn("min-w-0 flex-1 truncate", on > 0 ? "text-foreground" : "text-muted-foreground")}
        >
          {row.title}
        </span>
        {on === 0 ? <span className="shrink-0 text-muted-foreground">Stays with you</span> : null}
      </label>
      <More
        open={open}
        controls={listId}
        onToggle={() => setOpen((was) => !was)}
        testId={`pickup-group-more-${row.key}`}
        className="mb-1 ml-[1.625rem]"
      >
        {row.chats.length} chats
      </More>
      <ul id={listId} hidden={!open} className="flex flex-col pb-1 pl-[1.625rem]">
        {row.chats.map((chat) => (
          <ChatLine key={chat.key} chat={chat} {...props} />
        ))}
      </ul>
    </li>
  );
}

function ChatLine(props: TickProps & { readonly chat: LiveChat }) {
  const { chat } = props;
  const on = !props.kept.has(chat.key);
  const [open, setOpen] = useState(false);
  const listId = useId();
  const started = startedLines(chat);
  return (
    <li>
      <label className={LINE} data-testid={`pickup-chat-${chat.threadId}`}>
        <Checkbox
          checked={on}
          disabled={props.disabled}
          onCheckedChange={(next) => props.onKeepChat(chat.key, next !== true)}
        />
        <span className={cn("min-w-0 flex-1 truncate", on ? "text-foreground" : "text-muted-foreground")}>
          {chat.title}
        </span>
        <span
          className={cn(
            "shrink-0",
            on && needsPerson(chat) ? "text-foreground" : "text-muted-foreground",
          )}
        >
          {on ? stateWords(chat) : "Stays with you"}
        </span>
      </label>
      {/* It leads them itself, so they go or stay with it: nothing to tick. */}
      {started ? (
        <>
          <More
            open={open}
            controls={listId}
            onToggle={() => setOpen((was) => !was)}
            testId={`pickup-more-${chat.threadId}`}
            className="mb-1 ml-[1.625rem]"
          >
            {started.line}
            {on && started.needYou ? (
              <span className="text-foreground">{started.needYou}</span>
            ) : null}
          </More>
          <ul
            id={listId}
            hidden={!open}
            aria-label={`Started by ${chat.title}`}
            className="flex flex-col pb-1 pl-[1.625rem] text-xs text-muted-foreground"
            data-testid={`pickup-started-${chat.threadId}`}
          >
            {started.all.map((one) => (
              <li
                key={`${one.environmentId}:${one.threadId}`}
                className="flex min-h-6 items-center gap-2 py-0.5"
              >
                <CornerDownRightIcon aria-hidden className="size-3 shrink-0 opacity-60" />
                <span className="min-w-0 flex-1 truncate">
                  {one.title}
                  {one.where ? <span className="opacity-75">{` · ${one.where}`}</span> : null}
                </span>
                {on ? <span className="shrink-0">{one.words}</span> : null}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </li>
  );
}

/** Chats that never became work: one line for all, and nothing is ticked there. */
function Aside(props: TickProps & { readonly chats: readonly LiveChat[] }) {
  const { chats } = props;
  const [open, setOpen] = useState(false);
  const listId = useId();
  if (chats.length === 0) return null;
  const on = chats.filter((chat) => !props.kept.has(chat.key)).length;
  return (
    <div className="flex flex-col items-center gap-1" data-testid="pickup-aside">
      <More
        open={open}
        controls={listId}
        onToggle={() => setOpen((was) => !was)}
        testId="pickup-aside-open"
        className="text-[0.8125rem]"
      >
        {asideLine(chats.length)}
        {on > 0 ? <span className="text-foreground">{`${on} ticked`}</span> : null}
      </More>
      <div id={listId} hidden={!open} className="w-full">
        <p className="pb-1 text-center text-xs text-muted-foreground">
          They stay with you. Tick the ones a bot should take.
        </p>
        <ul className="flex max-h-[40vh] flex-col overflow-y-auto px-5">
          {chats.map((chat) => (
            <ChatLine key={chat.key} {...props} chat={chat} />
          ))}
        </ul>
      </div>
    </div>
  );
}

/** Which bot takes which chats, with a tick at each. The same list for a computer that comes back later. */
export function HandOverList(
  props: Pick<PickupViewProps, "kept" | "apps" | "going" | "given" | "onKeepChat" | "titleOf"> & {
    readonly plan: PickupPlan;
    /** The lists are open from the start. */
    readonly open?: boolean | undefined;
  },
) {
  const { plan } = props;
  const ticks = { kept: props.kept, disabled: props.going, onKeepChat: props.onKeepChat };
  return (
    <>
      <CanonList testId="pickup-bots">
        {shownBots(plan).map((bot) => (
          <BotRow
            key={bot.key}
            bot={bot}
            {...ticks}
            apps={props.apps}
            alone={plan.bots.length === 1}
            // Worth a word only beside bots the person has.
            fresh={bot.botId === null && plan.bots.some((one) => one.botId !== null)}
            given={props.given}
            titleOf={props.titleOf}
            open={props.open ?? false}
          />
        ))}
      </CanonList>
      <Aside chats={asideChats(plan)} {...ticks} />
    </>
  );
}

/** What doesn't come along, and why. */
function StaysBehind(props: Parameters<typeof restLines>[0]) {
  const lines = restLines(props);
  if (lines.length === 0) return null;
  return (
    <div
      className="flex flex-col items-center gap-2 text-center text-[0.8125rem] leading-relaxed text-pretty text-muted-foreground"
      data-testid="pickup-stays"
    >
      {lines.map((line) => (
        <p key={line} className="max-w-md">
          {line}
        </p>
      ))}
    </div>
  );
}

/** What the press takes along: said in full, next to the button. */
function Terms(props: PickupViewProps & { readonly plan: PickupPlan }) {
  const learns = learnsLine(props.plan);
  const assistant = assistantLine(props.carry ?? null);
  if (learns === null && assistant === null && props.projects.length === 0) return null;
  return (
    <div
      className="flex w-full max-w-lg flex-col items-center gap-2 text-center text-[0.8125rem] leading-relaxed text-pretty text-muted-foreground"
      data-testid="pickup-fine-print"
    >
      {learns ? <p className="max-w-md">{learns}</p> : null}
      {assistant ? (
        <p className="max-w-md" data-testid="pickup-assistant">
          {assistant}
        </p>
      ) : null}
      <CloudTerms
        projects={props.projects}
        keys={props.keys}
        going={props.going}
        onToggleProject={props.onToggleProject}
      />
    </div>
  );
}

/** Keys of a project that stays aren't asked about: they stay with it. */
const goingKeys = (props: Pick<PickupViewProps, "projects" | "keys">): readonly KeysProject[] =>
  props.keys.projects.filter((project) =>
    props.projects.some((one) => one.on && one.key === project.key),
  );

/** Which projects leave for the cloud, with their keys. The same words for a computer that comes back later. */
export function CloudTerms(
  props: Pick<PickupViewProps, "projects" | "keys" | "going" | "onToggleProject"> & {
    /** The list is open from the start. */
    readonly open?: boolean | undefined;
  },
) {
  const [choosing, setChoosing] = useState(props.open ?? false);
  const { projects } = props;
  if (projects.length === 0) return null;
  const going = goingKeys(props);
  const cloud = cloudLine(projects.filter((project) => project.on).length, countAll(props.keys.draft, going).on);
  const stay = stayLine(projects);
  return (
    <div className="flex w-full flex-col items-center gap-3">
      {choosing && !props.going ? (
        <div
          className="flex max-h-[30vh] w-full flex-wrap justify-center gap-1.5 overflow-y-auto"
          data-testid="pickup-projects"
        >
          {projects.map((project) => (
            <AccessChip
              key={project.key}
              label={project.title}
              on={project.on}
              testId={`pickup-project-${project.key}`}
              onToggle={(on) => props.onToggleProject(project.key, on)}
            />
          ))}
        </div>
      ) : null}
      <p className="max-w-md">
        {cloud ?? stay}{" "}
        {props.going || props.open ? null : (
          <TextAction
            onClick={() => setChoosing((was) => !was)}
            aria-expanded={choosing}
            className="align-baseline text-[0.8125rem] text-foreground underline decoration-border underline-offset-4"
            data-testid="pickup-choose-projects"
          >
            {choosing ? "Done" : "Choose projects"}
          </TextAction>
        )}
      </p>
      {cloud && stay ? <p className="max-w-md">{stay}</p> : null}
      {going.length > 0 ? (
        <KeysChoice
          projects={going}
          draft={props.keys.draft}
          onChange={props.keys.onChange}
          disabled={props.going}
          centered
          over
        />
      ) : null}
    </div>
  );
}
