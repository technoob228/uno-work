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

  it("masks what a command, a header or a note gives away", () => {
    for (const [line, kept] of [
      ["mysql -u root --password hunter2 shop", "mysql -u root --password [redacted] shop"],
      ["tool --password=x1", "tool --password=[redacted]"],
      ["tool --token 'a b' run", "tool --token [redacted] run"],
      ["tool --api-key k1 run", "tool --api-key [redacted] run"],
      ["mysql -uroot -phunter2 shop", "mysql -uroot -p[redacted] shop"],
      ["mysqldump -p'hunter 2' shop", "mysqldump -p[redacted] shop"],
      ["sshpass -p hunter2 ssh a@b", "sshpass -p [redacted] ssh a@b"],
      ["curl -u admin:hunter2 https://a.example", "curl -u admin:[redacted] https://a.example"],
      [
        "curl --user admin:hunter2 https://a.example",
        "curl --user admin:[redacted] https://a.example",
      ],
      ["Authorization: Basic YTpi", "Authorization: Basic [redacted]"],
      ['"authorization": "Token abc"', '"authorization": "Token [redacted]"'],
      ["X-Api-Key: abc", "X-Api-Key: [redacted]"],
      ["passphrase=opensesame", "passphrase=[redacted]"],
      ["passphrase: 'open sesame'", "passphrase: [redacted]"],
      ["password=abc", "password=[redacted]"],
      ["пароль: котик", "пароль: [redacted]"],
      ["Пароль от почты - котик1", "Пароль от почты - [redacted]"],
      ["токен = abc", "токен = [redacted]"],
      ["Ключ API: abc", "Ключ API: [redacted]"],
      ["кодовая фраза: «кот дом»", "кодовая фраза: [redacted]"],
      ['["--password", "hunter2"]', '["--password", [redacted]]'],
      ["mysql \\\n  -phunter2", "mysql \\\n  -p[redacted]"],
      ["redis://:hunter2@h/0", "redis://[redacted]@h/0"],
      ["пароль hunter2", "пароль [redacted]"],
      ["пароль\nhunter2", "пароль\n[redacted]"],
      ["логин/пароль: ann / кот", "логин/пароль: [redacted]"],
      ["| password | кот |", "| password | [redacted]|"],
      ['Authorization: Digest a="b", c="d"', "Authorization: Digest [redacted]"],
      ["Basic dXNlcjpwYXNz", "Basic [redacted]"],
    ] as const) {
      expect(redactOnboardingText(line).text).toBe(kept);
    }
  });

  it("masks a private key that was cut off before its end", () => {
    const { text } = redactOnboardingText(
      "a\n-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1r\nZXktdjEAAA\n",
    );
    expect(text).toBe("a\n[redacted]");
  });

  it("masks Stripe underscore keys, dotted tokens, sentence-final secrets, token fields, PGP blocks, and YAML block scalars", () => {
    const samples: ReadonlyArray<readonly [string, string]> = [
      [`Stripe key: sk_${"live"}_AbCdEfGhIjKlMnOpQrStUvWxYz`, "sk_live_"],
      [`Use sk_${"test"}_AbCdEf123456GhIjKl789012.`, "sk_test_"],
      [`Restricted rk_${"live"}_AbCdEf123456GhIjKl789012`, "rk_live_"],
      [`SG${"."}AbCdEf1234567890GhIjKl.MnOpQrStUvWxYz0123456789abcdef012345`, "SG."],
      [`MTIzNDU2Nzg5MDEyMzQ1Njc4${"."}GhIjKl.MnOpQrStUvWxYz0123456789abcdef`, "MTIzNDU2"],
      ["Here it is: AbCdEf123456GhIjKl789012MnOpQr34.", "AbCdEf123456"],
      ['{"user": "alice", "token": "my_live_tok_987654"}', "my_live_tok_987654"],
      ['const bot_token = "tok_9876543210abcdef";', "tok_9876543210abcdef"],
      [
        "-----BEGIN PGP PRIVATE KEY BLOCK-----\nVersion: GnuPG v2\n\nlQOYBGQShortLine123\n-----END PGP PRIVATE KEY BLOCK-----",
        "lQOYBGQShortLine123",
      ],
      ["password: |\n  MySuperSecret123\nnext: ok", "MySuperSecret123"],
    ];
    for (const [sample, forbidden] of samples) {
      const res = redactOnboardingText(sample);
      expect(res.redactedCount, sample).toBeGreaterThan(0);
      expect(res.text, sample).toContain("[redacted]");
      expect(res.text, sample).not.toContain(forbidden);
    }
    expect(redactOnboardingText("Here it is: AbCdEf123456GhIjKl789012MnOpQr34.").text).toBe(
      "Here it is: [redacted].",
    );
    expect(redactOnboardingText("password: |\n  MySuperSecret123\nnext: ok").text).toBe(
      "password: |\n[redacted]\nnext: ok",
    );
  });

  it("stays fast on long repeated inputs", () => {
    const start = performance.now();
    for (const sample of [
      "a".repeat(50_000),
      "password ".repeat(5_555),
      `-----BEGIN PRIVATE KEY BLOCK-----${"A".repeat(50_000)}`,
      `password: |\n${" ".repeat(20_000)}`,
    ]) {
      redactOnboardingText(sample);
    }
    expect(performance.now() - start).toBeLessThan(1_000);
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
      "mkdir -p src/app && cp -pr a b",
      "serve -p 8080:80 -u 1000:1000 web",
      "ssh -p 2222 a@b",
      "tool --password-file /run/x",
      "const token = readToken();",
      "Ключевая мысль: проще",
      "Пароль меняем раз в год",
      "Basic Authentication is on",
      "if (password == null) return",
      "| Password |\n| --- |",
      "password policy: 12 chars",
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

  it("masks provider tokens and bot passes split across line breaks while preserving following text", () => {
    const passA = `unomac_${"AbCdEfGhIjKlMnOpQrStUvWxYz01234567890123456"}`;
    const splitPass = `${passA.slice(0, 14)}\n${passA.slice(14, 30)}\n${passA.slice(30)}\nhello world`;
    const passRes = redactOnboardingText(splitPass);
    expect(passRes.text).toBe("[redacted]\nhello world");

    const splitPrefix = `${passA.slice(0, 3)}\n${passA.slice(3)}\nok`;
    expect(redactOnboardingText(splitPrefix).text).toBe("[redacted]\nok");

    const splitAnthropic = "sk-ant-api03-a1B2c3D4\ne5F6g7H8i9J0k1L2m3N4\nhello world";
    const antRes = redactOnboardingText(splitAnthropic);
    expect(antRes.text).not.toContain("a1B2c3D4");
    expect(antRes.text).not.toContain("e5F6g7H8");
    expect(antRes.text).toContain("hello world");

    const splitGh = "ghp_Ab12Cd34\nEf56Gh78Ij90Kl12Mn34Op56Qr78\ndone";
    const ghRes = redactOnboardingText(splitGh);
    expect(ghRes.text).not.toContain("Ef56Gh78");
    expect(ghRes.text).toContain("done");

    const splitJwt =
      "eyJhbGciOiJIUzI1NiJ9.\neyJzdWIiOiIxMjM0NTY3ODkwIn0.\ndozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U\nok";
    const jwtRes = redactOnboardingText(splitJwt);
    expect(jwtRes.text).not.toContain("dozjgNryP4J3");
    expect(jwtRes.text).toContain("ok");
  });
});
