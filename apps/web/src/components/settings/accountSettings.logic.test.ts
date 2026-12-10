import { describe, expect, it } from "vitest";

import { accountSignOutKind } from "./accountSettings.logic.ts";

describe("accountSignOutKind", () => {
  const base = {
    transport: "work-proxy",
    signedIn: true,
    isWebApp: true,
    loopback: false,
  } as const;

  it("signs out of the desktop app's own token", () => {
    expect(accountSignOutKind({ ...base, transport: "desktop", isWebApp: false })).toBe("desktop");
  });

  it("ends the console session in the browser", () => {
    expect(accountSignOutKind(base)).toBe("web");
  });

  it("offers nothing on localhost or when nobody is signed in", () => {
    expect(accountSignOutKind({ ...base, loopback: true })).toBe("none");
    expect(accountSignOutKind({ ...base, signedIn: false })).toBe("none");
  });
});
