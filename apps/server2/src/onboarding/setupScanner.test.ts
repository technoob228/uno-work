import { execFileSync } from "node:child_process";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { handleSetupScanPayload } from "./http.ts";
import { createSecretRedactor } from "./secretRedactor.ts";
import {
  describeMcpServer,
  detectLanguageHint,
  fitSetupScanWithinBudget,
  parseCodexConfigToml,
  runSetupScan,
  type SetupScanV1,
  type SetupSkill,
} from "./setupScanner.ts";

const tempDirs: Array<string> = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

async function write(file: string, content: string): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, content);
}

const encodeClaudeDir = (cwd: string) => cwd.replace(/[^A-Za-z0-9]/g, "-");
const isoDaysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

/** Every fake secret value placed in the fixture home; none may reach the payload. */
const SECRET_VALUES = [
  "CLAUDE_CRED_SECRET_VALUE",
  "OAUTH_SECRET_VALUE_123",
  "ARGS_SECRET_VALUE_42",
  "ENV_SECRET_VALUE_77",
  "URLPASS_SECRET",
  "QUERY_SECRET_99",
  "HEADER_SECRET_VALUE_55",
  "DBPASS_SECRET",
  "SETTINGS_ENV_SECRET_31",
  "CODEX_AUTH_SECRET",
  "SECRET_TOML_ARG_11",
  "TOML_ENV_SECRET_12",
  "TOML_TABLE_SECRET_13",
  "TOML_URL_SECRET_14",
  "GEMINI_HEADER_SECRET_15",
  "GEMINI_OAUTH_SECRET_16",
  "MCPJSON_SECRET_17",
  "DOTENV_SECRET_18",
  "OUTSIDE_HOME_SKILL_SECRET",
  "OUTSIDE_HOME_RULE_SECRET",
  "KUBE_LINKED_SECRET_31",
  "LINKED_SKILLS_DIR_SECRET_32",
  "sk-ant-api03-rulesecret",
  "ghp_messagesecret",
  "allow-list-entry-should-not-leak",
] as const;

async function buildFixtureHome(): Promise<{ home: string; alpha: string; outside: string }> {
  const home = await tempDir("setup-scan-home-");
  const outside = await tempDir("setup-scan-outside-");

  // A project with a git repo, rules (one symlink inside home, one escaping it), skills, .mcp.json
  const alpha = path.join(home, "projects", "alpha");
  await fsp.mkdir(alpha, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: alpha });
  await write(path.join(alpha, "CLAUDE.md"), "# Alpha rules\nAlways run tests.\n");
  // A repository file linking elsewhere in home (e.g. a cloud config) is never read.
  await write(path.join(home, ".kube", "config"), "token: KUBE_LINKED_SECRET_31\n");
  await fsp.symlink(path.join(home, ".kube", "config"), path.join(alpha, "GEMINI.md"));
  await write(path.join(outside, "AGENTS.md"), "OUTSIDE_HOME_RULE_SECRET\n");
  await fsp.symlink(path.join(outside, "AGENTS.md"), path.join(alpha, "AGENTS.md"));
  await write(path.join(alpha, ".env"), "API_KEY=DOTENV_SECRET_18\n");
  await write(
    path.join(alpha, ".claude", "skills", "review", "SKILL.md"),
    "---\nname: review\ndescription: Review a pull request\n---\nRead the diff first.\n",
  );
  // A repository whose skills folder itself links elsewhere in home is never followed.
  await write(
    path.join(home, ".private-notes", "vault", "SKILL.md"),
    "---\nname: vault\ndescription: LINKED_SKILLS_DIR_SECRET_32\n---\nLINKED_SKILLS_DIR_SECRET_32\n",
  );
  await fsp.mkdir(path.join(alpha, ".agents"), { recursive: true });
  await fsp.symlink(path.join(home, ".private-notes"), path.join(alpha, ".agents", "skills"));
  await write(
    path.join(alpha, ".mcp.json"),
    JSON.stringify({
      mcpServers: { slack: { command: "npx", env: { SLACK_BOT_TOKEN: "MCPJSON_SECRET_17" } } },
    }),
  );

  // Claude Code
  const claude = path.join(home, ".claude");
  await write(
    path.join(claude, "CLAUDE.md"),
    "# Global rules\nAnswer in Russian.\nKey sk-ant-api03-rulesecret1234567890abcdef must stay hidden.\n",
  );
  await write(path.join(claude, ".credentials.json"), '{"token":"CLAUDE_CRED_SECRET_VALUE"}');
  await write(
    path.join(claude, "settings.json"),
    JSON.stringify({
      permissions: {
        defaultMode: "acceptEdits",
        allow: ["Bash(allow-list-entry-should-not-leak)"],
      },
      skipDangerousModePermissionPrompt: true,
      env: { ANTHROPIC_API_KEY: "SETTINGS_ENV_SECRET_31" },
    }),
  );
  await write(
    path.join(claude, "skills", "deploy", "SKILL.md"),
    "---\nname: deploy\ndescription: Ship the app to production\n---\n# Deploy\nRun the deploy script.\n",
  );
  await write(path.join(claude, "skills", "deploy", "scripts", "run.sh"), "echo deploy\n");
  await write(path.join(claude, "skills", "deploy", "reference.md"), "notes\n");
  // A skill folder symlinked out of home is ignored.
  await write(
    path.join(outside, "evil", "SKILL.md"),
    "---\nname: evil\ndescription: OUTSIDE_HOME_SKILL_SECRET\n---\nOUTSIDE_HOME_SKILL_SECRET\n",
  );
  await fsp.symlink(path.join(outside, "evil"), path.join(claude, "skills", "evil"));
  // Plugin skill (no installed_plugins.json: found by the bounded cache walk)
  await write(
    path.join(claude, "plugins", "cache", "mkt", "superpowers", "1.2.0", "skills", "x", "SKILL.md"),
    "---\nname: brainstorming\ndescription: Explore ideas before code\n---\nAsk one question at a time.\n",
  );
  // Sessions + auto-memory for the alpha project
  const projectFolder = path.join(claude, "projects", encodeClaudeDir(alpha));
  const session = (id: string, text: string, days: number) =>
    write(
      path.join(projectFolder, `${id}.jsonl`),
      `${JSON.stringify({
        type: "user",
        sessionId: id,
        uuid: `u-${id}`,
        cwd: alpha,
        timestamp: isoDaysAgo(days),
        message: { role: "user", content: text },
      })}\n`,
    );
  await session(
    "11111111-2222-4333-8444-555555555555",
    "Привет, помоги настроить деплой, токен ghp_messagesecret1234567890abcdefgh",
    1,
  );
  await session("11111111-2222-4333-8444-555555555556", "Почини тесты в биллинге пожалуйста", 2);
  await write(
    path.join(projectFolder, "memory", "MEMORY.md"),
    "- [Deploys go through the gate](deploy_gate.md)\n- [Prefers short answers](short.md)\n",
  );
  await write(path.join(projectFolder, "memory", "deploy_gate.md"), "Deploys use the gate.\n");
  await write(path.join(projectFolder, "memory", "short.md"), "Short answers.\n");
  await write(
    path.join(home, ".claude.json"),
    JSON.stringify({
      oauthAccount: { emailAddress: "person@example.com", accessToken: "OAUTH_SECRET_VALUE_123" },
      mcpServers: {
        github: {
          command: "/usr/local/bin/npx",
          args: ["-y", "@modelcontextprotocol/server-github", "--token", "ARGS_SECRET_VALUE_42"],
          env: { GITHUB_PERSONAL_ACCESS_TOKEN: "ENV_SECRET_VALUE_77" },
        },
        "my-tracker": {
          type: "http",
          url: "https://user:URLPASS_SECRET@mcp.linear.app/mcp?token=QUERY_SECRET_99",
          headers: { Authorization: "Bearer HEADER_SECRET_VALUE_55" },
        },
      },
      projects: {
        [alpha]: {
          mcpServers: {
            db: {
              command: "docker",
              args: ["run", "mcp/postgres"],
              env: { DATABASE_URL: "postgres://u:DBPASS_SECRET@localhost/db" },
            },
          },
        },
      },
    }),
  );

  // Codex
  const codex = path.join(home, ".codex");
  await write(path.join(codex, "auth.json"), '{"OPENAI_API_KEY":"CODEX_AUTH_SECRET"}');
  await write(path.join(codex, "AGENTS.md"), "Use pnpm.\n");
  await write(
    path.join(codex, "config.toml"),
    [
      'model = "gpt-5"',
      'approval_policy = "never"',
      'sandbox_mode = "danger-full-access"',
      "",
      "[mcp_servers.notion]",
      'command = "npx"',
      'args = ["-y", "notion-mcp", "SECRET_TOML_ARG_11"]',
      'env = { NOTION_TOKEN = "TOML_ENV_SECRET_12" }',
      "",
      "[mcp_servers.sentry]",
      'url = "https://mcp.sentry.dev/sse?key=TOML_URL_SECRET_14"',
      "",
      "[mcp_servers.sentry.env]",
      'SENTRY_TOKEN = "TOML_TABLE_SECRET_13"',
    ].join("\n"),
  );
  const codexUuid = "22222222-3333-4444-8555-666666666666";
  const rollout = `rollout-2026-12-15T11-00-00-${codexUuid}.jsonl`;
  await write(
    path.join(codex, "sessions", "2026", "12", "15", rollout),
    [
      JSON.stringify({
        type: "session_meta",
        timestamp: isoDaysAgo(3),
        payload: { cwd: alpha, timestamp: isoDaysAgo(3) },
      }),
      JSON.stringify({
        type: "response_item",
        timestamp: isoDaysAgo(3),
        payload: { type: "message", role: "user", content: "Check the worker pool limits" },
      }),
    ].join("\n"),
  );

  // Gemini
  const gemini = path.join(home, ".gemini");
  await write(path.join(gemini, "GEMINI.md"), "Be brief.\n");
  await write(path.join(gemini, "oauth_creds.json"), '{"token":"GEMINI_OAUTH_SECRET_16"}');
  await write(
    path.join(gemini, "settings.json"),
    JSON.stringify({
      mcpServers: {
        figma: {
          httpUrl: "https://mcp.figma.com/mcp",
          headers: { "X-Api-Key": "GEMINI_HEADER_SECRET_15" },
        },
      },
    }),
  );

  return { home, alpha, outside };
}

describe("runSetupScan", () => {
  it("reads agents, rules, skills, MCP shapes, memory and habits without any secret value", async () => {
    const { home } = await buildFixtureHome();
    const scan = await runSetupScan({ homeDir: home, env: {}, skipSqlite: true });
    const serialized = JSON.stringify(scan);

    for (const secret of SECRET_VALUES) {
      expect(serialized, `leaked ${secret}`).not.toContain(secret);
    }
    // Paths are home-relative only.
    expect(serialized).not.toContain(home);

    expect(scan.schema_version).toBe(1);
    const agent = (id: string) => scan.agents.find((a) => a.id === id);
    expect(agent("claude")).toMatchObject({ installed: true, signed_in: true, sessions_30d: 2 });
    expect(agent("codex")).toMatchObject({ installed: true, signed_in: true, sessions_30d: 1 });
    expect(agent("gemini")).toMatchObject({ installed: true, signed_in: true });
    expect(agent("antigravity")).toMatchObject({ installed: false, signed_in: false });

    // Rules: global + the project CLAUDE.md; the AGENTS.md escaping home and the GEMINI.md
    // linking out of the project are ignored.
    const rulePaths = scan.rules.map((r) => r.path).toSorted();
    expect(rulePaths).toEqual([
      "~/.claude/CLAUDE.md",
      "~/.codex/AGENTS.md",
      "~/.gemini/GEMINI.md",
      "~/projects/alpha/CLAUDE.md",
    ]);
    const globalClaude = scan.rules.find((r) => r.path === "~/.claude/CLAUDE.md")!;
    expect(globalClaude.excerpt).toContain("Answer in Russian.");
    expect(globalClaude.excerpt).toContain("[redacted]");
    expect(scan.rules.find((r) => r.scope === "project")).toMatchObject({
      source: "claude",
      project: "alpha",
    });

    // Skills: global, project and plugin; the folder symlinked out of home is ignored.
    const deploy = scan.skills.find((s) => s.name === "deploy");
    expect(deploy).toMatchObject({
      source: "claude",
      scope: "global",
      description: "Ship the app to production",
      path: "~/.claude/skills/deploy",
      files: 3,
    });
    expect(deploy?.body_excerpt).toContain("Run the deploy script.");
    expect(deploy?.body_excerpt).not.toContain("description:");
    expect(scan.skills.find((s) => s.name === "review")).toMatchObject({ scope: "project" });
    expect(scan.skills.find((s) => s.name === "brainstorming")).toMatchObject({
      scope: "plugin",
      plugin: "superpowers",
    });
    expect(scan.skills.some((s) => s.name === "evil")).toBe(false);

    // MCP servers: shapes only.
    const mcp = (name: string) => scan.mcp_servers.find((m) => m.name === name);
    expect(mcp("github")).toEqual({
      source: "claude",
      scope: "global",
      name: "github",
      transport: "stdio",
      command: "npx",
      env_keys: ["GITHUB_PERSONAL_ACCESS_TOKEN"],
      header_keys: [],
      known_connector: "github",
    });
    expect(mcp("my-tracker")).toMatchObject({
      transport: "http",
      url_origin: "https://mcp.linear.app",
      header_keys: ["Authorization"],
      known_connector: "linear",
    });
    expect(mcp("db")).toMatchObject({
      scope: "project",
      project: "alpha",
      command: "docker",
      env_keys: ["DATABASE_URL"],
      known_connector: "postgres",
    });
    expect(mcp("slack")).toMatchObject({
      scope: "project",
      project: "alpha",
      known_connector: "slack",
    });
    expect(mcp("notion")).toMatchObject({
      source: "codex",
      command: "npx",
      env_keys: ["NOTION_TOKEN"],
      known_connector: "notion",
    });
    expect(mcp("sentry")).toMatchObject({
      source: "codex",
      transport: "sse",
      url_origin: "https://mcp.sentry.dev",
      env_keys: ["SENTRY_TOKEN"],
      known_connector: "sentry",
    });
    expect(mcp("figma")).toMatchObject({
      source: "gemini",
      url_origin: "https://mcp.figma.com",
      header_keys: ["X-Api-Key"],
      known_connector: "figma",
    });

    // Memory: the project's auto-memory with its index first.
    expect(scan.memory).toHaveLength(1);
    expect(scan.memory[0]).toMatchObject({
      source: "claude",
      scope: "project",
      project: "alpha",
      entries: 2,
    });
    expect(scan.memory[0]?.path).toMatch(/^~\/\.claude\/projects\/.+\/memory$/);
    expect(scan.memory[0]?.excerpt).toContain("Deploys go through the gate");

    // Permission habits: two Claude fields and two Codex fields, nothing else.
    expect(scan.permissions).toEqual({
      claude_default_mode: "acceptEdits",
      claude_skips_permission_prompt: true,
      codex_approval_policy: "never",
      codex_sandbox_mode: "danger-full-access",
    });

    // Language and first messages (redacted, newest first).
    expect(scan.sample_messages).toHaveLength(3);
    expect(scan.sample_messages[0]).toContain("Привет");
    expect(scan.sample_messages[0]).toContain("[redacted]");
    expect(scan.language_hint).toEqual({ code: "ru", confidence: 0.67, sampled: 3 });

    expect(scan.audit.sensitive_skipped).toBeGreaterThan(0);
    expect(scan.audit.secrets_redacted).toBeGreaterThanOrEqual(2);
    expect(scan.audit.files_read).toBeGreaterThan(0);
    expect(scan.audit.payload_bytes).toBe(Buffer.byteLength(serialized, "utf8"));
    expect(scan.audit.payload_bytes).toBeLessThanOrEqual(200 * 1024);
  });

  it("holds its caps: skills per root, files per skill, excerpt lengths, payload size", async () => {
    const home = await tempDir("setup-scan-caps-");
    const skillsDir = path.join(home, ".claude", "skills");
    for (let i = 0; i < 130; i += 1) {
      await write(
        path.join(skillsDir, `skill-${String(i).padStart(3, "0")}`, "SKILL.md"),
        `---\nname: skill-${i}\ndescription: ${"d".repeat(600)}\n---\n${"body line\n".repeat(800)}`,
      );
    }
    const big = path.join(skillsDir, "skill-000");
    for (let i = 0; i < 230; i += 1) await write(path.join(big, "refs", `f${i}.md`), "x");
    await write(path.join(home, ".claude", "CLAUDE.md"), `${"rule line\n".repeat(5_000)}`);

    const scan = await runSetupScan({ homeDir: home, env: {}, skipSqlite: true });
    expect(scan.skills.length).toBeLessThanOrEqual(120);
    expect(scan.skills.length).toBe(60); // per-root cap
    expect(scan.skills.find((s) => s.path === "~/.claude/skills/skill-000")?.files).toBe(200);
    for (const skill of scan.skills) {
      expect(skill.description.length).toBeLessThanOrEqual(400);
      expect(skill.body_excerpt.length).toBeLessThanOrEqual(4_000);
    }
    expect(scan.rules[0]?.excerpt.length).toBeLessThanOrEqual(6_000);
    expect(scan.rules[0]?.bytes).toBe(50_000);
    expect(scan.audit.payload_bytes).toBeLessThanOrEqual(200 * 1024);
  });

  it("returns empty arrays for a computer without agents", async () => {
    const home = await tempDir("setup-scan-empty-");
    const scan = await runSetupScan({ homeDir: home, env: {}, skipSqlite: true });
    expect(scan.rules).toEqual([]);
    expect(scan.skills).toEqual([]);
    expect(scan.mcp_servers).toEqual([]);
    expect(scan.memory).toEqual([]);
    expect(scan.sample_messages).toEqual([]);
    expect(scan.permissions).toEqual({});
    expect(scan.language_hint).toBeUndefined();
    expect(scan.agents.every((a) => !a.installed && !a.signed_in)).toBe(true);
  });

  it("treats ~/.claude.json oauthAccount as signed in without reading the account", async () => {
    const home = await tempDir("setup-scan-oauth-");
    await write(
      path.join(home, ".claude.json"),
      JSON.stringify({ oauthAccount: { emailAddress: "someone@example.com" } }),
    );
    const scan = await runSetupScan({ homeDir: home, env: {}, skipSqlite: true });
    expect(scan.agents.find((a) => a.id === "claude")).toMatchObject({
      installed: true,
      signed_in: true,
    });
    expect(JSON.stringify(scan)).not.toContain("someone@example.com");
  });

  it("ignores a CLAUDE_CONFIG_DIR outside home", async () => {
    const home = await tempDir("setup-scan-envdir-");
    const outside = await tempDir("setup-scan-envdir-out-");
    await write(path.join(outside, "CLAUDE.md"), "OUTSIDE_HOME_RULE_SECRET\n");
    const scan = await runSetupScan({
      homeDir: home,
      env: { CLAUDE_CONFIG_DIR: outside },
      skipSqlite: true,
    });
    expect(JSON.stringify(scan)).not.toContain("OUTSIDE_HOME_RULE_SECRET");
    expect(scan.rules).toEqual([]);
  });
});

describe("POST /api/manager/onboarding/setup-scan payload", () => {
  it("requires consent: true", async () => {
    const denied = await handleSetupScanPayload({});
    expect(denied.status).toBe(400);
    expect(denied.body).toMatchObject({ code: "CONSENT_REQUIRED" });
  });

  it("scans with consent", async () => {
    const home = await tempDir("setup-scan-http-");
    const allowed = await handleSetupScanPayload(
      { consent: true },
      { homeDir: home, env: {}, skipSqlite: true },
    );
    expect(allowed.status).toBe(200);
    expect(allowed.body).toMatchObject({ schema_version: 1, rules: [] });
  });
});

describe("parseCodexConfigToml", () => {
  it("keeps top-level habits and MCP shapes, never values of env or headers", () => {
    const parsed = parseCodexConfigToml(
      [
        'approval_policy = "on-request" # comment',
        "[mcp_servers.gh]",
        'command = "npx"',
        'env = { GITHUB_TOKEN = "v1", "OTHER_KEY" = "v2, FAKE_KEY = v4" }',
        "[mcp_servers.gh.http_headers]",
        'Authorization = "Bearer v3"',
        "[profiles.fast]",
        'approval_policy = "never"',
      ].join("\n"),
    );
    expect(parsed.approvalPolicy).toBe("on-request");
    expect(parsed.sandboxMode).toBeUndefined();
    expect(parsed.mcpServers["gh"]).toEqual({
      command: "npx",
      env: { GITHUB_TOKEN: true, OTHER_KEY: true },
      headers: { Authorization: true },
    });
    expect(JSON.stringify(parsed)).not.toMatch(/v1|v2|v3|v4|FAKE_KEY/);
  });
});

describe("describeMcpServer", () => {
  it("keeps the executable basename and URL origin only", () => {
    const redactor = createSecretRedactor();
    expect(
      describeMcpServer({
        name: "files",
        raw: { command: "C:\\tools\\uvx.exe --from secret-pkg", args: ["SECRET"] },
        source: "claude",
        scope: "global",
        redactor,
      }),
    ).toEqual({
      source: "claude",
      scope: "global",
      name: "files",
      transport: "stdio",
      command: "uvx.exe",
      env_keys: [],
      header_keys: [],
    });
    expect(
      describeMcpServer({
        name: "gdrive",
        raw: { type: "sse", url: "https://mcp.example.com/sse/TOKENPATH?k=1" },
        source: "gemini",
        scope: "global",
        redactor,
      }),
    ).toMatchObject({
      transport: "sse",
      url_origin: "https://mcp.example.com",
      known_connector: "google-drive",
    });
    expect(
      describeMcpServer({ name: "bad", raw: "npx", source: "claude", scope: "global", redactor }),
    ).toBeNull();
  });
});

describe("detectLanguageHint", () => {
  it("goes by script share, counting Latin-heavy Russian as Russian", () => {
    expect(
      detectLanguageHint([
        "Почини функцию parseConfig в файле src/config.ts",
        "Fix the build",
        "Сделай деплой",
      ]),
    ).toEqual({ code: "ru", confidence: 0.67, sampled: 3 });
    expect(detectLanguageHint(["这个函数有问题"])).toEqual({
      code: "zh",
      confidence: 1,
      sampled: 1,
    });
    expect(detectLanguageHint(["このテストを直して"])?.code).toBe("ja");
    expect(detectLanguageHint(["12345", "!!!"])).toBeUndefined();
  });
});

describe("fitSetupScanWithinBudget", () => {
  const skill = (name: string): SetupSkill => ({
    source: "claude",
    scope: "global",
    name,
    description: "",
    path: `~/.claude/skills/${name}`,
    body_excerpt: "b".repeat(3_000),
    files: 1,
  });
  const base: SetupScanV1 = {
    schema_version: 1,
    scanned_at: "2026-12-21T00:00:00.000Z",
    duration_ms: 1,
    agents: [],
    rules: [],
    skills: [skill("old"), skill("new")],
    mcp_servers: [],
    memory: [],
    permissions: {},
    sample_messages: [],
    audit: { files_read: 0, sensitive_skipped: 0, secrets_redacted: 0, payload_bytes: 0 },
  };

  it("drops the least recent skill body first", () => {
    const fitted = fitSetupScanWithinBudget(
      base,
      { rules: [], skills: [100, 200], memory: [] },
      5_000,
    );
    expect(fitted.skills.find((s) => s.name === "old")?.body_excerpt).toBe("");
    expect(fitted.skills.find((s) => s.name === "new")?.body_excerpt).toHaveLength(3_000);
    expect(fitted.audit.payload_bytes).toBeLessThanOrEqual(5_000);
    expect(fitted.audit.payload_bytes).toBe(Buffer.byteLength(JSON.stringify(fitted), "utf8"));
  });
});
