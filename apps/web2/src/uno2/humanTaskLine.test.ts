import { describe, expect, it } from "vitest";

import { plainHumanTaskLine } from "./humanTasksApi";

describe("plainHumanTaskLine", () => {
  it("drops the bot's markdown markers from a one-line result", () => {
    expect(
      plainHumanTaskLine("**Resend по-прежнему подписывает ключом RSA-1024.** Нужен твой выбор"),
    ).toBe("Resend по-прежнему подписывает ключом RSA-1024. Нужен твой выбор");
    expect(plainHumanTaskLine("- See `uno4.me` and [the report](https://x.y/r)")).toBe(
      "See uno4.me and the report",
    );
    expect(plainHumanTaskLine("## Done: *two* fixes")).toBe("Done: two fixes");
  });

  it("keeps arithmetic and lone stars", () => {
    expect(plainHumanTaskLine("2 * 3 = 6, rated 5*")).toBe("2 * 3 = 6, rated 5*");
    expect(plainHumanTaskLine("Fixed __init__ in my_mod.py")).toBe("Fixed __init__ in my_mod.py");
    expect(plainHumanTaskLine("__Done today__, merged")).toBe("Done today, merged");
    expect(plainHumanTaskLine("")).toBeUndefined();
  });
});
