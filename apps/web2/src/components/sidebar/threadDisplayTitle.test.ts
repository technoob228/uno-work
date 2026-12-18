import { describe, expect, it } from "vitest";

import { threadDisplayTitle, UNTITLED_CHAT } from "./threadDisplayTitle";

describe("threadDisplayTitle", () => {
  it("never shows bare ids as a chat's name", () => {
    expect(
      threadDisplayTitle(
        "19a92dd5-1581-459d-b59d-990561e53101:f3e21f60-8a53-4e92-8d43-9fdc629d1de2",
      ),
    ).toBe(UNTITLED_CHAT);
    expect(threadDisplayTitle("45ddbdf5-590d-45dd-b985-0d19e5ad15d5")).toBe(UNTITLED_CHAT);
    expect(threadDisplayTitle("  ")).toBe(UNTITLED_CHAT);
  });

  it("keeps real titles", () => {
    expect(threadDisplayTitle("Баг корзины: 10+15 даёт 30")).toBe("Баг корзины: 10+15 даёт 30");
    expect(threadDisplayTitle("Fix 19a92dd5-1581-459d-b59d-990561e53101")).toBe(
      "Fix 19a92dd5-1581-459d-b59d-990561e53101",
    );
  });
});
