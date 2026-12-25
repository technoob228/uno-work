// One sheet: how another app shows work given to helpers, and the same places here.
// Its pictures are not in the repository: the folder with them is an argument.
//   node demo-e2e/bots-panel/beside.mjs <build-dir> <their-pictures> <out.png>
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { launch, openScene, pause } from "./stage.mjs";

const [, , dir, theirs, out] = process.argv;
const browser = await launch();
const id = (page, name) => page.locator(`[data-testid="${name}"]:visible`);
const dataUrl = (bytes) => `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`;

/** The part of the page from the first of the elements to the last, with some air. */
async function crop(page, targets, { air = 14, width = 0 } = {}) {
  const boxes = await Promise.all(targets.map((target) => target.boundingBox()));
  const x = Math.min(...boxes.map((box) => box.x)) - air;
  const y = Math.min(...boxes.map((box) => box.y)) - air;
  const right = Math.max(...boxes.map((box) => box.x + box.width)) + air;
  const bottom = Math.max(...boxes.map((box) => box.y + box.height)) + air;
  const clip = { x, y, width: width || right - x, height: bottom - y };
  return { src: dataUrl(await page.screenshot({ clip })), width: Math.round(clip.width) };
}

async function ours(theme) {
  const { page, finish } = await openScene(browser, { dir, theme });
  try {
    await page.getByTestId("toggle-bot-panel").click();
    const stream = id(page, "tasks-stream-project:shop");
    await stream.waitFor();
    await pause(700);
    const line = await crop(
      page,
      [page.getByText("On it. The shop comes first").first(), id(page, "task-links-all")],
      { width: 560 },
    );
    const list = await crop(page, [stream]);
    await id(page, "task-row-t_prices").click();
    await id(page, "task-details-toggle").click();
    const runs = id(page, "task-run");
    await runs.first().waitFor();
    await page.mouse.move(700, 450);
    await pause(700);
    const heading = page.getByText("Who worked on it").first();
    const parts = await crop(page, [heading, runs.first(), runs.last()]);
    return { line, list, parts };
  } finally {
    await finish();
  }
}

const [light, dark] = await Promise.all([ours("light"), ours("dark")]);
const their = (name, width) => ({ src: dataUrl(readFileSync(join(theirs, name))), width });

const rows = [
  [
    "Работа помощников в чате: одна тихая строка, нажал и открыл",
    their("t3-card-collapsed-light.png", 780),
    light.line,
  ],
  [
    "Кто чем занят: модель, точка состояния, последнее слово. У нас ещё направления и что сдано",
    their("t3-card-expanded-light.png", 780),
    light.list,
  ],
  [
    "Части одной работы: кто делал и сколько. У нас ещё где и на какой подписке",
    their("t3-lineage-workflow.png", 440),
    light.parts,
  ],
  ["Тёмная тема", their("t3-card-expanded-dark.png", 780), dark.list],
];
const cell = ({ src, width }) => `<td><img src="${src}" width="${width}"></td>`;
const sheet = await browser.newPage({
  viewport: { width: 1520, height: 900 },
  deviceScaleFactor: 2,
});
await sheet.setContent(`<!doctype html><meta charset="utf-8"><style>
  body{margin:0;padding:36px 40px;background:#ececee;font:15px/1.45 system-ui,"DejaVu Sans",sans-serif;color:#1b1b1f}
  table{border-spacing:0;width:100%}
  th{text-align:left;font-size:20px;font-weight:650;padding:0 0 4px}
  .about td{padding:22px 0 8px;font-weight:550}
  .pair td{width:50%;vertical-align:top}
  .pair td+td{padding-left:20px}
  img{display:block;max-width:100%;border-radius:12px;box-shadow:0 0 0 1px rgba(0,0,0,.09)}
</style><table><tr><th>T3 Code</th><th style="padding-left:20px">Uno Work, теперь</th></tr>
${rows
  .map(
    ([about, left, right]) =>
      `<tr class="about"><td colspan="2">${about}</td></tr><tr class="pair">${cell(left)}${cell(right)}</tr>`,
  )
  .join("")}</table>`);
await pause(300);
await sheet.screenshot({ path: out, fullPage: true });
await browser.close();
