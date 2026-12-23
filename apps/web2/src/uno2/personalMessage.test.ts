import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { appendQuotesToPrompt } from "../lib/chatQuotes";
import { messageLanded } from "./botStreamState";
import { personalParts, rememberPersonal, repeatsPersonal, seenText } from "./personalMessage";

const words = "В чате про ремонт решили купить синий кафель до пятницы, код A1b2C3d4E5f6";
const reply = { text: "note", private: { for: "acc", text: words } };

beforeEach(() => {
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("repeatsPersonal", () => {
  it("a quote, however short, of an answer in this chat", () => {
    const quoted = (text: string) =>
      appendQuotesToPrompt("что это?", [{ id: "q", text, comment: "", page: null }]);
    expect(repeatsPersonal(quoted("синий"), [reply])).toBe(true);
    expect(repeatsPersonal(quoted("зелёный"), [reply])).toBe(false);
    expect(repeatsPersonal("синий", [reply])).toBe(false);
  });

  it("pasted words that were on screen, in any chat and dressed up", () => {
    expect(repeatsPersonal(words)).toBe(false);
    rememberPersonal(words);
    expect(repeatsPersonal(words)).toBe(true);
    expect(repeatsPersonal("Перескажи: РЕШИЛИ — купить **синий** кафель, до пятницы")).toBe(true);
    expect(repeatsPersonal("решили куп\u200bить синий кафель до")).toBe(true);
    expect(repeatsPersonal("проверь A1b2C3d4E5f6")).toBe(true);
    expect(repeatsPersonal("какой кафель купить до пятницы?")).toBe(false);
  });

  it("a short everyday answer does not make later requests personal, a number does", () => {
    rememberPersonal("Сегодня чатов нет.");
    expect(repeatsPersonal("раз сегодня чатов нет, проверь почту")).toBe(false);
    rememberPersonal("Код от двери 849201");
    expect(repeatsPersonal("проверь код от двери 849201")).toBe(true);
  });

  it("what is kept on the device has no words in it", () => {
    const set = vi.spyOn(globalThis.localStorage, "setItem");
    rememberPersonal(words);
    expect(set).toHaveBeenCalledOnce();
    expect(set.mock.calls[0]![1]).not.toMatch(/[а-я]|A1b2/i);
  });

  it("keeps marks in sample tab memory under ?demo=1 without touching real localStorage", async () => {
    const set = vi.spyOn(globalThis.localStorage, "setItem");
    vi.stubGlobal("window", {
      localStorage: globalThis.localStorage,
      location: { search: "?demo=1" },
    });
    vi.resetModules();
    const fresh = await import("./personalMessage");
    fresh.rememberPersonal(words);
    expect(set).not.toHaveBeenCalled();
    expect(fresh.repeatsPersonal(words)).toBe(true);
  });
});

it("a personal message of the person's is the one just sent", () => {
  const sent = { text: words, created_at: "2026-12-22T10:00:00Z", baselineMaxSeq: 3 };
  const landed = { ...reply, seq: 4, sender: "user" as const, created_at: sent.created_at };
  expect(messageLanded([landed], sent)).toBe(true);
  expect(seenText(landed)).toBe(words);
});

describe("personalParts", () => {
  it("an address is whole and reads the way it opens", () => {
    expect(personalParts("см. https://a.example/x?q=1. Ещё")).toEqual([
      { text: "см. " },
      { text: "https://a.example/x?q=1", href: "https://a.example/x?q=1" },
      { text: ". Ещё" },
    ]);
    // Look-alike letters and turned-around text show what they are.
    expect(personalParts("https://\u0430pple.example")[0]!.text).toContain("xn--");
    expect(personalParts("https://a.example/\u202egpj.x")[0]!.text).toBe("https://a.example/gpj.x");
  });

  it("other schemes and Markdown stay text", () => {
    for (const text of ["javascript:alert(1)", "file:///etc/x", "data:text/html,x", "![x](/v1/a)"]) {
      expect(personalParts(text)).toEqual([{ text }]);
    }
  });
});
