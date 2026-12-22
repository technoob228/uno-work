import type { ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import { signInSignature } from "./signInSignature";

const provider = (instanceId: string, status: string, email?: string) =>
  ({
    instanceId,
    enabled: true,
    installed: true,
    auth: { status, ...(email ? { email } : {}) },
  }) as unknown as ServerProvider;

const on = (...providers: ServerProvider[]) => [{ environmentId: "mac", providers }];

describe("signInSignature", () => {
  it("changes when Antigravity gets signed in, and when the account changes", () => {
    const before = signInSignature(on(provider("antigravity", "unauthenticated")));
    const after = signInSignature(on(provider("antigravity", "authenticated")));
    expect(after).not.toBe(before);
    expect(signInSignature(on(provider("antigravity", "authenticated", "a@b.c")))).not.toBe(after);
  });

  it("stays the same when providers only come in another order", () => {
    const a = provider("antigravity", "authenticated");
    const b = provider("claudeAgent", "authenticated");
    expect(signInSignature(on(a, b))).toBe(signInSignature(on(b, a)));
  });
});
