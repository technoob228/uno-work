import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { BotChoiceCard, BotChoiceOption } from "../../uno2/types";
import { BotCards } from "./BotCards";
import { sitePicture } from "./BotPagePicture";

const drawn = (card: Partial<BotChoiceCard>, personal = false) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <BotCards
        cards={[{ kind: "choice", id: "c1", question: "Which one?", options: [], ...card }]}
        onChoose={async () => undefined}
        {...(personal ? { personal } : {})}
      />
    </QueryClientProvider>,
  );
const page = { kind: "html", html: "<b>Hi</b>" };
const options = (preview?: unknown) =>
  [
    { label: "Wait", value: "wait", ...(preview ? { preview } : {}) },
    { label: "Go", value: "go", recommended: true },
  ] as BotChoiceOption[];

describe("a question", () => {
  it("is answered by looking when an option has a preview, in the bot's own order", () => {
    const html = drawn({ options: options(page) });
    expect(html.match(/<button[^>]* data-choose=/g)).toHaveLength(2);
    expect(html).toContain('aria-label="Expand: Wait"');
    expect(html).not.toContain('aria-label="Expand: Go"');
    expect(html.indexOf(">Wait<")).toBeLessThan(html.indexOf(">Go<"));
  });

  it.each([
    ["with a preview this app doesn't know", {}, { kind: "hologram", url: "https://example.com" }],
    ["the service itself asks", { meta: { kind: "confirm_schedule" } as never }, page],
    ["an answer to a task that is over", { task_id: "t1", closed: true }, { kind: "html" }],
  ])("%s is the same card as before", (_what, card, preview) => {
    const before = drawn({ ...card, options: options() });
    expect(before).not.toContain("data-choose");
    expect(drawn({ ...card, options: options(preview) })).toBe(before);
  });

  it("with words read on the person's computer never has anything drawn beside them", () => {
    expect(drawn({ options: options(page) }, true)).toBe(drawn({ options: options() }, true));
  });
});

describe("a page to look at", () => {
  it("is a site on white paper: black letters, its background from edge to edge, its own styles last", () => {
    const own = "<style>html{background:#123}</style>";
    const html = sitePicture(`<!doctype html><head>${own}</head><body>Hi</body>`);
    expect(html).toContain(":root{color-scheme:light;");
    const paper = html.indexOf("html{padding:0;background:none}</style>");
    expect(paper).toBeGreaterThan(html.indexOf("html{box-sizing:border-box;padding:8px"));
    expect(html.indexOf(own)).toBeGreaterThan(paper);
  });
});
