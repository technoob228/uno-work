import { describe, expect, it } from "vitest";

import {
  AI_ROW_COMPUTER_MS,
  AI_ROW_GREY_MS,
  aiRowsWaiting,
  aiRowWaits,
  familiesBeingLookedUp,
  stillCheckingText,
} from "./aiRowWaits";
import type { AiFamily } from "./aiSetup.logic";

const saved = (family: AiFamily) => ({ family, sourceId: "src", state: "ready" }) as const;
const foundInCloud = (family: AiFamily) => ({ family, sourceId: null, state: "ready" }) as const;
const foundOnMac = (family: AiFamily) => ({ family, sourceId: null, state: "local" }) as const;

const waits = (patch: Partial<Parameters<typeof aiRowWaits>[0]>) =>
  aiRowWaits({
    plans: [],
    accountSilent: false,
    silentComputers: [],
    lookingUp: [],
    waitedMs: 0,
    settled: new Set(),
    ...patch,
  });

describe("AI rows settle one by one", () => {
  it("everybody answered: nothing waits", () => {
    expect(waits({ plans: [foundOnMac("gemini")] })).toEqual({});
  });

  it("a slow computer holds only the rows it may still change", () => {
    const slow = { silentComputers: ["Mac mini"] };
    // Saved on the account, or already where bots reach it: final at once.
    expect(waits({ ...slow, plans: [saved("claude"), foundInCloud("gemini")] })).toEqual({
      chatgpt: "loading",
      grok: "loading",
    });
    // Only on the person's Mac: the same account may be on the slow one.
    expect(waits({ ...slow, plans: [foundOnMac("claude")] }).claude).toBe("loading");
    // Saved on the account from that Mac: still only the Mac's until the slow one answers.
    const savedOnMac = { family: "claude", sourceId: "src", state: "local" } as const;
    expect(waits({ ...slow, plans: [savedOnMac] }).claude).toBe("loading");
    expect(waits({ plans: [savedOnMac] })).toEqual({});
  });

  it("the Mac's sign-in isn't shown first and then turned into the account's", () => {
    const early = waits({ accountSilent: true, plans: [foundOnMac("claude")] });
    expect(early.claude).toBe("loading");
    expect(waits({ accountSilent: true, plans: [foundInCloud("claude")] }).claude).toBe("loading");
  });

  it("silent for 3 seconds: still checking, neither grey nor a final word", () => {
    const at = (waitedMs: number) => waits({ accountSilent: true, waitedMs }).chatgpt;
    expect(at(AI_ROW_GREY_MS - 1)).toBe("loading");
    expect(at(AI_ROW_GREY_MS)).toBe("checking");
    // The account may answer at any time: the row never gives in to "Connect".
    expect(at(60_000)).toBe("checking");
  });

  it("a computer that never connects isn't waited for forever", () => {
    const at = (waitedMs: number) => waits({ silentComputers: ["Mac mini"], waitedMs }).chatgpt;
    expect(at(AI_ROW_GREY_MS)).toBe("checking");
    expect(at(AI_ROW_COMPUTER_MS)).toBeUndefined();
  });

  it("a computer that joins later never takes a settled row back", () => {
    const later = { silentComputers: ["Mac mini"], settled: new Set<AiFamily>(["chatgpt"]) };
    expect(waits(later).chatgpt).toBeUndefined();
    expect(waits(later).claude).toBe("loading");
  });

  it("the first check of a CLI holds that CLI's row only", () => {
    expect(waits({ lookingUp: ["claude"] })).toEqual({ claude: "loading" });
  });
});

describe("who is silent", () => {
  const provider = (driver: string, patch: object = {}) =>
    ({
      driver,
      enabled: true,
      installed: false,
      status: "warning",
      auth: { status: "unknown" },
      ...patch,
    }) as unknown as Parameters<typeof familiesBeingLookedUp>[0][number];

  it("a CLI not looked up yet differs from one that is off, missing or signed out", () => {
    expect(
      familiesBeingLookedUp([
        provider("claudeAgent"),
        provider("codex", { status: "error" }),
        provider("antigravity", { enabled: false }),
        provider("grok", { installed: true }),
        provider("cursor"),
      ]),
    ).toEqual(["claude"]);
  });

  it("names it in a few words", () => {
    const quiet = { accountSilent: false, silentComputers: [], lookingUp: [] };
    expect(aiRowsWaiting(quiet)).toBe(false);
    expect(aiRowsWaiting({ ...quiet, lookingUp: ["claude"] })).toBe(true);
    expect(stillCheckingText({ ...quiet, accountSilent: true })).toBe("Still checking your account");
    expect(stillCheckingText({ ...quiet, silentComputers: ["Mac mini"] })).toBe(
      "Still checking Mac mini",
    );
    expect(stillCheckingText({ ...quiet, silentComputers: ["a", "b"] })).toBe(
      "Still checking 2 computers",
    );
  });
});
