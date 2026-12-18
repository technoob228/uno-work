import { describe, expect, it } from "vitest";

import {
  isReadOnlyShellCommand,
  redactSecrets,
  requiresActionConfirmation,
} from "./jarvisShellPolicy.ts";

describe("isReadOnlyShellCommand", () => {
  it("runs read-only project checks silently", () => {
    const project = "~/uno-project";
    for (const cmd of [
      "ls -la",
      "pwd",
      "git status",
      "git diff --stat",
      "git log -n 5 --oneline",
      "git -C ~/uno-project status && git branch --show-current",
      "ps aux | grep node",
      "lsof -i :3000",
      "which bun",
      "node -v",
      "curl -sI https://uno.place",
    ]) {
      expect(isReadOnlyShellCommand(cmd), cmd).toBe(true);
    }
    for (const cmd of [
      "rg 'SummonBar' apps/web/src",
      "cat README.md | head -n 20",
      "find apps/web -name '*.ts'",
      "grep -rn TODO apps/web/src",
    ]) {
      expect(isReadOnlyShellCommand(cmd, project), cmd).toBe(true);
    }
  });

  it("asks before reading the home folder, dotfiles, .env or keys", () => {
    for (const [cmd, cwd] of [
      ["grep -r KEY ~/uno-project", undefined],
      ["grep -r KEY .", undefined],
      ["rg API_KEY", undefined],
      ["cat README.md", undefined],
      ["find . -name '*.pem'", "~/uno-project"],
      ["cat ~/.zshrc", "~/uno-project"],
      ["cat .env", "~/uno-project"],
      ["cat config/.env.local", "~/uno-project"],
      ["head -n 5 ~/.ssh/id_ed25519", "~/uno-project"],
      ["cat /etc/hosts", "~/uno-project"],
      ["tail -f /Users/mikhail/Library/Logs/x.log", "~/uno-project"],
      ["rg token secrets.json", "~/uno-project"],
      ["ls | xargs cat", "~/uno-project"],
    ] as const) {
      expect(isReadOnlyShellCommand(cmd, cwd), `${cmd} @ ${cwd ?? "home"}`).toBe(false);
      expect(
        requiresActionConfirmation({ type: "run_shell", command: cmd, ...(cwd ? { cwd } : {}) }),
      ).toBe(true);
    }
  });

  it("still asks for anything mutating or injecting", () => {
    for (const cmd of [
      "rm -rf /tmp/foo",
      "sudo ls",
      "git push origin main",
      "git reset --hard HEAD~1",
      "git -c core.pager='touch /tmp/pwn' log",
      "curl -X POST https://example.com -d 'hello'",
      "ls; rm -rf /tmp/x",
      "echo $(whoami)",
      "ls > /tmp/out.txt",
      "find . -delete",
      "env",
      "printenv",
      "open https://example.com",
    ]) {
      expect(isReadOnlyShellCommand(cmd, "~/uno-project"), cmd).toBe(false);
    }
  });
});

describe("redactSecrets", () => {
  it("hides keys, tokens, passwords and private keys", () => {
    // Fake fixtures, split so secret scanners don't mistake the test for a leak.
    const keyBlock = (edge: string) => `-----${edge} OPENSSH ${"PRIVATE"} KEY-----`;
    const text = [
      `OPENROUTER_API_KEY=${"sk-or-v1-"}abcdef0123456789abcdef0123456789`,
      `export GITHUB_TOKEN='${"ghp_"}abcdefghijklmnopqrstuvwxyz0123456789'`,
      "password: hunter22",
      "Authorization: Bearer abcdefghijklmnop0123456789",
      "postgres://app:supersecret@db.local:5432/app",
      `${keyBlock("BEGIN")}\nb3BlbnNzaC1rZXktdjEAAAAA\n${keyBlock("END")}`,
      "normal line: git status clean, 3 files changed",
    ].join("\n");
    const out = redactSecrets(text);
    expect(out).not.toContain("sk-or-v1-abcdef");
    expect(out).not.toContain("ghp_abcdef");
    expect(out).not.toContain("hunter22");
    expect(out).not.toContain("abcdefghijklmnop0123456789");
    expect(out).not.toContain("supersecret");
    expect(out).not.toContain("b3BlbnNzaC1rZXktdjEAAAAA");
    expect(out).toContain("normal line: git status clean, 3 files changed");
  });
});
