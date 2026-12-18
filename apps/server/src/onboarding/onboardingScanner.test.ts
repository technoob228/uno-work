import { execFileSync } from "node:child_process";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { handleOnboardingScanPayload } from "./http.ts";
import { isSafeOnboardingProjectDir, runOnboardingScan } from "./onboardingScanner.ts";

const tempDirs: Array<string> = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

function initGitRepo(repoDir: string, remoteUrl: string, commitMessage: string): void {
  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: "Test User",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Test User",
    GIT_COMMITTER_EMAIL: "test@example.com",
  };
  execFileSync("git", ["init", "-q"], { cwd: repoDir, env: gitEnv });
  execFileSync("git", ["remote", "add", "origin", remoteUrl], { cwd: repoDir, env: gitEnv });
  execFileSync("git", ["add", "README.md"], { cwd: repoDir, env: gitEnv });
  execFileSync("git", ["commit", "-q", "-m", commitMessage], { cwd: repoDir, env: gitEnv });
}

describe("isSafeOnboardingProjectDir", () => {
  it("rejects $HOME, OS bulk folders, hidden dirs, system dirs, and worktrees while allowing real project dirs", () => {
    const home = "/Users/alice";
    expect(isSafeOnboardingProjectDir("/Users/alice/projects/uno-app", home)).toBe(true);
    expect(isSafeOnboardingProjectDir("/Users/alice/Documents/GitHub/my-repo", home)).toBe(true);

    expect(isSafeOnboardingProjectDir("/", home)).toBe(false);
    expect(isSafeOnboardingProjectDir(home, home)).toBe(false);
    expect(isSafeOnboardingProjectDir("/Users/alice/projects", home)).toBe(false);
    expect(isSafeOnboardingProjectDir("/Users/alice/Downloads", home)).toBe(false);
    expect(isSafeOnboardingProjectDir("/Users/alice/Downloads/some-zip", home)).toBe(false);
    expect(isSafeOnboardingProjectDir("/Users/alice/Desktop/notes", home)).toBe(false);
    expect(isSafeOnboardingProjectDir("/Users/alice/Library/Caches", home)).toBe(false);
    expect(isSafeOnboardingProjectDir("/Users/alice/Documents", home)).toBe(false);
    expect(isSafeOnboardingProjectDir("/Users/alice/.ssh", home)).toBe(false);
    expect(isSafeOnboardingProjectDir("/tmp/scratch", home)).toBe(false);
    expect(isSafeOnboardingProjectDir("/private/tmp/scratch", home)).toBe(false);
    expect(isSafeOnboardingProjectDir("/Users/alice/projects/uno/wt/feature-x", home)).toBe(false);
    expect(
      isSafeOnboardingProjectDir("/Users/alice/projects/uno--unowork-worktrees/branch", home),
    ).toBe(false);
  });
});

describe("runOnboardingScan", () => {
  it("extracts Claude + Codex + Antigravity metadata and top-level projects while NEVER reading secrets", async () => {
    const fakeHome = await fsp.mkdtemp(path.join(os.tmpdir(), "onb-scan-home-"));
    tempDirs.push(fakeHome);

    // 1. Create a real git repo in ~/projects/alpha-api with sensitive files alongside README
    const repoDir = path.join(fakeHome, "projects", "alpha-api");
    await fsp.mkdir(repoDir, { recursive: true });
    await fsp.writeFile(
      path.join(repoDir, "README.md"),
      "# Alpha API\nBackend service with leaked key sk-ant-api03-secretvalue1234567890123456 in docs.\n",
    );
    await fsp.writeFile(path.join(repoDir, "go.mod"), "module example.com/alpha\n");
    await fsp.writeFile(path.join(repoDir, "Dockerfile"), "FROM scratch\n");
    // Sensitive files that must NEVER be opened (chmod 000 proves they aren't even readable!)
    const envFile = path.join(repoDir, ".env");
    const keyFile = path.join(repoDir, "deploy.pem");
    const csvFile = path.join(repoDir, "servers_users_batch2.csv");
    await fsp.writeFile(envFile, "SUPER_SECRET_SHOULD_NEVER_APPEAR=12345\n");
    await fsp.writeFile(keyFile, "PRIVATE_PEM_SECRET_DO_NOT_READ\n");
    await fsp.writeFile(csvFile, "root;topsecretpassword\n");
    initGitRepo(
      repoDir,
      "https://ghp_1234567890abcdefghijklmnopqrstuvwx@github.com/uno-hq/alpha-api.git",
      "feat: add billing webhook with Bearer mySecretTokenValue1234567890",
    );

    // Also create a Downloads folder with a git repo — must be ignored by safety filter!
    const downloadsRepo = path.join(fakeHome, "Downloads", "random-clone");
    await fsp.mkdir(downloadsRepo, { recursive: true });
    await fsp.writeFile(path.join(downloadsRepo, "README.md"), "# Should be skipped\n");

    // 2. Seed Claude session + sensitive .credentials.json
    const claudeDir = path.join(fakeHome, ".claude", "projects", "-alpha-api");
    await fsp.mkdir(claudeDir, { recursive: true });
    await fsp.writeFile(
      path.join(fakeHome, ".claude", ".credentials.json"),
      '{"claudeAiOauth":{"accessToken":"CLAUDE_SECRET_NEVER_READ"}}',
    );
    const claudeUuid = "11111111-2222-4333-8444-555555555555";
    await fsp.writeFile(
      path.join(claudeDir, `${claudeUuid}.jsonl`),
      `${JSON.stringify({
        type: "user",
        sessionId: claudeUuid,
        uuid: "u-1",
        cwd: repoDir,
        timestamp: "2026-12-15T10:00:00Z",
        message: {
          role: "user",
          content: "Refactor billing handler with ghp_secretToken1234567890abcdef",
        },
      })}\n`,
    );

    // 3. Seed Codex session + index + sensitive auth.json
    const codexDayDir = path.join(fakeHome, ".codex", "sessions", "2026", "12", "15");
    await fsp.mkdir(codexDayDir, { recursive: true });
    await fsp.writeFile(
      path.join(fakeHome, ".codex", "auth.json"),
      '{"OPENAI_API_KEY":"CODEX_SECRET"}',
    );
    const codexUuid = "22222222-3333-4444-8555-666666666666";
    await fsp.writeFile(
      path.join(fakeHome, ".codex", "session_index.jsonl"),
      `${JSON.stringify({ id: codexUuid, thread_name: "Optimize Go worker pool" })}\n`,
    );
    await fsp.writeFile(
      path.join(codexDayDir, `rollout-2026-12-15T11-00-00-${codexUuid}.jsonl`),
      [
        JSON.stringify({
          type: "session_meta",
          timestamp: "2026-12-15T11:00:00Z",
          payload: { cwd: repoDir, timestamp: "2026-12-15T11:00:00Z" },
        }),
        JSON.stringify({
          type: "response_item",
          timestamp: "2026-12-15T11:01:00Z",
          payload: { type: "message", role: "user", content: "Check worker pool" },
        }),
      ].join("\n"),
    );

    // 4. Seed Antigravity session + sensitive installation_id
    const agUuid = "33333333-4444-4555-8666-777777777777";
    const agLogDir = path.join(
      fakeHome,
      ".gemini",
      "antigravity-cli",
      "brain",
      agUuid,
      ".system_generated",
      "logs",
    );
    await fsp.mkdir(agLogDir, { recursive: true });
    await fsp.writeFile(
      path.join(fakeHome, ".gemini", "antigravity-cli", "installation_id"),
      "NEVER_READ",
    );
    await fsp.writeFile(
      path.join(agLogDir, "transcript.jsonl"),
      `${JSON.stringify({
        step_index: 0,
        type: "USER_INPUT",
        created_at: "2026-12-16T09:00:00Z",
        workspace_uri: `file://${repoDir}`,
        content: "Plan Wave 2 onboarding architecture",
      })}\n`,
    );

    const manifest = await runOnboardingScan({
      environmentId: "env-mac-local",
      environmentLabel: "Misha Mac",
      environmentKind: "mac",
      homeDir: fakeHome,
      env: {},
      nowMs: Date.parse("2026-12-16T12:00:00Z"),
      skipSqlite: true,
    });

    expect(manifest.schema_version).toBe(1);
    expect(manifest.environment_id).toBe("env-mac-local");
    expect(manifest.environment_kind).toBe("mac");

    // Provider usage reflects all 3 CLI histories
    expect(manifest.provider_usage).toEqual([
      {
        provider: "claude",
        sessions_30d: 1,
        sessions_scanned: 1,
        last_active_at: "2026-12-15T10:00:00.000Z",
      },
      {
        provider: "codex",
        sessions_30d: 1,
        sessions_scanned: 1,
        last_active_at: "2026-12-15T11:01:00.000Z",
      },
      {
        provider: "antigravity",
        sessions_30d: 1,
        sessions_scanned: 1,
        last_active_at: "2026-12-16T09:00:00.000Z",
      },
    ]);

    // Recent sessions have ~-relative cwds and redacted titles
    expect(manifest.recent_sessions).toHaveLength(3);
    expect(manifest.recent_sessions[0]?.provider).toBe("antigravity");
    expect(manifest.recent_sessions[0]?.cwd).toBe("~/projects/alpha-api");
    const claudeSession = manifest.recent_sessions.find((s) => s.provider === "claude");
    expect(claudeSession?.title).not.toContain("ghp_secretToken");
    expect(claudeSession?.title).toContain("[redacted]");

    // Projects contains alpha-api with 3 sessions, sanitized remote, stack hints, redacted README & commit
    expect(manifest.projects).toHaveLength(1);
    const proj = manifest.projects[0]!;
    expect(proj.slug).toBe("alpha-api");
    expect(proj.auto_sync_eligible).toBe(true);
    expect(proj.session_count_30d).toBe(3);
    expect(proj.git_remote).toBe("github.com/uno-hq/alpha-api");
    expect(proj.stack_hints).toEqual(["docker", "go"]);
    expect(proj.recent_commits).toHaveLength(1);
    expect(proj.recent_commits[0]?.subject).not.toContain("mySecretTokenValue");
    expect(proj.readme_excerpt).not.toContain("sk-ant-api03");
    expect(proj.readme_excerpt).toContain("[redacted]");

    // Serialized payload NEVER leaks any secret value and stays under 64 KB
    const serialized = JSON.stringify(manifest);
    expect(serialized).not.toContain("SUPER_SECRET_SHOULD_NEVER_APPEAR");
    expect(serialized).not.toContain("PRIVATE_PEM_SECRET_DO_NOT_READ");
    expect(serialized).not.toContain("topsecretpassword");
    expect(serialized).not.toContain("CLAUDE_SECRET_NEVER_READ");
    expect(serialized).not.toContain("CODEX_SECRET");
    expect(serialized).not.toContain("NEVER_READ");
    expect(manifest.scan_audit.payload_bytes).toBeLessThanOrEqual(64 * 1024);
    expect(manifest.scan_audit.payload_bytes).toBe(Buffer.byteLength(serialized, "utf8"));
    expect(manifest.scan_audit.sensitive_files_skipped).toBeGreaterThanOrEqual(6);
    expect(manifest.scan_audit.secrets_redacted_count).toBeGreaterThanOrEqual(3);
    expect(manifest.scan_audit.project_dirs_inspected).toBe(1);
    expect(manifest.scan_audit.session_files_peeked).toBeGreaterThanOrEqual(4);
  });

  it("enforces explicit consent: true on POST /api/manager/onboarding/scan", async () => {
    const denied = await handleOnboardingScanPayload(
      { consent: false },
      { environmentId: "env-1", environmentLabel: "Mac" },
    );
    expect(denied.status).toBe(400);
    expect(denied.body).toEqual({
      code: "CONSENT_REQUIRED",
      error: "Explicit consent (consent: true) is required before scanning workspace metadata.",
    });

    const emptyHome = await fsp.mkdtemp(path.join(os.tmpdir(), "onb-scan-empty-"));
    tempDirs.push(emptyHome);
    const allowed = await handleOnboardingScanPayload(
      { consent: true, include_cli_history: false, include_projects: false },
      { environmentId: "env-1", environmentLabel: "Mac", homeDir: emptyHome, env: {} },
    );
    expect(allowed.status).toBe(200);
    if ("schema_version" in allowed.body) {
      expect(allowed.body.schema_version).toBe(1);
      expect(allowed.body.projects).toEqual([]);
      expect(allowed.body.recent_sessions).toEqual([]);
    } else {
      throw new Error("Expected OnboardingScanManifestV1");
    }
  });

  it("honors both canonical (include_*) and legacy (read_cli_history/scan_projects) consent flags", async () => {
    const fakeHome = await fsp.mkdtemp(path.join(os.tmpdir(), "onb-scan-consent-"));
    tempDirs.push(fakeHome);

    const repoDir = path.join(fakeHome, "projects", "beta-app");
    await fsp.mkdir(repoDir, { recursive: true });
    await fsp.writeFile(path.join(repoDir, "README.md"), "# Beta App\n");
    await fsp.writeFile(path.join(repoDir, "package.json"), '{"name":"beta-app"}\n');
    initGitRepo(repoDir, "https://github.com/uno-hq/beta-app.git", "feat: init beta-app");

    const claudeDir = path.join(fakeHome, ".claude", "projects", "-beta-app");
    await fsp.mkdir(claudeDir, { recursive: true });
    const claudeUuid = "44444444-2222-4333-8444-555555555555";
    await fsp.writeFile(
      path.join(claudeDir, `${claudeUuid}.jsonl`),
      `${JSON.stringify({
        type: "user",
        sessionId: claudeUuid,
        uuid: "u-1",
        cwd: repoDir,
        timestamp: new Date().toISOString(),
        message: { role: "user", content: "Inspect beta-app consent flags" },
      })}\n`,
    );

    const canonicalNoHistory = await handleOnboardingScanPayload(
      { consent: true, include_cli_history: false, include_projects: true },
      { environmentId: "env-1", environmentLabel: "Mac", homeDir: fakeHome, env: {} },
    );
    expect(canonicalNoHistory.status).toBe(200);
    if (!("schema_version" in canonicalNoHistory.body)) {
      throw new Error("Expected OnboardingScanManifestV1");
    }
    expect(canonicalNoHistory.body.recent_sessions).toEqual([]);
    expect(canonicalNoHistory.body.projects.map((p) => p.slug)).toEqual(["beta-app"]);

    const legacyNoHistory = await handleOnboardingScanPayload(
      { consent: true, read_cli_history: false, scan_projects: true },
      { environmentId: "env-1", environmentLabel: "Mac", homeDir: fakeHome, env: {} },
    );
    expect(legacyNoHistory.status).toBe(200);
    if (!("schema_version" in legacyNoHistory.body)) {
      throw new Error("Expected OnboardingScanManifestV1");
    }
    expect(legacyNoHistory.body.recent_sessions).toEqual([]);
    expect(legacyNoHistory.body.projects.map((p) => p.slug)).toEqual(["beta-app"]);

    const legacyNoProjects = await handleOnboardingScanPayload(
      { consent: true, read_cli_history: true, scan_projects: false },
      { environmentId: "env-1", environmentLabel: "Mac", homeDir: fakeHome, env: {} },
    );
    expect(legacyNoProjects.status).toBe(200);
    if (!("schema_version" in legacyNoProjects.body)) {
      throw new Error("Expected OnboardingScanManifestV1");
    }
    expect(legacyNoProjects.body.recent_sessions).toHaveLength(1);
    expect(legacyNoProjects.body.projects).toEqual([]);
  });
});
