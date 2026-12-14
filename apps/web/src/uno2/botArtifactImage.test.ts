import { afterEach, describe, expect, it, vi } from "vitest";

import {
  clearBotArtifactImageCache,
  fetchBotArtifactImageUrl,
  getCachedBotArtifactImageUrl,
  isBotArtifactImagePath,
  resolveBotArtifactFetchUrl,
} from "./botArtifactImage";

describe("botArtifactImage", () => {
  afterEach(() => {
    clearBotArtifactImageCache();
    vi.restoreAllMocks();
  });

  it("detects bot artifact URLs across relative, proxied, and direct modes", () => {
    expect(isBotArtifactImagePath("/v1/artifacts/abc.png")).toBe(true);
    expect(isBotArtifactImagePath("/_bots/v1/artifacts/abc.png")).toBe(true);
    expect(isBotArtifactImagePath("https://example.com/photo.png")).toBe(false);

    expect(resolveBotArtifactFetchUrl("/v1/artifacts/a.png", "/_bots")).toBe(
      "/_bots/v1/artifacts/a.png",
    );
    expect(resolveBotArtifactFetchUrl("/_bots/v1/artifacts/a.png", "/_bots")).toBe(
      "/_bots/v1/artifacts/a.png",
    );
    expect(resolveBotArtifactFetchUrl("/v1/artifacts/a.png", "https://bot.spark.uno4.me")).toBe(
      "https://bot.spark.uno4.me/v1/artifacts/a.png",
    );
    expect(
      resolveBotArtifactFetchUrl(
        "https://bot.spark.uno4.me/v1/artifacts/a.png",
        "https://bot.spark.uno4.me",
      ),
    ).toBe("https://bot.spark.uno4.me/v1/artifacts/a.png");
    expect(resolveBotArtifactFetchUrl("https://cdn.example.com/a.png", "/_bots")).toBeNull();
    expect(resolveBotArtifactFetchUrl("data:image/png;base64,AAAA", "/_bots")).toBeNull();
  });

  it("fetches /_bots/v1/artifacts with X-Uno-Account: 1 and credentials: include, and caches the blob URL", async () => {
    const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:proxy-img-1");
    const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);

    const calls: Array<{
      url: string;
      headers: Headers;
      credentials: RequestCredentials | undefined;
    }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        headers: new Headers(init?.headers),
        credentials: init?.credentials,
      });
      return new Response(new Blob(["png-bytes"], { type: "image/png" }), { status: 200 });
    }) as unknown as typeof fetch;

    const first = await fetchBotArtifactImageUrl("/v1/artifacts/gen_1.png", {
      baseUrl: "/_bots",
      fetchImpl,
    });
    const second = await fetchBotArtifactImageUrl("/v1/artifacts/gen_1.png", {
      baseUrl: "/_bots",
      fetchImpl,
    });

    expect(first).toBe("blob:proxy-img-1");
    expect(second).toBe("blob:proxy-img-1");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("/_bots/v1/artifacts/gen_1.png");
    expect(calls[0]!.headers.get("X-Uno-Account")).toBe("1");
    expect(calls[0]!.headers.get("Authorization")).toBeNull();
    expect(calls[0]!.credentials).toBe("include");
    expect(getCachedBotArtifactImageUrl("/v1/artifacts/gen_1.png", { baseUrl: "/_bots" })).toBe(
      "blob:proxy-img-1",
    );
    expect(createObjectURL).toHaveBeenCalledTimes(1);

    clearBotArtifactImageCache();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:proxy-img-1");
  });

  it("fetches direct Spark /v1/artifacts with Authorization: Bearer + X-Bot-Api-Key", async () => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:direct-img-1");
    let capturedHeaders: Headers | null = null;
    let capturedUrl = "";
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = String(input);
      capturedHeaders = new Headers(init?.headers);
      return new Response(new Blob(["png"], { type: "image/png" }), { status: 200 });
    }) as unknown as typeof fetch;

    const url = await fetchBotArtifactImageUrl("/v1/artifacts/gen_2.png", {
      baseUrl: "https://uno-fluid-bot.spark.uno4.me",
      apiKey: "spark_secret_123",
      fetchImpl,
    });

    expect(url).toBe("blob:direct-img-1");
    expect(capturedUrl).toBe("https://uno-fluid-bot.spark.uno4.me/v1/artifacts/gen_2.png");
    expect(capturedHeaders!.get("Authorization")).toBe("Bearer spark_secret_123");
    expect(capturedHeaders!.get("X-Bot-Api-Key")).toBe("spark_secret_123");
    expect(capturedHeaders!.get("X-Uno-Account")).toBeNull();
  });

  it("passes ordinary external URLs through untouched without calling fetch", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const url = await fetchBotArtifactImageUrl("https://images.example.com/cat.png", {
      baseUrl: "/_bots",
      fetchImpl,
    });
    expect(url).toBe("https://images.example.com/cat.png");
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
