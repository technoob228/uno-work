import type { EnvironmentId } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const environmentFetchResponse = vi.fn();

vi.mock("../environments/http/target", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../environments/http/target")>();
  return {
    ...actual,
    environmentFetchResponse: (...args: unknown[]) => environmentFetchResponse(...args),
  };
});

import { EnvironmentHttpError } from "../environments/http/target";
import { loadRemoteProjectFavicon, resetProjectFaviconCacheForTests } from "./ProjectFavicon";

const REMOTE_ENV = "env-remote-395" as EnvironmentId;

describe("loadRemoteProjectFavicon", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-09T12:00:00Z"));
    resetProjectFaviconCacheForTests();
    environmentFetchResponse.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("fetches with environmentFetchResponse, encodes as a data URL, and deduplicates in-flight calls", async () => {
    const svg = "<svg>uno</svg>";
    environmentFetchResponse.mockResolvedValue(
      new Response(svg, {
        status: 200,
        headers: { "content-type": "image/svg+xml; charset=utf-8" },
      }),
    );

    const [first, second] = await Promise.all([
      loadRemoteProjectFavicon(REMOTE_ENV, "/home/uno/projects/uno-project"),
      loadRemoteProjectFavicon(REMOTE_ENV, "/home/uno/projects/uno-project"),
    ]);

    expect(environmentFetchResponse).toHaveBeenCalledTimes(1);
    expect(environmentFetchResponse).toHaveBeenCalledWith({
      environmentId: REMOTE_ENV,
      pathname: "/api/project-favicon",
      searchParams: { cwd: "/home/uno/projects/uno-project", v: "3" },
    });
    expect(first).toBe(`data:image/svg+xml;base64,${btoa(svg)}`);
    expect(second).toBe(first);

    // Subsequent call uses the cached data URL without another fetch.
    const third = await loadRemoteProjectFavicon(REMOTE_ENV, "/home/uno/projects/uno-project");
    expect(third).toBe(first);
    expect(environmentFetchResponse).toHaveBeenCalledTimes(1);
  });

  it("caches 404 misses for 5 minutes and retries afterward", async () => {
    environmentFetchResponse.mockRejectedValueOnce(
      new EnvironmentHttpError(404, "No project icon", REMOTE_ENV),
    );

    const missing = await loadRemoteProjectFavicon(REMOTE_ENV, "/home/uno/projects/empty");
    expect(missing).toBeNull();
    expect(environmentFetchResponse).toHaveBeenCalledTimes(1);

    // Still cached within 5 minutes.
    vi.advanceTimersByTime(4 * 60_000);
    expect(await loadRemoteProjectFavicon(REMOTE_ENV, "/home/uno/projects/empty")).toBeNull();
    expect(environmentFetchResponse).toHaveBeenCalledTimes(1);

    // Expires after 5 minutes and picks up an added icon.
    vi.advanceTimersByTime(60_000 + 1);
    environmentFetchResponse.mockResolvedValueOnce(
      new Response("png", { status: 200, headers: { "content-type": "image/png" } }),
    );
    const added = await loadRemoteProjectFavicon(REMOTE_ENV, "/home/uno/projects/empty");
    expect(added).toBe(`data:image/png;base64,${btoa("png")}`);
    expect(environmentFetchResponse).toHaveBeenCalledTimes(2);
  });

  it("recovers quickly after transient errors such as reconnects", async () => {
    environmentFetchResponse.mockRejectedValueOnce(new Error("offline"));

    expect(await loadRemoteProjectFavicon(REMOTE_ENV, "/home/uno/projects/app")).toBeNull();
    expect(environmentFetchResponse).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(15_001);
    environmentFetchResponse.mockResolvedValueOnce(
      new Response("<svg/>", { status: 200, headers: { "content-type": "image/svg+xml" } }),
    );

    expect(await loadRemoteProjectFavicon(REMOTE_ENV, "/home/uno/projects/app")).toBe(
      `data:image/svg+xml;base64,${btoa("<svg/>")}`,
    );
    expect(environmentFetchResponse).toHaveBeenCalledTimes(2);
  });

  it("treats 204 responses as missing icons", async () => {
    environmentFetchResponse.mockResolvedValueOnce(new Response(null, { status: 204 }));

    expect(await loadRemoteProjectFavicon(REMOTE_ENV, "/home/uno/projects/demo")).toBeNull();
  });
});
