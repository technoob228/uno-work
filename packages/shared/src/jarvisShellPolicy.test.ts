import { describe, expect, it } from "vitest";

import {
  hasUnsafeShellChars,
  isReadOnlyShellCommand,
  isSensitiveShellPath,
  parseReadOnlyShellCommand,
  redactSecrets,
  requiresActionConfirmation,
  shellCommandReadsPrivateFiles,
} from "./jarvisShellPolicy.ts";

describe("isReadOnlyShellCommand", () => {
  it("runs strictly allowlisted read-only project checks silently", () => {
    const project = "~/uno-project";
    for (const cmd of [
      "ls -la",
      "pwd",
      "git status",
      "git status -sb",
      "git diff --stat",
      "git log -n 5 --oneline",
      "git branch --show-current",
      "ps aux | grep node",
      "lsof -i :3000",
      "which bun",
      "node -v",
      "curl -sI https://uno.place",
      "uname -a",
      "hostname -s",
      "date -u +%Y-%m-%d",
      "gh auth status",
    ]) {
      expect(isReadOnlyShellCommand(cmd), cmd).toBe(true);
    }
    for (const cmd of [
      "rg 'SummonBar' apps/web/src",
      "cat README.md | head -n 20",
      "cat README.md | sort -u | uniq -c",
      "uniq README.md",
      "sort -rn README.md",
      "find apps/web -name '*.ts'",
      "grep -rn TODO apps/web/src",
      "git -C apps/web status",
      "git -C ~/uno-project status",
      "cat ~/uno-project/README.md",
      "git show HEAD:README.md",
      "git diff --stat main..HEAD -- apps/web",
    ]) {
      expect(isReadOnlyShellCommand(cmd, project), cmd).toBe(true);
    }
  });

  it("blocks file-writing arguments and flags on otherwise read-only commands", () => {
    const project = "~/uno-project";
    for (const cmd of [
      // uniq with 2 positional args writes the second file
      "uniq input.txt output.txt",
      "uniq -c input.txt output.txt",
      "uniq -- input.txt output.txt",
      // sort output flags (separate, attached, long, --compress-program, --files0-from)
      "sort -o output.txt input.txt",
      "sort -ooutput.txt input.txt",
      "sort --output=output.txt input.txt",
      "sort --output output.txt input.txt",
      "sort -ro output.txt input.txt",
      "sort --compress-program=sh input.txt",
      "sort --files0-from=input.txt",
      // git output / external command / no-index / mutating flags
      "git diff --output=patch.diff",
      "git diff --output patch.diff",
      "git log --output=log.txt",
      "git show --output=show.txt HEAD",
      "git diff --ext-diff",
      "git diff --no-index /etc/passwd /dev/null",
      "git -c core.pager='touch /tmp/pwn' log",
      "git --git-dir=/tmp/repo status",
      "git --work-tree=/tmp/repo status",
      "git branch new-branch",
      "git branch -D main",
      "git tag v1.0",
      "git tag -d v1.0",
      "git remote add evil https://example.com/repo.git",
      "git stash drop",
      "git grep -O vim foo",
      "git config --list",
      // find dangerous actions / symlink traversal
      "find . -delete",
      "find . -exec rm {} +",
      "find . -fprint out.txt",
      "find -L . -name '*.ts'",
      // rg / grep / jq / curl / tail / gh / system mutators
      "rg --pre sh foo apps/web",
      "rg -L foo apps/web",
      "rg --hidden foo apps/web",
      "grep -f patterns.txt foo apps/web",
      "jq -n env",
      "jq --rawfile s README.md .",
      "tail -f README.md",
      "curl -o out.html -sI https://uno.place",
      "curl -X POST https://example.com -d 'hello'",
      "gh auth status --show-token",
      "hostname evil-host",
      "date 01010000",
      "ifconfig en0 down",
      // Unknown flags or excessive positional args
      "uniq -z README.md",
      "ls --unknown-flag",
      "cat a b c d e f",
      "pwd extra",
    ]) {
      expect(isReadOnlyShellCommand(cmd, project), cmd).toBe(false);
      expect(
        requiresActionConfirmation({ type: "run_shell", command: cmd, cwd: project }),
        cmd,
      ).toBe(true);
    }
  });

  it("blocks redirections, tee, substitutions, and command chaining (;, &&, ||, bad pipes)", () => {
    const project = "~/uno-project";
    for (const cmd of [
      "ls > out.txt",
      "ls >> out.txt",
      "ls 2> err.txt",
      "cat < README.md",
      "cat README.md | tee copy.md",
      "ls | tee out.txt",
      "ls | sh",
      "ls | xargs cat",
      "ls; pwd",
      "ls; rm -rf /tmp/x",
      "git status && git branch --show-current",
      "ls && pwd",
      "ls || pwd",
      "ls &",
      "(ls)",
      "{ ls; }",
      "echo $(whoami)",
      "echo `whoami`",
      "echo ${HOME}",
      "echo $HOME",
      'echo "$API_KEY"',
      "ls\npwd",
    ]) {
      expect(isReadOnlyShellCommand(cmd, project), cmd).toBe(false);
      expect(
        requiresActionConfirmation({ type: "run_shell", command: cmd, cwd: project }),
        cmd,
      ).toBe(true);
    }
  });

  it("blocks path traversal (..), symlink-.. escapes, prefix bypasses, and out-of-project paths", () => {
    const project = "~/uno-project";
    for (const [cmd, cwd] of [
      ["cat ../secret.txt", project],
      ["cat a/../../secret.txt", project],
      ["cat ./../secret.txt", project],
      ["cat a/../README.md", project],
      ["cat a\\..\\..\\secret.txt", project],
      ["ls ..", project],
      ["ls ../other-project", project],
      ["find .. -name '*.ts'", project],
      ["rg SummonBar ../other-project", project],
      ["git -C ../other-project status", project],
      ["git -C /etc status", project],
      ["git -C ~/uno-project status", undefined],
      ["git diff HEAD -- ../secret.txt", project],
      ["git show HEAD:../secret.txt", project],
      ["git show HEAD:.env", project],
      ["cat ~/uno-project-other/README.md", project],
      ["cat ~/uno-project/../other/README.md", project],
      ["cat README.md", "~/uno-project/.."],
      ["cat README.md", "/Users/example"],
      ["cat README.md", "/etc"],
      ["cat /private/etc/hosts", "/Users/example/uno-project"],
      ["grep -r KEY ~/uno-project", undefined],
      ["grep -r KEY .", undefined],
      ["rg API_KEY", undefined],
      ["cat README.md", undefined],
      ["find . -name '*.pem'", project],
      ["cat ~/.zshrc", project],
      ["cat .env", project],
      ["cat config/.env.local", project],
      ["head -n 5 ~/.ssh/id_ed25519", project],
      ["cat /etc/hosts", project],
      ["tail -n 20 /Users/example/Library/Logs/x.log", project],
      ["rg token secrets.json", project],
    ] as const) {
      expect(isReadOnlyShellCommand(cmd, cwd), `${cmd} @ ${cwd ?? "home"}`).toBe(false);
      expect(
        requiresActionConfirmation({ type: "run_shell", command: cmd, ...(cwd ? { cwd } : {}) }),
      ).toBe(true);
    }

    expect(isSensitiveShellPath("../secret.txt", project)).toBe(true);
    expect(isSensitiveShellPath("a/../../secret.txt", project)).toBe(true);
    expect(isSensitiveShellPath("~/uno-project-other/a.txt", project)).toBe(true);
    expect(isSensitiveShellPath("apps/web/src", project)).toBe(false);
    expect(shellCommandReadsPrivateFiles("cat ../secret.txt", project)).toBe(true);
  });

  it("blocks Unicode whitespace, control/format chars, and backslashes in quotes", () => {
    const project = "~/uno-project";
    for (const cmd of [
      "cat\u00a0README.md",
      "ls\u2003-la",
      "ls\u3000-la",
      "\u00a0ls -la",
      "ls -la\u00a0",
      "ls\t-la",
      "cat\u0007 README.md",
      "cat \u200bREADME.md",
      "cat \ufeffREADME.md",
      "cat \u202eREADME.md",
      'cat "README\\.md"',
      'cat "a\\\\b"',
      "cat 'README\\.md'",
      'rg "foo\\nbar" apps/web',
    ]) {
      expect(hasUnsafeShellChars(cmd), cmd).toBe(true);
      expect(isReadOnlyShellCommand(cmd, project), cmd).toBe(false);
      expect(
        requiresActionConfirmation({ type: "run_shell", command: cmd, cwd: project }),
        cmd,
      ).toBe(true);
    }
    // Normal printable non-ASCII search patterns remain allowed.
    expect(isReadOnlyShellCommand('rg "Привет мир" apps/web', project)).toBe(true);
  });

  it("extracts parsed segments and path arguments for desktop realpath verification", () => {
    const project = "/tmp/example-project";
    const parsed = parseReadOnlyShellCommand("cat README.md | head -n 5", project);
    expect(parsed).toEqual([
      {
        command: "cat",
        args: ["README.md"],
        pathArgs: [{ raw: "README.md", unquoted: true, argIndex: 0 }],
      },
      {
        command: "head",
        args: ["-n", "5"],
        pathArgs: [],
      },
    ]);

    const gitParsed = parseReadOnlyShellCommand("git -C packages status src/index.ts", project);
    expect(gitParsed).toEqual([
      {
        command: "git",
        args: ["-C", "packages", "status", "src/index.ts"],
        pathArgs: [
          { raw: "packages", unquoted: true, argIndex: 1, changesSegmentCwd: true },
          { raw: "src/index.ts", unquoted: true, argIndex: 3 },
        ],
      },
    ]);
  });

  it("still asks for anything mutating or non-allowlisted", () => {
    for (const cmd of [
      "rm -rf /tmp/foo",
      "sudo ls",
      "git push origin main",
      "git reset --hard HEAD~1",
      "env",
      "printenv",
      "open https://example.com",
      "tee out.txt",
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
