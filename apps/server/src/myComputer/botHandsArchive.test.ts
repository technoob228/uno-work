import { mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { inspectArchiveForBot } from "./botHandsArchive.ts";
import { buildTar, buildZip } from "./botHandsArchive.testkit.ts";
import { closedBotFilePath } from "./botHandsFiles.ts";

let dir: string;
const HOME = "/Users/misha";

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "bot-hands-archive-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
});

const writeTemp = (name: string, data: Buffer) => {
  const p = path.join(dir, name);
  writeFileSync(p, data);
  return p;
};

describe("inspectArchiveForBot", () => {
  it("allows clean docx, xlsx, pdf, png, and plain zip files", async () => {
    const docx = buildZip([
      { name: "[Content_Types].xml", data: Buffer.from("<Types/>") },
      { name: "_rels/.rels", data: Buffer.from("<Relationships/>") },
      { name: "word/document.xml", data: Buffer.from("<w:document/>") },
      { name: "word/settings.xml", data: Buffer.from("<w:settings/>") },
      { name: "docProps/core.xml", data: Buffer.from("<cp:coreProperties/>") },
    ]);
    const xlsx = buildZip([
      { name: "[Content_Types].xml", data: Buffer.from("<Types/>") },
      { name: "xl/workbook.xml", data: Buffer.from("<workbook/>") },
      { name: "xl/worksheets/sheet1.xml", data: Buffer.from("<worksheet/>") },
    ]);
    const pdf = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n\x00\xff");
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);

    for (const [name, data] of [
      ["strategy.docx", docx],
      ["budget.xlsx", xlsx],
      ["plan.pdf", pdf],
      ["chart.png", png],
    ] as const) {
      const file = writeTemp(name, data);
      expect(
        await inspectArchiveForBot(file, data.length, HOME, closedBotFilePath),
        name,
      ).toBeNull();
    }
  });

  it("refuses zip archives containing closed files (even when renamed to .docx or .bin)", async () => {
    const badZip = buildZip([
      { name: "project/README.md", data: Buffer.from("# hi") },
      { name: "project/.env", data: Buffer.from("SECRET=1") },
    ]);
    const file = writeTemp("disguised.docx", badZip);
    const res = await inspectArchiveForBot(file, badZip.length, HOME, closedBotFilePath);
    expect(res).not.toBeNull();
    expect(res?.message).toContain("project/.env");

    // Traversal and Windows backslashes
    const backslashZip = buildZip([{ name: "backup\\.ssh\\id_rsa", data: Buffer.from("key") }]);
    const file2 = writeTemp("win.bin", backslashZip);
    const res2 = await inspectArchiveForBot(file2, backslashZip.length, HOME, closedBotFilePath);
    expect(res2?.message).toContain(".ssh/id_rsa");
  });

  it("refuses encrypted or unreadable zip archives", async () => {
    const encrypted = buildZip([{ name: "notes.txt", data: Buffer.from("cipher"), flags: 0x0001 }]);
    const encFile = writeTemp("enc.zip", encrypted);
    const encRes = await inspectArchiveForBot(encFile, encrypted.length, HOME, closedBotFilePath);
    expect(encRes?.message).toMatch(/encrypted/i);

    const broken = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01, 0x02, 0x03, 0x04, 0x05]);
    const brokenFile = writeTemp("broken.zip", broken);
    const brokenRes = await inspectArchiveForBot(
      brokenFile,
      broken.length,
      HOME,
      closedBotFilePath,
    );
    expect(brokenRes).not.toBeNull();
  });

  it("inspects tar headers by content, refusing keys and allowing clean tars", async () => {
    const cleanTar = buildTar([
      { name: "docs/plan.txt", data: Buffer.from("hello") },
      { name: "docs/notes.md", data: Buffer.from("# Notes") },
    ]);
    const cleanFile = writeTemp("clean.bin", cleanTar);
    expect(
      await inspectArchiveForBot(cleanFile, cleanTar.length, HOME, closedBotFilePath),
    ).toBeNull();

    const keyTar = buildTar([
      { name: "docs/plan.txt", data: Buffer.from("hello") },
      { name: "backup/.ssh/id_ed25519", data: Buffer.from("PRIVATE KEY") },
    ]);
    const keyFile = writeTemp("renamed-tar.pdf", keyTar);
    const res = await inspectArchiveForBot(keyFile, keyTar.length, HOME, closedBotFilePath);
    expect(res).not.toBeNull();
    expect(res?.message).toContain("backup/.ssh/id_ed25519");
  });

  it("refuses gzip, bzip2, xz, zstd, 7z, and rar by magic bytes regardless of extension", async () => {
    const samples: ReadonlyArray<readonly [string, Buffer]> = [
      ["gzip", gzipSync(Buffer.from("hello"))],
      ["bzip2", Buffer.from([0x42, 0x5a, 0x68, 0x39, 0x31, 0x41, 0x59, 0x26])],
      ["xz", Buffer.from([0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00, 0x00, 0x04])],
      ["zstd", Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x00, 0x00, 0x00, 0x00])],
      ["7z", Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0x00, 0x04])],
      ["rar", Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00])],
    ];
    for (const [kind, data] of samples) {
      const file = writeTemp(`fake-${kind}.pdf`, data);
      const res = await inspectArchiveForBot(file, data.length, HOME, closedBotFilePath);
      expect(res, kind).not.toBeNull();
      expect(res?.message, kind).toContain(kind);
      expect(res?.message, kind).toMatch(/one by one|zip/i);
    }
  });
});
