// The bot's panel as it was before (a build of v0.0.237), on the same made-up
// tasks the new one is shown with. One picture per point.
//   node demo-e2e/bots-panel/before.mjs <build-dir> <out-dir> [P4 P9 …]
import { mkdirSync } from "node:fs";

import { launch, openScene, pause, shot, together } from "./stage.mjs";

const [, , dir, out, ...only] = process.argv;
mkdirSync(out, { recursive: true });
const browser = await launch();

const openPanel = async (page) => {
  await page.getByTestId("toggle-bot-panel").click();
  await pause(500);
};
const openTasks = async (page) => {
  await page.getByTestId("bot-review-pill").click();
  await page.getByTestId("task-list").waitFor();
};
const openTask = async (page, id) => {
  await openTasks(page);
  await page.getByTestId(`task-row-${id}`).click();
  await page.getByTestId("task-page").waitFor();
};

const scenes = {
  async P4(page) {
    await openTask(page, "t_ads");
    await page.getByTestId("task-details-toggle").click();
    await pause(700);
  },
  async P5(page) {
    await openTasks(page);
  },
  async P9() {},
  async P10(page) {
    // The one way to a bot's doc: the panel's start page.
    await openPanel(page);
    await page.getByText("Holiday letter", { exact: true }).last().click();
    await page.getByText("Dear neighbours").first().waitFor();
  },
  async P11(page) {
    await openTask(page, "t_prices");
    await page.getByTestId("task-proof-file").first().click();
    await pause(900);
  },
  async P12(page) {
    await openPanel(page);
  },
  async P13(page, stand) {
    await openPanel(page);
    await page.getByText("Holiday letter", { exact: true }).last().click();
    const line = page.getByText("See you at the counter").first();
    await line.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" We bake until noon on the 24th", { delay: 20 });
    await shot(page, out, "P13-before-a");
    stand.push({
      text: "The report on the pricing page is ready.",
      panel_action: {
        action: "open",
        doc_id: "doc_prices",
        title: "Pricing page: what was done",
        kind: "report",
      },
    });
    await page.getByText("Look at it").first().waitFor({ timeout: 15_000 });
    await page.keyboard.type(", come early", { delay: 20 });
    await pause(400);
  },
  async P18(page) {
    await openTasks(page);
  },
  async P19(page) {
    await openTask(page, "t_prices");
    await page.getByTestId("task-details-toggle").click();
    await pause(700);
    await page.getByTestId("task-details").scrollIntoViewIfNeeded();
  },
  async P20(page) {
    await openTask(page, "t_prices");
  },
  async P21(page) {
    await openTask(page, "t_vat");
  },
};

const failed = await together(
  Object.fromEntries(
    Object.entries(scenes)
      .filter(([name]) => only.length === 0 || only.includes(name))
      .map(([name, act]) => [
        name,
        async () => {
          const scene = await openScene(browser, { dir });
          try {
            await act(scene.page, scene.stand);
            await pause(600);
            await shot(scene.page, out, `${name}-before`);
          } finally {
            await scene.finish();
          }
        },
      ]),
  ),
  4,
);
await browser.close();
process.exit(failed.length ? 1 : 0);
