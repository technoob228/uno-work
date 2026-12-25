// The bot's panel in motion, on the made-up bakery: one film per point, with the
// pointer drawn. What the bot is sent from the panel is saved beside.
//   node demo-e2e/bots-panel/films.mjs <build-dir> <out-dir> [P9 P13 …]
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { film, launch, openScene, pause, together } from "./stage.mjs";

const [, , dir, out, ...only] = process.argv;
mkdirSync(out, { recursive: true });
const browser = await launch();

const minute = 60_000;
const iso = (ago = 0) => new Date(Date.now() - ago).toISOString();
const id = (page, name) => page.locator(`[data-testid="${name}"]:visible`);
const opus = (more) => ({
  id: "r1",
  status: "running",
  model: "claude-opus-5-6",
  subscription: { id: "aisrc_1", label: "Claude Max" },
  started_at: iso(2 * minute),
  ...more,
});

/** A person's hand: the pointer goes where it presses, and rests there for a moment. */
function hand(page) {
  let at = [760, 560];
  const glide = async (x, y) => {
    const [fromX, fromY] = at;
    const steps = Math.min(34, Math.max(10, Math.round(Math.hypot(x - fromX, y - fromY) / 22)));
    for (let step = 1; step <= steps; step += 1) {
      const part = 1 - (1 - step / steps) ** 3;
      await page.mouse.move(fromX + (x - fromX) * part, fromY + (y - fromY) * part);
      await pause(16);
    }
    at = [x, y];
  };
  return {
    glide,
    async press(target, { rest = 420 } = {}) {
      await target.waitFor();
      await target.scrollIntoViewIfNeeded();
      const box = await target.boundingBox();
      await glide(box.x + box.width / 2, box.y + box.height / 2);
      await pause(rest);
      await target.click({ delay: 70 });
    },
    write: (words) => page.keyboard.type(words, { delay: 42 }),
  };
}

const openPanel = async (page, { press }) => {
  await press(page.getByTestId("toggle-bot-panel"));
  await id(page, "panel-tasks-tab").waitFor();
};
const tab = (page, name) => page.locator("[data-preview-tab]:visible", { hasText: name }).first();

/** To a tab by its name: in the row when it stands there, else through the list of all tabs. */
const pressTab = async (page, name, { press }) => {
  if ((await tab(page, name).count()) === 0) {
    await press(id(page, "bot-panel-all-tabs"));
    return press(page.getByRole("menuitem", { name }));
  }
  return press(tab(page, name));
};

/** A picture the bot has made: drawn here once, stored by the stand as a png. */
async function drawn(svg, width, height) {
  const sheet = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2 });
  await sheet.setContent(`<style>body{margin:0}svg{display:block}</style>${svg}`);
  const png = await sheet.screenshot();
  await sheet.close();
  return png;
}

const POSTER = `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="480" viewBox="0 0 360 480">
<rect width="360" height="480" fill="#f6efe4"/><rect x="18" y="18" width="324" height="444" rx="14" fill="none" stroke="#3b2a1e" stroke-width="2"/>
<g font-family="Georgia,serif" fill="#3b2a1e" text-anchor="middle"><text x="180" y="88" font-size="30">Juniper Bakery</text>
<text x="180" y="124" font-size="16" fill="#a0522d">Holiday hours</text><text x="180" y="206" font-size="24">23 December</text><text x="180" y="236" font-size="20">7:00 to 20:00</text>
<text x="180" y="292" font-size="24">24 December</text><text x="180" y="322" font-size="20">7:00 to 15:00</text><text x="180" y="378" font-size="24">25 December</text><text x="180" y="408" font-size="20">Closed</text></g></svg>`;

const ZONES_REPORT = `# Delivery map: what was done

The map is ready. It shows the four zones the courier drives, each with its price.

## What changed

| Zone | Price | Orders in November |
| --- | --- | --- |
| Old town | 2.00 | 61 |
| Riverside | 3.00 | 38 |
| Station | 3.00 | 24 |
| Hill | 4.50 | 9 |

## Left for later

Two villages north of the river are on the courier's list without a price.
`;

const films = {
  /** Work leaves the conversation: one quiet line in it, the rest on the right. */
  async P9({ page, stand }, { press, write }) {
    const task = {
      id: "t_poster",
      title: "Window poster",
      wish: "Make a small poster for the window with the holiday hours",
      workstream: { id: "project:shop", title: "Online shop" },
    };
    stand.state.files["window-poster.png"] = ["image/png", await drawn(POSTER, 360, 480)];
    stand.script.push(() => {
      stand.addTask({
        ...task,
        status: "running",
        live_snapshot: {
          phase: "running",
          step: 2,
          current_action: "Setting the hours in large letters",
          updated_at: iso(),
        },
        runs_total: 1,
        runs: [opus()],
      });
      stand.later(4_500, () => {
        stand.setTask(task.id, {
          status: "done",
          live_snapshot: undefined,
          headline: "The poster is ready to print, one page with the holiday hours",
          result: "The poster is ready to print.",
          deliverables: [
            {
              id: "w1",
              kind: "image",
              title: "window-poster.png",
              url: "/v1/artifacts/scout/files/window-poster.png",
            },
          ],
          runs: [opus({ status: "done", ended_at: iso() })],
        });
        stand.push({ sender: "system", text: "**Window poster**", task_ids: [task.id] });
      });
      return { text: "On it. The hours go in large letters.", task_ids: [task.id] };
    });
    await press(page.getByTestId("bot-message-input"));
    await write("Make a small poster for the window with the holiday hours");
    await press(page.getByTestId("bot-message-send"));
    await page.getByText("The hours go in large letters").waitFor({ timeout: 20_000 });
    await pause(2_200);
    const line = id(page, "bot-task-line");
    await line.getByText("ready").waitFor({ timeout: 25_000 });
    await pause(1_600);
    await press(line);
    await press(id(page, "task-row-t_poster"));
    await id(page, "task-proof-image").locator("img").waitFor();
    await pause(3_000);
    await press(page.getByRole("button", { name: "Tasks", exact: true }).first());
    await pause(2_200);
  },

  /** Words about what is open on the right: a document, then the task itself. */
  async P10({ page, stand }, { press, write }) {
    stand.script.push(
      () => ({
        text: "Done, the letter says so now.",
        panel_action: { action: "open", doc_id: "doc_letter", title: "Holiday letter" },
        after: () => {
          const letter = stand.state.docs.find(({ id }) => id === "doc_letter");
          stand.setDoc(
            "doc_letter",
            letter.content.replace(
              "from seven in the morning.",
              "from seven in the morning. On the 24th we close at three.",
            ),
          );
        },
      }),
      () => "On it, the hours go under the prices.",
    );
    await openPanel(page, { press });
    await pause(900);
    await press(id(page, "need-ask-card_7").getByTestId("need-task"));
    await pause(900);
    await press(id(page, "task-proof-doc"));
    await page.getByText("Dear neighbours").first().waitFor();
    await pause(900);
    await press(id(page, "task-feedback"));
    await write("Say that we close at three on the 24th");
    await pause(500);
    await press(id(page, "task-feedback-send"));
    await page.getByText("On the 24th we close at three.").first().waitFor({ timeout: 20_000 });
    await pause(2_400);
    await press(id(page, "panel-tasks-tab"));
    await press(id(page, "panel-tasks-tab"), { rest: 250 });
    await press(id(page, "task-row-t_prices"));
    await id(page, "task-page").waitFor();
    await pause(500);
    await press(id(page, "task-feedback"));
    await write("Add the opening hours under the prices");
    await pause(300);
    await press(id(page, "task-feedback-send"));
    await page.getByText("the hours go under the prices").first().waitFor({ timeout: 20_000 });
    await pause(2_200);
  },

  /** What came out opens in one click, each thing in a tab of its own. */
  async P11({ page }, { press }) {
    await openPanel(page, { press });
    await pause(1_100);
    await press(id(page, "task-row-t_prices"));
    await id(page, "task-page").waitFor();
    await pause(1_500);
    await press(id(page, "task-proof-file").first());
    await page.getByText("Almond croissant").first().waitFor();
    await pause(1_700);
    await press(id(page, "result-task"));
    await pause(900);
    await press(id(page, "task-proof-link").nth(1));
    await pause(2_600);
    await press(id(page, "panel-tasks-tab"));
    await pause(900);
    await press(id(page, "task-report").first());
    await page.getByText("Look at it").first().waitFor();
    await pause(2_200);
  },

  /** Tasks is what the panel opens with; files and reports stand beside it. */
  async P12({ page }, { press }) {
    await openPanel(page, { press });
    await pause(2_000);
    await press(id(page, "task-chip-file").first());
    await page.getByText("Almond croissant").first().waitFor();
    await pause(1_500);
    await press(id(page, "panel-tasks-tab"));
    await pause(1_200);
    await press(id(page, "task-chip-report").nth(1));
    await page.getByText("Two receipts have no VAT number").waitFor();
    await pause(1_500);
    await pressTab(page, "price-list.csv", { press });
    await pause(1_300);
    await pressTab(page, "VAT for November", { press });
    await pause(1_100);
    await press(tab(page, "VAT for November").getByRole("button", { name: /^Close/ }));
    await id(page, "task-row-t_prices").waitFor();
    await pause(2_200);
  },

  /** The bot brings the file it talks about, but not over what the person writes in. */
  async P13({ page, stand }, { press, write }) {
    stand.script.push(() => ({
      text: "Here it is. Online and at the counter the prices are the same now.",
      panel_action: {
        action: "open",
        title: "price-list.csv",
        url: "/v1/artifacts/scout/files/price-list.csv",
        task_id: "t_prices",
      },
    }));
    await openPanel(page, { press });
    await pause(700);
    await press(page.getByTestId("bot-message-input"));
    await write("Show me the price list");
    await press(page.getByTestId("bot-message-send"));
    await page.getByText("Almond croissant").first().waitFor({ timeout: 20_000 });
    await pause(2_200);
    await press(id(page, "panel-tasks-tab"));
    await press(id(page, "need-ask-card_7").getByTestId("need-task"));
    await press(id(page, "task-proof-doc"));
    const last = page.getByText("See you at the counter").first();
    await last.waitFor();
    await press(last);
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    stand.later(1_200, () =>
      stand.push({
        text: "The report on the pricing page is ready too.",
        panel_action: {
          action: "open",
          kind: "report",
          task_id: "t_prices",
          doc_id: "doc_prices",
          title: "Pricing page: what was done",
        },
      }),
    );
    await write("We bake until noon on the 24th, so come early. ");
    await write("The coffee is on us.");
    await id(page, "panel-news").waitFor({ timeout: 15_000 });
    await pause(1_600);
    await press(id(page, "panel-news-show"));
    await page.getByText("Look at it").first().waitFor();
    await pause(2_400);
  },

  /** Five questions in a row: two are seen over the work, the others come when asked for. */
  async "five-questions"({ page }, { press }) {
    await openPanel(page, { press });
    await pause(2_400);
    const needs = id(page, "tasks-needs-you");
    await press(needs.getByTestId("task-rows-more"));
    await pause(1_800);
    const first = needs.locator("li").first().getByRole("button", { name: "Warm and short" });
    await press(first);
    await page.getByText("4 tasks need your answer").first().waitFor({ timeout: 15_000 });
    await pause(1_800);
  },

  /** Two bots: each keeps its own card, words and tabs. */
  async "two-bots"({ page }, { press, write }) {
    await openPanel(page, { press });
    await press(id(page, "task-row-t_prices"));
    await press(id(page, "task-feedback"));
    await write("Add the photos of the");
    await pause(900);
    await press(page.getByText("Fern", { exact: true }).first());
    await pause(1_200);
    await openPanel(page, { press });
    await pause(1_200);
    await press(id(page, "need-press").first());
    await pause(2_200);
    await press(page.getByText("Scout", { exact: true }).first());
    await id(page, "task-page").waitFor();
    await press(id(page, "task-feedback"));
    await write(" stollen");
    await pause(1_600);
  },

  /** The list by its filters, a task from the box under it, a report, and back. */
  async "filters-and-box"({ page, stand }, { press, write }) {
    await openPanel(page, { press });
    await pause(1_600);
    await press(id(page, "task-filter-done"));
    await pause(1_900);
    await press(id(page, "tasks-needs-elsewhere"));
    await pause(1_300);
    await press(id(page, "need-press").first());
    await pause(1_500);
    // Allow is a message too: what the box brings is scripted once it is answered.
    stand.script.push(() => {
      stand.addTask({
        id: "t_sign",
        title: "Sign for the door",
        wish: "Make a sign for the door with the holiday hours",
        workstream: { id: "project:shop", title: "Online shop" },
        status: "running",
        live_snapshot: {
          phase: "running",
          step: 1,
          current_action: "Setting the hours in large letters",
          updated_at: iso(),
        },
        runs_total: 1,
        runs: [opus()],
      });
      return { text: "On it, with the hours in large letters.", task_ids: ["t_sign"] };
    });
    await press(id(page, "task-filter-all"));
    await pause(1_600);
    await press(id(page, "task-filter-active"));
    await press(id(page, "task-feedback").last());
    await write("Make a sign for the door with the holiday hours");
    await page.keyboard.press("Enter");
    await id(page, "task-row-t_sign").waitFor({ timeout: 20_000 });
    await pause(2_200);
    await press(id(page, "task-row-t_prices"));
    await id(page, "task-page").waitFor();
    await pause(1_300);
    await press(id(page, "task-report"));
    await page.getByText("What changed").first().waitFor();
    await pause(2_000);
    await press(id(page, "panel-tasks-tab"));
    await id(page, "task-page").waitFor();
    await press(id(page, "task-back"));
    await id(page, "task-list").waitFor();
    await pause(1_800);
  },

  /** The chat and the panel as one window: a summary on the left, the work itself on the right. */
  async "chat-and-panel"({ page, stand }, { press, write }) {
    const line = id(page, "bot-task-line");
    await line.getByText("2 things need you").waitFor();
    await pause(2_600);
    await press(line);
    await id(page, "task-list").waitFor();
    await pause(1_800);
    await press(id(page, "need-press").first());
    await line.getByText("Which opening").or(line.getByText("Holiday letter")).first().waitFor();
    await pause(1_600);
    await press(page.getByTestId("bot-digest-t_prices"));
    await id(page, "task-page").waitFor();
    await pause(2_000);
    await press(id(page, "task-report"));
    await page.getByText("What changed").first().waitFor();
    await pause(1_400);
    stand.script.push(() => ({
      text: "It opens in under a second on a phone. Two things are left:\n\n1. **Photos** for five items, they come with the menu photos.\n2. **The pull request** waits for you: the page goes live once it is merged.",
    }));
    await press(id(page, "task-feedback"));
    await write("What is left before it goes live?");
    await page.keyboard.press("Enter");
    await page.getByText("Two things are left").waitFor({ timeout: 15_000 });
    await pause(2_400);
    await press(id(page, "panel-tasks-tab"));
    await id(page, "task-page").waitFor();
    await press(id(page, "task-back"));
    await pause(2_200);
  },

  /** The shortest way through: the list, a task's card, its report, and back. */
  async "task-and-report"({ page }, { press, glide }) {
    await openPanel(page, { press });
    await pause(1_600);
    await press(id(page, "task-row-t_prices"));
    await id(page, "task-page").waitFor();
    await pause(2_400);
    await press(id(page, "task-report"));
    await page.getByText("What changed").first().waitFor();
    await glide(1_200, 520);
    await pause(900);
    await page.mouse.wheel(0, 320);
    await pause(2_200);
    await press(id(page, "panel-tasks-tab"));
    await id(page, "task-page").waitFor();
    await pause(1_500);
  },
  /** A report per task, each in its own tab; the bot opens the one that has just come. */
  async P21({ page, stand }, { press, write }) {
    stand.state.docs.push({
      id: "doc_zones",
      bot_id: "scout",
      title: "Delivery map: what was done",
      kind: "markdown",
      content: ZONES_REPORT,
      version: 1,
      updated_by: "bot",
      created_at: iso(),
      updated_at: iso(),
    });
    stand.script.push(() => "Got it. I'll ask the courier for the two prices and add them.");
    await openPanel(page, { press });
    // Within three seconds of a touch it would wait beside: the list is being used.
    await pause(3_400);
    stand.setTask("t_zones", {
      status: "done",
      live_snapshot: undefined,
      headline: "The map is ready, four zones with their prices",
      deliverables: [],
      report: { title: "Delivery map: what was done", doc_id: "doc_zones", updated_at: iso() },
    });
    stand.push({
      text: "The delivery map is ready, here is the report.",
      panel_action: {
        action: "open",
        kind: "report",
        task_id: "t_zones",
        doc_id: "doc_zones",
        title: "Delivery map: what was done",
      },
    });
    await page.getByText("Two villages north").first().waitFor({ timeout: 20_000 });
    await pause(2_600);
    await press(id(page, "task-feedback"));
    await write("Add the two villages as well");
    await press(id(page, "task-feedback-send"));
    await page.getByText("I'll ask the courier").first().waitFor({ timeout: 20_000 });
    await pause(1_600);
    await press(id(page, "panel-tasks-tab"));
    await pause(1_000);
    await press(id(page, "task-chip-report").last());
    await page.getByText("Two receipts have no VAT number").waitFor();
    await pause(1_700);
    await pressTab(page, "Delivery map", { press });
    await pause(1_900);
  },
};

/** What the bot really got from the panel: the message and what it was about. */
function savePanelMessages(stand) {
  const sent = stand.requests
    .filter(({ path }) => /\/(?:messages|steer|reject)$/.test(path))
    .map(({ method, path, body }) => ({ method, path, body }));
  writeFileSync(join(out, "P10-what-the-bot-gets.json"), `${JSON.stringify(sent, null, 2)}\n`);
}

films["filters-and-box-dark"] = films["filters-and-box"];
films["filters-and-box-narrow"] = films["filters-and-box"];

const SCENE = {
  "chat-and-panel": { scenario: "talk" },
  "filters-and-box": { scenario: "talk", theme: "light" },
  "filters-and-box-dark": { scenario: "talk", theme: "dark" },
  "filters-and-box-narrow": { scenario: "talk", width: 1024, height: 700 },
  "five-questions": { scenario: "thirty" },
  "two-bots": { second: { id: "fern", name: "Fern" } },
};
const failed = await together(
  Object.fromEntries(
    Object.entries(films)
      .filter(([name]) => only.length === 0 || only.includes(name))
      .map(([name, act]) => [
        name,
        async () => {
          const scene = await openScene(browser, { dir, pointer: true, ...SCENE[name] });
          let seconds = 0;
          try {
            await pause(500);
            const take = await film(scene.page);
            let ending = "-broken";
            try {
              await act(scene, hand(scene.page));
              if (scene.errors.length > 0) throw new Error(scene.errors[0]);
              if (name === "P10") savePanelMessages(scene.stand);
              ending = "";
            } finally {
              seconds = take.seconds();
              // One that broke off is worth looking at too.
              await take.cut(join(out, `${name}${ending}.mp4`));
            }
          } finally {
            await scene.finish();
          }
          console.log("     ", name, `${seconds.toFixed(1)} s of film`);
          if (seconds > 40) throw new Error("too long to watch");
        },
      ]),
  ),
  3,
);
await browser.close();
process.exit(failed.length ? 1 : 0);
