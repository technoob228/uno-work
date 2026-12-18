import { afterEach, describe, expect, it, vi } from "vitest";

import { clearOfficeEngineProbeCache, probeOfficeEngine } from "./officeEngine";

describe("probeOfficeEngine", () => {
  afterEach(() => {
    clearOfficeEngineProbeCache();
    vi.restoreAllMocks();
  });

  it("reads HTTP 200 probe.json without triggering a 404 HEAD request when not installed", async () => {
    const fetchSpy = vi.fn(
      async () =>
        new Response(JSON.stringify({ installed: false, version: null }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    ) as unknown as typeof fetch;

    const result = await probeOfficeEngine(fetchSpy);
    expect(result).toEqual({ installed: false, version: null });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect((fetchSpy as ReturnType<typeof vi.fn>).mock.calls[0]?.[0]).toBe(
      "/office-engine/probe.json",
    );
  });

  it("reports installed true and version when probe.json returns installed: true", async () => {
    const fetchSpy = vi.fn(
      async () =>
        new Response(JSON.stringify({ installed: true, version: "abcdef123456" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    ) as unknown as typeof fetch;

    const result = await probeOfficeEngine(fetchSpy);
    expect(result).toEqual({ installed: true, version: "abcdef123456" });
  });
});
