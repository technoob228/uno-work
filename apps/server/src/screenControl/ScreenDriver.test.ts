import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { makeScreenDriver, screenDriverEnvironment, type ScreenDriver } from "./ScreenDriver.ts";

/** Speaks the driver's side: answers with the tool's name and its own pid; `hang` never answers, `die` exits. */
const FAKE = `#!${process.execPath}
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.id === undefined) return;
  const name = message.params?.name;
  if (name === "hang") return;
  if (name === "die") process.exit(1);
  const result = message.method === "initialize" ? {} : {
    content: [{ type: "text", text: name }],
    structuredContent: { pid: process.pid },
  };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }) + "\\n");
});
`;

let root: string;
let driver: ScreenDriver;
beforeEach(async () => {
  root = await fsp.mkdtemp(path.join(os.tmpdir(), "screen-driver-"));
  const executable = path.join(root, "fake.cjs");
  await fsp.writeFile(executable, FAKE, { mode: 0o755 });
  driver = makeScreenDriver({ root, executable: async () => executable });
});
afterEach(async () => {
  driver.stop();
  await fsp.rm(root, { recursive: true, force: true });
});

describe("makeScreenDriver", () => {
  it("shares one process between calls made at once", async () => {
    const [first, second] = await Promise.all([driver.call("a", {}), driver.call("b", {})]);
    expect(first.content).toEqual([{ type: "text", text: "a" }]);
    expect(second.structuredContent.pid).toBe(first.structuredContent.pid);
  });

  it("starts a fresh one after it died and after stop", async () => {
    const first = await driver.call("a", {});
    await expect(driver.call("die", {})).rejects.toThrow(/stopped/);
    const second = await driver.call("a", {});
    expect(second.structuredContent.pid).not.toBe(first.structuredContent.pid);
    driver.stop();
    const third = await driver.call("a", {});
    expect(third.structuredContent.pid).not.toBe(second.structuredContent.pid);
  });

  it("lets go of a call the person stopped; the next one works", async () => {
    const stop = new AbortController();
    await driver.call("a", {});
    const hanging = driver.call("hang", {}, stop.signal);
    setTimeout(() => stop.abort(), 20);
    await expect(hanging).rejects.toThrow(/Stopped/);
    expect((await driver.call("a", {})).isError).toBe(false);
  });

  it("gets no secrets of the daemon and sends no usage data", () => {
    const env = screenDriverEnvironment({ PATH: "/bin", ANTHROPIC_API_KEY: "k" }, "/h");
    expect(env).not.toHaveProperty("ANTHROPIC_API_KEY");
    expect(env.CUA_DRIVER_RS_TELEMETRY_ENABLED).toBe("false");
  });
});
