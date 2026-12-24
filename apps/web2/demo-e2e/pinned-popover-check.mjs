// Pinned widgets (AI plan limits, Uno AI, …) in a real browser: what the unit
// tests can't see, because it takes a mouse, a focus and a layout.
//   DEMO_DIST=<demo build> node demo-e2e/pinned-popover-check.mjs
// Browser: harness.mjs (DEMO_CHROME=<chromium> on a Linux box).
import { createServer } from "node:http";

import { launch, serve } from "./harness.mjs";

const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const app = (id, app_id, label, more = {}) => ({
  id,
  kind: "app",
  app_id,
  label,
  created_at: "2026-12-24T00:00:00Z",
  ...more,
});
const LIMITS = app("w1", "uno-widget:plan-limits", "AI plan limits");
const SPEND = app("w2", "uno-widget:ai-spend", "Uno AI");
const APPS = [1, 2, 3, 4].map((n) =>
  app(`a${n}`, `app${n}`, `App ${n}`, { url: `https://a${n}.example.com/` }),
);

const server = await serve();
const browser = await launch();

const services = [];
/**
 * The bots' service, as much of it as pins need: the demo empties its own
 * storage on start, and its worker hides requests from Playwright's `route`.
 */
async function startService(ui) {
  const bot = {
    id: "scout",
    name: "Scout",
    role: "Runs the shop's online side",
    projects: [],
    allowed_computers: [],
    model_roles: { voice: "voice", worker: "coder", distill: "distill" },
    engine: "fluid",
    duties: [],
    created_at: ui.updated_at,
    updated_at: ui.updated_at,
  };
  const answers = {
    "/v1/workspace/ui": { ui },
    "/v1/bots": { bots: [bot] },
    "/v1/inbox": { items: [], waiting_count: 0, unread_count: 0 },
    "/v1/bots/scout/tasks": { tasks: [] },
    "/v1/bots/scout/docs": { docs: [] },
    "/v1/bots/scout/schedules": { schedules: [] },
  };
  const service = createServer((request, response) => {
    const body = answers[new URL(request.url, "http://x").pathname];
    response.writeHead(request.method === "OPTIONS" ? 204 : body ? 200 : 404, {
      "content-type": "application/json",
      "access-control-allow-origin": request.headers.origin ?? "*",
      "access-control-allow-headers": "authorization, content-type, x-uno-account",
      "access-control-allow-methods": "GET, POST, PATCH, DELETE",
    });
    response.end(request.method === "OPTIONS" ? undefined : JSON.stringify(body ?? {}));
  });
  await new Promise((done) => service.listen(0, "127.0.0.1", done));
  services.push(service);
  return encodeURIComponent(`http://localhost:${service.address().port}`);
}

async function openHome(pins) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(8_000);
  const pinned = { id: "pinned", type: "pinned", label: "Pinned" };
  const ui = {
    version: 1,
    sidebar: [
      { id: "home", type: "home" },
      { id: "places", type: "places" },
      pinned,
      { id: "bots", type: "bots" },
    ],
    home: [pinned],
    look: {},
    pinned_items: pins,
    updated_at: "2026-12-24T00:00:00Z",
  };
  const service = await startService(ui);
  await page.goto(`${server.url}?panel=closed&plans=full&botsUrl=${service}#/`);
  // The first setup covers the page once.
  const setup = page.getByRole("button", { name: /^(Close|Set up later)$/ }).first();
  await setup.waitFor({ timeout: 25_000 });
  await setup.click();
  await page.evaluate(() => void (location.hash = "#/"));
  await page.getByTestId("pinned-row-w1").waitFor();
  await pause(800);
  return page;
}

const checks = {
  async "a popover locked by a click survives a rest on the next pin"() {
    const page = await openHome([LIMITS, SPEND]);
    const row = (id) => page.getByTestId(`pinned-row-${id}`).getByRole("button").first();
    const limits = page.getByTestId("pinned-widget-popover-plan-limits");
    await row("w1").click();
    await limits.waitFor();
    await row("w2").hover();
    await pause(600);
    if (!(await limits.isVisible())) return "hovering the next pin closed it";
    await row("w2").click();
    await page.getByTestId("pinned-widget-popover-ai-spend").waitFor();
    await pause(400);
    return (await limits.isVisible()) ? "a click on the next pin left both open" : null;
  },
  async "a popover of a low pin on Home stands still"() {
    const page = await openHome([LIMITS, SPEND]);
    const pin = page.getByTestId("home-pinned-w1").getByRole("button").first();
    // The pin 120 px above the window's edge: no room under it for the limits.
    await pin.evaluate((element) => {
      let box = element.parentElement;
      while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
      if (!box) throw new Error("Home doesn't scroll");
      box.firstElementChild.style.paddingBlock = "900px";
      box.scrollTop += element.getBoundingClientRect().bottom - (innerHeight - 120);
    });
    await pause(300);
    const { y } = await pin.boundingBox();
    if (Math.abs(y - 760) > 30) return `the pin isn't low on the screen: y ${y}`;
    await pin.hover();
    await page.getByTestId("pinned-widget-popover-plan-limits").waitFor();
    await pause(400);
    const moves = await page.evaluate(async () => {
      const popup = document.querySelector('[data-testid="pinned-widget-popover-plan-limits"]');
      const seen = [];
      for (let frame = 0; frame < 30; frame += 1) {
        const { top, height } = popup.getBoundingClientRect();
        const now = `${Math.round(top)}/${Math.round(height)}`;
        if (seen.at(-1) !== now) seen.push(now);
        await new Promise(requestAnimationFrame);
      }
      return seen;
    });
    return moves.length > 1 ? `it moved ${moves.length - 1} times in 30 frames` : null;
  },
  async "Enter opens the top bar's More, where the other pinned widgets are"() {
    const page = await openHome([...APPS, LIMITS]);
    await page.getByTestId("uno2-top-apps-more").focus();
    await page.keyboard.press("Enter");
    const list = page.getByTestId("uno2-top-apps-more-list");
    return (await list.waitFor({ timeout: 1_500 }).then(
      () => true,
      () => false,
    ))
      ? null
      : "nothing opened";
  },
};

const results = await Promise.all(
  Object.entries(checks).map(async ([name, run]) => [
    name,
    await run().catch((error) => String(error.message).split("\n")[0]),
  ]),
);
await browser.close();
server.close();
for (const service of services) service.close();
for (const [name, wrong] of results) console.log(wrong ? `FAIL ${name}: ${wrong}` : `ok   ${name}`);
process.exit(results.some(([, wrong]) => wrong) ? 1 : 0);
