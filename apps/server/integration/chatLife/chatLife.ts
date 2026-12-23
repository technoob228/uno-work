/**
 * The life of one chat as a state machine, taken from the code: a message, its
 * turn, a queue, Stop, a hung or dead agent, a server that crashes or restarts.
 * `chatLife.test.ts` walks every order of events within the bounds.
 *
 * Where each part lives:
 *
 * | here | in the server |
 * |---|---|
 * | `send`, `stop` (accepted, durable) | OrchestrationEngine + ProjectionPipeline `noteTurnStart` |
 * | `lane`, `starting` | chatLanes.ts, ProviderCommandReactor `processTurnStartRequested` |
 * | `sending`, `stopping` | turnStops.ts, ProviderService `sendTurn` |
 * | `noticed`, `returned` (the `turn` of an inbox row) | turnStartLedger.ts |
 * | `events`, `ingest` | ProviderService `streamEvents`, openTurns.ts, ProviderRuntimeIngestion |
 * | `boot`, `go on`, `tell` | serverRuntimeStartup.ts, selfUpdateTurnsRuntime.ts, undeliveredMessages.ts |
 *
 * What it takes for granted: a step written to the database is there after a
 * crash; an agent dies with its server; an agent that is neither dead nor hung
 * ends its turn some day; what an agent said is taken in before a limit of two
 * minutes is over. Time only as "may be over". One chat: that chats don't wait
 * for each other is `foreignHang`.
 */
import type { Model, Step } from "./explore.ts";

/** Each switch off is the server as it was before one fix. */
export interface Rules {
  /** An accepted message is written down until its fate is known. */
  readonly inbox: boolean;
  /** …until its turn is on record, not only until the agent answered. */
  readonly keptUntilRecorded: boolean;
  /** "Turn started" counts as "the agent has it" (ACP answers only at the end). */
  readonly startedIsDelivered: boolean;
  /** A dead agent process is noticed, and its turn ended. */
  readonly deathNoticed: boolean;
  /** An agent that ignores Stop is ended. */
  readonly stopEnds: boolean;
  /** A start that takes too long fails. */
  readonly startBounded: boolean;
  /** Every chat has its own queue. */
  readonly ownLane: boolean;
  /** The chat's queue and a message that finds its agent gone start one agent, not two. */
  readonly oneStart: boolean;
  /** A turn announced after its hand-over was answered is not the next message's. */
  readonly lateNewsKnown: boolean;
  /** An agent with nothing to do that doesn't take a message is ended. */
  readonly takeBounded: boolean;
}

export const FIXED: Rules = {
  inbox: true,
  keptUntilRecorded: true,
  startedIsDelivered: true,
  deathNoticed: true,
  stopEnds: true,
  startBounded: true,
  ownLane: true,
  oneStart: true,
  lateNewsKnown: true,
  takeBounded: true,
};

export interface Bounds {
  /** `steers`: takes a message into the turn that runs, answers at once (Claude, Codex). `waits`: one turn at a time, answers when it is over (ACP). */
  readonly agent: "steers" | "waits";
  readonly messages: number;
  readonly stops: number;
  readonly crashes: number;
  readonly restarts: number;
  readonly deaths: number;
  readonly hangs: number;
  readonly startFailures: number;
  readonly foreignHangs: number;
}

const STOP = 0;
/** The note that asks a cut-off turn to go on is a message too. */
const NOTE = 9;

type Turn = number;
type RuntimeEvent = readonly ["started" | "completed" | "failed", Turn] | readonly ["exited", 0];
type Fate = "waiting" | "ended" | "cut" | "told" | "stopped";

interface Sending {
  readonly m: number;
  /** The agent has it. */
  readonly taken: Turn;
  /** The ledger heard that a turn started for it. */
  readonly heard: boolean;
  readonly retried: boolean;
  /** Sent before the Stop that is being watched. */
  readonly early: boolean;
}

export interface Life {
  readonly left: Omit<Bounds, "agent">;
  // On disk.
  readonly inbox: ReadonlyArray<{ readonly m: number; readonly turn: Turn }>;
  readonly session: "none" | "ready" | "running" | "stopped" | "error";
  readonly active: Turn;
  /** Turn rows by number - 1. */
  readonly turns: ReadonlyArray<"unknown" | "running" | "over">;
  /** What the server that was asked to restart left for the next one. */
  readonly intent: null | { readonly cut: boolean };
  // In memory of the server.
  readonly server: "up" | "stopping" | "down" | "booted" | "wentOn";
  readonly undelivered: ReadonlyArray<{ readonly m: number; readonly turn: Turn }>;
  readonly lane: ReadonlyArray<number>;
  readonly calledOff: boolean;
  readonly starting: number;
  readonly startHangs: boolean;
  readonly foreignHangs: boolean;
  readonly sending: ReadonlyArray<Sending>;
  readonly stopping: boolean;
  readonly events: ReadonlyArray<RuntimeEvent>;
  readonly heard: ReadonlyArray<Turn>;
  /** The turns answered hand-overs gave. */
  readonly answered: ReadonlyArray<Turn>;
  // The agent.
  readonly agent: "none" | "up" | "hung" | "gone unnoticed";
  readonly turn: Turn;
  // For the properties only: nothing above reads these.
  readonly fate: ReadonlyArray<Fate>;
  /** Times the agent got each message. */
  readonly got: ReadonlyArray<number>;
  readonly inTurn: ReadonlyArray<{ readonly m: number; readonly turn: Turn }>;
  /**
   * The agent got it, and the server was gone before it could write that down:
   * a moment, but nobody can close it (the message may arrive twice then).
   */
  readonly unwritten: ReadonlyArray<number>;
  readonly noteFate: Fate | "none";
  readonly twoAgents: boolean;
}

export const chatLife = (bounds: Bounds, rules: Rules = FIXED): Model<Life> => {
  const { agent: kind, ...left } = bounds;
  const start: Life = {
    left,
    inbox: [],
    session: "none",
    active: 0,
    turns: [],
    intent: null,
    server: "up",
    undelivered: [],
    lane: [],
    calledOff: false,
    starting: 0,
    startHangs: false,
    foreignHangs: false,
    sending: [],
    stopping: false,
    events: [],
    heard: [],
    answered: [],
    agent: "none",
    turn: 0,
    fate: Array.from({ length: bounds.messages }, () => "waiting" as const),
    got: Array.from({ length: bounds.messages }, () => 0),
    inTurn: [],
    unwritten: [],
    noteFate: "none",
    twoAgents: false,
  };

  const spend = (s: Life, what: keyof Life["left"]): Life => ({
    ...s,
    left: { ...s.left, [what]: s.left[what] - 1 },
  });
  const sent = (s: Life) => bounds.messages - s.left.messages;
  const setFate = (s: Life, m: number, fate: Fate): Life =>
    m === NOTE
      ? { ...s, noteFate: fate }
      : { ...s, fate: s.fate.map((old, i) => (i === m - 1 ? fate : old)) };
  const fateOf = (s: Life, m: number) => (m === NOTE ? s.noteFate : s.fate[m - 1]);
  const settle = (s: Life, m: number): Life => ({
    ...s,
    inbox: s.inbox.filter((row) => row.m !== m),
  });
  const recordedTurn = (s: Life, turn: Turn) => turn !== 0 && s.turns[turn - 1] !== "unknown";

  /** TurnStartInbox.delivered: the turn may be on record already. */
  const delivered = (s: Life, m: number, turn: Turn): Life => {
    if (!s.inbox.some((row) => row.m === m)) return s;
    return !rules.keptUntilRecorded || recordedTurn(s, turn)
      ? settle(s, m)
      : { ...s, inbox: s.inbox.map((row) => (row.m === m ? { m, turn } : row)) };
  };

  /** The chat says the message didn't make it. A server that stops leaves it to the next one. */
  const startFailed = (s: Life, m: number): Life => {
    if (s.server === "stopping") return s;
    const working = s.session === "running" && s.active !== 0;
    const told = setFate(settle(s, m), m, fateOf(s, m) === "stopped" ? "stopped" : "told");
    return working ? told : { ...told, session: "error", active: 0 };
  };

  /** A turn is over in the chat: turn rows follow the session (turnSettlement.ts). */
  const settleTurns = (turns: Life["turns"], except: Turn = 0): Life["turns"] =>
    turns.map((row, i) => (row === "running" && i + 1 !== except ? "over" : row));

  /** What is said of the messages of a turn that ended, or was cut off. */
  const turnEnds = (s: Life, turn: Turn, fate: Fate): Life => ({
    ...s,
    fate: s.fate.map((old, i) =>
      (old === "waiting" || old === "cut") &&
      s.inTurn.some((entry) => entry.m === i + 1 && entry.turn === turn)
        ? fate
        : old,
    ),
    noteFate:
      s.noteFate === "waiting" && s.inTurn.some((entry) => entry.m === NOTE && entry.turn === turn)
        ? fate
        : s.noteFate,
  });

  const ingest = (s: Life): Life => {
    const [event, ...events] = s.events;
    const next: Life = { ...s, events };
    // From the first moment of the stop nothing is taken in (daemonStopping.ts).
    if (event === undefined || s.server === "stopping") return next;
    const [what, turn] = event;
    switch (what) {
      case "started":
        return {
          ...next,
          session: "running",
          active: turn,
          turns: settleTurns(s.turns, turn).map((row, i) => (i + 1 === turn ? "running" : row)),
          inbox: next.inbox.filter((row) => row.turn !== turn),
        };
      case "completed":
      case "failed": {
        const ended = turnEnds(next, turn, "ended");
        // The continuation of a cut-off turn answers for it.
        const carried =
          ended.noteFate === "ended"
            ? { ...ended, fate: ended.fate.map((f) => (f === "cut" ? ("ended" as const) : f)) }
            : ended;
        return {
          ...carried,
          session:
            s.active === turn || s.active === 0
              ? what === "failed"
                ? "error"
                : "ready"
              : s.session,
          active: s.active === turn ? 0 : s.active,
          turns: s.turns.map((row, i) => (i + 1 === turn ? "over" : row)),
        };
      }
      case "exited":
        return {
          ...next,
          session: s.session === "error" ? "error" : "stopped",
          active: 0,
          turns: settleTurns(s.turns),
        };
    }
  };

  /** The agent's process ends while the server lives on. */
  const agentGone = (s: Life): Life => ({
    ...s,
    agent: "none",
    turn: 0,
    events: [
      ...s.events,
      ...(s.turn === 0 ? [] : [["failed", s.turn] as const]),
      ["exited", 0] as const,
    ],
  });

  const down = (s: Life): Life => ({
    ...s,
    server: "down",
    undelivered: [],
    lane: [],
    calledOff: false,
    starting: 0,
    startHangs: false,
    foreignHangs: false,
    sending: [],
    stopping: false,
    events: [],
    heard: [],
    answered: [],
    agent: "none",
    turn: 0,
    unwritten: [
      ...s.unwritten,
      ...s.sending
        .filter(
          ({ m, taken }) =>
            taken !== 0 &&
            !s.unwritten.includes(m) &&
            s.inbox.some((row) => row.m === m && row.turn === 0) &&
            (kind === "steers" || s.heard.includes(taken)),
        )
        .map(({ m }) => m),
    ],
  });

  const accept = (s: Life, m: number): Life => ({
    ...s,
    inbox: rules.inbox ? [...s.inbox, { m, turn: 0 }] : s.inbox,
    lane: [...s.lane, m],
  });

  const give = (s: Life, m: number): Life => ({
    ...s,
    sending: [...s.sending, { m, taken: 0, heard: false, retried: false, early: false }],
  });

  const steps = (s: Life): Step<Life>[] => {
    const next: Step<Life>[] = [];
    const own = (name: string, to: Life) => next.push({ name, to });
    const outside = (name: string, to: Life) => next.push({ name, to, outside: true });
    const alive = s.server !== "down";
    const open = s.server === "up" || s.server === "booted" || s.server === "wentOn";

    if (s.server === "down") {
      // readUndeliveredMessages, then reconcileProviderSessions.
      const rows = s.inbox.filter((row) => !recordedTurn(s, row.turn));
      const cutOff = s.session === "running" || s.active !== 0;
      let to: Life = { ...s, server: "booted", inbox: rows, undelivered: rows };
      if (cutOff || rows.length > 0) {
        to = {
          ...to,
          session: "error",
          active: 0,
          turns: settleTurns(s.turns),
          // The chat says "Stopped by a restart": what the agent had by then is accounted for.
          fate: to.fate.map((fate, i) =>
            fate === "waiting" &&
            s.inTurn.some((entry) => entry.m === i + 1) &&
            s.inbox.every((row) => row.m !== i + 1 || row.turn !== 0)
              ? ("cut" as const)
              : fate,
          ),
          noteFate:
            to.noteFate === "waiting" && s.inTurn.some((entry) => entry.m === NOTE)
              ? "cut"
              : to.noteFate,
        };
      }
      own("the server starts", to);
      return next;
    }

    // ── from outside ──
    if (open && s.left.messages > 0) {
      const m = sent(s) + 1;
      outside(`message ${m}`, accept(spend(s, "messages"), m));
    }
    if (open && s.left.stops > 0) {
      const waiting = s.lane.filter((m) => m !== STOP);
      const cancelled = waiting.length + (s.starting === 0 ? 0 : 1);
      let to: Life = {
        ...spend(s, "stops"),
        inbox: [],
        lane: [...s.lane.filter((m) => m === STOP), STOP],
        calledOff: s.calledOff || cancelled > 0,
        // The start that runs is interrupted, its process with it.
        starting: 0,
        startHangs: false,
      };
      for (let m = 1; m <= sent(s); m += 1) {
        if (s.fate[m - 1] === "waiting" || s.fate[m - 1] === "cut") to = setFate(to, m, "stopped");
      }
      if (to.noteFate === "waiting") to = { ...to, noteFate: "stopped" };
      outside("Stop", to);
    }
    if (s.left.crashes > 0) outside("the server crashes", down(spend(s, "crashes")));
    if (s.server === "up" && s.left.restarts > 0) {
      const works = s.active !== 0 || s.session === "running" || s.inbox.length > 0;
      outside("a restart is asked for", {
        ...spend(s, "restarts"),
        server: "stopping",
        intent: works
          ? { cut: s.active !== 0 || s.inbox.some((row) => row.turn !== 0) || s.inbox.length === 0 }
          : null,
      });
    }
    if ((s.agent === "up" || s.agent === "hung") && s.left.deaths > 0) {
      outside(
        "the agent dies",
        rules.deathNoticed
          ? agentGone(spend(s, "deaths"))
          : { ...spend(s, "deaths"), agent: "gone unnoticed", turn: 0 },
      );
    }
    if (s.agent === "up" && s.left.hangs > 0) {
      outside("the agent hangs", { ...spend(s, "hangs"), agent: "hung" });
    }
    if (s.starting !== 0 && !s.startHangs) {
      if (s.left.hangs > 0) outside("the start hangs", { ...spend(s, "hangs"), startHangs: true });
      if (s.left.startFailures > 0) {
        outside(
          "the start fails",
          startFailed({ ...spend(s, "startFailures"), starting: 0 }, s.starting),
        );
      }
    }
    if (!s.foreignHangs && s.left.foreignHangs > 0) {
      outside("another chat's start hangs", { ...spend(s, "foreignHangs"), foreignHangs: true });
    }

    // ── by itself ──
    if (s.server === "stopping") own("the server is gone", down(s));

    // The chat's own queue.
    const held = s.foreignHangs && !rules.ownLane;
    if (s.starting === 0 && s.lane.length > 0 && !held) {
      const [m, ...lane] = s.lane;
      if (m === STOP) own("Stop is carried out", carryOutStop({ ...s, lane }));
      else if (s.agent === "none") {
        own(`the agent starts for ${m}`, {
          ...s,
          lane,
          starting: m!,
        });
      } else own(`${m} goes to the agent`, give({ ...s, lane }, m!));
    }
    if (s.starting !== 0) {
      if (!s.startHangs) {
        // A message may have opened the agent again meanwhile: that one stays.
        const opened = s.agent !== "none";
        const shown: Partial<Life> =
          opened && s.turn !== 0
            ? {}
            : { session: "ready", active: 0, turns: settleTurns(s.turns) };
        own(
          "the agent is up",
          give(
            {
              ...s,
              ...shown,
              starting: 0,
              agent: opened ? s.agent : "up",
              turn: opened ? s.turn : 0,
              twoAgents: opened && !rules.oneStart,
            },
            s.starting,
          ),
        );
      } else if (rules.startBounded) {
        own(
          "the start gives up",
          startFailed({ ...s, starting: 0, startHangs: false }, s.starting),
        );
      }
    }

    // Handing over.
    const firstWaiting = s.sending.find((entry) => entry.taken === 0);
    for (const entry of s.sending) {
      const { m } = entry;
      const without = { ...s, sending: s.sending.filter((other) => other !== entry) };
      const change = (to: Partial<Sending>, base: Life = s): Life => ({
        ...base,
        sending: base.sending.map((other) => (other === entry ? { ...entry, ...to } : other)),
      });
      if (entry.taken !== 0) {
        // Its answer: at once, or when the turn is over.
        if (kind === "steers" || s.turn !== entry.taken) {
          own(
            `the agent's answer for ${m} is back`,
            delivered(
              {
                ...without,
                answered: [...s.answered.filter((turn) => s.heard.includes(turn)), entry.taken],
              },
              m,
              entry.taken,
            ),
          );
        }
        continue;
      }
      if (entry.early) own(`${m} is called off`, without);
      // A message after a Stop waits until the Stop is over.
      if (s.stopping && !entry.early) continue;
      if (s.agent === "none") {
        if (entry.retried) own(`${m} is refused`, startFailed(without, m));
        else
          own(
            `the agent is opened again for ${m}`,
            change({ retried: true }, { ...s, agent: "up" }),
          );
        continue;
      }
      // Two minutes: what the agents said before is taken in by then.
      if (s.agent === "hung" && s.turn === 0 && rules.takeBounded && s.events.length === 0) {
        own(`${m} is not taken, the agent is ended`, startFailed(agentGone(without), m));
      }
      if (s.agent !== "up" || entry !== firstWaiting) continue;
      if (kind === "waits" && s.turn !== 0) continue;
      const turn = s.turn === 0 ? s.turns.length + 1 : s.turn;
      own(`the agent gets ${m}`, {
        ...change({ taken: turn }),
        turn,
        turns: s.turn === 0 ? [...s.turns, "unknown"] : s.turns,
        events: s.turn === 0 ? [...s.events, ["started", turn]] : s.events,
        heard: s.turn === 0 && rules.startedIsDelivered ? [...s.heard, turn] : s.heard,
        got: s.got.map((count, i) => (i === m - 1 ? count + 1 : count)),
        inTurn: [...s.inTurn.filter((other) => other.m !== m), { m, turn }],
      });
    }
    if (s.heard.length > 0) {
      const [turn, ...heard] = s.heard;
      const known = rules.lateNewsKnown && s.answered.includes(turn!);
      const entry = known ? undefined : s.sending.find((other) => !other.heard);
      const heardIt: Life = {
        ...s,
        heard,
        sending: s.sending.map((other) => (other === entry ? { ...other, heard: true } : other)),
      };
      own("the ledger hears of the turn", entry ? delivered(heardIt, entry.m, turn!) : heardIt);
    }

    // The agent, and the watch over a Stop.
    if (s.agent === "up" && s.turn !== 0) {
      own("the turn ends", { ...s, turn: 0, events: [...s.events, ["completed", s.turn]] });
    }
    if (s.stopping) {
      const early = s.sending.some((entry) => entry.early);
      if (!early && s.turn === 0) own("the Stop is over", { ...s, stopping: false });
      // Five seconds at least: what the agent said before is heard by then.
      else if (rules.stopEnds && s.heard.length === 0 && s.agent !== "none") {
        own("the agent is ended", {
          ...agentGone(s),
          sending: s.sending.filter((entry) => !entry.early),
          stopping: false,
        });
      } else if (rules.stopEnds && s.heard.length === 0) {
        own("the Stop is over", {
          ...s,
          sending: s.sending.filter((entry) => !entry.early),
          stopping: false,
        });
      }
    }
    if (s.events.length > 0) own(`taken in: ${s.events[0]!.join(" ")}`, ingest(s));

    // After a start.
    if (s.server === "booted") own("chats go on", goOn(s));
    if (s.server === "wentOn") {
      let to: Life = { ...s, server: "up", undelivered: [] };
      for (const row of s.undelivered) {
        if (row.turn === 0)
          to = setFate(to, row.m, fateOf(to, row.m) === "stopped" ? "stopped" : "told");
        to = settle(to, row.m);
      }
      own("the rest is told", to);
    }
    return alive ? next : [];
  };

  const carryOutStop = (s: Life): Life => {
    const sending = s.sending.length > 0;
    if (s.calledOff && !sending && s.active === 0) {
      return {
        ...s,
        calledOff: false,
        session: s.session === "running" ? "stopped" : s.session,
        turns: settleTurns(s.turns),
      };
    }
    const to: Life = { ...s, calledOff: false };
    if (s.session === "none" || s.session === "stopped") return to;
    return {
      ...to,
      session: "ready",
      active: 0,
      turns: settleTurns(s.turns),
      stopping: sending || s.turn !== 0,
      sending: s.sending.map((entry) => ({ ...entry, early: true })),
    };
  };

  const goOn = (s: Life): Life => {
    const to: Life = { ...s, server: "wentOn", intent: null };
    const working = s.session === "running" || s.active !== 0;
    // Somebody already went on with the chat: the person's own message.
    const wentOn = s.lane.length > 0 || s.sending.length > 0 || s.starting !== 0;
    if (s.intent === null || working || wentOn || s.session !== "error") return to;
    const messages = s.undelivered.filter((row) => row.turn === 0);
    let result = to;
    if (s.intent.cut || s.undelivered.some((row) => row.turn !== 0) || messages.length === 0) {
      result = { ...accept(result, NOTE), noteFate: "waiting" };
    }
    return {
      ...result,
      lane: [...result.lane, ...messages.map((row) => row.m)],
      undelivered: result.undelivered.filter((row) => row.turn !== 0),
    };
  };

  const invariant = (s: Life): string | null => {
    if (s.twoAgents) return "the chat has two agents";
    for (let m = 1; m <= bounds.messages; m += 1) {
      const got = s.got[m - 1]!;
      if (got > 1 && !s.unwritten.includes(m)) return `the agent gets message ${m} twice`;
    }
    return null;
  };

  const settled = (s: Life): string | null => {
    const busy = s.session === "running";
    // The person sees a chat that works, and has a Stop to press.
    const hung = s.agent === "hung" && s.turn !== 0 && busy;
    if (busy && !hung) return `the chat shows "${s.session}" for ever, no agent works`;
    if (!hung && s.turns.includes("running")) return "a turn runs for ever";
    if (s.agent === "hung" && s.turn !== 0 && !busy) return "the chat looks free, its agent hangs";
    if (s.inbox.length > 0 && !hung) return "the server still owes a message";
    for (let m = 1; m <= sent(s); m += 1) {
      if (s.fate[m - 1] === "waiting" && !hung) return `message ${m} is lost without a word`;
    }
    return null;
  };

  return { start, steps, invariant, settled };
};
