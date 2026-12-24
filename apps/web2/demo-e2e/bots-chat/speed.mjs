/**
 * How fast a long chat (260 messages) is drawn: two builds of the app, one after
 * the other, several times, the middle value of each.
 *
 *   node demo-e2e/bots-chat/service.mjs 5795 &
 *   node demo-e2e/bots-chat/speed.mjs before=http://before.localhost:5794 after=http://after.localhost:5794
 *
 * ROUNDS (5) and SLOW (4: the processor four times slower, as on a weak laptop).
 */
import { chromium } from "playwright";

const BOTS = process.env.BOTS ?? "http://localhost:5795";
const ROUNDS = Number(process.env.ROUNDS ?? 5);
const SLOW = Number(process.env.SLOW ?? 4);
const builds = process.argv.slice(2).map((word) => word.split(/=(.*)/s).slice(0, 2));
if (builds.length === 0) throw new Error("name=address …");

const middle = (numbers) => numbers.toSorted((a, b) => a - b)[Math.floor(numbers.length / 2)];
const tell = (path, body) =>
  fetch(`${BOTS}${path}`, { method: "POST", body: JSON.stringify(body ?? {}) });

async function once(address) {
  await tell("/__reset");
  const browser = await chromium.launch();
  try {
    const page = await (
      await browser.newContext({ viewport: { width: 1280, height: 860 } })
    ).newPage();
    page.setDefaultTimeout(60_000);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Performance.enable");
    const work = async () => {
      const { metrics } = await cdp.send("Performance.getMetrics");
      const of = (name) => metrics.find((metric) => metric.name === name).value * 1000;
      return {
        script: of("ScriptDuration"),
        style: of("RecalcStyleDuration") + of("LayoutDuration"),
        all: of("TaskDuration"),
      };
    };
    const spent = async (act) => {
      const from = await work();
      const started = performance.now();
      await act();
      const took = performance.now() - started;
      const to = await work();
      return {
        took,
        script: to.script - from.script,
        style: to.style - from.style,
        all: to.all - from.all,
      };
    };
    const rows = () => page.locator('[data-testid="bot-stream"] [data-message-id]').count();
    const settled = () =>
      page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      );

    await page.goto(
      `${address}/?demo=assist&world=live&lc=connected&panel=closed&botsUrl=${encodeURIComponent(BOTS)}&botsKey=demo#/bots/sage`,
    );
    await page.waitForFunction(() => document.body.innerText.length > 40);
    await page.waitForTimeout(1500);
    await page.evaluate(() => (location.hash = "#/bots/sage"));
    await page.getByTestId("bot-message-input").waitFor();
    await page.waitForTimeout(2500);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: SLOW });

    const result = {};
    result.open = await spent(async () => {
      await page.evaluate(() => (location.hash = "#/bots/rye"));
      await page.getByTestId("bot-load-earlier").waitFor();
      await settled();
    });
    await page.waitForTimeout(1500);

    // The whole history, page by page.
    result.history = { took: 0, script: 0, style: 0, all: 0 };
    for (;;) {
      const more = page.getByTestId("bot-load-earlier");
      if (!(await more.count())) break;
      const before = await rows();
      const step = await spent(async () => {
        await more.evaluate((button) => button.click());
        await page
          .waitForFunction(
            (count) =>
              document.querySelectorAll('[data-testid="bot-stream"] [data-message-id]').length >
                count || !document.querySelector('[data-testid="bot-load-earlier"]'),
            before,
          )
          .catch(() => undefined);
        await settled();
      });
      for (const key of Object.keys(step)) result.history[key] += step[key];
      await page.waitForTimeout(700);
    }
    result.messages = await page.evaluate(
      () => document.querySelectorAll('[data-testid="bot-stream"] [data-message-id]').length,
    );

    // Forty letters typed with the whole history on screen.
    const box = page.getByTestId("bot-message-input");
    await box.click();
    await page.waitForTimeout(400);
    result.typing = await spent(async () => {
      for (const letter of "как дела с партией номер сто двенадцать да") {
        await page.keyboard.type(letter);
        await settled();
      }
    });

    // An answer of some 200 words, written while the history stands above it.
    await page.evaluate(() => {
      window.rowsBefore = document.querySelectorAll(
        '[data-testid="bot-stream"] [data-message-id]',
      ).length;
      window.longest = 0;
      window.slow = 0;
      let last = performance.now();
      const tick = (now) => {
        window.longest = Math.max(window.longest, now - last);
        if (now - last > 50) window.slow += 1;
        last = now;
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    result.answer = await spent(async () => {
      await page.keyboard.press("Enter");
      await page.waitForFunction(
        () => {
          const rows = document.querySelectorAll('[data-testid="bot-stream"] [data-message-id]');
          const last = rows[rows.length - 1];
          return (
            rows.length > window.rowsBefore &&
            last.dataset.messageId !== "live-reply" &&
            last.innerText.includes("Поставить это на завтра?")
          );
        },
        null,
        { polling: 100 },
      );
      await settled();
    });
    Object.assign(
      result.answer,
      await page.evaluate(() => ({ longest: window.longest, slow: window.slow })),
    );
    return result;
  } finally {
    await browser.close();
  }
}

const runs = Object.fromEntries(builds.map(([name]) => [name, []]));
for (let round = 0; round < ROUNDS; round += 1) {
  // The order changes every round: whoever goes second meets a warmer machine.
  for (const [name, address] of round % 2 ? builds.toReversed() : builds) {
    const run = await once(address);
    runs[name].push(run);
    console.log(
      round + 1,
      name,
      JSON.stringify(run, (_, value) => (typeof value === "number" ? Math.round(value) : value)),
    );
  }
}
console.log(`\nMiddle of ${ROUNDS} runs, processor ${SLOW} times slower, milliseconds`);
const lines = [
  ["open the chat (50 messages), work", (run) => run.open.all],
  ["load all the history, work", (run) => run.history.all],
  ["  of it scripts", (run) => run.history.script],
  ["  of it styles and layout", (run) => run.history.style],
  ["type one letter, work", (run) => run.typing.all / 42],
  ["write an answer, work", (run) => run.answer.all],
  ["  of it scripts", (run) => run.answer.script],
  ["  of it styles and layout", (run) => run.answer.style],
  ["  longest frame", (run) => run.answer.longest],
  ["  frames over 50 ms", (run) => run.answer.slow],
  ["messages on screen", (run) => run.messages],
];
for (const [words, of] of lines) {
  console.log(
    words.padEnd(38),
    ...builds.map(([name]) => `${name} ${middle(runs[name].map(of)).toFixed(1)}`.padEnd(20)),
  );
}
