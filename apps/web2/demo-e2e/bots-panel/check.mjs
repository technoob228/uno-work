// Tries to break the bot's panel: no network, nothing to show, thirty tasks,
// very long names, an older bot service, states and addresses nobody knows,
// things the bot opens while the person types or reads. Each check has a page
// and a stand of its own.
//   node demo-e2e/bots-panel/check.mjs <build-dir> [out-dir for pictures] [names…]
import { mkdirSync } from "node:fs";

import { PREVIEW_SITE } from "./scenarios.mjs";
import { launch, openScene, pause, shot, together } from "./stage.mjs";

const [, , dir, out, ...only] = process.argv;
if (out) mkdirSync(out, { recursive: true });
const browser = await launch();

const is = (fact, words) => {
  if (!fact) throw new Error(words);
};
const until = async (test, words, ms = 9_000) => {
  const end = Date.now() + ms;
  for (;;) {
    if (await test()) return;
    if (Date.now() > end) throw new Error(words);
    await pause(100);
  }
};

const id = (page, name) => page.locator(`[data-testid="${name}"]:visible`);
const panel = (page) => page.locator("aside").first();
const words = async (page) => (await panel(page).innerText()).replace(/\s+/g, " ");
const openPanel = async (page) => {
  await page.getByTestId("toggle-bot-panel").click();
  await id(page, "panel-tasks-tab").waitFor();
  await pause(400);
};
/** Another bot, or Home, without loading the page again. */
const goTo = async (page, bot) => {
  await page.evaluate((to) => void (location.hash = `#/bots/${to}`), bot);
  const name = bot[0].toUpperCase() + bot.slice(1);
  await page.getByTestId("fluid-bot-view").getByText(name, { exact: true }).first().waitFor();
  await pause(700);
};
const picture = async (page, name) => (out ? shot(page, out, name) : undefined);

/** What sticks out of the panel, unless a line with "…" cuts it on purpose. */
const sticksOut = (page) =>
  page.evaluate(() => {
    const aside = document.querySelector("aside");
    const edge = aside.getBoundingClientRect().right + 1;
    const cut = (node) => {
      for (let up = node; up && up !== aside; up = up.parentElement) {
        const { textOverflow, overflowX } = getComputedStyle(up);
        if (textOverflow === "ellipsis" || overflowX === "auto") return true;
      }
      return false;
    };
    return [...aside.querySelectorAll("*")]
      .filter((node) => node.checkVisibility?.() !== false)
      .filter((node) => {
        const box = node.getBoundingClientRect();
        return box.width > 0 && box.height > 0 && box.right > edge && !cut(node);
      })
      .slice(0, 4)
      .map((node) => `${node.tagName}.${String(node.className).slice(0, 60)}`);
  });

/** Words of a broken field on the screen. */
const NONSENSE = /undefined|\bnull\b|NaN|\[object|\$0(?:\.00)?\b|Invalid Date/;
const sane = async (page, where) => {
  const text = await words(page);
  is(!NONSENSE.test(text), `${where}: ${NONSENSE.exec(text)?.[0]} on the screen`);
  is(!/—/.test(text), `${where}: a long dash`);
  is(!/\b(thread|executor|timeout|HTTP \d+)\b/i.test(text), `${where}: words of machines`);
};

const checks = {
  async empty(scene) {
    const { page } = scene;
    await openPanel(page);
    is((await words(page)).includes("Nothing is going on"), "no word about an empty list");
    is((await id(page, "panel-tasks-count").count()) === 0, "a number at an empty list");
    await sane(page, "empty");
    await picture(page, "empty");
  },

  async noNetwork(scene) {
    const { page, stand } = scene;
    await openPanel(page);
    await id(page, "task-row-t_prices").waitFor();
    stand.failing.all = "down";
    await pause(6_000);
    is((await id(page, "task-row-t_prices").count()) === 1, "the rows went with the network");
    // A press that didn't go out says so and comes back.
    await id(page, "need-press").click();
    await page.getByText("Couldn't send it").first().waitFor();
    await until(async () => (await id(page, "need-press").count()) === 1, "Allow didn't come back");
    await id(page, "task-row-t_prices").click();
    await id(page, "task-feedback").fill("Add the photos");
    await id(page, "task-feedback-send").click();
    await until(
      async () => (await id(page, "task-feedback").inputValue()) === "Add the photos",
      "the words are lost",
    );
    await sane(page, "no network");
    await picture(page, "no-network");
    delete stand.failing.all;
    await id(page, "task-feedback-send").click();
    await until(
      () => stand.requests.some(({ body }) => body?.text === "Add the photos"),
      "not sent when the network is back",
    );
  },

  async neverLoaded(scene) {
    const { page, stand } = scene;
    await openPanel(page);
    await until(
      async () => (await words(page)).includes("Couldn't load the tasks"),
      "no word about tasks that didn't load",
      25_000,
    );
    await sane(page, "never loaded");
    await picture(page, "never-loaded");
    delete stand.failing.tasks;
    await id(page, "task-row-t_prices").waitFor({ timeout: 40_000 });
  },

  async anotherAccount(scene) {
    const { page } = scene;
    await openPanel(page);
    await until(
      async () => /Couldn't load the tasks|Sign in to Uno/.test(await words(page)),
      "no word about tasks of another account",
      25_000,
    );
    is((await page.locator('[data-testid^="task-row-"]').count()) === 0, "somebody else's tasks");
    await sane(page, "another account");
    await picture(page, "another-account");
  },

  async reportDidntLoad(scene) {
    const { page, stand } = scene;
    await openPanel(page);
    stand.failing.detail = 500;
    await id(page, "task-row-t_vat").click();
    // The card stands on what the list knows.
    is((await words(page)).includes("1 284.50 to pay by 20 January"), "an empty card");
    await id(page, "task-report").click();
    await until(
      async () => (await words(page)).includes("Couldn't load the report"),
      "no word about the report",
      15_000,
    );
    await picture(page, "report-failed");
    delete stand.failing.detail;
    await id(page, "result-again").click();
    await page.getByText("Two receipts have no VAT number").waitFor();
    await sane(page, "report");
  },

  async fileDidntLoad(scene) {
    const { page, stand } = scene;
    await openPanel(page);
    stand.failing.files = 500;
    await id(page, "task-chip-file").first().click();
    await until(
      async () => (await words(page)).includes("Couldn't open this file"),
      "no word about the file",
      15_000,
    );
    await picture(page, "file-failed");
    delete stand.failing.files;
    await id(page, "result-again").click();
    await page.getByText("Almond croissant").first().waitFor();
  },

  async thirty(scene) {
    const { page } = scene;
    await openPanel(page);
    const rows = page.locator('aside [data-testid^="task-row-"]');
    await until(async () => (await rows.count()) >= 20, "not all of the tasks");
    const needs = id(page, "tasks-needs-you");
    const more = parseInt(await needs.getByTestId("task-rows-more").innerText(), 10);
    is(
      Number(await id(page, "panel-tasks-count").innerText()) ===
        (await needs.locator("li").count()) + more,
      "the number on the tab isn't the number of questions",
    );
    is((await sticksOut(page)).length === 0, `sticks out: ${await sticksOut(page)}`);
    await picture(page, "thirty");
    const started = Date.now();
    await rows.last().scrollIntoViewIfNeeded();
    await rows.last().click();
    await id(page, "task-page").waitFor();
    is(Date.now() - started < 1_500, `a card in ${Date.now() - started} ms`);
    await sane(page, "thirty");
  },

  /** One bot with a thousand tasks, a hundred of them at work: every direction is in sight. */
  async thousand(scene) {
    const { page } = scene;
    const started = Date.now();
    await openPanel(page);
    await id(page, "tasks-needs-you").waitFor();
    is(Date.now() - started < 2_000, `opens in ${Date.now() - started} ms`);
    is((await page.locator('[data-testid^="tasks-stream-"]').count()) === 6, "a direction is lost");
    is((await id(page, "panel-tasks-count").innerText()) === "1", "eight tasks behind one Allow");
    const list = id(page, "task-list");
    const height = await list.evaluate((node) => node.scrollHeight);
    is(height < 4_500, `the list is ${height} px long`);
    await picture(page, "thousand");
    await id(page, "task-rows-more").first().click();
    is((await list.evaluate((node) => node.scrollHeight)) > height, "nothing more");
    const box = page.getByTestId("bot-message-input");
    await box.click();
    const typed = Date.now();
    await page.keyboard.type("Make a small poster for the window with the holiday hours");
    is(Date.now() - typed < 3_000, `57 letters in ${Date.now() - typed} ms`);
    await sane(page, "thousand");
  },

  /** Three hundred goes at one task, two hundred parts of one job, twenty-one questions. */
  async crowd(scene) {
    const { page, stand } = scene;
    await openPanel(page);
    const needs = id(page, "tasks-needs-you");
    is((await needs.locator("li").count()) === 2, "more than two questions at once");
    is((await id(page, "panel-tasks-count").innerText()) === "21", "a question is lost");
    is((await id(page, "task-list").evaluate((node) => node.scrollHeight)) < 1_300, "a long list");
    // A helper nobody sees asks: the task they know asks for it.
    await picture(page, "crowd-list");
    await needs.getByTestId("task-rows-more").click();
    const gallery = needs.locator("li", { hasText: "Which gallery stays on the site?" });
    is((await gallery.innerText()).includes("The shop in the new design"), "whose question it is");
    await gallery.getByTestId("need-task").click();
    const details = await id(page, "task-details-toggle").boundingBox();
    const box = await id(page, "panel-composer").boundingBox();
    is(details.y + details.height <= box.y, "the card doesn't fit the window");
    is((await id(page, "task-artifacts").locator("li").count()) === 6, "sixty pull requests");
    await id(page, "task-details-toggle").click();
    is((await id(page, "task-crew").count()) === 3, "who worked on it");
    is((await id(page, "task-run").count()) === 0, "three hundred rows");
    await sane(page, "crowd, card");
    await picture(page, "crowd-card");
    await id(page, "task-page").getByRole("button", { name: "The new one" }).click();
    await until(() => stand.requests.length > 0, "the answer went");
    is(stand.requests[0].path.endsWith("/tasks/t_gallery/steer"), stand.requests[0].path);
    await id(page, "task-back").click();
    await page.getByText("Product cards in Spanish").first().click();
    const parts = id(page, "task-parts").locator(":scope > li");
    is((await parts.count()) === 6, "two hundred parts");
    is((await id(page, "task-parts").innerText()).includes("no text to translate"), "a failure");
    await picture(page, "crowd-job");
    await id(page, "task-rows-more").click();
    is((await parts.count()) === 200, "the rest of the parts");
  },

  async longNames(scene) {
    const { page } = scene;
    for (const [width, name] of [
      [1440, "wide"],
      [1100, "narrow"],
    ]) {
      await page.setViewportSize({ width, height: 900 });
      if ((await id(page, "panel-tasks-tab").count()) === 0) await openPanel(page);
      await pause(500);
      is((await sticksOut(page)).length === 0, `${name} list: ${await sticksOut(page)}`);
      await picture(page, `long-${name}-list`);
      await id(page, "task-row-t_prices").click();
      await id(page, "task-details-toggle").click();
      await pause(400);
      is((await sticksOut(page)).length === 0, `${name} card: ${await sticksOut(page)}`);
      await picture(page, `long-${name}-card`);
      await id(page, "task-proof-file").first().click();
      await pause(700);
      is((await sticksOut(page)).length === 0, `${name} file: ${await sticksOut(page)}`);
      await id(page, "panel-tasks-tab").click();
      await id(page, "task-back").click();
    }
    await sane(page, "long names");
  },

  async longNamesOnAPhone(scene) {
    const { page } = scene;
    await openPanel(page);
    is((await sticksOut(page)).length === 0, `list: ${await sticksOut(page)}`);
    await picture(page, "long-phone-list");
    await id(page, "task-row-t_prices").click();
    await pause(400);
    is((await sticksOut(page)).length === 0, `card: ${await sticksOut(page)}`);
    await picture(page, "long-phone-card");
  },

  async olderService(scene) {
    const { page, stand } = scene;
    await openPanel(page);
    await sane(page, "older service, list");
    is((await id(page, "tasks-needs-you").locator("li").count()) >= 1, "its questions are lost");
    await picture(page, "older-list");
    await id(page, "task-row-t_prices").click();
    is((await id(page, "task-artifacts").locator("li").count()) >= 3, "what its words name");
    await id(page, "task-details-toggle").click();
    await pause(500);
    await sane(page, "older service, card");
    await picture(page, "older-card");
    await id(page, "task-feedback").fill("Add the photos");
    await id(page, "task-feedback-send").click();
    // It knows nothing of "about this task": the words go to the task itself.
    await until(
      () => stand.requests.some(({ path }) => /\/tasks\/t_prices\/(reject|steer)$/.test(path)),
      "the words didn't reach the task",
    );
  },

  async unknownThings(scene) {
    const { page } = scene;
    await openPanel(page);
    await sane(page, "odd list");
    await id(page, "tasks-needs-you").getByTestId("task-rows-more").click();
    const need = id(page, "need-n_odd");
    is((await need.innerText()).includes("Think of a number"), "the words of an unknown need");
    is(!(await need.innerText()).includes("Send the thought"), "a button nobody knows");
    is((await id(page, "task-row-o_status").count()) === 1, "a task in an unknown state is lost");
    // Fields of the wrong kind say nothing and break nothing: in the list, on the card, in Details.
    await id(page, "task-row-o_broken").click();
    await id(page, "task-details-toggle").click();
    await pause(400);
    await sane(page, "a broken task");
    await id(page, "task-back").click();
    await id(page, "task-row-o_twice").click();
    await id(page, "task-details-toggle").click();
    is((await id(page, "task-artifacts").locator("li").count()) === 3, "a thing is lost");
    is((await id(page, "task-run").count()) === 2, "a go is lost");
    await id(page, "task-back").click();
    await id(page, "task-row-o_links").click();
    await id(page, "task-rows-more").click();
    const rows = id(page, "task-artifacts").locator("li");
    is((await rows.count()) === 10, "a thing it handed over is lost");
    const openable = await rows.evaluateAll((all) =>
      all.filter((row) => row.querySelector("button, a")).map((row) => row.innerText),
    );
    is(openable.length === 2, `may open: ${openable.join(", ")}`);
    const hrefs = await page.evaluate(() =>
      [...document.querySelectorAll("a[href], iframe[src]")].map(
        (node) => node.getAttribute("href") ?? node.getAttribute("src"),
      ),
    );
    is(!hrefs.some((href) => /^(?:javascript|data|http):/i.test(href)), `a bad address: ${hrefs}`);
    is((await page.title()) !== "pwned", "a script from an address ran");
    // The page of a report opens in a frame that can't reach the app.
    await id(page, "task-back").click();
    await id(page, "task-row-o_page").click();
    await id(page, "task-report").click();
    const frame = page.locator(`aside iframe[src="${PREVIEW_SITE}"]:visible`);
    await frame.waitFor();
    is((await frame.getAttribute("sandbox")) !== null, "a page without a sandbox");
  },

  async badOpens(scene) {
    const { page, stand } = scene;
    await openPanel(page);
    const tabs = () => page.locator("aside [data-preview-tab]").count();
    const before = await tabs();
    for (const action of [
      { action: "open", title: "Script", url: "javascript:alert(1)" },
      { action: "open", title: "Plain", url: "http://insecure.example/page" },
      { action: "open", title: "Out", url: "/v1/../admin" },
      { action: "dance", title: "Report", doc_id: "doc_prices" },
      { action: "open", kind: "hologram", title: "Nothing" },
      { action: "open", kind: "report", title: "Nobody's report" },
      { title: "Nothing at all" },
    ]) {
      stand.push({ text: `Look: ${action.title}`, panel_action: action });
    }
    await page.getByText("Look: Nothing at all").waitFor();
    await pause(500);
    is((await tabs()) === before, "something opened that must not");
    // A task the list doesn't have, and a doc that is gone, break nothing either.
    stand.push({
      text: "Look: gone",
      panel_action: { action: "open", kind: "task", title: "Gone", task_id: "t_gone" },
    });
    await until(
      async () => /isn't in the list any more/.test(await words(page)),
      "nothing said about a task that is gone",
    );
    await id(page, "task-back").click();
    await id(page, "task-list").waitFor();
    stand.push({
      text: "Look: a lost doc",
      panel_action: { action: "open", title: "Lost", doc_id: "doc_gone" },
    });
    await page.getByText("Look: a lost doc").waitFor();
    await pause(800);
    is((await id(page, "task-list").count()) === 1, "a lost doc took the list away");
  },

  async typingInTheChat(scene) {
    const { page, stand } = scene;
    await openPanel(page);
    await id(page, "task-row-t_vat").click();
    const box = page.getByTestId("bot-message-input");
    await box.click();
    await page.keyboard.type("And what about the", { delay: 25 });
    stand.push({
      text: "The report is ready.",
      panel_action: {
        action: "open",
        kind: "report",
        title: "Pricing page: what was done",
        task_id: "t_prices",
        doc_id: "doc_prices",
      },
    });
    await id(page, "panel-news").waitFor();
    is((await words(page)).includes("VAT for November"), "the card was pushed away");
    await page.keyboard.type(" flowers", { delay: 25 });
    is((await box.inputValue()) === "And what about the flowers", "the cursor was taken");
    await picture(page, "typing-beside");
    await id(page, "panel-news-show").click();
    await page.getByText("Look at it").first().waitFor();
    is((await id(page, "panel-news").count()) === 0, "still offers what is open");
  },

  async readingAReport(scene) {
    const { page, stand } = scene;
    await openPanel(page);
    await id(page, "task-chip-report").first().click();
    const report = page.getByText("Checked", { exact: true }).last();
    await report.waitFor();
    const box = await panel(page).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + 400);
    await page.mouse.wheel(0, 260);
    await pause(400);
    const at = () =>
      page.evaluate(() =>
        [...document.querySelectorAll("aside *")]
          .filter((node) => node.scrollTop > 0 && node.checkVisibility())
          .map((node) => node.scrollTop)
          .join(),
      );
    const before = await at();
    stand.push({
      text: "The menu photos moved on.",
      panel_action: { action: "open", kind: "task", title: "Menu photos", task_id: "t_photos" },
    });
    await id(page, "panel-news").waitFor();
    is((await at()) === before, "the page moved under the person");
    await id(page, "panel-news-show").click();
    await until(async () => (await words(page)).includes("Cropping photo"), "the card didn't open");
  },

  async closedPanelStaysClosed(scene) {
    const { page, stand } = scene;
    await openPanel(page);
    await page.getByTestId("toggle-bot-panel").click();
    await pause(400);
    for (const action of [
      { kind: "task", title: "Pricing page", task_id: "t_prices" },
      { kind: "report", title: "Report", task_id: "t_prices", doc_id: "doc_prices" },
    ]) {
      stand.push({ text: `Look: ${action.kind}`, panel_action: { action: "open", ...action } });
      await page.getByText(`Look: ${action.kind}`).waitFor();
      await pause(500);
      is(
        (await panel(page).getAttribute("aria-hidden")) === "true",
        `opened over the person's word: ${action.kind}`,
      );
    }
  },

  async onAPhone(scene) {
    const { page, stand } = scene;
    stand.push({
      text: "Look at the report",
      panel_action: {
        action: "open",
        kind: "report",
        title: "Report",
        task_id: "t_prices",
        doc_id: "doc_prices",
      },
    });
    await page.getByText("Look at the report").waitFor();
    await pause(700);
    is((await panel(page).getAttribute("aria-hidden")) === "true", "the chat got covered");
    // From the line under the chat to the list, the card, words from there, and back.
    await page.getByTestId("bot-task-line").click();
    await id(page, "task-row-t_prices").click();
    await id(page, "task-page").waitFor();
    await id(page, "task-feedback").fill("Add the photos");
    await id(page, "task-feedback-send").click();
    await page.getByText("Back to chat", { exact: true }).last().click();
    await page.getByText("Add the photos").first().waitFor();
  },

  async leaveAndComeBack(scene) {
    const { page } = scene;
    await openPanel(page);
    await id(page, "task-row-t_prices").click();
    await id(page, "task-feedback").fill("Half a sentence");
    await page.evaluate(() => void (location.hash = "#/"));
    await page.getByTestId("fluid-bot-view").waitFor({ state: "detached" });
    is((await panel(page).getAttribute("aria-hidden")) === "true", "the bot's panel on Home");
    await page.evaluate(() => void (location.hash = "#/bots/scout"));
    await id(page, "task-page").waitFor();
    is((await words(page)).includes("Pricing page"), "another card");
    is(
      (await id(page, "task-feedback").inputValue()) === "Half a sentence",
      "the words written before are lost",
    );
  },

  async fullScreen(scene) {
    const { page } = scene;
    await openPanel(page);
    await id(page, "task-row-t_prices").click();
    await page.getByRole("button", { name: "Full screen" }).click();
    await pause(700);
    // The chat folded over the panel has a box of its own: two would argue.
    is((await id(page, "panel-composer").count()) === 0, "two boxes to write in");
    await picture(page, "full-screen");
    await page.keyboard.press("Escape");
    await pause(500);
  },

  async pressedTwice(scene) {
    const { page, stand } = scene;
    await openPanel(page);
    is(
      (await id(page, "tasks-needs-you").locator("li").count()) === 1,
      "eight tasks with one need aren't one row",
    );
    is((await words(page)).includes("8 tasks wait for this"), "not said how many wait");
    is(!/try again/i.test(await words(page)), "Try again at a task that only waits");
    await picture(page, "eight");
    await id(page, "need-press").dblclick();
    await pause(1_200);
    const sent = stand.requests.filter(({ body }) => body?.text === "allow_access");
    is(sent.length === 1, `sent ${sent.length} times`);
    is(sent[0].body.card_id === "access-a_1", "not the card's own press");
    await until(
      async () => (await id(page, "tasks-needs-you").count()) === 0,
      "still asks after the press",
      15_000,
    );
    is((await words(page)).includes("working"), "they don't go on");
    await picture(page, "eight-after");
  },

  async wordsInTheList(scene) {
    const { page, stand } = scene;
    await openPanel(page);
    await id(page, "need-own-words").click();
    await id(page, "task-feedback").first().fill("Neither: write about");
    // To the card and back: the same words are in its box.
    await id(page, "need-ask-card_7").getByTestId("need-task").click();
    is(
      (await id(page, "task-feedback").first().inputValue()) === "Neither: write about",
      "the words stayed in the list",
    );
    await id(page, "task-back").click();
    is(
      (await id(page, "task-feedback").first().inputValue()) === "Neither: write about",
      "the words stayed in the card",
    );
    await id(page, "task-feedback").first().fill("Neither: write about the first snow");
    await page.keyboard.press("Enter");
    await until(
      () => stand.requests.some(({ path }) => path.endsWith("/t_letter/steer")),
      "unsent",
    );
    const { body } = stand.requests.find(({ path }) => path.endsWith("/t_letter/steer"));
    is(body.question_id === "card_7", `answers ${body.question_id}`);
  },

  /** What a model or another site wrote is only shown: nothing in it runs or leads anywhere. */
  async foreignMarkup(scene) {
    const { page, stand } = scene;
    const { state } = stand;
    const evil = "document.title='pwned';top.document.title='pwned'";
    const inWords = `<img src="x" onerror="${evil}"><script>${evil}</script>`;
    state.files["old-menu.html"] = ["text/html", `<title>x</title><h1>Old menu</h1>${inWords}`];
    state.files["logo.svg"] = [
      "image/svg+xml",
      `<svg xmlns="http://www.w3.org/2000/svg" width="90" height="40" onload="${evil}"><script>${evil}</script><text y="30">Logo</text></svg>`,
    ];
    const at = "/v1/artifacts/scout/files";
    stand.setTask("t_vat", {
      headline: `Ready ${inWords}`,
      deliverables: [
        { id: "h", kind: "file", title: `Old menu ${inWords}`, url: `${at}/old-menu.html` },
        { id: "s", kind: "image", title: "Logo", url: `${at}/logo.svg` },
      ],
    });
    state.detail = {
      t_vat: { report_text: `# Report\n\n${inWords}\n\n[Press](javascript:${evil})\n\nThe end.` },
    };
    const clean = async (where) => {
      await pause(400);
      is((await page.title()) !== "pwned", `a script ran: ${where}`);
      const hrefs = await panel(page).evaluate((aside) =>
        [...aside.querySelectorAll("a[href]")].map((link) => link.getAttribute("href")),
      );
      is(!hrefs.some((href) => /^\s*javascript:/i.test(href)), `a script behind a link: ${where}`);
    };
    await openPanel(page);
    await clean("list");
    await id(page, "task-row-t_vat").click();
    await id(page, "task-proof-image").waitFor();
    await clean("card");
    await picture(page, "foreign-markup");
    await id(page, "task-proof-file").first().click();
    const frame = panel(page).locator("iframe:visible").first();
    await frame.waitFor();
    is((await frame.getAttribute("sandbox")) === "", "a stored page without a full sandbox");
    await clean("file");
    await id(page, "result-task").click();
    await id(page, "task-report").first().click();
    await page.getByText("The end.").waitFor();
    await clean("report");
  },

  /** Home shows the same tasks: a row leads to its card, a chip to the thing itself. */
  async fromHome(scene) {
    const { page } = scene;
    const home = page.getByTestId("home-tasks");
    const goHome = async () => {
      await page.evaluate(() => void (location.hash = "#/"));
      await home.waitFor();
    };
    await goHome();
    await picture(page, "home");
    await home.getByTestId("task-row-t_prices").click();
    await id(page, "task-page").waitFor();
    is((await words(page)).includes("The pricing page is ready"), "another card");
    await goHome();
    await home.getByTestId("task-chip-file").first().click();
    await page.getByText("Almond croissant").first().waitFor();
    is((await id(page, "result-task").count()) === 1, "no way to its task");
  },

  // ── Two bots, a service that refuses, presses that come twice ───────────────

  /** Each bot has its own panel: words, cards and presses of one never meet the other's. */
  async twoBots(scene) {
    const { page, stand } = scene;
    const fern = stand.neighbour;
    await openPanel(page);
    await id(page, "task-row-t_vat").click();
    await id(page, "task-feedback").fill("For Scout only");
    await goTo(page, "fern");
    await openPanel(page);
    is((await id(page, "task-list").count()) === 1, "Fern's panel opens on Scout's card");
    await id(page, "task-row-t_vat").click();
    is((await id(page, "task-feedback").inputValue()) === "", "Scout's words in Fern's box");
    await id(page, "task-back").click();
    await id(page, "need-press").first().click();
    await until(() => fern.requests.length > 0, "Fern didn't hear the press");
    is(stand.requests.length === 0, `Scout heard ${stand.requests[0]?.path}`);
    await goTo(page, "scout");
    await id(page, "task-page").waitFor();
    is(
      (await id(page, "task-feedback").inputValue()) === "For Scout only",
      "the words of Scout's card are lost",
    );
    await id(page, "task-back").click();
    is(await id(page, "need-press").first().isEnabled(), "Fern's Allow pressed Scout's too");
    await sane(page, "two bots");
  },

  /** The same page is open beside both bots: what is written about it goes to the one on screen. */
  async onePageTwoBots(scene) {
    const { page, stand } = scene;
    const site = (bot) => bot.push({
      text: "Look: the preview",
      panel_action: { action: "open", title: "Preview", url: PREVIEW_SITE },
    });
    await openPanel(page);
    await pause(3_200);
    site(stand);
    await id(page, "panel-composer").waitFor();
    await id(page, "task-feedback").fill("Scout, a bigger title");
    await goTo(page, "fern");
    await openPanel(page);
    await pause(3_200);
    site(stand.neighbour);
    await id(page, "panel-composer").waitFor();
    is((await id(page, "task-feedback").inputValue()) === "", "Scout's words wait for Fern");
    await id(page, "task-feedback").fill("Fern, a smaller one");
    await page.keyboard.press("Enter");
    await until(() => stand.neighbour.requests.some(({ body }) => body?.text), "not sent");
    is(stand.requests.length === 0, "Scout got Fern's words");
    await goTo(page, "scout");
    is(
      (await id(page, "task-feedback").inputValue()) === "Scout, a bigger title",
      "Scout's words are lost",
    );
  },

  /** What a bot showed while the person was with another one is there when they come back. */
  async openedWhileAway(scene) {
    const { page, stand } = scene;
    await openPanel(page);
    await goTo(page, "fern");
    await pause(1_000);
    stand.push({
      text: "The report is ready.",
      panel_action: { action: "open", kind: "report", title: "What was done", task_id: "t_prices", doc_id: "doc_prices" },
    });
    await pause(1_000);
    await goTo(page, "scout");
    await page.getByText("The report is ready.").waitFor();
    await until(
      async () => (await page.locator("aside [data-preview-tab]").count()) === 1,
      "what the bot opened is nowhere",
    );
  },

  /** An answer goes once, to the question on screen, and a refusal gives the buttons back. */
  async optionPressedTwice(scene) {
    const { page, stand } = scene;
    const options = [{ label: "Warm and short" }, { label: "The first oven" }, { label: "Both" }, { label: "Neither" }];
    stand.setTask("t_letter", (task) => ({
      waiting_options: options,
      needs_you: { ...task.needs_you, action: { ...task.needs_you.action, options } },
    }));
    await openPanel(page);
    const need = id(page, "need-ask-card_7");
    const button = need.getByRole("button", { name: "Both" });
    await until(
      async () => (await need.locator('[data-testid^="need-options"] button').count()) === 4,
      "an option is lost",
    );
    stand.failing.steer = 500;
    await button.click();
    await page.getByText("Couldn't send").first().waitFor();
    await until(() => button.isEnabled(), "the buttons didn't come back");
    delete stand.failing.steer;
    stand.late.steer = 700;
    stand.requests.length = 0;
    await button.dblclick();
    await need.getByRole("button", { name: "Neither" }).click({ force: true }).catch(() => undefined);
    await pause(1_600);
    const sent = stand.requests.filter(({ path }) => path.endsWith("/steer"));
    is(sent.length === 1, `sent ${sent.length} times`);
    is(sent[0].body.text === "Both", sent[0].body.text);
    is(sent[0].body.question_id === "card_7", `answers question ${sent[0].body.question_id}`);
  },

  /** Enter pressed twice, on a slow service, from a card and from a file. */
  async enterTwice(scene) {
    const { page, stand } = scene;
    stand.late.send = 900;
    await openPanel(page);
    const twice = async (words) => {
      await id(page, "task-feedback").fill(words);
      await page.keyboard.press("Enter");
      await page.keyboard.press("Enter");
      await id(page, "task-feedback").pressSequentially("next");
      await until(() => stand.requests.some(({ body }) => body?.text === words), `unsent: ${words}`);
      await pause(1_400);
      const times = stand.requests.filter(({ body }) => body?.text === words).length;
      is(times === 1, `${words}: ${times} times`);
      is((await id(page, "task-feedback").inputValue()) === "next", `${words}: the next words are lost`);
    };
    await id(page, "task-row-t_prices").click();
    await twice("About the card");
    await id(page, "task-proof-file").first().click();
    await id(page, "result-task").waitFor();
    await twice("About the file");
  },

  /** The same with a service that knows nothing of the new fields. */
  async enterTwiceOlder(scene) {
    const { page, stand } = scene;
    await openPanel(page);
    await id(page, "task-row-t_photos").click();
    await id(page, "task-feedback").fill("Lighter, please");
    stand.late.steer = 700;
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await pause(1_800);
    const sent = stand.requests.filter(({ body }) => body?.text === "Lighter, please");
    is(sent.length === 1, `sent ${sent.length} times`);
  },

  /** Refused: nothing is lost, wherever it was written. */
  async refused(scene) {
    const { page, stand } = scene;
    await openPanel(page);
    stand.failing.send = 503;
    await id(page, "need-press").first().dblclick();
    await page.getByText("Couldn't send it").first().waitFor();
    await until(() => id(page, "need-press").first().isEnabled(), "Allow didn't come back");
    for (const row of ["t_prices", "t_vat"]) {
      await id(page, `task-row-${row}`).click();
      await id(page, "task-feedback").fill(`About ${row}`);
      await page.keyboard.press("Enter");
      await pause(1_200);
      is((await id(page, "task-feedback").inputValue()) === `About ${row}`, `${row}: words lost`);
      await id(page, "task-back").click();
    }
    await id(page, "task-chip-file").first().click();
    await id(page, "result-task").waitFor();
    await id(page, "task-feedback").fill("About the file");
    await page.keyboard.press("Enter");
    await pause(1_200);
    is((await id(page, "task-feedback").inputValue()) === "About the file", "file: words lost");
    await sane(page, "refused");
    await picture(page, "refused");
  },

  /** The question is answered in the chat, or the task ends, while its card is open. */
  async overMeanwhile(scene) {
    const { page, stand } = scene;
    await openPanel(page);
    await id(page, "task-row-t_photos").click();
    await id(page, "task-feedback").fill("Half a");
    stand.setTask("t_photos", { status: "done", headline: "All 14 are cropped", live_snapshot: undefined });
    await until(async () => (await words(page)).includes("All 14 are cropped"), "the end isn't seen", 15_000);
    is((await id(page, "task-feedback").inputValue()) === "Half a", "the words went with the state");
    await id(page, "task-back").click();
    await id(page, "need-task").first().waitFor();
    const before = Number(await id(page, "panel-tasks-count").innerText());
    stand.goOn("access-a_1");
    await until(async () => Number(await id(page, "panel-tasks-count").innerText()) === before - 1, "Allow stays after it was given", 15_000);
    await sane(page, "over meanwhile");
  },

  /** Five questions in a row: the work under them is still in the first window. */
  async fiveQuestions(scene) {
    const { page } = scene;
    await openPanel(page);
    const needs = id(page, "tasks-needs-you");
    is((await needs.locator("li").count()) === 2, "more than two questions");
    is((await words(page)).includes("3 more"), "not said how many more");
    is((await id(page, "panel-tasks-count").innerText()) === "5", "the number is not of all of them");
    const row = await page.locator('aside [data-testid^="tasks-stream-"]').first().boundingBox();
    is(row !== null && row.y < 450, `the work starts at ${row?.y}`);
    await needs.getByTestId("task-rows-more").click();
    is((await needs.locator("li").count()) === 5, "the rest doesn't come");
  },

  /** Closed is closed, whatever it was opened with. */
  async closeStaysClosed(scene) {
    const { page } = scene;
    const closed = async (how) => {
      await pause(900);
      is((await panel(page).getAttribute("aria-hidden")) === "true", `opened again: ${how}`);
    };
    const line = page.getByTestId("bot-task-line");
    for (const [how, open] of [
      ["the button", () => page.getByTestId("toggle-bot-panel").click()],
      ["a line of the chat", () => line.click()],
    ]) {
      await open();
      await id(page, "panel-tasks-tab").waitFor();
      await pause(400);
      await page.getByTestId("toggle-bot-panel").click();
      await closed(how);
    }
    await line.click();
    await id(page, "task-chip-file").or(id(page, "task-proof-file")).first().click();
    await pause(500);
    await page.getByTestId("toggle-bot-panel").click();
    await closed("a file from a card");
  },

  /** Nine tabs: Tasks stays the first and in sight, the one on top is in sight too. */
  async manyTabs(scene) {
    const { page, stand } = scene;
    await openPanel(page);
    for (let i = 0; i < 9; i += 1) {
      stand.push({
        text: `Look: page ${i}`,
        panel_action: { action: "open", title: `Page of the shop number ${i}`, url: `${PREVIEW_SITE}?${i}` },
      });
    }
    const all = id(page, "bot-panel-all-tabs");
    await until(
      async () => (await all.count()) === 1 && (await all.innerText()).trim() === "9",
      "tabs are lost",
      15_000,
    );
    await pause(600);
    const inSight = async (locator) => {
      const box = await locator.boundingBox();
      const side = await panel(page).boundingBox();
      return box !== null && box.x >= side.x && box.x + box.width <= side.x + side.width;
    };
    is(await inSight(id(page, "panel-tasks-tab")), "Tasks went out of sight");
    await picture(page, "many-tabs");
    const started = Date.now();
    await id(page, "panel-tasks-tab").click();
    await id(page, "task-list").waitFor();
    is(Date.now() - started < 800, `Tasks in ${Date.now() - started} ms`);
    await all.click();
    const items = page.getByRole("menuitem");
    await until(async () => (await items.count()) === 9, "a tab isn't in the list");
    await picture(page, "many-tabs-list");
    await items.nth(6).click();
    const onTop = page.locator('aside [data-preview-tab]:has([aria-selected="true"])');
    is((await onTop.innerText()).includes("number 6"), "another tab opened");
    is(await inSight(onTop), "the open tab is cut");
  },
};

const FERN = { id: "fern", name: "Fern" };

/** One number everywhere: under the chat, on the bot's face, on the Tasks tab, in the list. */
async function oneNumber({ page }) {
  const line = id(page, "bot-task-line");
  await openPanel(page);
  const said = (await line.innerText()).replace(/\s+/g, " ");
  const count = Number(/^(\d+) (?:things|tasks) need/.exec(said)?.[1] ?? said.startsWith("Needs you"));
  const onTab = Number(await id(page, "panel-tasks-count").innerText());
  is(count === onTab, `"${said}" under the chat, ${onTab} on the tab`);
  const face = page.locator('[data-testid="fluid-bot-view"] [title]');
  const titles = await face.evaluateAll((all) => all.map((node) => node.getAttribute("title")));
  is(titles.some((title) => said.startsWith(title)), "the face says something else");
  // The news of several things opens the list, wherever the panel was left.
  if (count > 1) {
    await page.locator('[data-testid^="task-row-"]:visible').first().click();
    await id(page, "task-page").waitFor();
    await line.click();
    await id(page, "task-list").waitFor();
    is((await id(page, "task-page").count()) === 0, "the line opened a card");
    await page.getByTestId("toggle-bot-panel").click();
    await pause(500);
    await line.click();
    await id(page, "task-list").waitFor();
  }
  const own = await page
    .locator('[data-testid="fluid-bot-view"] [data-testid^="task-report-"], [data-testid^="task-link"]')
    .count();
  is(own === 0, "a finished task has a line of its own in the chat");
  is((await page.getByTestId("bot-digest-t_prices").count()) <= 1, "two summaries");
}

/** Every filter shows what its number says, or says in words that there is nothing. */
async function filters({ page }) {
  await openPanel(page);
  const onTab = await id(page, "panel-tasks-count").allInnerTexts();
  for (const name of ["active", "all", "done"]) {
    const button = id(page, `task-filter-${name}`);
    const started = Date.now();
    await button.click();
    const said = Number(/\d+$/.exec(await button.innerText())?.[0] ?? 0);
    const rows = await id(page, "task-list").locator("li").count();
    const empty = await id(page, "tasks-empty").count();
    is(Date.now() - started < 1_500, `${name} in ${Date.now() - started} ms`);
    is(said > 0 || empty === 1, `${name}: no word about an empty list`);
    is(said === 0 || rows > 0, `${name}: ${said} by its number, nothing in the list`);
    const needs = id(page, name === "done" ? "tasks-needs-elsewhere" : "tasks-needs-you");
    is((await needs.count()) === (onTab.length > 0 ? 1 : 0), `${name}: hides what needs the person`);
    if (name === "done" && onTab.length > 0) {
      is((await needs.innerText()).startsWith(`${onTab[0]} thing`), "another number in Done");
    }
    is((await sticksOut(page)).length === 0, `${name} sticks out: ${await sticksOut(page)}`);
    await sane(page, name);
  }
  if (onTab.length > 0) {
    await id(page, "tasks-needs-elsewhere").click();
    await id(page, "tasks-needs-you").waitFor();
  }
}

/** On a small screen the line of filters and the box leave most of the panel to the list. */
async function room({ page }) {
  await openPanel(page);
  const list = await id(page, "task-list").boundingBox();
  const { height } = page.viewportSize();
  is(list.height > height * 0.6, `${list.height} px of ${height} are left to the list`);
  const box = await id(page, "panel-composer").boundingBox();
  is(box.y + box.height <= height + 1, "the box is cut");
  is((await sticksOut(page)).length === 0, `sticks out: ${await sticksOut(page)}`);
}

/** Words written over the list: once, with where they were written; kept when refused. */
async function listBox({ page, stand }) {
  await openPanel(page);
  const box = id(page, "task-feedback").last();
  await box.fill("Order more flour");
  await box.press("Enter");
  await box.press("Enter");
  const sent = () => stand.requests.filter(({ path }) => path.endsWith("/messages"));
  await until(() => sent().length > 0, "not sent");
  await pause(1_500);
  is(sent().length === 1, `sent ${sent().length} times`);
  is(sent()[0].body.active_panel?.kind === "list", "the bot doesn't know where it was written");
  await page.getByText("Order more flour").first().waitFor();
  stand.failing.send = 503;
  await box.fill("And sugar");
  await box.press("Enter");
  await until(async () => (await box.inputValue()) === "And sugar", "the words are lost");
  delete stand.failing.send;
}
const EXTRA = {
  listBox,
  "listBox-old": listBox,
  "room-phone": room,
  "room-small-phone": room,
  "room-low-window": room,
};
for (const name of ["main", "empty", "eight", "thirty", "thousand", "crowd", "old", "odd", "long"]) {
  EXTRA[`filters-${name}`] = filters;
}
Object.assign(checks, EXTRA);
for (const name of ["main", "talk", "eight", "thirty", "crowd", "old"]) {
  checks[`oneNumber-${name}`] = oneNumber;
}
const SCENE = {
  fiveQuestions: { scenario: "thirty" },
  twoBots: { second: FERN },
  onePageTwoBots: { second: FERN },
  openedWhileAway: { second: FERN },
  enterTwiceOlder: { scenario: "old" },
  empty: { scenario: "empty" },
  neverLoaded: { before: ({ failing }) => (failing.tasks = 500), ready: "loose" },
  anotherAccount: { before: ({ failing }) => (failing.tasks = 403), ready: "loose" },
  thirty: { scenario: "thirty" },
  thousand: { scenario: "thousand" },
  crowd: { scenario: "crowd" },
  longNames: { scenario: "long" },
  longNamesOnAPhone: { scenario: "long", width: 390, height: 844, clean: false },
  olderService: { scenario: "old" },
  unknownThings: { scenario: "odd" },
  onAPhone: { width: 390, height: 844, clean: false },
  pressedTwice: { scenario: "eight" },
  "listBox-old": { scenario: "old" },
  "room-phone": { width: 390, height: 844, clean: false },
  "room-small-phone": { width: 360, height: 600, clean: false },
  "room-low-window": { width: 1024, height: 560 },
  ...Object.fromEntries(
    ["empty", "eight", "thirty", "thousand", "crowd", "old", "odd", "long"].map((scenario) => [
      `filters-${scenario}`,
      { scenario },
    ]),
  ),
  ...Object.fromEntries(
    ["main", "talk", "eight", "thirty", "crowd", "old"].map((scenario) => [
      `oneNumber-${scenario}`,
      { scenario },
    ]),
  ),
};

const started = Date.now();
const failed = await together(
  Object.fromEntries(
    Object.entries(checks)
      .filter(([name]) => only.length === 0 || only.includes(name))
      .map(([name, act]) => [
        name,
        async () => {
          const scene = await openScene(browser, { dir, scale: 1, ...SCENE[name] });
          try {
            await act(scene);
            is(scene.errors.length === 0, `the page broke: ${scene.errors[0]}`);
          } catch (error) {
            if (out) await shot(scene.page, out, `FAIL-${name}`).catch(() => undefined);
            throw error;
          } finally {
            await scene.finish();
          }
        },
      ]),
  ),
  6,
);
const count = only.length || Object.keys(checks).length;
console.log(
  `${count - failed.length} of ${count} hold, ${((Date.now() - started) / 1000).toFixed(0)} s`,
);
await browser.close();
process.exit(failed.length ? 1 : 0);
