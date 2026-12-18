import { afterEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentId } from "@t3tools/contracts";

import {
  environmentFetchJson,
  resolveEnvironmentHttpTarget,
} from "../../environments/http/target";
import { resolvePrimaryEnvironmentHttpUrl } from "../../environments/primary/target";
import { previewSiteUrl } from "./HtmlFileFrame";

vi.mock("../../environments/http/target", () => ({
  environmentFetchJson: vi.fn(),
  isPrimaryEnvironmentId: vi.fn(),
  resolveEnvironmentHttpTarget: vi.fn(),
}));

vi.mock("../../environments/primary/target", () => ({
  resolvePrimaryEnvironmentHttpUrl: vi.fn((path: string) => `http://127.0.0.1:3774${path}`),
}));

afterEach(() => {
  vi.resetAllMocks();
});

describe("previewSiteUrl", () => {
  const envId = "cloud-env-1" as EnvironmentId;

  it("returns null for saved remote environments so HtmlFileFrame renders authenticated srcDoc without SSO", async () => {
    vi.mocked(resolveEnvironmentHttpTarget).mockResolvedValueOnce({
      kind: "saved",
      environmentId: envId,
      httpBaseUrl: "https://uno-work-example.app.uno4.dev",
      bearerToken: "secret-bearer",
    });

    const url = await previewSiteUrl(envId, "/reports/CHECKLIST.html");
    expect(url).toBeNull();
    expect(environmentFetchJson).not.toHaveBeenCalled();
  });

  it("uses /api/preview-site for the same-origin primary environment", async () => {
    vi.mocked(resolveEnvironmentHttpTarget).mockResolvedValueOnce({ kind: "primary" });
    vi.mocked(environmentFetchJson).mockResolvedValueOnce({
      url: "/api/preview-site/tok123/CHECKLIST.html",
    });
    vi.mocked(resolvePrimaryEnvironmentHttpUrl).mockReturnValueOnce(
      "http://127.0.0.1:3774/api/preview-site/tok123/CHECKLIST.html",
    );

    const url = await previewSiteUrl(envId, "/reports/CHECKLIST.html");
    expect(url).toBe("http://127.0.0.1:3774/api/preview-site/tok123/CHECKLIST.html");
    expect(environmentFetchJson).toHaveBeenCalledTimes(1);
  });
});
