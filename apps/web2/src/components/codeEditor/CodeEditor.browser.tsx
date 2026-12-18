import "../../index.css";

import type { EnvironmentId } from "@t3tools/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { page, userEvent } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigate,
}));
// Home's box itself is not what these tests look at: a plain draft field.
vi.mock("../uno2/BotComposer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../uno2/BotComposer")>()),
  BotComposer: (props: { draft: string; onDraftChange: (draft: string) => void }) => (
    <textarea
      aria-label="Home draft"
      value={props.draft}
      onChange={(event) => props.onDraftChange(event.target.value)}
    />
  ),
}));
vi.mock("../uno2/AiModelPicker", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../uno2/AiModelPicker")>()),
  BotModelLine: () => null,
}));

import {
  __resetDocumentBufferStoreForTests,
  receiveExternalDocumentContent,
  useDocumentBufferStore,
} from "../../documentBuffer/documentBufferStore";
import { __resetDraftJournalForTests, fsDocId } from "../../documentBuffer/draftJournal";
import type { BotProfile } from "../../uno2/types";
import { uno2QueryKeys, writeLastBotId } from "../../uno2/useUno2Data";
import type { FileEditorProps, FileSource } from "../files/fileOpeners";
import { textOpeners } from "../files/openers/textOpeners";
import { HomeUniversalComposer, OPEN_CHAT_HINT } from "../uno2/HomeUniversalComposer";

const ENV = "env-code-editor" as EnvironmentId;

function fileSource(name: string, initial: string): FileSource & { readonly saved: string[] } {
  const saved: string[] = [];
  const path = `/repo/${name}`;
  return {
    environmentId: ENV,
    name,
    path,
    kind: "code",
    size: initial.length,
    modifiedAt: "2026-12-17T10:00:00Z",
    readBytes: async () => new TextEncoder().encode(initial).buffer as ArrayBuffer,
    readText: async () => initial,
    getUrl: async () => ({ url: "", release: () => undefined }),
    save: async (contents) => {
      saved.push(String(contents));
    },
    saved,
  };
}

function withQueries(node: ReactNode, client = new QueryClient()) {
  return <QueryClientProvider client={client}>{node}</QueryClientProvider>;
}

function FilesEditor(props: { source: FileSource }) {
  const Editor = textOpeners.find((opener) => opener.id === "builtin.text")!.Editor! as (
    p: FileEditorProps,
  ) => ReactNode;
  const [, setDirty] = useState(false);
  return (
    <div style={{ height: 480, width: 720, display: "flex", flexDirection: "column" }}>
      <Editor source={props.source} onClose={() => undefined} onDirtyChange={setDirty} />
    </div>
  );
}

function editorText(): string {
  const lines = document.querySelectorAll(".cm-content .cm-line");
  return Array.from(lines, (line) => line.textContent ?? "").join("\n");
}

describe("code files in Files: open and type", () => {
  beforeEach(() => {
    __resetDraftJournalForTests();
    __resetDocumentBufferStoreForTests();
    localStorage.clear();
  });
  afterEach(() => {
    __resetDocumentBufferStoreForTests();
  });

  it("opens a .ts file straight in the editable, highlighted code editor", async () => {
    const source = fileSource("app.ts", "const answer: number = 42;\nexport default answer;\n");
    render(withQueries(<FilesEditor source={source} />));

    const content = page.getByTestId("code-editor-content");
    await expect.element(content).toBeVisible();
    await expect.element(content).toHaveAttribute("contenteditable", "true");
    await expect
      .element(page.getByTestId("code-editor"))
      .toHaveAttribute("data-language", "TypeScript");
    // No textarea and no Edit button: the code is the editor.
    expect(document.querySelector("textarea")).toBeNull();
    expect(document.querySelectorAll(".cm-lineNumbers .cm-gutterElement").length).toBeGreaterThan(
      1,
    );
    // Syntax colours arrive with the TypeScript parser chunk.
    await vi.waitFor(
      () => {
        const keyword = Array.from(document.querySelectorAll(".cm-line span")).find(
          (span) => span.textContent === "const",
        );
        expect(keyword && getComputedStyle(keyword).color).not.toBe(
          getComputedStyle(document.querySelector(".cm-content")!).color,
        );
      },
      { timeout: 5_000 },
    );
  });

  it("autosaves what was typed, then keeps the person's text over a disk change until they choose", async () => {
    const source = fileSource("main.go", "package main\n");
    render(withQueries(<FilesEditor source={source} />));
    const content = page.getByTestId("code-editor-content");
    await expect.element(content).toBeVisible();

    await userEvent.click(content);
    await userEvent.keyboard("// hi");
    await vi.waitFor(() => expect(source.saved.length).toBeGreaterThan(0), { timeout: 5_000 });
    expect(source.saved.at(-1)).toContain("// hi");
    expect(source.saved.at(-1)).toContain("package main");

    // Typed again, and the file changed on disk before the autosave.
    await userEvent.keyboard("!");
    const docId = fsDocId(ENV, source.path);
    receiveExternalDocumentContent(docId, { content: "package theirs\n" });
    await expect.element(page.getByTestId("document-conflict-banner")).toBeVisible();
    expect(editorText()).toContain("// hi!");
    expect(useDocumentBufferStore.getState().entries[docId]?.status).toBe("conflict");

    await page.getByTestId("document-conflict-load-external").click();
    await vi.waitFor(() => expect(editorText()).toBe("package theirs\n"));
  });
});

function bot(id: string, name: string): BotProfile {
  return {
    id,
    name,
    emoji: "",
    role: "",
    projects: [],
    allowed_computers: [],
    model_roles: {} as BotProfile["model_roles"],
    engine: "fluid",
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
  };
}

describe("Home's bot chips: the second click opens the chat", () => {
  beforeEach(() => {
    navigate.mockClear();
    localStorage.clear();
  });

  function renderHome() {
    writeLastBotId("cooper");
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(uno2QueryKeys.bots, [bot("cooper", "Cooper"), bot("mia", "Mia")]);
    return render(
      withQueries(
        <HomeUniversalComposer
          environmentId={null}
          defaultFolder={null}
          onStart={async () => undefined}
          onDropProject={() => undefined}
        />,
        client,
      ),
    );
  }

  it("selects on the first click and opens the chat on the second", async () => {
    renderHome();
    const mia = page.getByRole("button", { name: "Mia" });
    await mia.click();
    await expect.element(mia).toHaveAttribute("aria-current", "true");
    await expect.element(mia).toHaveAttribute("aria-description", OPEN_CHAT_HINT);
    await mia.hover();
    await expect.element(page.getByText(OPEN_CHAT_HINT)).toBeVisible();
    expect(navigate).not.toHaveBeenCalled();

    await page.getByLabelText("Home draft").fill("Draft the launch post");
    await mia.click();
    expect(navigate).toHaveBeenCalledWith({
      to: "/bots/$botId",
      params: { botId: "mia" },
      search: { draft: "Draft the launch post" },
    });
  });

  it("opens the picked bot's chat with Enter", async () => {
    renderHome();
    const cooper = page.getByRole("button", { name: "Cooper" });
    await expect.element(cooper).toHaveAttribute("aria-current", "true");
    (cooper.element() as HTMLButtonElement).focus();
    await userEvent.keyboard("{Enter}");
    expect(navigate).toHaveBeenCalledWith({ to: "/bots/$botId", params: { botId: "cooper" } });
  });
});
