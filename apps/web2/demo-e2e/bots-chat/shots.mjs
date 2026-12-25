/**
 * Proofs of the bots' chat: the same script films it before and after a change,
 * on the same pretend conversations (`service.mjs`). The app is the real one;
 * the bots' answers are written in advance.
 *
 *   node demo-e2e/bots-chat/service.mjs 5795 &
 *   APP=http://localhost:5794 OUT=/tmp/proofs node demo-e2e/bots-chat/shots.mjs after P9 P22
 *
 * The first word names the files (`P9-after.png`), the rest pick what to take
 * (all by default; `films` or `stills` for one kind).
 */
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";

import { film, glide, POINTER, press } from "./film.mjs";
import { ASKS, LINE_STATES, MONEY_ASKS } from "./scenes.mjs";

const APP = process.env.APP ?? "http://localhost:5794";
const BOTS = process.env.BOTS ?? "http://localhost:5795";
const OUT = process.env.OUT ?? "/tmp/bots-chat-proofs";
const [name = "after", ...rest] = process.argv.slice(2);
const kinds = new Set(rest.filter((word) => word === "films" || word === "stills"));
const picked = new Set(rest.filter((word) => /^P\d+$/.test(word)));
const wants = (proof, kind) =>
  (picked.size === 0 || picked.has(proof)) && (kinds.size === 0 || kinds.has(kind));

const WIDE = { width: 1280, height: 860 };
const NARROW = { width: 430, height: 860 };

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch();
const tell = (path, body) =>
  fetch(`${BOTS}${path}`, { method: "POST", body: JSON.stringify(body ?? {}) }).then((answer) =>
    answer.json(),
  );

/** A fresh window on one bot's chat; the demo's own helper card is out of the picture. */
export async function open(
  bot,
  { theme = "dark", size = WIDE, scale = 2, reduced = false, keep = false } = {},
) {
  if (!keep) await tell("/__reset");
  const context = await browser.newContext({
    viewport: size,
    deviceScaleFactor: scale,
    colorScheme: theme,
    reducedMotion: reduced ? "reduce" : "no-preference",
  });
  context.setDefaultTimeout(20_000);
  await context.addInitScript(POINTER);
  await context.addInitScript(() => {
    const style = document.createElement("style");
    style.textContent =
      '[data-testid="demo-panel-pill"],[data-testid="demo-panel"],.tsqd-parent-container{display:none!important}';
    addEventListener("DOMContentLoaded", () => document.head.append(style));
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => console.log("page error:", error.message.slice(0, 200)));
  await page.goto(
    `${APP}/?demo=assist&world=live&lc=connected&panel=closed&botsUrl=${encodeURIComponent(BOTS)}&botsKey=demo#/bots/${bot}`,
    { waitUntil: "domcontentloaded", timeout: 120_000 },
  );
  await page.waitForFunction(() => document.body.innerText.length > 40, null, { timeout: 120_000 });
  await page.waitForTimeout(1200);
  const later = page.getByText(/^(Close|Set up later)$/).first();
  if (await later.isVisible().catch(() => false)) {
    await later.click();
    await page.waitForTimeout(500);
  }
  await page.evaluate((to) => (location.hash = `#/bots/${to}`), bot);
  await page
    .getByTestId("bot-composer")
    .or(page.getByTestId("bot-message-input"))
    .first()
    .waitFor();
  await page.waitForTimeout(1500);
  return page;
}

const shot = async (page, file) => {
  await page.mouse.move(size(page).width - 6, 300);
  await page.evaluate(() => document.getElementById("shot-pointer")?.remove());
  await page.waitForTimeout(350);
  await page.screenshot({ path: `${OUT}/${file}.png` });
  console.log("still", file);
};
const size = (page) => page.viewportSize();
const close = (page) => page.context().close();

/** The chat scrolled so that this message starts near the top. */
async function toMessage(page, id, offset = 24) {
  await page.evaluate(
    ({ id, offset }) => {
      const stream = document.querySelector('[data-testid="bot-stream"]');
      const row = document.querySelector(`[data-message-id="${id}"]`);
      const top = (row.firstElementChild ?? row).getBoundingClientRect().top;
      stream.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true }));
      stream.scrollTop += top - stream.getBoundingClientRect().top - offset;
    },
    { id, offset },
  );
  await page.waitForTimeout(400);
}

async function say(page, words, { pace = 34 } = {}) {
  const box = page.getByTestId("bot-message-input");
  await press(page, box);
  await box.pressSequentially(words, { delay: pace });
  await page.waitForTimeout(260);
  await page.keyboard.press("Enter");
}
/** The answer to the last message is on screen, whole. */
async function answered(page, bot, words) {
  await page.getByText(words).last().waitFor({ timeout: 20_000 });
  await page.waitForTimeout(900);
}

const LOOKS = [
  ["", {}],
  ["-light", { theme: "light" }],
  ["-narrow", { size: NARROW }],
];

/** The same picture in the dark, in the light and in a narrow window. */
async function stills(proof, bot, take, sizes = {}) {
  if (!wants(proof, "stills")) return;
  for (const [suffix, look] of LOOKS) {
    const base = look.size ? sizes.narrow : sizes.wide;
    const page = await open(bot, { ...look, ...(base ? { size: base } : {}) });
    await take(page, suffix);
    await shot(page, `${proof}-${name}${sizes.suffix ?? ""}${suffix}`);
    await close(page);
  }
}

/** Pieces of the screen under each other, each with a word about it. */
async function sheet(context, theme, rows, file) {
  const page = await context.newPage();
  const [paper, ink] = theme === "dark" ? ["#0b0b0c", "#9a9aa2"] : ["#f1f1f3", "#5c5c66"];
  await page.setContent(
    `<body style="margin:0;background:${paper};font:13px system-ui;color:${ink}"><div id="all" style="display:grid;grid-template-columns:190px auto;gap:10px 18px;align-items:center;padding:20px 24px;width:max-content">${rows
      .map(
        ([words, data, width]) =>
          `<div>${words}</div><img style="display:block;width:${width}px;border-radius:8px" src="data:image/png;base64,${data}">`,
      )
      .join("")}</div></body>`,
  );
  await page.locator("#all").screenshot({ path: `${OUT}/${file}.png` });
  console.log("still", file);
}

// ── П1: a glued answer ───────────────────────────────────────────────────────
await stills("P1", "olive", (page) => toMessage(page, "olive-m3", 20), {
  narrow: { width: 430, height: 940 },
});
if (wants("P1", "stills")) {
  const page = await open("olive");
  await toMessage(page, "olive-m1", 20);
  await shot(page, `P1-${name}-older-english`);
  await close(page);
}

// ── П8: a long answer, and the bot at work ───────────────────────────────────
await stills("P8", "pip", (page) => toMessage(page, "pip-m3", 20), {
  wide: { width: 1280, height: 1500 },
  narrow: { width: 430, height: 1720 },
});
if (wants("P8", "films")) {
  const page = await open("pip", { scale: 1 });
  const length = await film(page, `${OUT}/P8-${name}.mp4`, async () => {
    await say(page, "Да, ставь");
    await answered(page, "pip", "напишу, когда заработает");
    await page.waitForTimeout(2600);
    await tell("/__do", {
      bot: "pip",
      tasks: [
        {
          id: "pip-stock",
          status: "waiting_user",
          title: "Остаток на странице меню",
          waiting_question: "Писать «осталось мало» словами или числом?",
          question_id: "card_stock",
        },
      ],
      messages: [
        {
          sender: "bot",
          text: "Порог работает. Один вопрос, и включаю.",
          task_ids: ["pip-stock"],
          cards: [
            {
              kind: "choice",
              id: "card_stock",
              task_id: "pip-stock",
              question: "Как писать, что осталось мало?",
              options: [
                { label: "Числом: «Осталось 7»", value: "number@card_stock", recommended: true },
                { label: "Словами", value: "words@card_stock" },
              ],
            },
          ],
        },
      ],
    });
    await page.getByText("Как писать, что осталось мало?").last().waitFor();
    await page.waitForTimeout(2600);
    await press(page, page.getByRole("button", { name: /Числом/ }).last());
    await page.waitForTimeout(3000);
    await tell("/__do", {
      bot: "pip",
      tasks: [
        {
          id: "pip-stock",
          status: "done",
          summary: "Остаток виден на странице меню: menu/stock.html",
        },
      ],
      messages: [
        {
          sender: "bot",
          text: "Включил. На странице меню теперь видно, сколько осталось.",
          task_ids: ["pip-stock"],
        },
      ],
    });
    await page.getByText("Включил. На странице").last().waitFor();
    await page.waitForTimeout(3200);
  });
  console.log("film P8", length.toFixed(1));
  await close(page);
}

// ── П9: tasks stay out of the conversation ───────────────────────────────────
await stills("P9", "basil", (page) => toMessage(page, "basil-m1", 20), {
  wide: { width: 1280, height: 1240 },
  narrow: { width: 430, height: 1240 },
});
if (wants("P9", "stills")) {
  const page = await open("thirty", { size: { width: 1280, height: 1000 } });
  await toMessage(page, "thirty-m1", 20);
  await shot(page, `P9-${name}-thirty`);
  await close(page);
}
// Eight tasks and one permission, then the summary the bot keeps up to date.
await stills("P9", "fern", async () => undefined, { suffix: "-one-permission" });
await stills("P9", "juniper", async () => undefined, { suffix: "-digest" });
/** The line under the box in every case, one above another. */
if (wants("P9", "stills")) {
  for (const theme of ["dark", "light"]) {
    const page = await open("wren", { theme, size: { width: 1080, height: 700 } });
    const rows = [];
    for (const [words, tasks] of Object.entries(LINE_STATES)) {
      await tell("/__reset");
      await tell("/__do", { bot: "wren", tasks });
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.getByTestId("bot-quiet-line").waitFor();
      await page.waitForTimeout(2600);
      await page.evaluate(() => document.getElementById("shot-pointer")?.remove());
      const box = await page.getByTestId("bot-quiet-line").boundingBox();
      const clip = { x: box.x - 24, y: box.y - 4, width: box.width + 48, height: box.height + 8 };
      rows.push([words, (await page.screenshot({ clip })).toString("base64"), clip.width]);
    }
    await sheet(page.context(), theme, rows, `P9-${name}-line${theme === "light" ? "-light" : ""}`);
    await close(page);
  }
}
if (wants("P9", "films")) {
  const page = await open("basil", { scale: 1 });
  await toMessage(page, "basil-m1", 20);
  const length = await film(page, `${OUT}/P9-${name}.mp4`, async () => {
    const stream = await page.getByTestId("bot-stream").boundingBox();
    await glide(page, { x: stream.x + stream.width / 2, y: stream.y + 260 });
    for (let turn = 0; turn < 16; turn += 1) {
      await page.mouse.wheel(0, 90);
      await page.waitForTimeout(110);
    }
    await page.waitForTimeout(900);
    await press(page, page.getByTestId("bot-task-line"));
    await page.waitForTimeout(2400);
    const row = page.getByText("Страница предзаказов").last();
    await press(page, row);
    await page.waitForTimeout(2600);
    await tell("/__do", {
      bot: "basil",
      tasks: [
        {
          id: "b-pay",
          status: "done",
          title: "Проверка оплаты с телефона",
          summary: "Пробный заказ оплачен: checks/pay.md",
        },
        ...["4", "5"].map((n) => ({ id: `b-s${n}`, status: "done", summary: "Цена та же" })),
      ],
      messages: [
        {
          sender: "system",
          text: "",
          task_ids: ["b-pay"],
          for_bot: "**Проверка оплаты**\nОплачено",
        },
        {
          sender: "bot",
          text: "Оплата с телефона проходит. Поставщики прислали цены, мука дороже на 4 %.",
          task_ids: ["b-pay"],
        },
      ],
    });
    await page.getByText("Оплата с телефона проходит").last().waitFor();
    await page.waitForTimeout(3600);
  });
  console.log("film P9", length.toFixed(1));
  await close(page);
}

// ── П22: which one do you like ───────────────────────────────────────────────
await stills("P22", "maple", (page) => toMessage(page, "maple-m5", 20), {
  narrow: { width: 430, height: 1300 },
});
if (wants("P22", "films")) {
  const page = await open("maple", { scale: 1 });
  const length = await film(page, `${OUT}/P22-${name}.mp4`, async () => {
    const card = page.getByTestId("bot-choice-card-card_hero");
    await page.waitForTimeout(700);
    for (const label of ["Тёплый прилавок", "Ночь у печи", "Сразу меню"]) {
      await glide(page, card.getByRole("button", { name: new RegExp(label) }).first());
      await page.waitForTimeout(650);
    }
    const expand = card.getByRole("button", { name: /Expand.*Ночь у печи/ });
    if (await expand.count()) {
      await press(page, expand.first());
      await page.waitForTimeout(1900);
      const next = page.getByRole("button", { name: "Next option" });
      if (await next.count()) {
        await press(page, next);
        await page.waitForTimeout(1500);
        await press(page, page.getByRole("button", { name: "Previous option" }));
        await page.waitForTimeout(1200);
      }
      await page.keyboard.press("Escape");
      await page.waitForTimeout(700);
    }
    await press(page, card.getByRole("button", { name: /Ночь у печи/ }).first());
    await answered(page, "maple", "покажу на телефоне");
    await page.waitForTimeout(1400);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("bot-choice-card-card_hero").waitFor({ timeout: 30_000 });
    await page.waitForTimeout(2600);
  });
  console.log("film P22", length.toFixed(1));
  await close(page);
}

// ── П23: no, not like that ───────────────────────────────────────────────────
for (const [bot, suffix] of [
  ["clove", ""],
  ["sketch", "-scheme"],
]) {
  if (wants("P23", "stills")) {
    for (const [look, options] of LOOKS) {
      const page = await open(bot, {
        ...options,
        ...(options.size ? {} : { size: { width: 1280, height: 860 } }),
      });
      for (const words of ASKS.slice(1, 3)) {
        await say(page, words, { pace: 0 });
        await page.waitForTimeout(6500);
      }
      await shot(page, `P23-${name}${suffix}${look}`);
      await close(page);
    }
  }
}
if (wants("P23", "stills")) {
  for (const [look, options] of LOOKS) {
    const page = await open("sketch", options);
    for (const words of [...ASKS.slice(1), ...MONEY_ASKS]) {
      await say(page, words, { pace: 0 });
      await page.waitForTimeout(5500);
    }
    await shot(page, `P23-${name}-table${look}`);
    await close(page);
  }
}
if (wants("P23", "films")) {
  for (const [bot, suffix] of [
    ["clove", ""],
    ["sketch", "-scheme"],
  ]) {
    const page = await open(bot, { scale: 1 });
    const length = await film(page, `${OUT}/P23-${name}${suffix}.mp4`, async () => {
      await page.waitForTimeout(900);
      for (const words of ASKS.slice(1)) {
        await say(page, words);
        await page.waitForTimeout(6200);
      }
      const older = page.getByRole("button", { name: "Earlier version", exact: true });
      const folded = page.getByTestId("bot-card-earlier-version");
      if (!(await older.count()) && (await folded.count())) {
        await page.mouse.move(640, 300);
        for (let turn = 0; turn < 9; turn += 1) {
          await page.mouse.wheel(0, -140);
          await page.waitForTimeout(110);
        }
        await press(page, folded.first());
        await page.waitForTimeout(2200);
      }
      if (await older.count()) {
        for (let turn = 0; turn < 3; turn += 1) {
          await press(page, older.first());
          await page.waitForTimeout(950);
        }
        for (let turn = 0; turn < 3; turn += 1) {
          await press(page, page.getByRole("button", { name: "Later version" }).first());
          await page.waitForTimeout(700);
        }
      }
      await page.waitForTimeout(800);
    });
    console.log("film P23", bot, length.toFixed(1));
    await close(page);
  }
}

await browser.close();
