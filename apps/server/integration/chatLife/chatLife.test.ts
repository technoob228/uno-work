/**
 * Every order of events in the life of a chat, within small bounds: two
 * messages and a few things that go wrong. What must hold: the agent gets a
 * message once, or the chat says why not; nothing is "working" for ever.
 *
 * The second half switches each fix off and expects the failure it was made
 * for: a model that can't find those would prove nothing.
 *
 * More: `CHAT_LIFE_WIDE=1` (about a minute).
 */
import { assert, describe, it } from "vitest";

import { type Bounds, chatLife, FIXED, type Rules } from "./chatLife.ts";
import { explore } from "./explore.ts";

const NOTHING: Omit<Bounds, "agent"> = {
  messages: 2,
  stops: 0,
  crashes: 0,
  restarts: 0,
  deaths: 0,
  hangs: 0,
  startFailures: 0,
  foreignHangs: 0,
};

const trouble: ReadonlyArray<Partial<Bounds>> = [
  {},
  { crashes: 2 },
  { restarts: 1 },
  { stops: 1, crashes: 1, startFailures: 1 },
  { deaths: 1, hangs: 1, startFailures: 1 },
  { hangs: 1, stops: 1, foreignHangs: 1 },
  ...(process.env.CHAT_LIFE_WIDE === "1"
    ? [
        { crashes: 1, restarts: 1, stops: 1 },
        { restarts: 1, deaths: 1, hangs: 1 },
        { stops: 2, hangs: 2, deaths: 1 },
        { messages: 3, stops: 1, crashes: 1 },
        { messages: 3, restarts: 1 },
      ]
    : []),
];

const told = (result: ReturnType<typeof explore>) =>
  result.violation === null
    ? "holds"
    : `${result.violation.what}:\n  ${result.violation.trace.join("\n  ")}`;

describe.each(["steers", "waits"] as const)("a chat whose agent %s", (agent) => {
  it.each(trouble)("loses and repeats nothing, and never hangs: %j", (bounds) => {
    const result = explore(chatLife({ agent, ...NOTHING, ...bounds }), 4_000_000);
    assert.isFalse(result.cut, "too many states to say anything");
    assert.strictEqual(told(result), "holds");
  });
});

const lost = "message 1 is lost without a word";
const owes = "the server still owes a message";
const failures: ReadonlyArray<readonly [keyof Rules, Partial<Bounds>, string]> = [
  ["inbox", { crashes: 1 }, lost],
  ["keptUntilRecorded", { crashes: 1 }, lost],
  ["startedIsDelivered", { agent: "waits", restarts: 1 }, "the agent gets message 1 twice"],
  ["deathNoticed", { deaths: 1 }, owes],
  ["stopEnds", { hangs: 1, stops: 1 }, "the chat looks free, its agent hangs"],
  ["startBounded", { hangs: 1 }, owes],
  ["ownLane", { foreignHangs: 1 }, owes],
  ["oneStart", { deaths: 1 }, "the chat has two agents"],
  ["lateNewsKnown", { crashes: 1 }, "message 2 is lost without a word"],
  ["takeBounded", { hangs: 1 }, owes],
];

describe("the model finds the failure each rule was made for", () => {
  it.each(failures)("without %s", (rule, bounds, what) => {
    const result = explore(
      chatLife({ agent: "steers", ...NOTHING, ...bounds }, { ...FIXED, [rule]: false }),
    );
    assert.strictEqual(result.violation?.what, what);
  });
});
