import { describe, expect, it } from "vitest";

import {
  costText,
  crewsOf,
  directionOf,
  fileNameOf,
  handedOver,
  hasReport,
  headlineOf,
  isOpenTask,
  isPullRequest,
  knowsTaskOnScreen,
  mainRun,
  modelMaker,
  modelName,
  needLabel,
  needOf,
  oneLine,
  openableAddress,
  pauseOf,
  pullRequestNumber,
  reportSource,
  runsOf,
  spendOf,
  spendOfAll,
  spendText,
  tokensText,
  tookText,
  withWhole,
  workersLine,
} from "./taskWork.logic";
import type { BotTask, NeedsYou, TaskRun } from "./types";

const AT = "2026-12-24T18:00:00Z";
const task = (extra: Partial<BotTask> = {}): BotTask => ({
  id: "t",
  bot_id: "scout",
  title: "Pricing page",
  mode: "focused",
  status: "running",
  role_tier: "coder",
  rules: [],
  summary: "",
  created_at: AT,
  updated_at: AT,
  ...extra,
});
/** What a newer or a broken service may send: not what the types promise. */
const sent = (extra: Readonly<Record<string, unknown>>) => task(extra as Partial<BotTask>);

const access: NeedsYou = {
  id: "access-a_1",
  kind: "access",
  text: "Allow running commands on “demo-work”",
  detail: "It runs commands and changes files in the bakery-shop folder.",
  since: AT,
  action: {
    type: "press_card",
    card_id: "access-a_1",
    label: "Allow",
    value: "allow_access",
    decline: { label: "Not now", value: "deny_access" },
  },
};
const run = (extra: Partial<TaskRun> = {}): TaskRun => ({
  id: "r1",
  status: "done",
  model: "claude-opus-5-6",
  started_at: "2026-12-24T18:10:00Z",
  ended_at: "2026-12-24T18:31:00Z",
  ...extra,
});

describe("openableAddress: what may open", () => {
  it("opens https pages and the bot service's own files", () => {
    expect(openableAddress(" https://shop.example/pricing?x=1 ")).toEqual({
      type: "page",
      url: "https://shop.example/pricing?x=1",
    });
    const file = { type: "file", url: "/v1/artifacts/scout/files/price%20list.csv" };
    for (const address of [
      "/v1/artifacts/scout/files/price%20list.csv",
      "/_bots/v1/artifacts/scout/files/price%20list.csv",
      "https://bots.example/v1/artifacts/scout/files/price%20list.csv",
    ]) {
      expect(openableAddress(address)).toEqual({ ...file, fileName: "price list.csv" });
    }
  });

  it.each([
    "javascript:alert(1)",
    "JavaScript:alert(1)",
    " java\nscript:alert(1)",
    "http://shop.example/",
    "data:text/html,<script>alert(1)</script>",
    "blob:https://shop.example/1",
    "file:///etc/passwd",
    "ftp://shop.example/x",
    "//evil.example/v1/artifacts/x",
    "\\\\evil.example\\x",
    "/\\evil.example/v1/artifacts/x",
    "/etc/passwd",
    "/v1/bots/scout/tasks",
    "/v1/artifacts/../bots/scout",
    "/v1/artifacts/..%2f..%2fbots",
    "/v1/artifacts/%2e%2e/bots",
    "https://name:secret@shop.example/",
    "https://",
    "shop.example/pricing",
    "",
    " ",
  ])("«%s» stays words", (address) => {
    expect(openableAddress(address)).toBeNull();
  });

  it("anything that isn't text stays out", () => {
    for (const value of [null, undefined, 7, {}, ["https://a.example"], "x".repeat(3_000)]) {
      expect(openableAddress(value)).toBeNull();
    }
  });

  it("knows a pull request by its address, a file by its name", () => {
    expect(isPullRequest("https://github.com/example/shop/pull/12")).toBe(true);
    expect(isPullRequest("https://github.com/example/shop/pull/12/files")).toBe(true);
    expect(isPullRequest("https://gitlab.com/example/shop/-/merge_requests/3")).toBe(true);
    expect(isPullRequest("https://github.com/example/shop/pulls")).toBe(false);
    expect(isPullRequest("http://github.com/example/shop/pull/12")).toBe(false);
    expect(isPullRequest("not an address")).toBe(false);
    expect(pullRequestNumber("https://github.com/example/shop/pull/12#discussion")).toBe("12");
    expect(pullRequestNumber("https://bitbucket.org/example/shop/pull-requests/7")).toBe("7");
    expect(pullRequestNumber("https://github.com/example/shop/issues/12")).toBeNull();
    expect(fileNameOf("/v1/artifacts/scout/files/%E0%A4%A.csv")).toBe("%E0%A4%A.csv");
    expect(fileNameOf("/v1/artifacts/")).toBe("File");
  });
});

describe("words", () => {
  it("one line of anybody's words, without what turns the line around", () => {
    expect(oneLine("  Two\n\nlines \t here ")).toBe("Two lines here");
    expect(oneLine("safe\u202Egnp.exe")).toBe("safe gnp.exe");
    expect(oneLine("x".repeat(300), 10)).toBe(`${"x".repeat(9)}…`);
    expect(oneLine({ text: "no" })).toBe("");
    expect(headlineOf(sent({ headline: 7 }))).toBeNull();
    expect(headlineOf(task({ headline: " Ready " }))).toBe("Ready");
  });

  it("over is over: done, failed, called off or closed", () => {
    expect(isOpenTask(task())).toBe(true);
    expect(isOpenTask(task({ status: "waiting_user" }))).toBe(true);
    expect(isOpenTask(sent({ status: "hibernating" }))).toBe(true);
    expect(isOpenTask(task({ status: "done" }))).toBe(false);
    expect(isOpenTask(task({ closed_at: AT }))).toBe(false);
  });
});

describe("knowsTaskOnScreen: whether the bot hears which task the words are about", () => {
  it("a service with any of the new fields does, an older one doesn't", () => {
    expect(knowsTaskOnScreen([])).toBe(false);
    expect(knowsTaskOnScreen([task({ status: "waiting_user", waiting_question: "?" })])).toBe(
      false,
    );
    expect(knowsTaskOnScreen([task(), task({ headline: "Ready" })])).toBe(true);
    // Empty is an answer too: an older service sends no field at all.
    expect(knowsTaskOnScreen([task({ deliverables: [] })])).toBe(true);
  });
});

describe("needOf: what it can't go on without", () => {
  it("a press that allows something comes with the whole text of what it allows", () => {
    const need = needOf(task({ status: "waiting_user", needs_you: access }))!;
    expect(need).toMatchObject({
      id: "access-a_1",
      kind: "access",
      text: "Allow running commands on “demo-work”",
      detail: "It runs commands and changes files in the bakery-shop folder.",
      step: {
        type: "press",
        cardId: "access-a_1",
        label: "Allow",
        value: "allow_access",
        decline: { label: "Not now", value: "deny_access" },
      },
    });
    expect(needLabel(need)).toBe("Needs your OK");
  });

  it("a sign-in and the person's own computer lead to their card in the chat", () => {
    const action = { type: "show_card", card_id: "access-b_2", label: "Show the card" } as const;
    const signIn = needOf(task({ needs_you: { ...access, kind: "sign_in", action } }))!;
    expect(signIn.step).toEqual({ type: "show", cardId: "access-b_2", label: "Show the card" });
    expect(needLabel(signIn)).toBe("Needs a sign-in");
    expect(needLabel({ kind: "computer" })).toBe("Needs your computer");
  });

  it("a question goes back with its own id", () => {
    const needs_you: NeedsYou = {
      id: "ask-7",
      kind: "answer",
      text: "Which opening?",
      since: AT,
      action: {
        type: "answer",
        question_id: "card_7",
        options: [{ label: "Warm", value: "warm@card_7", recommended: true }, { label: "Short" }],
      },
    };
    expect(needOf(task({ needs_you }))!.step).toEqual({
      type: "answer",
      questionId: "card_7",
      options: [{ label: "Warm", value: "warm@card_7", recommended: true }, { label: "Short" }],
    });
    const { action: _action, ...plain } = needs_you;
    expect(needOf(task({ needs_you: { ...plain, action: { type: "answer" } } }))!.step).toEqual({
      type: "answer",
      questionId: undefined,
      options: [],
    });
  });

  it("what a service will do is told to the letter and never cut", () => {
    const body = `To: anna@kim.example\n\nMessage:\n${"See computer:12, please.\n".repeat(200)}The end.`;
    const asks = (detail: string, waiting_question = `Send this email?\n${body}`) =>
      needOf(
        task({
          status: "waiting_user",
          waiting_question,
          needs_you: {
            id: "card_1",
            kind: "answer",
            text: "Send this email?",
            detail,
            since: AT,
            action: {
              type: "answer",
              question_id: "card_1",
              options: [{ label: "Allow once", value: "approve_connector_action@card_1" }],
            },
          },
        }),
      )!;
    const question = `Send this email?\n${body}`;
    // The detail beside it comes with the names of computers put into words.
    const reworded = body.replaceAll("computer:12", "the computer");
    expect(asks(reworded)).toMatchObject({ detail: body, allows: { question, about: null } });
    expect(asks(question)).toMatchObject({ detail: body, allows: { about: null } });
    expect(asks(`Two letters came.\n\n${reworded}`)).toMatchObject({
      detail: `Two letters came.\n\n${body}`,
      allows: { question, about: "Two letters came." },
    });
    // Another question than the one it says it asks: as it came.
    expect(asks("To: bob", "Delete it?\nFile: a.txt")).toMatchObject({ detail: "To: bob" });
    expect(asks("To: bob", "Delete it?\nFile: a.txt").allows).toBeUndefined();
  });

  it("an older service has only the question", () => {
    const old = task({
      status: "waiting_user",
      waiting_question: "Which opening?\n\nThe first is warm, the second tells a story.",
      question_id: "card_7",
      waiting_options: [{ label: "Warm" }],
    });
    expect(needOf(old)).toMatchObject({
      id: "task:t",
      kind: "answer",
      step: { type: "answer", questionId: "card_7", options: [{ label: "Warm" }] },
    });
    expect(needOf(old)!.detail).toContain("tells a story");
    expect(needOf(task({ status: "waiting_user" }))!.text).toBe("The bot can't go on without you.");
  });

  it("a finished task needs nothing, whatever is left in it", () => {
    for (const status of ["done", "failed", "cancelled"] as const) {
      expect(needOf(task({ status, needs_you: access }))).toBeNull();
    }
    expect(needOf(task({ status: "waiting_user", closed_at: AT, needs_you: access }))).toBeNull();
    expect(needOf(task())).toBeNull();
  });

  it("a kind and an action nobody knows: the words stay, the button doesn't", () => {
    const odd = needOf(
      sent({
        needs_you: {
          id: "n",
          kind: "telepathy",
          text: "Think of a number",
          since: AT,
          action: { type: "telepathy", label: "Send", value: "42" },
        },
      }),
    )!;
    expect(odd).toMatchObject({ kind: "other", text: "Think of a number", step: { type: "none" } });
    expect(needLabel(odd)).toBe("Needs you");
  });

  it.each([
    ["no card to press", { type: "press_card", label: "Allow", value: "allow_access" }],
    ["no words on the button", { type: "press_card", card_id: "a", value: "allow_access" }],
    ["nothing to send", { type: "press_card", card_id: "a", label: "Allow" }],
    ["a card id with a space", { type: "press_card", card_id: "a b", label: "Allow", value: "x" }],
    ["no card to show", { type: "show_card", label: "Show" }],
    ["not an action", "press"],
    ["a list", [1]],
    ["nothing", undefined],
  ])("%s: no button", (_, action) => {
    expect(needOf(sent({ needs_you: { ...access, action } }))!.step).toEqual({ type: "none" });
  });

  it("a broken need is no need while the task runs, and its question while it waits", () => {
    for (const needs_you of [null, "x", [], {}, { id: "a", text: " " }, { id: "a", text: 5 }]) {
      expect(needOf(sent({ needs_you }))).toBeNull();
      expect(
        needOf(sent({ status: "waiting_user", waiting_question: "Send it?", needs_you }))!.text,
      ).toBe("Send it?");
    }
  });

  it("without an id it stands for its own task only", () => {
    expect(needOf(sent({ needs_you: { ...access, id: undefined } }))!.id).toBe("task:t");
    expect(needOf(sent({ needs_you: { ...access, id: "two words" } }))!.id).toBe("task:t");
  });
});

describe("pauseOf: stands, and nobody has to come", () => {
  it("says why, and is never a need", () => {
    const waiting = { reason: "limit", text: "Claude is at its limit, goes on at 18:00" } as const;
    expect(pauseOf(task({ status: "queued", waiting }))).toEqual({
      reason: "limit",
      label: "Waits for the limit",
      text: waiting.text,
    });
    expect(needOf(task({ status: "queued", waiting }))).toBeNull();
  });

  it("the person's part comes first, and a finished task doesn't wait", () => {
    const waiting = { reason: "queue", text: "In line" } as const;
    expect(pauseOf(task({ waiting, needs_you: access }))).toBeNull();
    expect(pauseOf(task({ waiting, status: "done" }))).toBeNull();
  });

  it("a reason nobody knows keeps its words", () => {
    const odd = sent({ waiting: { reason: "full_moon", text: "Waits for the full moon" } });
    expect(pauseOf(odd)).toMatchObject({ label: "Paused", text: "Waits for the full moon" });
    expect(pauseOf(sent({ waiting: { reason: "toString", text: "x" } }))!.label).toBe("Paused");
    expect(pauseOf(sent({ waiting: { reason: "queue" } }))).toBeNull();
    expect(pauseOf(sent({ waiting: "soon" }))).toBeNull();
  });
});

describe("runs: which model, where, how much", () => {
  it("reads names for people and what is left out", () => {
    const [line] = runsOf(
      task({
        runs: [
          run({
            part: "The page",
            subscription: { id: "p", label: "Claude Max" },
            computer: { id: "101", name: "demo-work", kind: "temporary" },
            usage: { tokens_in: 182_000, tokens_out: 9_400, cost_usd: 0 },
          }),
        ],
      }),
    );
    expect(line).toEqual({
      id: "r1",
      state: "done",
      part: "The page",
      model: "Opus 5.6",
      maker: "claude",
      plan: "Claude Max",
      computer: "demo-work",
      temporary: true,
      note: null,
      tookMs: 21 * 60_000,
      tokensIn: 182_000,
      tokensOut: 9_400,
      // Zero is what a service without a price sends: never "$0".
      cost: null,
    });
  });

  it("the model that works now is the last one running, else the last one", () => {
    const runs = [
      run({ id: "a", status: "running", model: "gemini-4-neon-xhigh" }),
      run({ id: "b", status: "done" }),
    ];
    expect(mainRun(task({ runs }))!.model).toBe("Neon");
    expect(mainRun(task({ runs: [run({ id: "a" }), run({ id: "b" })] }))!.id).toBe("b");
    expect(mainRun(task())).toBeNull();
  });

  it("a state and a model nobody knows don't break the line", () => {
    const [odd, broken] = runsOf(
      sent({ runs: [{ id: "x", status: "dreaming", model: "acme/llama-9" }, null, {}, "x"] }),
    );
    expect(odd).toMatchObject({ state: "unknown", model: "llama-9", maker: null });
    expect(broken).toMatchObject({ id: "run-1", state: "unknown", model: null, tookMs: null });
    expect(runsOf(sent({ runs: "none" }))).toEqual([]);
  });

  it("names the makers", () => {
    expect(
      [
        "claude-opus-5-6",
        "gpt-6-sol",
        "gemini-4-neon",
        "grok-4.7",
        "xiaomi/mimo-v2",
        "llama-9",
      ].map(modelMaker),
    ).toEqual(["claude", "openai", "gemini", "grok", "uno", null]);
    expect(modelName("gpt-6-sol")).toBe("GPT-6 Sol");
    expect(modelName(undefined)).toBeNull();
  });

  it("says once who and where", () => {
    const runs = runsOf(
      task({
        runs: [
          run({ computer: { id: "1", name: "demo-work", kind: "cloud" } }),
          run({ model: "gemini-4-neon", computer: { id: "1", name: "demo-work", kind: "cloud" } }),
          run({ computer: { id: "2", name: "spare-1", kind: "temporary" } }),
        ],
      }),
    );
    expect(workersLine(runs)).toBe("Opus 5.6, Neon · demo-work, spare-1");
    expect(workersLine([])).toBe("");
  });

  it("many computers are a number, and hundreds of goes are a few models", () => {
    const max = { id: "p", label: "Claude Max" };
    const runs = runsOf(
      task({
        runs: Array.from({ length: 300 }, (_, i) =>
          run({
            id: `r${i}`,
            status: i > 297 ? "running" : i === 0 ? "failed" : "done",
            computer: { id: `w${i % 40}`, name: `worker-${i % 40}`, kind: "temporary" },
            usage: { tokens_in: 900, tokens_out: 100 },
            ...(i % 3 === 0 ? { model: "gemini-4-neon" } : { subscription: max }),
          }),
        ),
      }),
    );
    expect(workersLine(runs)).toBe("Neon, Opus 5.6 · 40 computers");
    expect(crewsOf(runs).map(({ id: _id, ...crew }) => crew)).toEqual([
      {
        model: "Opus 5.6",
        maker: "claude",
        plan: "Claude Max",
        computers: "40 computers",
        goes: 200,
        states: { done: 198, running: 2 },
        tokens: 200_000,
      },
      {
        model: "Neon",
        maker: "gemini",
        plan: null,
        computers: "40 computers",
        goes: 100,
        states: { failed: 1, done: 99 },
        tokens: 100_000,
      },
    ]);
  });

  it("one model on two plans is two crews; a go that says nothing of itself is one too", () => {
    const runs = runsOf(
      sent({
        runs: [
          run({ id: "a", subscription: { id: "1", label: "Claude Max" } }),
          run({ id: "b" }),
          { id: "c", status: "done" },
        ],
      }),
    );
    expect(crewsOf(runs).map(({ model, plan, computers }) => [model, plan, computers])).toEqual([
      ["Opus 5.6", "Claude Max", ""],
      ["Opus 5.6", null, ""],
      [null, null, ""],
    ]);
    expect(crewsOf([])).toEqual([]);
  });
});

describe("spend: never a price nobody knows", () => {
  const plan = { id: "p", label: "Claude Max" };
  const usage = { tokens_in: 182_000, tokens_out: 9_400 };

  it("on a plan there is no price, and the words say so", () => {
    const t = task({
      runs: [run({ subscription: plan, usage })],
      usage_summary: { tokens_in: 251_000, tokens_out: 13_400, cost_usd: null },
    });
    expect(spendText(spendOf(t)!)).toBe("251K tokens in, 13K out · on your plans");
  });

  it("adds the goes up when there is no sum", () => {
    const t = task({
      runs: [
        run({ subscription: plan, usage }),
        run({ usage: { ...usage, cost_usd: 0.4 } }),
        run({ usage: { cost_usd: 0.02 } }),
      ],
    });
    expect(spendText(spendOf(t)!)).toBe("364K tokens in, 19K out · $0.42, the rest on your plans");
  });

  it("a go without a price makes the sum «at least»", () => {
    const t = task({ runs: [run({ usage: { cost_usd: 0.4 } }), run({ usage })] });
    expect(spendText(spendOf(t)!)).toBe("182K tokens in, 9.4K out · at least $0.40");
    const small = task({ runs: [run({ usage: { cost_usd: 0.004 } }), run()] });
    expect(spendText(spendOf(small)!)).toBe("less than $0.01");
  });

  it("the parts of a job are added up; what is unknown in one is said of them all", () => {
    const onPlan = task({ runs: [run({ subscription: plan, usage })] });
    const paid = task({
      runs: [run()],
      usage_summary: { tokens_in: 18_000, tokens_out: 600, cost_usd: 0.4 },
    });
    expect(spendText(spendOfAll([onPlan, paid, task()])!)).toBe(
      "200K tokens in, 10K out · $0.40, the rest on your plans",
    );
    const unknown = task({ runs: [run({ usage })] });
    expect(spendText(spendOfAll([paid, unknown])!)).toBe(
      "200K tokens in, 10K out · at least $0.40",
    );
    expect(spendOfAll([task(), task()])).toBeNull();
    expect(spendOfAll([])).toBeNull();
  });

  it("nothing known: nothing said", () => {
    expect(spendOf(task())).toBeNull();
    expect(spendOf(task({ runs: [run()] }))).toBeNull();
    const zeros = { tokens_in: 0, tokens_out: 0, cost_usd: 0 };
    expect(spendOf(task({ runs: [run()], usage_summary: zeros }))).toBeNull();
    expect(
      spendOf(sent({ usage_summary: { tokens_in: "many", cost_usd: Number.NaN } })),
    ).toBeNull();
  });

  it("writes amounts short", () => {
    expect(
      [1, 999, 1_000, 9_400, 9_960, 182_400, 999_499, 999_600, 1_250_000].map(tokensText),
    ).toEqual(["1", "999", "1K", "9.4K", "10K", "182K", "999K", "1M", "1.3M"]);
    expect([0.004, 0.42, 12].map(costText)).toEqual(["less than $0.01", "$0.42", "$12.00"]);
    expect([20_000, 21 * 60_000, 60 * 60_000, 65 * 60_000].map(tookText)).toEqual([
      "under a minute",
      "21 min",
      "1 h",
      "1 h 5 min",
    ]);
  });
});

describe("handedOver: what came out, each thing once", () => {
  const pr = "https://github.com/example/shop/pull/12";
  const site = "https://preview.shop.example/pricing";

  it("keeps the order of the service and puts the report last", () => {
    const t = task({
      status: "done",
      deliverables: [
        { id: "d0", kind: "report", title: "What was done", doc_id: "doc_9" },
        { id: "d1", kind: "pr", title: "Pricing page", url: pr },
        { id: "d2", kind: "site", title: "Preview", url: site },
        { id: "d3", kind: "file", title: "", url: "/v1/artifacts/scout/files/price-list.csv" },
        { id: "d4", kind: "image", title: "On a phone", url: "/v1/artifacts/scout/shots/a.png" },
        { id: "d5", kind: "file", title: "Letter", doc_id: "doc_letter", url: site },
      ],
      report: { title: "Pricing page: what was done", doc_id: "doc_9", updated_at: AT },
    });
    expect(handedOver(t)!.map(({ kind, title, target }) => [kind, title, target?.type])).toEqual([
      ["pr", "Pricing page", "page"],
      ["site", "Preview", "page"],
      ["file", "price-list.csv", "file"],
      ["image", "On a phone", "file"],
      ["doc", "Letter", "doc"],
      ["report", "Pricing page: what was done", "report"],
    ]);
  });

  it("the same address named twice stands once", () => {
    const t = task({
      deliverables: [
        { id: "a", kind: "site", title: "Preview", url: site },
        { id: "b", kind: "site", title: "Preview again", url: `${site} ` },
      ],
    });
    expect(handedOver(t)!.map((item) => item.id)).toEqual(["a"]);
  });

  it("what must not open is a name without a link, not a missing line", () => {
    const list = handedOver(
      sent({
        deliverables: [
          { id: "x1", kind: "site", title: "Script", url: "javascript:alert(1)" },
          { id: "x2", kind: "hologram", title: "New kind", url: site },
          { id: "x3", kind: "hologram", title: "New kind, nothing to open" },
          { id: "x4", kind: "file" },
          null,
          "text",
        ],
      }),
    )!;
    expect(list.map(({ id, kind, target }) => [id, kind, target?.type ?? null])).toEqual([
      ["x1", "site", null],
      ["x2", "site", "page"],
      ["x3", "other", null],
    ]);
  });

  it("an older task has none of it, an empty list is an answer", () => {
    expect(handedOver(task())).toBeNull();
    expect(handedOver(sent({ deliverables: "none" }))).toBeNull();
    expect(handedOver(task({ deliverables: [] }))).toEqual([]);
  });
});

describe("the report: doc, then address, then words", () => {
  const report = { title: "What was done", updated_at: AT };
  const url = "https://shop.example/report";

  it("takes them in that order", () => {
    expect(reportSource(task({ report: { ...report, doc_id: "d", url, text: "# Hi" } }))).toEqual({
      type: "doc",
      docId: "d",
    });
    expect(reportSource(task({ report: { ...report, url, text: "# Hi" } }))).toEqual({
      type: "page",
      url,
    });
    expect(reportSource(task({ report: { ...report, text: "# Hi" } }))).toEqual({
      type: "text",
      text: "# Hi",
    });
  });

  it("an address that must not open gives way to the words", () => {
    const bad = { ...report, url: "javascript:alert(1)" };
    expect(reportSource(task({ report: { ...bad, text: "# Hi" } }))?.type).toBe("text");
    expect(reportSource(task({ report: bad }))).toBeNull();
    expect(hasReport(task({ report: bad }))).toBe(false);
    // Nothing to open: the name stays, so the person knows there was one.
    expect(handedOver(task({ report: bad }))).toEqual([
      { id: "report", kind: "report", title: "What was done", target: null },
    ]);
  });

  it("in a list its words are left out, and it still counts", () => {
    expect(hasReport(task({ report }))).toBe(true);
    expect(reportSource(task({ report }))).toBeNull();
    expect(handedOver(task({ report }))!.at(-1)!.target).toEqual({ type: "report" });
  });

  it("no report: no field, no tab", () => {
    expect(hasReport(task())).toBe(false);
    expect(hasReport(sent({ report: "yes" }))).toBe(false);
    expect(reportSource(sent({ report: [] }))).toBeNull();
  });
});

describe("withWhole: the list says how it stands, the full form tells the rest", () => {
  const run = (id: string, extra: Partial<TaskRun> = {}): TaskRun => ({
    id,
    status: "done",
    model: "claude-opus-5-6",
    started_at: AT,
    ...extra,
  });

  it("keeps every go, with the last one as the list has it now", () => {
    const whole = task({ runs: [run("r1"), run("r2", { status: "running" })], runs_total: 2 });
    const listed = task({ status: "done", runs: [run("r2", { ended_at: AT })], runs_total: 2 });
    const now = withWhole(listed, whole);
    expect(now.status).toBe("done");
    expect(now.runs).toEqual([run("r1"), run("r2", { ended_at: AT })]);
  });

  it("a go that began after the full form was read stands at the end", () => {
    const now = withWhole(task({ runs: [run("r3")] }), task({ runs: [run("r1"), run("r2")] }));
    expect(now.runs?.map(({ id }) => id)).toEqual(["r1", "r2", "r3"]);
  });

  it("the words of the report come from the full form, its name and place from the list", () => {
    const whole = task({ report: { title: "Old name", text: "## Done", updated_at: AT } });
    const listed = task({ report: { title: "Prices", updated_at: AT } });
    expect(withWhole(listed, whole).report).toEqual({
      title: "Prices",
      text: "## Done",
      updated_at: AT,
    });
  });

  it("what the list has no more is gone, however lately the full form was read", () => {
    const now = withWhole(task(), task({ needs_you: access, waiting_question: "Which one?" }));
    expect(needOf(now)).toBeNull();
    expect(now.waiting_question).toBeUndefined();
  });

  it("broken goes and a broken report on either side break nothing", () => {
    const broken = sent({ runs: { id: "x" }, report: "words", usage_summary: null });
    expect(runsOf(withWhole(task({ runs: [run("r1")] }), broken))).toHaveLength(1);
    expect(runsOf(withWhole(broken, task({ runs: [run("r1")] })))).toHaveLength(1);
    expect(reportSource(withWhole(broken, broken))).toBeNull();
    expect(runsOf(withWhole(broken, broken))).toEqual([]);
  });
});

describe("rows", () => {
  it("two things or two goes sent under one id are still two rows", () => {
    const twice = sent({
      deliverables: [
        { id: "d", kind: "site", title: "One", url: "https://shop.example/1" },
        { id: "d", kind: "site", title: "Two", url: "https://shop.example/2" },
        { id: "report", kind: "file", title: "Three", url: "https://shop.example/3" },
      ],
      report: { title: "What was done", text: "Words", updated_at: AT },
      runs: [
        { id: "r", status: "done", model: "a" },
        { id: "r", status: "done", model: "b" },
      ],
    });
    const things = handedOver(twice)!;
    expect(things.map(({ title }) => title)).toEqual(["One", "Two", "Three", "What was done"]);
    expect(new Set(things.map(({ id }) => id)).size).toBe(4);
    expect(new Set(runsOf(twice).map(({ id }) => id)).size).toBe(2);
  });

  it("a direction is a name or nothing", () => {
    expect(directionOf(sent({ workstream: { id: "p", title: " Online\nshop " } }))).toBe(
      "Online shop",
    );
    for (const workstream of [undefined, null, "shop", { id: "p" }, { title: { a: 1 } }]) {
      expect(directionOf(sent({ workstream }))).toBeNull();
    }
  });
});
