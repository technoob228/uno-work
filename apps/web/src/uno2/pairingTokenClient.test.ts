import { describe, expect, it, vi } from "vitest";

import { HAND_PROTOCOL_V1 } from "./handProtocol";
import {
  buildLocalPairingTokenPreview,
  normalizePairingTokenResponse,
  requestComputerPairingToken,
} from "./pairingTokenClient";

describe("pairingTokenClient", () => {
  it("calls POST /api/v1/computers/pairing-token and returns live token contract", async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        method: init?.method ?? "GET",
        ...(typeof init?.body === "string" ? { body: init.body } : {}),
      });
      return new Response(
        JSON.stringify({
          token: "uno_pair_live_9988",
          expires_at: "2026-12-10T17:00:00Z",
          hand_protocol: "hand_protocol_v1",
          command:
            "curl -fsSL https://get.uno.place/connect.sh | sh -s -- --name vps-nl --protocol hand_protocol_v1 --token uno_pair_live_9988",
          cli_command:
            "uno connect --name vps-nl --protocol hand_protocol_v1 --token uno_pair_live_9988",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const result = await requestComputerPairingToken(
      { name: "vps-nl", kind: "vps", harness_host: false },
      {
        baseUrl: "https://api.uno4.dev/",
        fetchImpl,
        useAccountRequest: false,
        fallbackToPreview: false,
      },
    );

    expect(result).toEqual({
      token: "uno_pair_live_9988",
      expires_at: "2026-12-10T17:00:00Z",
      hand_protocol: HAND_PROTOCOL_V1,
      command:
        "curl -fsSL https://get.uno.place/connect.sh | sh -s -- --name vps-nl --protocol hand_protocol_v1 --token uno_pair_live_9988",
      cli_command:
        "uno connect --name vps-nl --protocol hand_protocol_v1 --token uno_pair_live_9988",
      source: "live",
    });

    expect(calls).toEqual([
      {
        url: "https://api.uno4.dev/api/v1/computers/pairing-token",
        method: "POST",
        body: JSON.stringify({
          name: "vps-nl",
          kind: "vps",
          harness_host: false,
          hand_protocol: HAND_PROTOCOL_V1,
        }),
      },
    ]);
  });

  it("falls back gracefully to a local preview when the backend is unavailable", async () => {
    const failingFetch = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;

    const fixedNow = Date.parse("2026-12-10T16:30:00Z");
    const result = await requestComputerPairingToken(
      { name: "mac-studio", kind: "mac", harness_host: true },
      {
        baseUrl: "https://offline.local",
        fetchImpl: failingFetch,
        useAccountRequest: false,
        fallbackToPreview: true,
        nowMs: fixedNow,
      },
    );

    expect(result.source).toBe("preview");
    expect(result.hand_protocol).toBe(HAND_PROTOCOL_V1);
    expect(result.token).toMatch(/^uno_pair_/);
    expect(result.expires_at).toBe("2026-12-10T16:45:00.000Z");
    expect(result.command).toContain("--name mac-studio");
    expect(result.command).toContain("--no-local-exec");
    expect(result.cli_command).toContain("uno connect --name mac-studio");
    expect(result.cli_command).toContain("--no-local-exec");
  });

  it("falls back to preview on HTTP 404/500 and builds valid preview commands", async () => {
    const notFoundFetch = vi.fn(
      async () => new Response("Not Found", { status: 404 }),
    ) as unknown as typeof fetch;

    const result = await requestComputerPairingToken(
      { name: "hetzner-1" },
      { baseUrl: "https://api.uno4.dev", fetchImpl: notFoundFetch, useAccountRequest: false },
    );

    expect(result.source).toBe("preview");
    expect(result.command).toContain("hetzner-1");

    const preview = buildLocalPairingTokenPreview({ name: "my-box" });
    expect(preview.source).toBe("preview");
    expect(preview.cli_command).toContain("uno connect --name my-box");
  });

  it("normalizes responses missing optional command fields using buildThinConnectCommand", () => {
    const parsed = normalizePairingTokenResponse(
      { token: "tok_abc", expires_at: "2026-12-10T18:00:00Z" },
      { name: "dev-vps", harness_host: true },
    );
    expect(parsed).not.toBeNull();
    expect(parsed?.hand_protocol).toBe(HAND_PROTOCOL_V1);
    expect(parsed?.command).toContain("--token tok_abc");
    expect(parsed?.command).toContain("--no-local-exec");
    expect(parsed?.cli_command).toContain("uno connect --name dev-vps");
  });
});
