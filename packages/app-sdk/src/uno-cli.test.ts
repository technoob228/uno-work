/**
 * `uno` CLI: argv → which `uno-work` tool with which arguments (pure), the
 * bridge call's error handling against a fake daemon, and the printed text.
 */
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  CALL_TIMEOUT_MS,
  NOT_OVER,
  TRANSFER_TIMEOUT_MS,
  UNO_API_CLI_HINT,
  UnoCliError,
  bridgeFromEnv,
  callTool,
  findOtherUno,
  macOutcome,
  planCommand,
  renderListing,
  renderResult,
  renderStatus,
} from "./uno-cli.mjs";

const where = { cwd: "/home/me/projects/site", home: "/home/me" };
const plan = (line: string) => planCommand(line.split(" ").filter(Boolean), where);

describe("planCommand", () => {
  it("maps status and cleanup", () => {
    expect(plan("status")).toEqual({
      kind: "call",
      tool: "computer_status",
      args: {},
      json: false,
      render: "status",
      timeoutMs: CALL_TIMEOUT_MS,
      mayAsk: false,
    });
    expect(plan("status --json")).toMatchObject({ tool: "computer_status", json: true });
    expect(plan("cleanup")).toMatchObject({ tool: "computer_cleanup", args: {}, mayAsk: false });
    expect(plan("cleanup --apply")).toMatchObject({
      tool: "computer_cleanup",
      args: { apply: true },
      mayAsk: true,
    });
  });

  it("maps drive put with absolute paths and a Drive folder", () => {
    expect(plan("drive put report.pdf ~/Documents/a.txt /tmp/b --to /Reports/2026")).toEqual({
      kind: "call",
      tool: "drive_save",
      args: {
        paths: ["/home/me/projects/site/report.pdf", "/home/me/Documents/a.txt", "/tmp/b"],
        folder: "Reports/2026",
      },
      json: false,
      render: "put",
      timeoutMs: TRANSFER_TIMEOUT_MS,
      mayAsk: true,
    });
    expect(plan("drive put x.txt")).toMatchObject({
      args: { paths: ["/home/me/projects/site/x.txt"] },
    });
    expect(plan("drive put --to=Tmp/ x.txt")).toMatchObject({
      args: { paths: ["/home/me/projects/site/x.txt"], folder: "Tmp/" },
    });
  });

  it("maps drive get, link, find and ls", () => {
    expect(plan("drive get Reports/q3.pdf /Photos/ --to out")).toMatchObject({
      tool: "drive_get",
      args: { keys: ["Reports/q3.pdf", "Photos/"], folder: "/home/me/projects/site/out" },
      timeoutMs: TRANSFER_TIMEOUT_MS,
    });
    expect(plan("drive get a.txt")).toMatchObject({ args: { keys: ["a.txt"] } });
    expect(plan("drive link Reports/q3.pdf --days 3")).toMatchObject({
      tool: "drive_share_link",
      args: { key: "Reports/q3.pdf", expiresInHours: 72 },
      mayAsk: true,
    });
    expect(plan("drive link a.txt")).toMatchObject({ args: { key: "a.txt" } });
    expect(plan("drive find tax 2025 --smart -n 5")).toMatchObject({
      tool: "drive_find",
      args: { query: "tax 2025", smart: true, limit: 5 },
    });
    expect(plan("drive find")).toMatchObject({ tool: "drive_find", args: {} });
    expect(plan("drive ls")).toEqual({ kind: "drive-ls", folder: "", json: false });
    expect(plan("drive ls /Reports")).toEqual({
      kind: "drive-ls",
      folder: "Reports/",
      json: false,
    });
  });

  it("maps guide and help", () => {
    expect(plan("guide storage")).toEqual({ kind: "guide", topic: "storage" });
    expect(plan("guide")).toEqual({ kind: "guide", topic: "overview" });
    expect(plan("")).toEqual({ kind: "help" });
    expect(plan("help")).toEqual({ kind: "help" });
    expect(plan("drive put --help")).toEqual({ kind: "help" });
  });

  it("refuses bad input with a usage error", () => {
    for (const line of [
      "drive",
      "drive rm x",
      "drive put",
      "drive get",
      "drive link",
      "drive link a b",
      "drive link a --days 91",
      "drive link a --days 0",
      "drive put x --to",
      "status now",
      "cleanup --force",
      "status --json=1",
    ]) {
      expect(plan(line), line).toMatchObject({ kind: "usage-error" });
    }
  });
});

describe("the Uno API CLI's commands", () => {
  const cli = fileURLToPath(new URL("./uno-cli.mjs", import.meta.url));
  const launcher =
    '#!/usr/bin/env node\nimport("../js/uno-cli.mjs").then((cli) => cli.run(process.argv.slice(2)));\n';
  let root = "";
  const dir = (name: string) => {
    const full = path.join(root, name);
    fs.mkdirSync(full, { recursive: true });
    return full;
  };
  const script = (folder: string, body: string, mode = 0o755) =>
    fs.writeFileSync(path.join(folder, "uno"), body, { mode });

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "uno-cli-path-"));
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  it("hands other first words to it", () => {
    expect(plan("boxes list --json")).toEqual({
      kind: "delegate",
      argv: ["boxes", "list", "--json"],
    });
    expect(plan("--version")).toEqual({ kind: "delegate", argv: ["--version"] });
    // Their help flags are theirs; ours only inside our commands or bare.
    expect(plan("boxes create --help")).toEqual({
      kind: "delegate",
      argv: ["boxes", "create", "--help"],
    });
    expect(plan("git commit -h")).toEqual({ kind: "delegate", argv: ["git", "commit", "-h"] });
    for (const line of [
      "",
      "help",
      "--help",
      "-h",
      "status -h",
      "cleanup --help",
      "guide --help",
    ]) {
      expect(plan(line), line).toEqual({ kind: "help" });
    }
  });

  it.skipIf(process.platform === "win32")("finds the next uno on PATH, never itself", () => {
    const ours = dir("home/.uno/sdk/bin");
    script(ours, launcher);
    const oursLink = path.join(root, "ours-link");
    fs.symlinkSync(ours, oursLink);
    const copy = dir("copy"); // a copy of our launcher elsewhere on PATH
    script(copy, launcher);
    const plain = dir("plain"); // not executable
    script(plain, "#!/bin/sh\n", 0o644);
    const self = dir("self"); // this very file linked as `uno`
    fs.symlinkSync(cli, path.join(self, "uno"));
    const other = dir("other");
    script(other, '#!/bin/sh\necho "api-cli:$*"\n');

    const found = findOtherUno({
      pathValue: [oursLink, copy, plain, self, path.join(root, "missing"), other].join(
        path.delimiter,
      ),
      skipDirs: [ours],
    });
    expect(found).toBe(path.join(other, "uno"));
    expect(
      findOtherUno({ pathValue: [oursLink, copy, self].join(path.delimiter), skipDirs: [ours] }),
    ).toBeNull();
  });

  it.skipIf(process.platform === "win32")(
    "runs it with the same argv and exit code, or explains where to get it",
    () => {
      const other = dir("api-cli");
      script(other, '#!/bin/sh\necho "api-cli:$*"\n[ "$1" = die ] && kill -TERM $$\nexit 3\n');
      const home = dir("home2");
      const ours = dir("home2/.uno/sdk/bin");
      script(ours, launcher);
      const runCli = (args: string[], pathDirs: string[]) =>
        spawnSync(process.execPath, [cli, ...args], {
          encoding: "utf8",
          env: {
            HOME: home,
            PATH: [...pathDirs, path.dirname(process.execPath)].join(path.delimiter),
          },
        });

      const delegated = runCli(["boxes", "list", "--json"], [ours, other]);
      expect(delegated.stdout).toBe("api-cli:boxes list --json\n");
      expect(delegated.status).toBe(3);
      expect(runCli(["die"], [ours, other]).status).toBe(128 + os.constants.signals.SIGTERM);

      const missing = runCli(["boxes", "list"], [ours]);
      expect(missing.status).toBe(2);
      expect(missing.stderr).toContain('Unknown command "boxes"');
      expect(missing.stderr).toContain(UNO_API_CLI_HINT);

      const help = runCli(["help"], [ours, other]);
      expect(help.stdout.trimEnd().split("\n").at(-1)).toBe(
        "Other commands go to the Uno API CLI when it is installed.",
      );
    },
  );
});

describe("bridgeFromEnv", () => {
  it("explains where to run it without the bridge", () => {
    expect(() => bridgeFromEnv({})).toThrow(
      "Run this inside an Uno Work chat or app terminal (UNO_WORK_BRIDGE_URL is not set).",
    );
    expect(() => bridgeFromEnv({ UNO_WORK_BRIDGE_URL: "http://127.0.0.1:1" })).toThrow(UnoCliError);
    expect(
      bridgeFromEnv({ UNO_WORK_BRIDGE_URL: "http://127.0.0.1:1/", UNO_WORK_BRIDGE_TOKEN: "t" }),
    ).toEqual({ url: "http://127.0.0.1:1", token: "t" });
  });
});

describe("callTool", () => {
  const seen: Array<{ auth: string | undefined; body: unknown }> = [];
  let url = "";
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      const body = JSON.parse(raw) as { params: { name: string } };
      seen.push({ auth: req.headers.authorization, body });
      const reply = (status: number, payload: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(payload));
      };
      switch (body.params.name) {
        case "ok":
          return reply(200, {
            jsonrpc: "2.0",
            id: 1,
            result: { content: [{ type: "text", text: '{"a":1}' }], isError: false },
          });
        case "fails":
          return reply(200, {
            jsonrpc: "2.0",
            id: 1,
            result: { content: [{ type: "text", text: "Cloud storage is full." }], isError: true },
          });
        case "denied":
          return reply(401, { error: "unauthorized", message: "This chat's token expired." });
        default:
          return reply(200, {
            jsonrpc: "2.0",
            id: 1,
            error: { code: -32602, message: `Unknown tool: ${body.params.name}` },
          });
      }
    });
  });
  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it("sends one tools/call with the bearer token and returns parsed JSON", async () => {
    await expect(callTool({ url, token: "tok" }, "ok", { x: 1 })).resolves.toEqual({ a: 1 });
    expect(seen.at(-1)).toEqual({
      auth: "Bearer tok",
      body: {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "ok", arguments: { x: 1 } },
      },
    });
  });

  it("turns tool errors, HTTP refusals and unknown tools into plain messages", async () => {
    const bridge = { url, token: "tok" };
    await expect(callTool(bridge, "fails", {})).rejects.toThrow("Cloud storage is full.");
    await expect(callTool(bridge, "denied", {})).rejects.toThrow("This chat's token expired.");
    await expect(callTool(bridge, "computer_cleanup", {})).rejects.toThrow(
      "This Uno Work version has no computer_cleanup yet.",
    );
    await expect(callTool({ url: "http://127.0.0.1:9", token: "t" }, "ok", {})).rejects.toThrow(
      "Can't reach Uno Work",
    );
  });
});

describe("output", () => {
  it("prints status, listings and transfers for a person", () => {
    const status = renderStatus({
      hostname: "box",
      platform: "linux",
      unoCloudComputer: { id: 7, vcpu: 2, ramMb: 4096, diskGb: 20 },
      cpu: { count: 2, usedPct: 12, load1: 0.3 },
      memoryMb: { total: 4096, used: 1024, available: 3072 },
      disks: [{ mount: "/home/me", totalGb: 20, freeGb: 2 }],
      topUsers: [{ name: "Claude Code", memMb: 512 }],
      apps: { total: 3, running: 2 },
      notes: ["Disk is almost full."],
    });
    expect(status).toContain("Uno cloud computer 7 (2 vCPU, 4.0 GB RAM, 20 GB disk)");
    expect(status).toContain("Disk    /home/me: 2 GB free of 20 GB (90% used)");
    expect(status).toContain("! Disk is almost full.");

    expect(
      renderListing({
        prefix: "",
        folders: [{ prefix: "Reports/" }],
        objects: [{ key: "a.txt", size: 2048, modifiedAt: "2026-10-16T10:00:00Z" }],
      }),
    ).toBe("Reports/\na.txt  2.0 KB  2026-10-16");

    expect(
      renderResult(
        "put",
        { files: 1, bytes: 10, skipped: [] },
        { paths: ["/home/me/x.txt"], folder: "Tmp" },
      ),
    ).toBe("Saved 1 file(s), 10 B, to Uno Drive Tmp/\n  Tmp/x.txt");
  });
});

describe("uno mac", () => {
  const cli = fileURLToPath(new URL("./uno-cli.mjs", import.meta.url));
  const pass = `unomac_${"a".repeat(43)}`;

  it("plans run, stdin, --wait and --stop, and rejects bad usage", () => {
    expect(planCommand(["mac", "--pass", pass, "git status"], where)).toEqual({
      kind: "mac",
      stdin: false,
      body: { pass, command: "git status" },
    });
    expect(
      planCommand(["mac", "--pass", pass, "--cwd", "~/projects", "--timeout", "120", "ls"], where),
    ).toEqual({
      kind: "mac",
      stdin: false,
      body: { pass, command: "ls", cwd: "~/projects", timeoutS: 120 },
    });
    expect(planCommand(["mac", "--pass", pass, "-"], where)).toEqual({
      kind: "mac",
      stdin: true,
      body: { pass, command: "-" },
    });
    expect(planCommand(["mac", "--pass", pass, "--wait", "AbCdEf123456"], where)).toEqual({
      kind: "mac",
      stdin: false,
      body: { pass, wait: "AbCdEf123456" },
    });
    expect(planCommand(["mac", "--pass", pass, "--stop", "AbCdEf123456"], where)).toEqual({
      kind: "mac",
      stdin: false,
      body: { pass, stop: "AbCdEf123456" },
    });
    expect(planCommand(["mac", "--pass", pass, "--get", "~/Downloads/plan.pdf"], where)).toEqual({
      kind: "mac-get",
      pass,
      remote: "~/Downloads/plan.pdf",
      dest: "/home/me/projects/site/plan.pdf",
      destIsDirHint: false,
      force: false,
    });
    expect(
      planCommand(
        ["mac", "--pass", pass, "--get", "~/Downloads/plan.pdf", "out/", "--force"],
        where,
      ),
    ).toEqual({
      kind: "mac-get",
      pass,
      remote: "~/Downloads/plan.pdf",
      dest: "/home/me/projects/site/out/plan.pdf",
      destIsDirHint: true,
      force: true,
    });
    expect(
      planCommand(["mac", "--pass", pass, "--put", "./out.pdf", "~/Downloads/out.pdf"], where),
    ).toEqual({
      kind: "mac-put",
      pass,
      local: "/home/me/projects/site/out.pdf",
      remote: "~/Downloads/out.pdf",
      force: false,
    });
    expect(
      planCommand(
        ["mac", "--pass", pass, "--put", "./out.pdf", "~/Downloads/out.pdf", "--force"],
        where,
      ),
    ).toEqual({
      kind: "mac-put",
      pass,
      local: "/home/me/projects/site/out.pdf",
      remote: "~/Downloads/out.pdf",
      force: true,
    });

    for (const argv of [
      ["mac"],
      ["mac", "git status"],
      ["mac", "--pass", pass],
      ["mac", "--pass", pass, "a", "b"],
      ["mac", "--pass", pass, "--wait", "id1", "--stop", "id2"],
      ["mac", "--pass", pass, "--wait", "id1", "extra"],
      ["mac", "--pass", pass, "--wait", "id1", "--cwd", "~/p"],
      ["mac", "--pass", pass, "--timeout", "0", "ls"],
      ["mac", "--pass", pass, "--force", "ls"],
      ["mac", "--pass", pass, "--get", "~/Downloads/"],
      ["mac", "--pass", pass, "--get", "~/Downloads/a.pdf", "b", "c"],
      ["mac", "--pass", pass, "--get", "~/Downloads/a.pdf", "--cwd", "~/p"],
      ["mac", "--pass", pass, "--put", "./a.pdf"],
      ["mac", "--pass", pass, "--put", "./a.pdf", "~/Downloads/"],
      ["mac", "--pass", pass, "--get", "~/a", "--put", "./b", "~/c"],
    ]) {
      expect(planCommand(argv, where), argv.join(" ")).toMatchObject({ kind: "usage-error" });
    }
  });

  it("maps daemon answers to shell output and exit codes", () => {
    expect(
      macOutcome({ state: "done", exitCode: 0, output: "hi", cutBytes: 0, timedOut: false }),
    ).toEqual({
      out: "hi\n",
      err: "",
      code: 0,
    });
    expect(
      macOutcome({ state: "done", exitCode: 2, output: "fail\n", cutBytes: 100, timedOut: false }),
    ).toEqual({
      out: "fail\n",
      err: "uno: 100 bytes in the middle were cut.\n",
      code: 2,
    });
    expect(
      macOutcome({ state: "done", exitCode: null, output: "", cutBytes: 0, timedOut: true }),
    ).toEqual({
      out: "",
      err: "uno: it ran out of time and was stopped (--timeout SEC, 1800 at most).\n",
      code: 124,
    });
    expect(macOutcome({ state: "waiting", id: "AbCdEf123456" })).toEqual({
      out: "",
      err: "uno: it still runs there. Don't start it again: uno mac --pass <the same> --wait AbCdEf123456\n",
      code: NOT_OVER,
    });
    expect(NOT_OVER).toBe(75);
    expect(macOutcome({ state: "stopped" })).toEqual({ out: "Stopped.\n", err: "", code: 0 });
    expect(macOutcome({ state: "refused", message: "Closed." })).toEqual({
      out: "",
      err: "uno: Closed.\n",
      code: 126,
    });
  });

  it("runs against a local daemon with --wait, --stop, stdin, daemon.json and exit codes", async () => {
    const seen: Array<Record<string, unknown>> = [];
    let nextReply: { status: number; body: unknown } = {
      status: 200,
      body: { state: "done", exitCode: 0, output: "ok\n", cutBytes: 0, timedOut: false },
    };
    const server = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (chunk) => (raw += chunk));
      req.on("end", () => {
        seen.push(JSON.parse(raw) as Record<string, unknown>);
        res.writeHead(nextReply.status, { "content-type": "application/json" });
        res.end(JSON.stringify(nextReply.body));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "uno-mac-home-"));
    fs.mkdirSync(path.join(home, ".uno", "sdk"), { recursive: true });
    fs.writeFileSync(path.join(home, ".uno", "sdk", "daemon.json"), JSON.stringify({ url }));

    try {
      const execMac = (args: string[], input?: string) =>
        new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
          const child = spawn(process.execPath, [cli, "mac", ...args], {
            env: { HOME: home, PATH: process.env.PATH ?? "" },
          });
          let stdout = "";
          let stderr = "";
          child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
          child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
          child.on("close", (status) => resolve({ status, stdout, stderr }));
          if (input !== undefined) child.stdin.write(input);
          child.stdin.end();
        });

      // Normal command via daemon.json (no UNO_WORK_BRIDGE_URL)
      const ok = await execMac(["--pass", pass, "git status"]);
      expect(ok.status).toBe(0);
      expect(ok.stdout).toBe("ok\n");
      expect(seen.at(-1)).toEqual({ pass, command: "git status" });

      // Stdin command with non-zero exit code
      nextReply = {
        status: 200,
        body: { state: "done", exitCode: 3, output: "nope", cutBytes: 0, timedOut: false },
      };
      const stdinRes = await execMac(["--pass", pass, "-"], "echo from-stdin");
      expect(stdinRes.status).toBe(3);
      expect(stdinRes.stdout).toBe("nope\n");
      expect(seen.at(-1)).toEqual({ pass, command: "echo from-stdin" });

      // Still running → exit 75 with --wait hint
      nextReply = { status: 200, body: { state: "waiting", id: "JobId1234567" } };
      const waiting = await execMac(["--pass", pass, "sleep 60"]);
      expect(waiting.status).toBe(75);
      expect(waiting.stderr).toContain("--wait JobId1234567");

      // --wait → done (exit 0)
      nextReply = {
        status: 200,
        body: { state: "done", exitCode: 0, output: "finished\n", cutBytes: 0, timedOut: false },
      };
      const waited = await execMac(["--pass", pass, "--wait", "JobId1234567"]);
      expect(waited.status).toBe(0);
      expect(waited.stdout).toBe("finished\n");
      expect(seen.at(-1)).toEqual({ pass, wait: "JobId1234567" });

      // --stop → stopped (exit 0)
      nextReply = { status: 200, body: { state: "stopped" } };
      const stopped = await execMac(["--pass", pass, "--stop", "JobId1234567"]);
      expect(stopped.status).toBe(0);
      expect(stopped.stdout).toBe("Stopped.\n");
      expect(seen.at(-1)).toEqual({ pass, stop: "JobId1234567" });

      // Refused → exit 126
      nextReply = { status: 403, body: { state: "refused", message: "No pass." } };
      const refused = await execMac(["--pass", pass, "ls"]);
      expect(refused.status).toBe(126);
      expect(refused.stderr).toContain("No pass.");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  // A dozen starts of the program, one after another: a busy machine needs more than the usual 5 s.
  it("transfers binary and 0-byte files with --get/--put, respects --force and Cyrillic names", async () => {
    const files = new Map<string, Buffer>();
    const binary = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff, 0xfe, 0x01, 0x02, 0x03]);
    files.set("~/Downloads/отчёт 2026.pdf", binary);
    files.set("~/Downloads/empty.bin", Buffer.alloc(0));
    let oldDaemon = false;

    const server = http.createServer((req, res) => {
      if (oldDaemon) {
        res.writeHead(404, { "content-type": "text/plain" });
        res.end("Not found");
        return;
      }
      const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
      const remotePath = reqUrl.searchParams.get("path") ?? "";
      if (req.headers.authorization !== `Bearer ${pass}`) {
        res.writeHead(403, { "content-type": "application/json" });
        res.end(JSON.stringify({ state: "refused", message: "Bad pass." }));
        return;
      }
      if (req.method === "GET" && reqUrl.pathname === "/api/internal/my-computer/bot/file") {
        const data = files.get(remotePath);
        if (!data) {
          res.writeHead(404, { "content-type": "application/json" });
          res.end(JSON.stringify({ state: "refused", message: "No such file." }));
          return;
        }
        res.writeHead(200, {
          "content-type": "application/octet-stream",
          "content-length": String(data.length),
        });
        res.end(data);
        return;
      }
      if (req.method === "PUT" && reqUrl.pathname === "/api/internal/my-computer/bot/file") {
        const force = reqUrl.searchParams.get("force") === "1";
        const chunks: Array<Buffer> = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          if (files.has(remotePath) && !force) {
            res.writeHead(409, { "content-type": "application/json" });
            res.end(JSON.stringify({ state: "refused", message: "Already exists." }));
            return;
          }
          const buf = Buffer.concat(chunks);
          files.set(remotePath, buf);
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ state: "done", path: remotePath, bytes: buf.length }));
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "uno-mac-files-"));
    const home = path.join(workDir, "home");
    const cwd = path.join(workDir, "work");
    fs.mkdirSync(path.join(home, ".uno", "sdk"), { recursive: true });
    fs.mkdirSync(cwd, { recursive: true });
    fs.writeFileSync(path.join(home, ".uno", "sdk", "daemon.json"), JSON.stringify({ url }));

    try {
      const execMac = (args: string[]) =>
        new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
          const child = spawn(process.execPath, [cli, "mac", ...args], {
            cwd,
            env: { HOME: home, PATH: process.env.PATH ?? "" },
          });
          let stdout = "";
          let stderr = "";
          child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
          child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
          child.on("close", (status) => resolve({ status, stdout, stderr }));
        });

      // --get to default destination (current dir, same basename with spaces & Cyrillic)
      const got = await execMac(["--pass", pass, "--get", "~/Downloads/отчёт 2026.pdf"]);
      expect(got.status).toBe(0);
      const savedPath = path.join(cwd, "отчёт 2026.pdf");
      expect(got.stdout).toContain(savedPath);
      expect(got.stdout).toContain("10 B");
      expect(fs.readFileSync(savedPath).equals(binary)).toBe(true);

      // Refuses overwrite without --force, overwrites with --force
      const noForceGet = await execMac(["--pass", pass, "--get", "~/Downloads/отчёт 2026.pdf"]);
      expect(noForceGet.status).toBe(1);
      expect(noForceGet.stderr).toContain("--force");
      const forceGet = await execMac([
        "--pass",
        pass,
        "--get",
        "~/Downloads/отчёт 2026.pdf",
        "--force",
      ]);
      expect(forceGet.status).toBe(0);

      // 0-byte --get and --put
      const emptyGet = await execMac(["--pass", pass, "--get", "~/Downloads/empty.bin"]);
      expect(emptyGet.status).toBe(0);
      expect(fs.readFileSync(path.join(cwd, "empty.bin")).length).toBe(0);

      // --put binary file and overwrite check
      const putOk = await execMac(["--pass", pass, "--put", savedPath, "~/Downloads/итог.pdf"]);
      expect(putOk.status).toBe(0);
      expect(putOk.stdout).toContain("~/Downloads/итог.pdf");
      expect(files.get("~/Downloads/итог.pdf")?.equals(binary)).toBe(true);

      const putDup = await execMac(["--pass", pass, "--put", savedPath, "~/Downloads/итог.pdf"]);
      expect(putDup.status).toBe(126);
      expect(putDup.stderr).toContain("Already exists.");

      const putForce = await execMac([
        "--pass",
        pass,
        "--put",
        path.join(cwd, "empty.bin"),
        "~/Downloads/итог.pdf",
        "--force",
      ]);
      expect(putForce.status).toBe(0);
      expect(files.get("~/Downloads/итог.pdf")?.length).toBe(0);

      // Old daemon returning plain 404 → clear message
      oldDaemon = true;
      const oldRes = await execMac(["--pass", pass, "--get", "~/Downloads/other.pdf"]);
      expect(oldRes.status).toBe(1);
      expect(oldRes.stderr).toContain("too old");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  }, 30_000);
});
