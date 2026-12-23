#!/usr/bin/env node
/**
 * Where the seconds of a launch go: starts the REAL built app a few times and
 * prints when each step happened. Needs a display (`xvfb-run -a` on Linux).
 * One launch before them is not counted: people start the app they already have.
 *
 *   node scripts/window-launch-timing.mjs [--runs=3] [--server-delay=0,8000] [--env=NAME=value] [--window-first]
 *
 * `--server-delay` holds the server before its first line: an imitation of a
 * slow start (big database, sleepy laptop), not a measurement of one.
 */
import {
  createWorkspace,
  launchApp,
  launchSteps,
  mainPage,
  pickFreePort,
  requireBuild,
  startCloudStub,
  waitFor,
} from "./lib/desktop-e2e.mjs";

const option = (name, fallback) =>
  process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const runs = Number(option("runs", "3"));
const delays = option("server-delay", "0").split(",").map(Number);
const args = process.argv.filter((arg) => arg.startsWith("--app-arg=")).map((arg) => arg.slice(10));
const env = Object.fromEntries(
  process.argv
    .filter((arg) => arg.startsWith("--env="))
    .map((arg) => arg.slice(6).split(/=(.*)/s).slice(0, 2)),
);

requireBuild();
const cloud = await startCloudStub();

const inPage = (page, check) => page.evaluate(check);
const mounted = () => document.documentElement.dataset.unoMounted === "1";

const quits = [];

async function measure(workspace, port, delay) {
  const run = await launchApp(workspace, {
    port,
    cloudUrl: cloud.url,
    serverDelayMs: delay,
    env,
    args,
  });
  try {
    const page = await mainPage(run);
    const steps = {};
    const mark = async (name, probe) => {
      await waitFor(name, probe, 60_000, 20);
      steps[name] = run.since();
    };
    await Promise.all([
      mark("window shown", () =>
        run.app.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows().some((w) => w.isVisible()),
        ),
      ),
      mark("first paint (splash or app)", () =>
        inPage(page, () => performance.getEntriesByName("first-contentful-paint").length > 0),
      ),
      mark("can type a message", () =>
        inPage(page, () => {
          const composer = document.querySelector('[data-testid="home-composer"]');
          return composer !== null && document.getElementById("boot-shell") === null;
        }),
      ),
      mark("app confirmed by the server", () => inPage(page, mounted)),
      mark("signed in", () =>
        inPage(
          page,
          async () =>
            (await fetch("/api/auth/session").then((r) => r.json())).authenticated === true,
        ),
      ),
    ]);
    Object.assign(steps, launchSteps(workspace, run.startedAt));
    return steps;
  } finally {
    await run.close();
    const { ms, forced, lingered } = run.closed();
    quits.push(forced || lingered ? `over ${ms}` : ms);
  }
}

const workspace = createWorkspace("timing", {
  windowFirst: process.argv.includes("--window-first"),
});
const port = await pickFreePort();
const median = (values) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
try {
  await measure(workspace, port, 0);
  for (const delay of delays) {
    const results = [];
    for (let index = 0; index < runs; index += 1) {
      results.push(await measure(workspace, port, delay));
    }
    console.log(`\nserver held for ${delay} ms, median of ${runs}:`);
    const names = Object.keys(results[0]).toSorted(
      (a, b) => median(results.map((r) => r[a])) - median(results.map((r) => r[b])),
    );
    for (const name of names) {
      const values = results.map((r) => r[name]);
      console.log(
        `  ${String(median(values)).padStart(6)} ms  ${name}  (${Math.min(...values)}–${Math.max(...values)})`,
      );
    }
  }
  console.log(`\nfrom "quit" to the end of the process, ms: ${quits.join(", ")}`);
} finally {
  workspace.cleanup();
  await cloud.close();
}
