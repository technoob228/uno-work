import { describe, expect, it } from "vitest";

import {
  changedCells,
  figureColumns,
  growth,
  layerReady,
  layersFor,
  layersSettled,
  moveHome,
  pickVersion,
  redrawn,
  sameSketches,
  shelfWith,
  sketchDrawing,
  sketchesOf,
  sketchKey,
  type SketchLayer,
  versionToShow,
} from "./botSketches";
import type { BotBlock, BotMessage } from "./types";

const block = (more: object) => ({ id: "b", title: "Order", ...more }) as unknown as BotBlock;
const page = (version?: number, more = {}) =>
  block({
    kind: "html",
    html: `<p>${version}</p>`,
    card_key: "order",
    card_version: version,
    ...more,
  });
const diagram = (version: number, source = "flowchart LR\n A-->B") =>
  block({ kind: "sketch", format: "mermaid", source, card_key: "order", card_version: version });
const said = (seq: number, blocks: BotBlock[], more = {}) =>
  ({ id: `m${seq}`, seq, sender: "bot", text: "", created_at: "", blocks, ...more }) as BotMessage;

const order = (...messages: BotMessage[]) => sketchesOf(messages).get("order")!;
const numbers = (sketch: { versions: readonly { number: number }[] }) =>
  sketch.versions.map((version) => version.number);

describe("drawings of a conversation", () => {
  it("one drawing has all its versions, a page or a diagram; the last shown is the current one", () => {
    const sketch = order(said(1, [page(1)]), said(3, [diagram(2)]), said(5, [page(3)]));
    expect(numbers(sketch)).toEqual([1, 2, 3]);
    expect(sketch.current).toMatchObject({ number: 3, messageId: "m5", title: "Order" });
    expect(sketch.messageIds).toEqual(["m1", "m3", "m5"]);
  });

  it("goes by the conversation, not by the order of the list or by the number", () => {
    const sketch = order(said(5, [page(2)]), said(1, [page(1)]), said(7, [page(1)]));
    expect(numbers(sketch)).toEqual([1, 2]);
    // "Back to the first one": it is what the bot shows now.
    expect(sketch.current).toMatchObject({ number: 1, messageId: "m7" });
  });

  it("a page without a key and other blocks are not drawings with versions", () => {
    expect(sketchKey(block({ kind: "html", html: "x" }), "m1")).toBeNull();
    expect(sketchKey(block({ kind: "board", card_key: "k", card_version: 1 }), "m1")).toBeNull();
    // A new drawing without a key stands alone.
    const alone = block({ kind: "sketch", format: "mermaid", source: "x" });
    expect(sketchKey(alone, "m1")).not.toBe(sketchKey(alone, "m2"));
  });

  it("nothing is drawn from the person's own computer", () => {
    expect(sketchesOf([said(1, [page(1)], { private: { for: "me", text: "" } })]).size).toBe(0);
  });

  it("is the same reading until something is drawn", () => {
    const messages = [said(1, [page(1)]), said(2, [])];
    const before = sketchesOf(messages);
    expect(sameSketches(before, sketchesOf([...messages, said(3, [])]))).toBe(true);
    const after = sketchesOf([...messages, said(3, [page(2)])]);
    expect(sameSketches(before, after)).toBe(false);
    expect(redrawn(before, after)).toEqual(["order"]);
    expect(redrawn(after, after)).toEqual([]);
  });
});

describe("what can be drawn", () => {
  it("a diagram, also in a fence, and a table with gaps in it", () => {
    expect(sketchDrawing(diagram(1, "```mermaid\nflowchart LR\n A-->B\n```"))).toEqual({
      kind: "diagram",
      source: "flowchart LR\n A-->B",
    });
    const table = { columns: ["", "Rye"], rows: [["Price", 320, null], ["Left"]] };
    expect(sketchDrawing(block({ kind: "sketch", format: "table", table }))).toEqual({
      kind: "table",
      table: {
        columns: ["", "Rye", ""],
        rows: [
          ["Price", "320", ""],
          ["Left", "", ""],
        ],
      },
    });
  });

  it.each([
    ["a format of a newer service", { format: "chart", source: "x" }],
    ["no source", { format: "mermaid" }],
    ["an empty fence", { format: "mermaid", source: "```mermaid\n```" }],
    ["a source of a book's length", { format: "mermaid", source: "A-->B\n".repeat(10_000) }],
    ["words instead of a table", { format: "table", table: "| a |" }],
    ["a table without rows", { format: "table", table: { columns: ["a"], rows: [] } }],
    [
      "a table of a thousand rows",
      { format: "table", table: { columns: ["a"], rows: Array(1000).fill(["1"]) } },
    ],
  ])("%s is not", (_what, more) => {
    expect(sketchDrawing(block({ kind: "sketch", ...more }))).toBeNull();
  });
});

describe("the version on screen", () => {
  const sketch = order(said(1, [page(1)]), said(2, [diagram(2)]), said(3, [diagram(3)]));

  it("is the last one, and the one before while the last can't be drawn", () => {
    expect(versionToShow(sketch, new Set()).number).toBe(3);
    expect(versionToShow(sketch, new Set([sketch.versions[2]!.id])).number).toBe(2);
    const empty = order(said(1, [page(1)]), said(2, [page(2, { html: " " })]));
    expect(versionToShow(empty, new Set()).number).toBe(1);
  });

  it("is the broken one itself when there is nothing better", () => {
    const only = order(said(1, [diagram(1)]));
    expect(versionToShow(only, new Set([only.current.id]))).toBe(only.current);
  });
});

describe("how much taller the next one will be", () => {
  const table = (rows: number) =>
    order(
      said(1, [
        block({
          kind: "sketch",
          format: "table",
          table: { columns: ["a"], rows: Array.from({ length: rows }, (_, i) => [`${i}`]) },
          card_key: "order",
          card_version: 1,
        }),
      ]),
    ).current;
  it("is known for a table; a picture is given a little room", () => {
    expect(growth(table(3), table(5))).toBeGreaterThan(60);
    expect(growth(table(5), table(3))).toBeLessThan(0);
    const picture = order(said(1, [diagram(1)])).current;
    expect(growth(picture, picture)).toBeGreaterThan(0);
    expect(growth(undefined, table(5))).toBe(growth(picture, table(5)));
  });

  it("a diagram with more steps is taller, unless it is drawn sideways", () => {
    const steps = (way: string, count: number) =>
      sketchesOf([
        said(1, [
          block({
            kind: "sketch",
            format: "mermaid",
            card_key: "order",
            card_version: 1,
            source: [`flowchart ${way}`, ..."abcdefgh".slice(0, count)].join("\n"),
          }),
        ]),
      ]).get("order")!.current;
    const little = growth(steps("TD", 3), steps("TD", 3));
    expect(growth(steps("TD", 3), steps("TD", 5))).toBeGreaterThan(150);
    expect(growth(steps("TD", 5), steps("TD", 3))).toBe(little);
    expect(growth(steps("LR", 3), steps("LR", 5))).toBe(little);
  });
});

describe("where a drawing stands", () => {
  const first = sketchesOf([said(1, [page(1)])]);
  const second = sketchesOf([said(1, [page(1)]), said(3, [page(2)])]);

  it("in the last answer when the chat opens, and stays where it is when it is redrawn", () => {
    expect(shelfWith(second).homes.get("order")).toBe("m3");
    expect(shelfWith(second, shelfWith(first)).homes.get("order")).toBe("m1");
  });

  it("goes to the new answer when asked to, and shows the new version there", () => {
    const turned = pickVersion(shelfWith(second), "order", 1, 0);
    expect(turned.picked.get("order")?.number).toBe(1);
    const moved = moveHome(turned, ["order"]);
    expect(moved.homes.get("order")).toBe("m3");
    expect(moved.picked.has("order")).toBe(false);
  });

  it("stays by the same version shown again, and leaves a message that is gone", () => {
    const again = sketchesOf([said(1, [page(1)]), said(3, [page(1)])]);
    expect(shelfWith(again, shelfWith(first)).homes.get("order")).toBe("m1");
    expect(shelfWith(sketchesOf([said(3, [page(2)])]), shelfWith(first)).homes.get("order")).toBe(
      "m3",
    );
  });

  describe("turned by hand to an earlier version", () => {
    const ask = (seq: number) => said(seq, [], { sender: "user" });
    const two = sketchesOf([ask(0), said(1, [page(1)]), ask(2), said(3, [page(2)])]);
    const three = sketchesOf([
      ask(0),
      said(1, [page(1)]),
      ask(2),
      said(3, [page(2)]),
      ask(4),
      said(5, [page(3)]),
    ]);

    it("stays there when the next one comes while they look", () => {
      // The question had been sent (three of them), and then they turned back.
      const looking = shelfWith(three, pickVersion(shelfWith(two), "order", 1, 3));
      expect(looking.picked.get("order")?.number).toBe(1);
      expect(looking.picked.get("order")?.newest).not.toBe(three.get("order")!.current.id);
      expect(pickVersion(looking, "order", null, 3).picked.size).toBe(0);
    });

    it("gives way to the answer when they looked first and asked then", () => {
      expect(shelfWith(three, pickVersion(shelfWith(two), "order", 1, 2)).picked.size).toBe(0);
    });

    it("goes on with the next when they stood at the last one", () => {
      const atLast = pickVersion(shelfWith(two), "order", 2, 3);
      expect(shelfWith(two, atLast).picked.get("order")?.number).toBe(2);
      expect(shelfWith(three, atLast).picked.size).toBe(0);
    });
  });
});

describe("one version over another", () => {
  const [one, two, three] = order(
    said(1, [page(1)]),
    said(2, [page(2)]),
    said(3, [page(3)]),
  ).versions;
  const phases = (layers: readonly SketchLayer[]) =>
    layers.map((layer) => `${layer.version.number} ${layer.phase}`);

  it("the new one is made ready behind, takes the place, and the old one leaves", () => {
    let layers = layersFor([], one!);
    expect(phases(layers)).toEqual(["1 shown"]);
    layers = layersFor(layers, two!);
    expect(phases(layers)).toEqual(["1 shown", "2 coming"]);
    expect(layers[1]!.before).toBe(one);
    layers = layerReady(layers, two!.id);
    expect(phases(layers)).toEqual(["1 going", "2 shown"]);
    expect(phases(layersSettled(layers))).toEqual(["2 shown"]);
  });

  it("two in a row: the one in between is never seen", () => {
    const layers = layersFor(layersFor(layersFor([], one!), two!), three!);
    expect(phases(layers)).toEqual(["1 shown", "3 coming"]);
    expect(layerReady(layers, two!.id)).toBe(layers);
  });

  it("turned back before it was ready, or while the other was leaving", () => {
    const waiting = layersFor(layersFor([], one!), two!);
    expect(phases(layersFor(waiting, one!))).toEqual(["1 shown"]);
    expect(phases(layersFor(layerReady(waiting, two!.id), one!))).toEqual(["1 shown", "2 going"]);
    expect(layersFor(waiting, two!)).toBe(waiting);
  });
});

describe("a table", () => {
  const before = {
    columns: ["", "Rye", "Brioche"],
    rows: [
      ["Price", "320 ₽", "410 ₽"],
      ["Work", "90 ₽", "90 ₽"],
      ["Left", "156 ₽", "182 ₽"],
    ],
  };

  it("has its figures on the right", () => {
    expect(figureColumns(before)).toEqual([false, true, true]);
    const mixed = {
      columns: ["a", "b", "c", "d"],
      rows: [
        ["37–39 %", "$1,200.50", "", "7 out of 10 people"],
        ["−4 %", "~90/day", "-", "3"],
      ],
    };
    expect(figureColumns(mixed)).toEqual([true, true, false, false]);
  });

  it("tells what has changed, by the names of rows and columns", () => {
    const now = {
      columns: ["", "Rye", "Brioche"],
      rows: [
        ["Price", "320 ₽", "410 ₽"],
        ["Work", "90 ₽", "90 ₽"],
        ["Delivery", "48 ₽", "48 ₽"],
        ["Left", "108 ₽", "182 ₽"],
      ],
    };
    expect([...changedCells(before, now)]).toEqual(["2:0", "2:1", "2:2", "3:1"]);
    expect(changedCells(before, before).size).toBe(0);
  });

  it("marks nothing when all of it is new", () => {
    const other = {
      columns: ["", "May"],
      rows: [
        ["Sales", "10"],
        ["Visits", "20"],
      ],
    };
    expect(changedCells(before, other).size).toBe(0);
  });

  it("is quick with a cell of any length", () => {
    const long = `1${" ".repeat(60_000)}x x`;
    const started = performance.now();
    figureColumns({ columns: [""], rows: [[long]] });
    expect(performance.now() - started).toBeLessThan(200);
  });
});
