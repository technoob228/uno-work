import { describe, expect, it } from "vitest";

import {
  createSecretRedactor,
  isSensitiveFileName,
  redactOnboardingText,
  sanitizeGitRemote,
} from "./secretRedactor.ts";

describe("secretRedactor", () => {
  it("strips API keys, GitHub tokens, Slack tokens, Google keys, JWTs, Bearer, URL auth, and key=value passwords", () => {
    const jwt =
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
    const sample = [
      "Anthropic sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456",
      "GitHub ghp_1234567890abcdefghijklmnopqrstuvwx",
      "Slack xoxb-1234567890-abcdefghijk",
      "Google AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz123456",
      "URL https://admin:supersecret99@github.com/org/repo.git",
      `Auth Bearer superSecretBearerTokenValue1234567890`,
      `JWT ${jwt}`,
      "password=MySuperSecretPassword123",
    ].join(" | ");

    const { text, redactedCount } = redactOnboardingText(sample);
    expect(redactedCount).toBeGreaterThanOrEqual(8);
    expect(text).not.toContain("sk-ant-");
    expect(text).not.toContain("ghp_123456");
    expect(text).not.toContain("xoxb-123456");
    expect(text).not.toContain("AIzaSy");
    expect(text).not.toContain("supersecret99");
    expect(text).not.toContain("superSecretBearerTokenValue");
    expect(text).not.toContain("dozjgNryP4J3");
    expect(text).not.toContain("MySuperSecretPassword123");
    expect(text).toContain("https://[redacted]@github.com/org/repo.git");
  });

  it("masks settings by their name, whatever the value looks like", () => {
    for (const line of [
      "DB_PASSWORD=hunter2",
      "export MYSQL_ROOT_PASSWORD='qwerty 1'",
      "POSTGRES_PWD=abc",
      "SMTP_PASS=mail1",
      "APP_SECRET=short",
      "BOT_TOKEN: tiny1",
      "STRIPE_API_KEY=k1",
      "AWS_SECRET_ACCESS_KEY=abc/def",
      "ENCRYPTION_KEY=0000",
      "SENTRY_DSN=x://y",
      '"password": "hunter22"',
      '"db_password": "hunter22"',
      '"clientSecret": "hunter22"',
      "spring.datasource.password=hunter22",
    ]) {
      const { text, redactedCount } = redactOnboardingText(line);
      expect([line, text.includes("[redacted]"), redactedCount]).toEqual([line, true, 1]);
      expect(text).not.toMatch(/hunter|qwerty|abc|mail1|short|tiny1|k1|0000|x:\/\/y/);
    }
  });

  it("masks a private key that was cut off before its end", () => {
    const { text } = redactOnboardingText(
      "a\n-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1r\nZXktdjEAAA\n",
    );
    expect(text).toBe("a\n[redacted]");
  });

  it("leaves names that only look alike", () => {
    for (const line of [
      "STORAGE_KEY=theme",
      "MAX_TOKENS=4096",
      "PASSWORD_MIN_LENGTH=8",
      "TOKEN_LIMIT: 100",
      "KEYBOARD_LAYOUT=us",
      "passwordless: true",
      "the password: ask Ann",
    ]) {
      expect(redactOnboardingText(line)).toEqual({ text: line, redactedCount: 0 });
    }
  });

  it("leaves normal technical prose, UUIDs, and git SHAs intact", () => {
    const clean =
      "Fix onboarding scan for commit 92d17585602a1b2c3d4e5f6a7b8c9d0e1f2a3b4c in 11111111-2222-4333-8444-555555555555";
    const { text, redactedCount } = redactOnboardingText(clean);
    expect(text).toBe(clean);
    expect(redactedCount).toBe(0);
  });

  it("accumulates total redaction counts across calls", () => {
    const redactor = createSecretRedactor();
    redactor.redact("token sk-proj-abcdefghijklmnopqrstuvwxyz123456");
    redactor.redact("clean commit message");
    redactor.redact("key ghp_abcdefghijklmnopqrstuvwxyz1234567890");
    expect(redactor.count).toBe(2);
  });

  it("sanitizes git remote URLs to host/org/repo without tokens or passwords", () => {
    expect(sanitizeGitRemote("https://ghp_secret123@github.com/uno-hq/fishcode.git")).toBe(
      "github.com/uno-hq/fishcode",
    );
    expect(sanitizeGitRemote("git@github.com:uno-hq/uno-work-app.git")).toBe(
      "github.com/uno-hq/uno-work-app",
    );
    expect(sanitizeGitRemote("ssh://git@gitlab.com:22/team/sub/repo.git")).toBe(
      "gitlab.com/team/sub/repo",
    );
    expect(sanitizeGitRemote("not a url")).toBeNull();
  });

  it("identifies sensitive filenames accurately", () => {
    expect(isSensitiveFileName(".env")).toBe(true);
    expect(isSensitiveFileName(".env.production")).toBe(true);
    expect(isSensitiveFileName("id_ed25519")).toBe(true);
    expect(isSensitiveFileName("server.pem")).toBe(true);
    expect(isSensitiveFileName("private.key")).toBe(true);
    expect(isSensitiveFileName("servers_users_batch2.csv")).toBe(true);
    expect(isSensitiveFileName("auth.json")).toBe(true);
    expect(isSensitiveFileName("README.md")).toBe(false);
    expect(isSensitiveFileName("package.json")).toBe(false);
  });
});
