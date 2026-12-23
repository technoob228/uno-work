import { describe, expect, it } from "vitest";

import { botErrorText, SERVICE_REFUSED, SERVICE_SILENT } from "./botErrorText";

describe("botErrorText", () => {
  it("never shows a person the code or the raw body", () => {
    expect(botErrorText(new Error('HTTP 502: {"error":"bad gateway"}'))).toBe(SERVICE_SILENT);
    expect(botErrorText(new Error("HTTP 503"))).toBe(SERVICE_SILENT);
    expect(botErrorText(new Error('HTTP 409: {"error":"version_conflict"}'))).toBe(SERVICE_REFUSED);
    expect(botErrorText(new Error("HTTP 404"))).toBe(SERVICE_REFUSED);
  });

  it("reads the account's errors the same way: no code before the words", () => {
    expect(botErrorText(new Error("409: Telegram can't be connected to this bot yet."))).toBe(
      "Telegram can't be connected to this bot yet.",
    );
    expect(botErrorText(new Error('409: {"error":"version_conflict"}'))).toBe(SERVICE_REFUSED);
    expect(botErrorText(new Error('402: {"error":"Add credit to go on, cut at 200 ch'))).toBe(
      SERVICE_REFUSED,
    );
    expect(botErrorText(new Error("502: bad gateway"))).toBe(SERVICE_SILENT);
  });

  it("keeps what the service or the app said in words", () => {
    expect(botErrorText(new Error('HTTP 402: {"error":"Add credit to go on"}'))).toBe(
      "Add credit to go on",
    );
    expect(botErrorText(new Error("Can't reach bot service"))).toBe("Can't reach bot service");
  });
});
