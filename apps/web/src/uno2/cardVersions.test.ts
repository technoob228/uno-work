import { describe, expect, it } from "vitest";

import { earlierCardBlockIds } from "./cardVersions";
import type { BotBlock, BotMessage } from "./types";

const card = (id: string, key?: string, version?: number): BotBlock =>
  ({
    kind: "html",
    id,
    title: `Card ${id}`,
    html: "<p>x</p>",
    ...(key === undefined ? {} : { card_key: key }),
    ...(version === undefined ? {} : { card_version: version }),
  }) as BotBlock;

const msg = (seq: number, blocks: BotBlock[]): BotMessage =>
  ({ seq, id: `m${seq}`, sender: "bot", text: "", created_at: "", blocks }) as BotMessage;

describe("earlierCardBlockIds", () => {
  it("scheme, edit, back to the scheme: one current card, two earlier", () => {
    const messages = [msg(1, [card("a", "scheme", 1)]), msg(3, [card("b", "scheme", 2)]), msg(5, [card("c", "scheme", 2)])];
    expect([...earlierCardBlockIds(messages)].toSorted()).toEqual(["a", "b"]);
  });

  it("the engine's own run (18.12): three schemes, two edits of one, back to it, a landing twice", () => {
    // Keys and versions as the bot service sent them (engine-focus-cards, after2-log).
    const messages = [
      msg(1, [card("s1-1", "схема 1", 1), card("s1-2", "схема 2", 1), card("s1-3", "схема 3", 1)]),
      msg(3, [card("s2", "схема 2", 2)]),
      msg(5, [card("s3", "схема 2", 3)]),
      msg(9, [card("s5", "схема 2", 3)]),
      msg(11, [card("c0", "лендинг", 1)]),
      msg(13, [card("c1", "лендинг", 2)]),
    ];
    expect([...earlierCardBlockIds(messages)].toSorted()).toEqual(["c0", "s1-2", "s2", "s3"]);
  });

  it("goes by seq, not by array order", () => {
    const messages = [msg(5, [card("c", "scheme", 2)]), msg(1, [card("a", "scheme", 1)])];
    expect([...earlierCardBlockIds(messages)]).toEqual(["a"]);
  });

  it("keeps a newer version above an older one shown later", () => {
    const messages = [msg(1, [card("a", "scheme", 3)]), msg(2, [card("b", "scheme", 2)])];
    expect(earlierCardBlockIds(messages).size).toBe(0);
  });

  it("leaves other objects and blocks without the fields alone", () => {
    const messages = [
      msg(1, [card("a", "scheme", 1), card("x"), card("e", "estimate", 1)]),
      msg(2, [card("b", "scheme", 1), card("y", "plan")]),
    ];
    expect([...earlierCardBlockIds(messages)]).toEqual(["a"]);
  });
});
