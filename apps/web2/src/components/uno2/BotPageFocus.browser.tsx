import "../../index.css";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import type { BotBlock } from "../../uno2/types";
import { BotDynamicBlocks } from "./BotDynamicBlocks";

vi.mock("../../hooks/useHtmlRenderTheme", async () => {
  const { HTML_RENDER_DEFAULT_FONTS, htmlRenderTheme } = await import("@t3tools/shared/htmlRender");
  const { UNO_LIGHT_THEME_COLORS } = await import("@t3tools/shared/themePalettes");
  const theme = htmlRenderTheme(UNO_LIGHT_THEME_COLORS, "light", HTML_RENDER_DEFAULT_FONTS);
  return { useHtmlRenderTheme: () => theme };
});

const TEXT = "the quick brown fox jumps over the lazy dog";
const onAnswer = vi.fn();

/** The message box, the bot's page under it and a button after it. */
function Chat(props: { readonly html: string }) {
  const [draft, setDraft] = useState("");
  const [blocks] = useState<BotBlock[]>(() => [
    { kind: "html", id: "page", title: "Page", html: props.html } as unknown as BotBlock,
  ]);
  return (
    <div className="flex w-[600px] flex-col gap-2">
      <textarea aria-label="Message" value={draft} onChange={(e) => setDraft(e.target.value)} />
      <BotDynamicBlocks blocks={blocks} messageId="1" onSendPrompt={onAnswer} />
      <button type="button">After</button>
    </div>
  );
}

const box = () => page.getByLabelText("Message").element() as HTMLTextAreaElement;
const frame = () => page.getByTestId("html-render-frame").element() as HTMLIFrameElement;
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** What the page tells of itself: it can't be read from here. */
const heard = (name: string) => onAnswer.mock.calls.filter(([text]) => String(text) === name);

async function open(body: string) {
  await render(
    <QueryClientProvider client={new QueryClient()}>
      <Chat html={`<!doctype html><html><body>${body}</body></html>`} />
    </QueryClientProvider>,
  );
  await userEvent.click(page.getByLabelText("Message"));
  await expect.element(page.getByTestId("html-render-frame")).toBeVisible();
}

/** As a person does it: letter by letter, with the page busy in between. */
async function type(text: string) {
  for (const letter of text) {
    await userEvent.keyboard(letter);
    await wait(15);
  }
}

/** Presses in the page at this point of the frame. */
const press = (x: number, y: number) =>
  userEvent.click(page.getByTestId("html-render-frame"), { position: { x, y } });

const FIELD = `<input id="i" autofocus style="position:absolute;left:10px;top:10px;width:200px;height:30px">`;
const SEND = `<button id="b" style="position:absolute;left:10px;top:60px;width:200px;height:30px">Send</button>
<script>b.onclick=()=>uno.send("page: "+i.value)</script>`;

beforeEach(async () => {
  onAnswer.mockReset();
  await page.viewport(900, 700);
});

it.each([
  ["a field focused by a timer", `${FIELD}<script>i.focus();setInterval(()=>i.focus(),20)</script>`],
  ["the window focused by a timer", `<script>setInterval(()=>window.focus(),20)</script>`],
  ["a field selected by a timer", `${FIELD}<script>setInterval(()=>i.select(),20)</script>`],
])("leaves the whole message in the box: %s", async (_, body) => {
  await open(body);
  await type(TEXT);
  expect(box().value).toBe(TEXT);
  expect(document.activeElement).toBe(box());
});

it("gives back a focus the page took in another way, caret and all", async () => {
  await open(
    `<dialog id="d"><input></dialog><script>setTimeout(()=>d.showModal(),700)</script>`,
  );
  await type("hello");
  box().setSelectionRange(2, 2);
  await wait(300);
  const taken = vi.fn();
  window.addEventListener("blur", taken);
  await expect.poll(() => taken.mock.calls.length, { timeout: 3000 }).toBe(1);
  await expect.poll(() => document.activeElement).toBe(box());
  window.removeEventListener("blur", taken);
  await type("--");
  expect(box().value).toBe("he--llo");
});

it("is typed into after a press, and lets the person go again", async () => {
  await open(`${FIELD}${SEND}<script>setInterval(()=>i.focus(),20)</script>`);
  await type("one");
  await press(60, 25);
  await wait(300);
  expect(document.activeElement).toBe(frame());
  await type("inside");
  await press(60, 75);
  await expect.poll(() => heard("page: inside").length).toBe(1);
  await userEvent.click(page.getByLabelText("Message"));
  await type(" two");
  expect(box().value).toBe("one two");
});

it("answers from a button with data-uno-send at the first press", async () => {
  await open(
    `<button data-uno-send="Yes" style="position:absolute;left:10px;top:10px;width:200px;height:30px">Yes</button>`,
  );
  await type("draft");
  await press(60, 25);
  await expect.poll(() => heard("Yes").length).toBe(1);
  expect(box().value).toBe("draft");
});

it("is entered and left by Tab", async () => {
  await open(`${FIELD}${SEND}`);
  await wait(300);
  for (let n = 0; n < 6 && document.activeElement !== frame(); n++) {
    await userEvent.keyboard("{Tab}");
    await wait(150);
  }
  expect(document.activeElement).toBe(frame());
  await wait(300);
  expect(document.activeElement).toBe(frame());
  await type("keys");
  await userEvent.keyboard("{Tab}{Enter}");
  await expect.poll(() => heard("page: keys").length).toBe(1);
  await userEvent.keyboard("{Tab}");
  await expect.poll(() => document.activeElement?.textContent).toBe("After");
});
