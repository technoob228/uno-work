// The bot's panel as it is now, on the same made-up tasks as `before.mjs`: one
// picture per point, then the dark theme, a narrow window and a phone.
//   node demo-e2e/bots-panel/after.mjs <build-dir> <out-dir> [P4 dark …]
import { mkdirSync } from "node:fs";

import { launch, openScene, pause, shot, together } from "./stage.mjs";

const [, , dir, out, ...only] = process.argv;
mkdirSync(out, { recursive: true });
const browser = await launch();

const id = (page, name) => page.locator(`[data-testid="${name}"]:visible`);
const openPanel = async (page) => {
  await page.getByTestId("toggle-bot-panel").click();
  await id(page, "panel-tasks-tab").waitFor();
  await pause(400);
};
const openTask = async (page, task) => {
  await openPanel(page);
  await id(page, `task-row-${task}`).click();
  await id(page, "task-page").waitFor();
};
const openLetter = async (page) => {
  await id(page, "need-ask-card_7").getByTestId("need-task").click();
  await id(page, "task-proof-doc").click();
  await page.getByText("Dear neighbours").first().waitFor();
};
const REPORT = {
  text: "The report on the pricing page is ready.",
  panel_action: {
    action: "open",
    kind: "report",
    task_id: "t_prices",
    doc_id: "doc_prices",
    title: "Pricing page: what was done",
  },
};

const scenes = {
  /** The task of the picture before: it said its steps and offered to try again. */
  async P4(page) {
    await openTask(page, "t_ads");
  },
  /** And one that needs something from the person and has something to show. */
  async "P4-needs"(page) {
    await openPanel(page);
    await id(page, "need-ask-card_7").getByTestId("need-task").click();
    await id(page, "task-page").waitFor();
  },
  async P5(page) {
    await openPanel(page);
  },
  async P9() {},
  async P10(page) {
    await openPanel(page);
    await openLetter(page);
    await id(page, "task-feedback").click();
    await page.keyboard.type("Say that we close at three on the 24th");
  },
  async P11(page) {
    await openTask(page, "t_prices");
    await id(page, "task-proof-file").first().click();
    await page.getByText("Almond croissant").first().waitFor();
  },
  async P12(page) {
    await openPanel(page);
    await id(page, "task-chip-file").first().click();
    await page.getByText("Almond croissant").first().waitFor();
    await id(page, "panel-tasks-tab").click();
  },
  async P13(page, stand) {
    await openPanel(page);
    await openLetter(page);
    const line = page.getByText("See you at the counter").first();
    await line.click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("We bake until noon on the 24th", { delay: 20 });
    stand.push(REPORT);
    await id(page, "panel-news").waitFor({ timeout: 15_000 });
    await page.keyboard.type(", come early", { delay: 20 });
    await pause(400);
  },
  async P18(page) {
    await openPanel(page);
  },
  async P19(page) {
    await openTask(page, "t_prices");
    await id(page, "task-details-toggle").click();
    await id(page, "task-spend").waitFor();
  },
  async P20(page) {
    await openTask(page, "t_prices");
  },
  async P21(page) {
    await openPanel(page);
    await id(page, "task-chip-report").first().click();
    await page.getByText("Look at it").first().waitFor();
  },
  /** A report kept in words, in its own tab, with the way back to its task. */
  async "P21-words"(page) {
    await openPanel(page);
    await id(page, "task-chip-report").nth(1).click();
    await page.getByText("Two receipts have no VAT number").waitFor();
  },
  /** The bot's one summary on the left, the work itself on the right. */
  async "chat-and-panel"(page) {
    await page.getByTestId("bot-task-line").click();
    await id(page, "task-list").waitFor();
    await page.mouse.move(5, 500);
  },
  async "filter-done"(page) {
    await openPanel(page);
    await id(page, "task-filter-done").click();
  },
  async "filter-all"(page) {
    await openPanel(page);
    await id(page, "task-filter-all").click();
  },
  async "empty-active"(page) {
    await openPanel(page);
  },
  async "empty-all"(page) {
    await openPanel(page);
    await id(page, "task-filter-all").click();
  },
  async "empty-done"(page) {
    await openPanel(page);
    await id(page, "task-filter-done").click();
  },
  async "dark-list"(page) {
    await openPanel(page);
  },
  async "dark-card"(page) {
    await openTask(page, "t_prices");
    await id(page, "task-details-toggle").click();
    await id(page, "task-spend").waitFor();
  },
  async "dark-needs"(page) {
    await openPanel(page);
    await id(page, "need-ask-card_7").getByTestId("need-task").click();
    await id(page, "task-page").waitFor();
  },
  async "narrow-list"(page) {
    await openPanel(page);
  },
  async "narrow-card"(page) {
    await openTask(page, "t_prices");
  },
  async "phone-chat"() {},
  async "phone-list"(page) {
    await openPanel(page);
  },
  async "phone-card"(page) {
    await openTask(page, "t_prices");
  },
  async "phone-report"(page) {
    await openPanel(page);
    await id(page, "task-chip-report").nth(1).click();
    await page.getByText("Two receipts have no VAT number").waitFor();
  },
  async "eight-tasks-one-allow"(page) {
    await openPanel(page);
    await id(page, "need-tasks-toggle").click();
  },
  async "thirty-tasks"(page) {
    await openPanel(page);
  },
  async "thousand-tasks"(page) {
    await openPanel(page);
  },
  async "crowd-in-one-task"(page) {
    await openTask(page, "t_swarm");
    await page.getByTestId("task-details-toggle").click();
    await pause(400);
    await page.getByTestId("task-details").scrollIntoViewIfNeeded();
  },
};

const optionsOf = (name) => {
  if (name === "chat-and-panel") return { scenario: "talk", theme: "light" };
  if (name.startsWith("empty")) return { scenario: "empty" };
  if (name.startsWith("dark")) return { theme: "dark" };
  if (name.startsWith("narrow")) return { width: 1024, height: 768 };
  if (name.startsWith("phone")) return { width: 390, height: 844 };
  if (name.startsWith("thirty")) return { scenario: "thirty" };
  if (name.startsWith("thousand")) return { scenario: "thousand" };
  if (name.startsWith("crowd")) return { scenario: "crowd" };
  return name.startsWith("eight") ? { scenario: "eight" } : {};
};
const fileOf = (name) => (/^P\d+/.test(name) ? name.replace(/^P\d+/, "$&-after") : name);

const failed = await together(
  Object.fromEntries(
    Object.entries(scenes)
      .filter(([name]) => only.length === 0 || only.includes(name))
      .map(([name, act]) => [
        name,
        async () => {
          const scene = await openScene(browser, { dir, ...optionsOf(name) });
          try {
            await act(scene.page, scene.stand);
            await pause(700);
            await shot(scene.page, out, fileOf(name));
            if (scene.errors.length > 0) throw new Error(scene.errors[0]);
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
