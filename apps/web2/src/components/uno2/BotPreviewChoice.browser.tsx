/** Picking by looking: one press is one answer, what is picked stays, and a page is only a picture. */
import "../../index.css";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import type { BotChoiceCard, BotChoiceOption } from "../../uno2/types";
import { BotCards } from "./BotCards";

const paper = (words: string, more = "") => ({
  kind: "html",
  html: `<body style="margin:0;background:#fff"><h1>${words}</h1>${more}</body>`,
  width: 960,
  height: 500,
});
const option = (label: string, value: string, preview: unknown, more = {}) =>
  ({ label, value, preview, ...more }) as BotChoiceOption;
const card = (more: Partial<BotChoiceCard> = {}): BotChoiceCard => ({
  kind: "choice",
  id: "pages",
  question: "Which page?",
  options: [
    option("Warm", "warm", paper("Fresh bread")),
    option("Night", "night", paper("One night"), { recommended: true }),
    option("Menu", "menu", paper("Menu")),
  ],
  ...more,
});

let answers: string[] = [];
let answer = async () => {};
beforeEach(async () => {
  answers = [];
  answer = async () => {};
  await page.viewport(1000, 800);
});

const show = (shown: BotChoiceCard) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <div className="@container/bot-stream bg-background p-4" style={{ width: 900 }}>
        <BotCards
          cards={[shown]}
          onChoose={async (_card, picked) => {
            answers.push(String(picked.value));
            await answer();
          }}
        />
        <input aria-label="Message" />
      </div>
    </QueryClientProvider>,
  );
const tile = (name: string) => page.getByRole("button", { name, exact: true });
const states = () =>
  [...document.querySelectorAll("li[data-state]")].map((li) => (li as HTMLElement).dataset.state);
const focused = () =>
  document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent;

it("two quick presses are one answer; the picked one stays marked, the rest step back", async () => {
  await show(card());
  await expect.element(tile("Night")).toBeEnabled();
  expect(page.getByText("Recommended").elements()).toHaveLength(1);
  const button = tile("Night").element() as HTMLButtonElement;
  button.click();
  button.click();
  (tile("Menu").element() as HTMLButtonElement).click();
  await expect.poll(states).toEqual(["passed", "chosen", "passed"]);
  expect(answers).toEqual(["night"]);
  await expect.element(tile("Warm")).toBeDisabled();
  await expect.element(tile("Night")).toHaveAttribute("aria-pressed", "true");
});

it("an answer that did not go out is said so, and can be given again", async () => {
  answer = () => Promise.reject(new Error("no network"));
  await show(card());
  await tile("Warm").click();
  await expect.element(page.getByRole("alert")).toHaveTextContent("Not sent. Choose again.");
  expect(states()).toEqual(["open", "open", "open"]);
  answer = async () => {};
  await tile("Menu").click();
  await expect.poll(states).toEqual(["passed", "passed", "chosen"]);
  await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
  expect(answers).toEqual(["warm", "menu"]);
});

it("an answered question keeps its pictures and its answer; a closed one can't be answered", async () => {
  const answered = await show(card({ selected: "warm" }));
  expect(states()).toEqual(["chosen", "passed", "passed"]);
  await expect.element(tile("Night")).toBeDisabled();
  await expect.poll(() => document.querySelectorAll("li iframe").length).toBe(3);
  await answered.unmount();
  await show(card({ closed: true }));
  expect(states()).toEqual(["passed", "passed", "passed"]);
  await expect.element(page.getByText("Closed")).toBeVisible();
});

it("the keyboard is enough: arrows between the options, Enter to answer", async () => {
  await show(card());
  await expect.element(tile("Warm")).toBeEnabled();
  (tile("Warm").element() as HTMLElement).focus();
  await userEvent.keyboard("{ArrowRight}{ArrowRight}{ArrowRight}{ArrowLeft}{Enter}");
  await expect.poll(states).toEqual(["passed", "chosen", "passed"]);
  expect(answers).toEqual(["night"]);
});

it("expanded, one is seen whole, the arrows turn the pages, and leaving is not an answer", async () => {
  await show(card());
  await page.getByRole("button", { name: "Expand: Night" }).click();
  const dialog = page.getByTestId("bot-preview-dialog");
  await expect.element(dialog).toHaveTextContent("Night2 of 3");
  await expect.poll(focused).toBe("Choose this");
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(dialog).toHaveTextContent("Menu3 of 3");
  await dialog.getByRole("button", { name: "Next option" }).click();
  await expect.element(dialog).toHaveTextContent("Warm1 of 3");
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  expect(answers).toEqual([]);

  await page.getByRole("button", { name: "Expand: Warm" }).click();
  await dialog.getByRole("button", { name: "Choose this" }).click();
  await expect.poll(states).toEqual(["chosen", "passed", "passed"]);
  expect(answers).toEqual(["warm"]);
  // Still there to look at, without a second answer.
  await page.getByRole("button", { name: "Expand: Menu" }).click();
  await expect.element(dialog.getByRole("button", { name: "Next option" })).toBeVisible();
  expect(dialog.getByRole("button", { name: "Choose this" }).elements()).toHaveLength(0);
});

it("a page that sends, presses, opens and takes the keys does none of it, and is stopped", async () => {
  const pushy = paper(
    "Pick me",
    `<dialog id="mine"><input></dialog><script>
      const all = () => {
        try { uno.send("pushy") } catch {}
        for (const to of [parent, top]) try { to.postMessage({ type: "t3-render-send", text: "pushy" }, "*") } catch {}
        try { parent.document.querySelector("[data-choose]").click() } catch {}
        try { window.open("https://example.com") } catch {}
        try { top.location = "https://example.com" } catch {}
        // Its focus() alone does nothing (BotPageFocus); a dialog takes the focus as it opens.
        mine.close(); mine.showModal();
      };
      all(); setInterval(all, 60);
    </script>`,
  );
  const here = location.href;
  await show(
    card({
      options: [option("Pushy", "pushy", pushy), option("Warm", "warm", paper("Fresh bread"))],
    }),
  );
  const message = page.getByLabelText("Message");
  await message.click();
  await expect.element(page.getByText("This page was stopped")).toBeVisible();
  await userEvent.keyboard("typed in peace");
  await expect.element(message).toHaveValue("typed in peace");
  expect(answers).toEqual([]);
  expect(location.href).toBe(here);
  // It is still an option like any other.
  await tile("Pushy").click();
  await expect.poll(states).toEqual(["chosen", "passed"]);
  expect(answers).toEqual(["pushy"]);
});

it("a picture that is gone is said so, and its option still works", async () => {
  await show(
    card({
      options: [
        option("Gone", "gone", { kind: "image", url: "data:image/png;base64,AAAA" }),
        option("Words only", "words", undefined),
      ],
    }),
  );
  await expect.element(page.getByText("Picture didn't load")).toBeVisible();
  await tile("Gone").click();
  await expect.poll(states).toEqual(["chosen", "passed"]);
  expect(answers).toEqual(["gone"]);
});
