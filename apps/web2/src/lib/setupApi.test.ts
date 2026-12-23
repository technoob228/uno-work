import { afterEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentId } from "@t3tools/contracts";

import { EnvironmentHttpError, environmentFetchJson } from "~/environments/http/target";
import { accountRequest, accountTransport } from "~/account/unoAccount";
import {
  disconnectConnector,
  expectedAuthCallbackOrigin,
  isTrustedAuthMessage,
  listConnectors,
  startConnector,
} from "./setupApi";

vi.mock("~/environments/http/target", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/environments/http/target")>();
  return {
    ...actual,
    environmentFetchJson: vi.fn(),
  };
});

vi.mock("~/account/unoAccount", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/account/unoAccount")>();
  return {
    ...actual,
    accountTransport: vi.fn(),
    accountRequest: vi.fn(),
  };
});

afterEach(() => {
  vi.resetAllMocks();
});

describe("expectedAuthCallbackOrigin", () => {
  it("uses the redirect_uri of the provider's authorize URL", () => {
    expect(
      expectedAuthCallbackOrigin(
        "https://accounts.google.com/o/oauth2/v2/auth?client_id=x&redirect_uri=" +
          encodeURIComponent("https://console.uno4.dev/api/v1/work/connectors/oauth/callback"),
      ),
    ).toBe("https://console.uno4.dev");
  });

  it("falls back to the URL's own origin and rejects garbage", () => {
    expect(expectedAuthCallbackOrigin("https://console.uno4.dev/start")).toBe(
      "https://console.uno4.dev",
    );
    expect(expectedAuthCallbackOrigin("not a url")).toBeNull();
  });
});

describe("isTrustedAuthMessage", () => {
  const popup = { name: "popup" };
  const expected = { origin: "https://console.uno4.dev", popup, messageType: "uno-slack" };
  const event = (overrides: Partial<Pick<MessageEvent, "origin" | "source" | "data">>) =>
    ({
      origin: "https://console.uno4.dev",
      source: popup,
      data: { type: "uno-slack", ok: true },
      ...overrides,
    }) as Pick<MessageEvent, "origin" | "source" | "data">;

  it("accepts the popup's message from the callback origin", () => {
    expect(isTrustedAuthMessage(event({}), expected)).toBe(true);
  });

  it("rejects another origin, another window, another type or no popup", () => {
    expect(isTrustedAuthMessage(event({ origin: "https://evil.example" }), expected)).toBe(false);
    expect(isTrustedAuthMessage(event({ source: {} as never }), expected)).toBe(false);
    expect(
      isTrustedAuthMessage(event({ data: { type: "uno-connector", ok: true } }), expected),
    ).toBe(false);
    expect(isTrustedAuthMessage(event({ data: null }), expected)).toBe(false);
    expect(isTrustedAuthMessage(event({}), { ...expected, popup: null })).toBe(false);
    expect(isTrustedAuthMessage(event({}), { ...expected, origin: null })).toBe(false);
  });
});

describe("desktop Uno account fallback for connectors", () => {
  const envId = "local-env" as EnvironmentId;

  it("falls back to GET /api/v1/work/connectors when local daemon reports sign_in_required", async () => {
    vi.mocked(environmentFetchJson).mockResolvedValueOnce({
      available: false,
      reason: "sign_in_required",
      connectors: [],
    });
    vi.mocked(accountTransport).mockReturnValue("desktop");
    vi.mocked(accountRequest).mockResolvedValueOnce({
      connectors: [
        {
          provider: "google-drive",
          name: "Google Drive",
          description: "Read files",
          available: true,
          connected: true,
          account: "mikhail@uno4.dev",
          connected_at: "2026-10-20T19:47:03Z",
          needs_reconnect: false,
          tools: [{ name: "gdrive_search" }, { name: "gdrive_read" }],
        },
      ],
    });

    const state = await listConnectors({ environmentId: envId });
    expect(accountRequest).toHaveBeenCalledWith("GET", "/api/v1/work/connectors");
    expect(state).toEqual({
      available: true,
      reason: null,
      connectors: [
        {
          provider: "google-drive",
          name: "Google Drive",
          description: "Read files",
          available: true,
          connected: true,
          account: "mikhail@uno4.dev",
          connectedAt: "2026-10-20T19:47:03Z",
          toolCount: 2,
        },
      ],
    });
  });

  it("says the account didn't answer, not \"sign in\", when it fails for a signed-in person", async () => {
    vi.mocked(environmentFetchJson).mockResolvedValueOnce({
      available: false,
      reason: "sign_in_required",
      connectors: [],
    });
    vi.mocked(accountTransport).mockReturnValue("work-proxy");
    vi.mocked(accountRequest).mockRejectedValueOnce(new Error("HTTP 500"));
    expect((await listConnectors({ environmentId: envId })).reason).toBe("console_unreachable");
  });

  it("falls back to POST/DELETE /api/v1/work/connectors on daemon 409 sign_in_required", async () => {
    vi.mocked(environmentFetchJson)
      .mockRejectedValueOnce(new EnvironmentHttpError(409, "sign_in_required", envId))
      .mockRejectedValueOnce(new EnvironmentHttpError(409, "sign_in_required", envId));
    vi.mocked(accountTransport).mockReturnValue("desktop");
    vi.mocked(accountRequest)
      .mockResolvedValueOnce({ authorize_url: "https://accounts.google.com/o/oauth2/v2/auth" })
      .mockResolvedValueOnce({ ok: true });

    const started = await startConnector({ environmentId: envId, provider: "google-drive" });
    expect(started).toEqual({ authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth" });
    expect(accountRequest).toHaveBeenCalledWith(
      "POST",
      "/api/v1/work/connectors/google-drive/start",
      {},
    );

    const removed = await disconnectConnector({ environmentId: envId, provider: "google-drive" });
    expect(removed).toEqual({ ok: true });
    expect(accountRequest).toHaveBeenCalledWith("DELETE", "/api/v1/work/connectors/google-drive");
  });
});
