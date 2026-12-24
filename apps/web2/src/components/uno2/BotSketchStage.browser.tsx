/** "No, not like that": the drawing is redrawn in front of the person, and nothing they read moves. */
import "../../index.css";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { beforeEach, expect, it } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import type { BotBlock, BotMessage } from "../../uno2/types";
import { BotDynamicBlocks } from "./BotDynamicBlocks";
import { BotSketchStage } from "./BotSketchStage";

const block = (version: number, more: object) =>
  ({
    kind: "sketch",
    id: `order-${version}`,
    title: "Order",
    card_key: "order",
    card_version: version,
    ...more,
  }) as unknown as BotBlock;
const diagram = (version: number, ...steps: string[]) =>
  block(version, {
    format: "mermaid",
    source: `flowchart LR\n${steps.map((step, i) => ` S${i}[${step}]`).join("\n")}`,
  });
const paper = (version: number, words: string) =>
  block(version, { kind: "html", html: `<p style="height:180px">${words}</p>` });
const figures = (version: number, ...rows: string[][]) =>
  block(version, { format: "table", table: { columns: ["", "Rye"], rows } });
const said = (seq: number, blocks: BotBlock[] = [], lines = 1) =>
  ({
    id: `m${seq}`,
    seq,
    sender: "bot",
    text: Array.from({ length: lines }, (_, i) => `Answer ${seq}.${i}`).join("\n"),
    created_at: "",
    blocks,
  }) as BotMessage;
const ask = (seq: number) => ({ ...said(seq), sender: "user" }) as BotMessage;

let add: (...more: BotMessage[]) => void = () => {};
let atEnd = true;
let drawing: string | null = null;

function Chat(props: { readonly first: readonly BotMessage[] }) {
  const [messages, setMessages] = useState(props.first);
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  add = (...more) => setMessages((now) => [...now, ...more]);
  return (
    <div
      ref={setScroller}
      data-testid="chat"
      className="@container/bot-stream bg-background"
      style={{ height: 520, width: 700, overflowY: "auto" }}
    >
      <BotSketchStage
        messages={messages}
        scroller={scroller}
        isAtEnd={() => atEnd}
        onLeaveEnd={() => (atEnd = false)}
        redrawing={drawing}
      >
        {messages.map((message) => (
          <article key={message.id} data-message={message.id} className="p-4">
            {message.text.split("\n").map((line) => (
              <p key={line} className="h-10">
                {line}
              </p>
            ))}
            <BotDynamicBlocks blocks={message.blocks ?? []} messageId={message.id} />
          </article>
        ))}
      </BotSketchStage>
    </div>
  );
}

const open = (...first: BotMessage[]) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Chat first={first} />
    </QueryClientProvider>,
  );

const chat = () => page.getByTestId("chat").element() as HTMLElement;
const sketch = () => page.getByTestId("bot-sketch");
const home = () => sketch().element().closest("article")?.dataset.message;
/** What is seen: the words of the version on screen, once nothing is on its way. */
const onScreen = () => {
  const layers = [...sketch().element().querySelectorAll("[data-phase]")];
  return layers.length === 1 ? (layers[0]!.textContent ?? "") : `${layers.length} at once`;
};
const pager = () => page.getByRole("group", { name: "Versions" });
const lines = () =>
  page
    .getByTestId("bot-sketch-line")
    .elements()
    .map((line) => line.textContent);
const turn = (name: "Earlier version" | "Later version") =>
  page.getByRole("button", { name }).click();
const scroll = async (top: number) => {
  chat().scrollTop = top;
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
};

beforeEach(async () => {
  atEnd = true;
  drawing = null;
  await page.viewport(900, 700);
});

it("is redrawn where it stands while the person sees it, and the answer has a line", async () => {
  await open(said(1, [diagram(1, "Pay", "Choose")]));
  await expect.poll(onScreen).toContain("PayChoose");
  const place = sketch().element();
  add(ask(2), said(3, [diagram(2, "Choose", "Pay")]));
  await expect.poll(onScreen).toContain("ChoosePay");
  expect(sketch().element()).toBe(place);
  expect(home()).toBe("m1");
  await expect.element(pager()).toHaveTextContent("2 of 2");
  expect(lines()).toEqual(["Order· version 2"]);
});

it("a page is never blank between two versions", async () => {
  await open(said(1, [paper(1, "One")]));
  const frames = () => [...sketch().element().querySelectorAll<HTMLElement>("[data-phase]")];
  await expect.poll(() => frames()[0]?.offsetHeight).toBeGreaterThan(150);
  const seen: string[] = [];
  const watch = new MutationObserver(() =>
    seen.push(
      frames()
        .map((f) => f.dataset.phase)
        .join(" "),
    ),
  );
  watch.observe(sketch().element(), {
    subtree: true,
    childList: true,
    attributeFilter: ["data-phase"],
  });
  add(said(3, [paper(2, "Two")]));
  await expect.poll(() => seen.at(-1), { timeout: 8000 }).toBe("shown");
  watch.disconnect();
  // At every moment there was one to look at.
  expect(seen[0]).toBe("shown coming");
  expect(seen).toContain("going shown");
  expect(seen.every((phases) => phases.split(" ").includes("shown"))).toBe(true);
});

it("comes down to the new answer when it has gone out of sight, and is shown whole there", async () => {
  await open(said(1, [diagram(1, "One")]), said(2, [], 12));
  await scroll(10_000);
  add(ask(3), said(4, [diagram(2, "Two")]));
  await expect.poll(home).toBe("m4");
  await expect.poll(onScreen).toContain("Two");
  expect(lines()).toEqual(["Order· version 1"]);
  expect(page.getByTestId("bot-sketch").elements()).toHaveLength(1);
});

it("someone who reads further up: the text they read stays where it is", async () => {
  await open(said(1, [diagram(1, "One")]), said(2, [], 20), said(5, [], 20));
  await expect.poll(onScreen).toContain("One");
  atEnd = false;
  await scroll(700);
  const read = page.getByText("Answer 2.15", { exact: true }).element();
  const stood = read.getBoundingClientRect().top;
  add(ask(6), said(7, [diagram(2, "Two")]));
  await expect.poll(home).toBe("m7");
  await expect.poll(onScreen).toContain("Two");
  expect(Math.abs(read.getBoundingClientRect().top - stood)).toBeLessThan(2);
});

it("a version that can't be drawn leaves the last good one, and says so", async () => {
  await open(said(1, [diagram(1, "Good")]));
  await expect.poll(onScreen).toContain("Good");
  add(ask(2), said(3, [block(2, { format: "mermaid", source: "flowchart LR\n A[Pay --> B[[[x" })]));
  await expect.element(page.getByText("Version 2 couldn't be drawn")).toBeVisible();
  expect(onScreen()).toContain("Good");
  await expect.element(pager()).toHaveTextContent("1 of 2");
  // Who wants to see it, can.
  await turn("Later version");
  await expect.element(page.getByText("This drawing didn't come out")).toBeVisible();
  await page.getByRole("button", { name: "Show code" }).click();
  await expect.element(page.getByText("A[Pay --> B[[[x")).toBeVisible();
  add(ask(4), said(5, [diagram(3, "Better")]));
  await expect.poll(onScreen).toContain("Better");
});

it("two versions at once: the last is shown, both are there to turn to", async () => {
  await open(said(1, [diagram(1, "One")]));
  await expect.poll(onScreen).toContain("One");
  add(said(3, [diagram(2, "Two")]), said(4, [diagram(3, "Three")]));
  await expect.poll(onScreen).toContain("Three");
  await turn("Earlier version");
  await expect.poll(onScreen).toContain("Two");
  await expect.element(pager()).toHaveTextContent("2 of 3");
});

it("the arrows stay under the pointer while versions of other heights go by", async () => {
  await open(
    said(1, [figures(1, ...Array.from({ length: 7 }, (_, i) => [`Row ${i}`, "1"]))]),
    said(2, [figures(2, ["Row 0", "1"], ["Row 1", "1"])]),
    said(3, [figures(3, ["Row 0", "1"], ["Row 1", "2"], ["Row 2", "2"], ["Row 3", "3"])]),
  );
  await expect.element(pager()).toHaveTextContent("3 of 3");
  await scroll(10_000);
  const earlier = page.getByRole("button", { name: "Earlier version" });
  const card = sketch().element().firstElementChild as HTMLElement;
  const topOf = () => Math.round(earlier.element().getBoundingClientRect().top);
  const stood = topOf();
  await earlier.click();
  await expect.element(pager()).toHaveTextContent("2 of 3");
  await expect.poll(onScreen).toContain("Row 1");
  expect(topOf()).toBe(stood);
  await earlier.click();
  await expect.element(pager()).toHaveTextContent("1 of 3");
  await expect.poll(onScreen).toContain("Row 6");
  const tall = card.offsetHeight;
  expect(topOf()).toBe(stood);
  await turn("Later version");
  await expect.poll(onScreen).not.toContain("Row 6");
  expect(card.offsetHeight).toBe(tall);
  // The mouse is gone: the frame is as tall as its drawing again.
  await page.getByText("Answer 1.0").hover();
  await expect.poll(() => card.offsetHeight).toBeLessThan(tall - 100);
  expect(atEnd).toBe(false);
});

it("a new version doesn't take away the one the person looks back at", async () => {
  await open(said(1, [diagram(1, "One")]), said(2, [diagram(2, "Two")]));
  await expect.poll(onScreen).toContain("Two");
  add(ask(3));
  await turn("Earlier version");
  await expect.poll(onScreen).toContain("One");
  add(said(4, [diagram(3, "Three")]));
  const news = page.getByRole("button", { name: "New version" });
  await expect.element(news).toBeVisible();
  expect(onScreen()).toContain("One");
  await news.click();
  await expect.poll(onScreen).toContain("Three");
  await expect.element(news).not.toBeInTheDocument();
});

it("a line leads to its version, wherever the drawing stands", async () => {
  await open(said(1, [diagram(1, "One")]), said(2, [], 14), said(3, [diagram(2, "Two")]));
  await expect.poll(onScreen).toContain("Two");
  atEnd = false;
  await scroll(0);
  await page.getByTestId("bot-sketch-line").click();
  await expect.poll(onScreen).toContain("One");
  await expect
    .poll(() => {
      const [box, view] = [sketch().element(), chat()].map((el) => el.getBoundingClientRect());
      return box!.top >= view!.top && box!.bottom <= view!.bottom;
    })
    .toBe(true);
});

it("a table lights up what has changed; a word from the service dims what is being redrawn", async () => {
  await open(said(1, [figures(1, ["Price", "320 ₽"], ["Work", "90 ₽"], ["Left", "230 ₽"])]));
  await expect.element(page.getByRole("cell", { name: "320 ₽" })).toBeVisible();
  drawing = "order";
  add(ask(2));
  await expect.element(page.getByText("Redrawing…")).toBeVisible();
  drawing = null;
  add(said(3, [figures(2, ["Price", "350 ₽"], ["Work", "90 ₽"], ["Left", "260 ₽"])]));
  await expect.element(page.getByRole("cell", { name: "350 ₽" })).toBeVisible();
  await expect.element(page.getByText("Redrawing…")).not.toBeInTheDocument();
  const changed = [...document.querySelectorAll('[data-phase="shown"] [data-changed]')];
  expect(changed.map((cell) => cell.textContent)).toEqual(["350 ₽", "260 ₽"]);
});

it("what this app can't draw is a drawing that says so, and the message stays", async () => {
  await open(said(1, [block(1, { format: "hologram", source: "x" })]));
  await expect.element(page.getByText("Answer 1.0")).toBeVisible();
  await expect.element(page.getByText("This drawing can't be shown here")).toBeVisible();
});
