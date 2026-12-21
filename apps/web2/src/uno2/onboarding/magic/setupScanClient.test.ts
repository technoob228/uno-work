import type { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vitest";

import { EnvironmentHttpError } from "../../../environments/http/target";
import {
  fetchOnboardingProfile,
  fetchSetupScan,
  sanitizeSetupScan,
  SetupScanError,
} from "./setupScanClient";
import {
  ONBOARDING_PROFILE_PATH,
  SETUP_SCAN_PATH,
  type OnboardingProfileRequestV1,
  type SetupScanV1,
} from "./setupScanTypes";

const ENV = "env-mac" as EnvironmentId;

const SCAN: SetupScanV1 = {
  schema_version: 1,
  scanned_at: "2026-12-21T10:00:00.000Z",
  duration_ms: 420,
  agents: [{ id: "claude", installed: true, signed_in: true, sessions_30d: 12 }],
  rules: [
    {
      source: "claude",
      scope: "global",
      path: "~/.claude/CLAUDE.md",
      bytes: 120,
      excerpt: "Answer in Russian.",
    },
  ],
  skills: [
    {
      source: "claude",
      scope: "global",
      name: "deploy",
      description: "Ship it",
      path: "~/.claude/skills/deploy",
      body_excerpt: "Run the script.",
      files: 2,
    },
  ],
  mcp_servers: [
    {
      source: "claude",
      scope: "global",
      name: "github",
      transport: "stdio",
      command: "npx",
      env_keys: ["GITHUB_TOKEN"],
      header_keys: [],
      known_connector: "github",
    },
  ],
  memory: [],
  permissions: { claude_default_mode: "acceptEdits" },
  language_hint: { code: "ru", confidence: 0.8, sampled: 10 },
  sample_messages: ["Почини тесты"],
  audit: { files_read: 9, sensitive_skipped: 3, secrets_redacted: 1, payload_bytes: 2048 },
};

describe("fetchSetupScan", () => {
  it("posts consent to the setup-scan route of the given computer", async () => {
    const fetchEnvJson = vi.fn(async () => SCAN as unknown);
    const scan = await fetchSetupScan(
      { environmentId: ENV },
      { fetchEnvJson: fetchEnvJson as never },
    );
    expect(scan).toEqual(SCAN);
    expect(fetchEnvJson).toHaveBeenCalledWith(
      expect.objectContaining({
        environmentId: ENV,
        pathname: SETUP_SCAN_PATH,
        method: "POST",
        body: { consent: true },
      }),
    );
  });

  it("falls back to the computer serving this window", async () => {
    const fetchEnvJson = vi.fn(async () => SCAN as unknown);
    await fetchSetupScan({}, { fetchEnvJson: fetchEnvJson as never, primaryEnvironmentId: () => ENV });
    expect(fetchEnvJson).toHaveBeenCalledWith(expect.objectContaining({ environmentId: ENV }));
  });

  it("returns null with no daemon or an older daemon", async () => {
    expect(
      await fetchSetupScan({}, { fetchEnvJson: vi.fn() as never, primaryEnvironmentId: () => null }),
    ).toBeNull();
    for (const status of [404, 405, 501]) {
      const fetchEnvJson = vi.fn(async () => {
        throw new EnvironmentHttpError(status, "Not found", ENV);
      });
      expect(
        await fetchSetupScan({ environmentId: ENV }, { fetchEnvJson: fetchEnvJson as never }),
      ).toBeNull();
    }
  });

  it("throws on other errors, malformed answers and timeouts", async () => {
    const failing = vi.fn(async () => {
      throw new EnvironmentHttpError(500, "boom", ENV);
    });
    await expect(
      fetchSetupScan({ environmentId: ENV }, { fetchEnvJson: failing as never }),
    ).rejects.toBeInstanceOf(EnvironmentHttpError);

    const malformed = vi.fn(async () => ({ schema_version: 2 }) as unknown);
    await expect(
      fetchSetupScan({ environmentId: ENV }, { fetchEnvJson: malformed as never }),
    ).rejects.toMatchObject({ code: "invalid-response" });

    const hanging = vi.fn(() => new Promise<unknown>(() => undefined));
    const error = await fetchSetupScan(
      { environmentId: ENV },
      { fetchEnvJson: hanging as never, timeoutMs: 10 },
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SetupScanError);
    expect(error).toMatchObject({ code: "timeout" });
  });

  it("aborts the request when the caller aborts", async () => {
    const parent = new AbortController();
    let seen: AbortSignal | undefined;
    const fetchEnvJson = vi.fn(
      (request: { signal?: AbortSignal }) =>
        new Promise<unknown>((_resolve, reject) => {
          seen = request.signal;
          request.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    const pending = fetchSetupScan(
      { environmentId: ENV, signal: parent.signal },
      { fetchEnvJson: fetchEnvJson as never },
    );
    parent.abort();
    await expect(pending).rejects.toThrow("aborted");
    expect(seen?.aborted).toBe(true);
  });
});

describe("sanitizeSetupScan", () => {
  it("drops absolute paths and fields that aren't part of an MCP server's shape", () => {
    const scan = sanitizeSetupScan({
      ...SCAN,
      rules: [...SCAN.rules, { ...SCAN.rules[0], path: "/Users/someone/.claude/CLAUDE.md" }],
      mcp_servers: [
        {
          ...SCAN.mcp_servers[0],
          env: { GITHUB_TOKEN: "ghp_value" },
          command: "/usr/bin/npx --token x",
          url_origin: "https://user:pw@mcp.example.com/path?q=1",
          known_connector: "unknown",
        },
      ],
    });
    expect(scan?.rules).toHaveLength(1);
    expect(scan?.mcp_servers[0]).toEqual({
      source: "claude",
      scope: "global",
      name: "github",
      transport: "stdio",
      url_origin: "https://mcp.example.com",
      env_keys: ["GITHUB_TOKEN"],
      header_keys: [],
    });
    expect(JSON.stringify(scan)).not.toContain("ghp_value");
  });
});

describe("fetchOnboardingProfile", () => {
  const REQUEST: OnboardingProfileRequestV1 = {
    rules: [{ source: "claude", scope: "global", excerpt: "Answer in Russian." }],
    memory: [],
    skills: [{ name: "deploy", description: "Ship it" }],
    sample_messages: ["Почини тесты"],
    lang_hint: "ru",
  };
  const PROFILE = {
    schema_version: 1,
    language: "ru",
    facts: ["Отвечать по-русски", "Сначала тесты", "Коротко", "Лишний факт"],
    bot_instruction: "Answer in Russian.",
    memory_facts: ["Деплой через ворота"],
    generated_by: "model",
  };

  it("posts to the profile route through the account helper and clamps the answer", async () => {
    const request = vi.fn(async () => PROFILE as unknown);
    const profile = await fetchOnboardingProfile(REQUEST, undefined, {
      request: request as never,
      transport: () => "desktop",
    });
    expect(request).toHaveBeenCalledWith("POST", ONBOARDING_PROFILE_PATH, REQUEST);
    expect(profile?.facts).toHaveLength(3);
    expect(profile).toMatchObject({ language: "ru", generated_by: "model" });
  });

  it("returns null without an account, on errors, timeouts, aborts and bad answers", async () => {
    const ok = vi.fn(async () => PROFILE as unknown);
    expect(
      await fetchOnboardingProfile(REQUEST, undefined, { request: ok as never, transport: () => "none" }),
    ).toBeNull();
    expect(ok).not.toHaveBeenCalled();

    const failing = vi.fn(async () => {
      throw new Error("502");
    });
    expect(
      await fetchOnboardingProfile(REQUEST, undefined, {
        request: failing as never,
        transport: () => "work-proxy",
      }),
    ).toBeNull();

    const hanging = vi.fn(() => new Promise<unknown>(() => undefined));
    expect(
      await fetchOnboardingProfile(REQUEST, undefined, {
        request: hanging as never,
        transport: () => "desktop",
        timeoutMs: 10,
      }),
    ).toBeNull();

    const controller = new AbortController();
    const pending = fetchOnboardingProfile(REQUEST, controller.signal, {
      request: hanging as never,
      transport: () => "desktop",
    });
    controller.abort();
    expect(await pending).toBeNull();

    const bad = vi.fn(async () => ({ schema_version: 1, facts: [] }) as unknown);
    expect(
      await fetchOnboardingProfile(REQUEST, undefined, { request: bad as never, transport: () => "desktop" }),
    ).toBeNull();
  });

  it("unwraps a { profile } envelope", async () => {
    const request = vi.fn(async () => ({ profile: PROFILE }) as unknown);
    const profile = await fetchOnboardingProfile(REQUEST, undefined, {
      request: request as never,
      transport: () => "desktop",
    });
    expect(profile?.bot_instruction).toBe("Answer in Russian.");
  });
});
