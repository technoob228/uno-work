import { describe, expect, it } from "vitest";
import {
  AI_EXECUTION_MODE_OPTIONS,
  classifyAiExecutionMode,
  getAiExecutionModePresentation,
} from "./aiExecutionMode";

describe("classifyAiExecutionMode", () => {
  it("respects explicit executionMode override", () => {
    expect(
      classifyAiExecutionMode({
        driver: "claudeAgent",
        executionMode: "api_zero_host",
      }),
    ).toBe("api_zero_host");

    expect(
      classifyAiExecutionMode({
        driver: "uno",
        executionMode: "oauth_cloud_session",
      }),
    ).toBe("oauth_cloud_session");
  });

  it("classifies Uno AI, API keys, and custom gateway endpoints as api_zero_host", () => {
    expect(classifyAiExecutionMode({ driver: "uno" })).toBe("api_zero_host");
    expect(
      classifyAiExecutionMode({
        driver: "claudeAgent",
        auth: { status: "authenticated", type: "apiKey", label: "Anthropic API Key" },
      }),
    ).toBe("api_zero_host");
    expect(
      classifyAiExecutionMode({
        driver: "codex",
        environment: [{ name: "OPENAI_API_KEY", value: "", sensitive: true, valueRedacted: true }],
      }),
    ).toBe("api_zero_host");
    expect(
      classifyAiExecutionMode({
        driver: "cursor",
        config: { apiEndpoint: "https://gateway.uno.place/v1" },
      }),
    ).toBe("api_zero_host");
  });

  it("classifies personal OAuth subscriptions (Claude, Codex, Cursor, Antigravity) as oauth_cloud_session", () => {
    expect(classifyAiExecutionMode({ driver: "claudeAgent" })).toBe("oauth_cloud_session");
    expect(classifyAiExecutionMode({ driver: "codex" })).toBe("oauth_cloud_session");
    expect(classifyAiExecutionMode({ driver: "antigravity" })).toBe("oauth_cloud_session");
    expect(
      classifyAiExecutionMode({
        driver: "codex",
        auth: {
          status: "authenticated",
          type: "chatgpt",
          label: "ChatGPT Plus",
          email: "founder@uno.place",
        },
      }),
    ).toBe("oauth_cloud_session");
  });

  it("provides clear presentation metadata for both modes without forbidden jargon", () => {
    expect(AI_EXECUTION_MODE_OPTIONS).toHaveLength(2);

    const api = getAiExecutionModePresentation("api_zero_host");
    expect(api.shortBadge).toBe("0 VM hosts · scales without ceiling");
    expect(api.passportLabel).toBe("0-host API");

    const oauth = getAiExecutionModePresentation("oauth_cloud_session");
    expect(oauth.shortBadge).toBe("Cloud subscription session (Clean IP, Plus+) or your Mac");
    expect(oauth.planTiers.map((tier) => tier.plan)).toEqual(["Free / Small", "Plus", "Pro / Max"]);
    expect(oauth.planTiers[1]?.detail).toContain("512 MB -> 8 GB / 4 vCPU");
    expect(oauth.planTiers[2]?.detail).toContain("512 MB -> 16 GB / 8 vCPU");
  });
});
