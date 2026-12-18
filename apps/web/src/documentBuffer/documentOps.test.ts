import { afterEach, describe, expect, it } from "vitest";

import { fitSpokenText, lastUnitStart } from "./liveDocumentEditor";
import { applyDocumentOps, applyMarkdownOps, splitMarkdownBlocks } from "./documentOps";
import {
  __resetDocumentBufferStoreForTests,
  openDocumentBuffer,
  useDocumentBufferStore,
} from "./documentBufferStore";

const DOC = `# Launch

Intro line one.
Intro line two.

## Goals

- first
- second

\`\`\`ts
const a = 1;

const b = 2;
\`\`\`
`;

describe("splitMarkdownBlocks", () => {
  it("splits by blank lines, keeps headings and fences whole", () => {
    const blocks = splitMarkdownBlocks(DOC).map((block) => block.text);
    expect(blocks).toEqual([
      "# Launch",
      "Intro line one.\nIntro line two.",
      "## Goals",
      "- first\n- second",
      "```ts\nconst a = 1;\n\nconst b = 2;\n```",
    ]);
  });

  it("leaves front matter alone", () => {
    const blocks = splitMarkdownBlocks("---\ntitle: x\n---\n# A\n\ntext\n");
    expect(blocks.map((block) => block.text)).toEqual(["# A", "text"]);
  });
});

describe("applyMarkdownOps", () => {
  it("inserts after, replaces and deletes by block number of the original", () => {
    const next = applyMarkdownOps(DOC, [
      { op: "insert_after", block: 2, markdown: "Q1 revenue $12.4k." },
      { op: "replace", block: 0, markdown: "# January launch" },
      { op: "delete", block: 4 },
    ]);
    expect(next).toBe(`# January launch

Intro line one.
Intro line two.

## Goals

Q1 revenue $12.4k.

- first
- second
`);
  });

  it("insert at -1 goes on top", () => {
    expect(applyMarkdownOps("text\n", [{ op: "insert_after", block: -1, markdown: "# T" }])).toBe(
      "# T\n\ntext\n",
    );
  });
});

describe("applyDocumentOps", () => {
  afterEach(() => __resetDocumentBufferStoreForTests());

  it("refuses an edit made from an older revision", () => {
    openDocumentBuffer({
      docId: "d",
      kind: "botDoc",
      content: DOC,
      botId: "b",
      botDocId: "x",
      version: 1,
    });
    const revision = useDocumentBufferStore.getState().entries["d"]!.revision;
    const first = applyDocumentOps("d", [{ op: "delete", block: 4 }], { baseRevision: revision });
    expect(first.ok).toBe(true);
    const stale = applyDocumentOps("d", [{ op: "delete", block: 3 }], { baseRevision: revision });
    expect(stale).toMatchObject({ ok: false, reason: "stale" });
    const entry = useDocumentBufferStore.getState().entries["d"]!;
    expect(entry.dirty).toBe(true);
    expect(entry.draftContent).not.toContain("const a");
    expect(entry.externalRevision).toBeGreaterThan(0);
  });
});

describe("lastUnitStart", () => {
  it("finds the last word and sentence", () => {
    expect(lastUnitStart("We launch in January. Sales grow fast.", "sentence")).toBe(22);
    expect(lastUnitStart("Мы запускаемся в январе. Продажи растут!  ", "sentence")).toBe(25);
    expect(lastUnitStart("One sentence only", "sentence")).toBe(0);
    expect(lastUnitStart("delete this word", "word")).toBe(12);
  });
});

describe("fitSpokenText", () => {
  it("no space before punctuation, no second full stop", () => {
    expect(fitSpokenText("Мы растём", "Это лишнее предложение .")).toBe(" Это лишнее предложение.");
    expect(fitSpokenText("Цена остаётся прежней.", ". Продажи растут")).toBe(" Продажи растут");
    expect(fitSpokenText("Цена остаётся прежней.", ".")).toBe("");
    expect(fitSpokenText("", "Начало")).toBe("Начало");
    expect(fitSpokenText("слово", ", и ещё")).toBe(", и ещё");
    // A new paragraph never starts with a stray stop.
    expect(fitSpokenText("", ". Продажи растут")).toBe("Продажи растут");
  });
});
