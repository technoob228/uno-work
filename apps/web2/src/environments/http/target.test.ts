import type { EnvironmentId } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PRIMARY_ID = "primary-env" as EnvironmentId;
const SAVED_ID = "saved-env" as EnvironmentId;

const getPrimaryKnownEnvironment = vi.fn<() => { environmentId: EnvironmentId } | null>();
const resolvePrimaryEnvironmentHttpUrl =
  vi.fn<(pathname: string, searchParams?: Record<string, string>) => string>();
const getSavedEnvironmentRecord =
  vi.fn<(id: EnvironmentId) => { label: string; httpBaseUrl: string } | null>();
const readSavedEnvironmentBearerToken = vi.fn<(id: EnvironmentId) => Promise<string | null>>();
const getSelfHealNeedsAttention = vi.fn<
  (id: EnvironmentId) => { kind: string; message: string } | null
>();

vi.mock("../primary", () => ({
  getPrimaryKnownEnvironment: () => getPrimaryKnownEnvironment(),
}));
vi.mock("../primary/target", () => ({
  resolvePrimaryEnvironmentHttpUrl: (pathname: string, searchParams?: Record<string, string>) =>
    resolvePrimaryEnvironmentHttpUrl(pathname, searchParams),
}));
vi.mock("../runtime/catalog", () => ({
  getSavedEnvironmentRecord: (id: EnvironmentId) => getSavedEnvironmentRecord(id),
  readSavedEnvironmentBearerToken: (id: EnvironmentId) => readSavedEnvironmentBearerToken(id),
}));
vi.mock("../runtime/selfHeal", () => ({
  getSelfHealNeedsAttention: (id: EnvironmentId) => getSelfHealNeedsAttention(id),
}));

const {
  ENVIRONMENT_PROXY_ERROR_MESSAGE,
  environmentFetchJson,
  isEnvironmentHttpError,
  isEnvironmentUnavailableError,
  resolveEnvironmentHttpTarget,
} = await import("./target.ts");

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("resolveEnvironmentHttpTarget", () => {
  beforeEach(() => {
    getPrimaryKnownEnvironment.mockReturnValue({ environmentId: PRIMARY_ID });
    getSavedEnvironmentRecord.mockReturnValue({
      label: "Hostkey",
      httpBaseUrl: "https://hostkey.example:3773/",
    });
    readSavedEnvironmentBearerToken.mockResolvedValue("secret-bearer");
    getSelfHealNeedsAttention.mockReturnValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it("resolves the renderer's own environment to a primary target", async () => {
    await expect(resolveEnvironmentHttpTarget(PRIMARY_ID)).resolves.toEqual({ kind: "primary" });
  });

  it("resolves a saved environment to its own base url and bearer session", async () => {
    await expect(resolveEnvironmentHttpTarget(SAVED_ID)).resolves.toEqual({
      kind: "saved",
      environmentId: SAVED_ID,
      httpBaseUrl: "https://hostkey.example:3773/",
      bearerToken: "secret-bearer",
    });
  });

  it("refuses an environment this device has never saved", async () => {
    getSavedEnvironmentRecord.mockReturnValue(null);

    await expect(resolveEnvironmentHttpTarget(SAVED_ID)).rejects.toSatisfy(
      isEnvironmentUnavailableError,
    );
  });

  it("refuses a saved environment whose session is gone, instead of using primary", async () => {
    readSavedEnvironmentBearerToken.mockResolvedValue(null);

    const error = await resolveEnvironmentHttpTarget(SAVED_ID).catch((cause: unknown) => cause);

    expect(isEnvironmentUnavailableError(error)).toBe(true);
    expect((error as Error).message).toContain("Reconnect Hostkey");
  });

  it("refuses a saved environment marked needsAttention without issuing a network fetch", async () => {
    getSelfHealNeedsAttention.mockReturnValue({
      kind: "endpoint-missing",
      message: "The computer no longer answers like an Uno Work computer.",
    });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    try {
      const error = await environmentFetchJson({
        environmentId: SAVED_ID,
        pathname: "/api/manager/assistants",
      }).catch((cause: unknown) => cause);

      expect(isEnvironmentUnavailableError(error)).toBe(true);
      expect((error as Error).message).toContain("no longer answers");
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("environmentFetchJson", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    getPrimaryKnownEnvironment.mockReturnValue({ environmentId: PRIMARY_ID });
    getSavedEnvironmentRecord.mockReturnValue({
      label: "Hostkey",
      httpBaseUrl: "https://hostkey.example:3773/",
    });
    readSavedEnvironmentBearerToken.mockResolvedValue("secret-bearer");
    getSelfHealNeedsAttention.mockReturnValue(null);
    resolvePrimaryEnvironmentHttpUrl.mockImplementation((pathname, searchParams) => {
      const url = new URL("http://127.0.0.1:13773/");
      url.pathname = pathname;
      if (searchParams) url.search = new URLSearchParams(searchParams).toString();
      return url.toString();
    });
    fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("sends the primary request with cookies and no bearer header", async () => {
    await environmentFetchJson({
      environmentId: PRIMARY_ID,
      pathname: "/api/manager/assistant",
      searchParams: { projectId: "assistant-home" },
    });

    const [requestUrl, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(requestUrl).toBe(
      "http://127.0.0.1:13773/api/manager/assistant?projectId=assistant-home",
    );
    expect(init.credentials).toBe("include");
    expect(init.headers).not.toHaveProperty("authorization");
  });

  it("sends a saved-environment request to an absolute url with a bearer header", async () => {
    await environmentFetchJson({
      environmentId: SAVED_ID,
      pathname: "/api/manager/assistant/slack",
      method: "POST",
      body: { projectId: "assistant-home", enabled: true },
    });

    const [requestUrl, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(requestUrl).toBe("https://hostkey.example:3773/api/manager/assistant/slack");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer secret-bearer");
    expect(init.credentials).toBe("omit");
    expect(init.method).toBe("POST");
  });

  it("never puts the bearer token in the request url", async () => {
    await environmentFetchJson({
      environmentId: SAVED_ID,
      pathname: "/api/manager/assistant",
      searchParams: { projectId: "assistant-home" },
    });

    const [requestUrl] = fetchMock.mock.calls[0] as [string];
    expect(requestUrl).not.toContain("secret-bearer");
  });

  it("surfaces a remote 401 as an error and never retries against primary", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ error: "Unauthorized" }, 401));

    const error = await environmentFetchJson({
      environmentId: SAVED_ID,
      pathname: "/api/manager/assistant",
    }).catch((cause: unknown) => cause);

    expect(isEnvironmentHttpError(error)).toBe(true);
    expect((error as { status: number }).status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(resolvePrimaryEnvironmentHttpUrl).not.toHaveBeenCalled();
  });

  it("reports an unreachable environment without falling back", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));

    const error = await environmentFetchJson({
      environmentId: SAVED_ID,
      pathname: "/api/manager/assistant",
    }).catch((cause: unknown) => cause);

    expect(isEnvironmentUnavailableError(error)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(resolvePrimaryEnvironmentHttpUrl).not.toHaveBeenCalled();
  });

  it("shows a plain sentence instead of a proxy's HTML error page", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        '<!DOCTYPE html> <!--[if lt IE 7]> <html class="no-js ie6 oldie" lang="en-US"> <title>uno4.work | 521: Web server is down</title>',
        { status: 521, headers: { "content-type": "text/html; charset=UTF-8" } },
      ),
    );

    const error = await environmentFetchJson({
      environmentId: SAVED_ID,
      pathname: "/api/self-update/start",
      method: "POST",
    }).catch((cause: unknown) => cause);

    expect(isEnvironmentHttpError(error)).toBe(true);
    expect((error as Error).message).toBe(ENVIRONMENT_PROXY_ERROR_MESSAGE);
  });

  it("treats an HTML body without a content type as a proxy page too", async () => {
    fetchMock.mockResolvedValue(
      new Response("<html><body>Bad gateway</body></html>", { status: 404 }),
    );

    const error = await environmentFetchJson({
      environmentId: SAVED_ID,
      pathname: "/api/self-update/start",
    }).catch((cause: unknown) => cause);

    expect((error as Error).message).toBe("Request failed with status 404.");
  });

  it("keeps a plain-text daemon message as it is", async () => {
    fetchMock.mockResolvedValue(new Response("Only the owner can do this.", { status: 403 }));

    const error = await environmentFetchJson({
      environmentId: SAVED_ID,
      pathname: "/api/self-update/start",
    }).catch((cause: unknown) => cause);

    expect((error as Error).message).toBe("Only the owner can do this.");
  });

  it("does not leak the bearer token into the error message", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ error: "Unauthorized" }, 401));

    const error = await environmentFetchJson({
      environmentId: SAVED_ID,
      pathname: "/api/manager/assistant",
    }).catch((cause: unknown) => cause);

    expect(String(error)).not.toContain("secret-bearer");
  });
});
