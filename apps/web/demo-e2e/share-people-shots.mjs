// Share with specific people (18.12): Apps & sites → Sites (the "People" pill
// and "Who can open"), Uno Drive → Share, the panel's file Share popover.
//
// Usage, on a built demo (demo-e2e/build-demo.sh <dist>):
//   DEMO_DIST=<dist> node demo-e2e/share-people-shots.mjs <out-dir>             # after-*
//   DEMO_DIST=<base dist> node demo-e2e/share-people-shots.mjs <out-dir> --before
// Browser: harness.mjs (DEMO_CHROME=<chromium> on a Linux box).
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { dismissBanners, launch, serve } from "./harness.mjs";

const out = process.argv[2] ?? "demo-e2e/shots/share-people";
const before = process.argv.includes("--before");
const tag = before ? "before" : "after";
mkdirSync(out, { recursive: true });

const server = await serve();
const browser = await launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
const page = await context.newPage();
page.on("pageerror", (error) => console.log("pageerror:", error.message));

async function shot(name, locator) {
  const file = join(out, `${tag}-${name}.png`);
  if (locator) await locator.screenshot({ path: file });
  else await page.screenshot({ path: file });
  console.log(file);
}

// The sidebar's first section is "Bots" in this release (harness.openDemo waits for "Assistants").
await page.goto(`${server.url}?world=live&speed=3&panel=closed`);
await page.waitForFunction(() => Boolean(window.__assistDemo), null, { timeout: 30_000 });
await page.getByText("My chats").first().waitFor({ timeout: 30_000 });
await dismissBanners(page);
// The demo's "what to look at" tab on the page's edge: not part of Work.
await page.addStyleTag({
  content: "[data-demo-panel], .demo-panel-tab { display: none !important; }",
});
async function tidy() {
  await page.evaluate(() => {
    for (const el of document.querySelectorAll("body *")) {
      if (!/^что\s*смотреть$/i.test(el.textContent?.trim() ?? "")) continue;
      (el.closest("button") ?? el).remove();
      break;
    }
  });
  // Boot toasts ("Models set for your plans") cover the page.
  for (const close of await page
    .locator('[data-slot="toast-close"], button[aria-label="Close"]')
    .all()) {
    await close.click().catch(() => undefined);
  }
}
await page.waitForTimeout(1500);
await tidy();

// Sites
await page.evaluate(() => (location.hash = "#/sites?tab=sites"));
await page.locator('[data-testid="sites-list"]').waitFor({ timeout: 15_000 });
await page.waitForTimeout(400);
await tidy();
await shot("sites-list");
if (!before) {
  await page.locator('[data-testid="site-access"]').nth(1).click();
  await page.locator('[data-testid="site-access-dialog"]').waitFor();
  await page.waitForTimeout(500);
  await shot("site-access-people", page.locator('[data-testid="site-access-dialog"]'));
  await page.keyboard.press("Escape");
  await page.locator('[data-testid="site-access"]').first().click();
  await page.locator('[data-testid="site-access-dialog"]').waitFor();
  await page.waitForTimeout(400);
  await shot("site-access-public", page.locator('[data-testid="site-access-dialog"]'));
  await page.locator('[data-testid="site-access-people"]').click();
  const input = page.getByLabel("Emails or company domains");
  await input.fill("ana@acme.com, @gmail.com ");
  await page.waitForTimeout(300);
  await shot("site-access-gmail-error", page.locator('[data-testid="site-access-dialog"]'));
  await page.getByRole("button", { name: "Remove gmail.com" }).click();
  await input.fill("@acme.com ");
  await page.waitForTimeout(300);
  await shot("site-access-filled", page.locator('[data-testid="site-access-dialog"]'));
  await page.locator('[data-testid="site-access-save"]').click();
  await page.waitForTimeout(800);
  await shot("sites-list-saved");
}

// Uno Drive → Share
await page.evaluate(() => (location.hash = "#/drive"));
await page.waitForTimeout(1200);
await page
  .getByRole("tab", { name: "Recent" })
  .click()
  .catch(async () => {
    await page.getByText("Recent", { exact: true }).first().click();
  });
await page.waitForTimeout(1000);
await dismissBanners(page);
await tidy();
await shot("drive");
const share = page.locator('button[aria-label^="Share "]').first();
await share.waitFor({ timeout: 15_000 });
await share.click();
await page.getByRole("dialog").waitFor();
await page.waitForTimeout(400);
await shot("drive-share", page.getByRole("dialog"));
if (!before) {
  await page.locator('[data-testid="share-audience-people"]').click();
  await page.getByLabel("Emails or company domains").fill("ana@acme.com, @acme.com ");
  await page.waitForTimeout(300);
  await shot("drive-share-people", page.getByRole("dialog"));
  await page.getByRole("button", { name: "Create link" }).click();
  await page.locator('[data-testid="share-people-done"]').waitFor();
  await page.waitForTimeout(1200);
  await shot("drive-share-people-done", page.getByRole("dialog"));
}
await page.keyboard.press("Escape");

// Files → a file → Share (the computer's link), and "Only for specific people"
// (the panel's share popover, through Uno Drive). The panel's own ↗ opens the
// same popover; the demo's chat with file tabs crashes in 0.0.212 as well.
await page.evaluate(() => (location.hash = "#/files"));
await page.waitForTimeout(1500);
await page.getByText("Documents", { exact: true }).click();
await page.waitForTimeout(800);
await page.getByText("meeting notes.md", { exact: true }).click();
await page.waitForTimeout(1200);
await tidy();
await page.getByRole("button", { name: "Share", exact: true }).first().click();
const filesDialog = page.getByRole("dialog");
await filesDialog.waitFor();
await page.waitForTimeout(600);
await shot("files-share", filesDialog);
if (!before) {
  await page.locator('[data-testid="share-specific-people"]').click();
  const popover = page.locator('[data-testid="file-share-popover"]');
  await popover.waitFor({ timeout: 10_000 });
  await page.waitForTimeout(500);
  await shot("file-share-people-empty", popover);
  await page.getByLabel("Emails or company domains").last().fill("ana@acme.com, @acme.com ");
  await page.waitForTimeout(400);
  await shot("file-share-people", popover);
  await page.locator('[data-testid="file-share-create"]').click();
  await page.locator('[data-testid="share-people-done"]').waitFor({ timeout: 15_000 });
  await page.waitForTimeout(1000);
  await shot("file-share-people-done", popover);
}

await browser.close();
server.close();
