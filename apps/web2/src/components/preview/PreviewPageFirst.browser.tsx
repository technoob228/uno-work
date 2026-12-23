import "../../index.css";

import { EnvironmentId, type EnvironmentApi } from "@t3tools/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { useState } from "react";
import { page, userEvent } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

/** This computer: the page is served from its own folder (`/api/preview-site`). */
const primary = vi.hoisted(() => ({ on: false }));
vi.mock("../../environments/http/target", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../environments/http/target")>();
  return {
    ...actual,
    isPrimaryEnvironmentId: (id: Parameters<typeof actual.isPrimaryEnvironmentId>[0]) =>
      primary.on || actual.isPrimaryEnvironmentId(id),
    resolveEnvironmentHttpTarget: async (
      id: Parameters<typeof actual.resolveEnvironmentHttpTarget>[0],
    ) => (primary.on ? { kind: "primary" } : actual.resolveEnvironmentHttpTarget(id)),
    environmentFetchJson: async (
      request: Parameters<typeof actual.environmentFetchJson>[0],
    ): Promise<unknown> =>
      primary.on
        ? { url: "/api/preview-site/token/report.html" }
        : actual.environmentFetchJson(request),
  };
});

import { __resetDocumentBufferStoreForTests } from "../../documentBuffer/documentBufferStore";
import { __resetDraftJournalForTests } from "../../documentBuffer/draftJournal";
import {
  __resetEnvironmentApiOverridesForTests,
  __setEnvironmentApiOverrideForTests,
} from "../../environmentApi";
import { SidebarProvider } from "../ui/sidebar";
import { PreviewPane } from "./PreviewPane";
import {
  makeBotDocFile,
  PreviewPaneProvider,
  useChatPanelContext,
  usePreviewPane,
  type PreviewFile,
} from "./PreviewPaneContext";

/**
 * A page, an SVG and a diagram open as just the picture; their code comes under
 * it by the button in the row above and goes away by the same button — with
 * every edit kept, saved or not.
 */

const ENV = EnvironmentId.make("env-page-first");
const HTML = "<!doctype html><html><head></head><body>\n<h1>Report</h1>\n</body></html>\n";
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40">\n<rect/>\n</svg>\n';

function computer(content: string, options: { readonly writable?: boolean } = {}) {
  const writes: string[] = [];
  const save = { run: async (): Promise<void> => undefined };
  const readFile = async () => ({
    content: writes.at(-1) ?? content,
    encoding: "utf8",
    size: content.length,
    truncated: false,
    writable: options.writable ?? true,
  });
  const writeFileAtomic = async (input: { content: string }) => {
    await save.run();
    writes.push(input.content);
    return {};
  };
  __setEnvironmentApiOverrideForTests(ENV, {
    filesystem: { readFile, writeFileAtomic, watchFile: () => () => undefined },
    files: { recentRecord: async () => ({}) },
  } as unknown as EnvironmentApi);
  return { writes, save };
}

function onDisk(name: string, kind: PreviewFile["kind"]): PreviewFile {
  const path = `/repo/${name}`;
  return { id: path, name, kind, content: "", path, environmentId: ENV };
}

function Chat({ file }: { readonly file: PreviewFile }) {
  useChatPanelContext({
    projectKey: "proj",
    projectCwd: "/repo",
    projectId: null,
    environmentId: ENV,
    threadId: "thread-a",
  });
  const { openFile } = usePreviewPane();
  return (
    <button type="button" onClick={() => openFile(file)}>
      open file
    </button>
  );
}

function App({ file }: { readonly file: PreviewFile }) {
  const [queryClient] = useState(() => new QueryClient());
  const [router] = useState(() =>
    createRouter({
      routeTree: createRootRoute({
        component: () => (
          <QueryClientProvider client={queryClient}>
            <PreviewPaneProvider>
              <SidebarProvider className="h-dvh! min-h-0!" defaultOpen={false}>
                <main className="flex-1">
                  <Chat file={file} />
                </main>
                <PreviewPane />
              </SidebarProvider>
            </PreviewPaneProvider>
          </QueryClientProvider>
        ),
      }),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    }),
  );
  return <RouterProvider router={router} />;
}

async function open(file: PreviewFile): Promise<void> {
  await render(<App file={file} />);
  await page.getByRole("button", { name: "open file" }).click();
}

const showSource = () => page.getByRole("button", { name: /^(Show source|Source)$/ });
const showPageOnly = () => page.getByRole("button", { name: "Preview only" });
const editor = () => page.getByTestId("code-editor-content");
const frame = () => document.querySelector<HTMLIFrameElement>("aside iframe");
const pageText = () => frame()?.srcdoc ?? "";

/** The share of the panel under its bars that the page takes: 1 is all of it. */
function pageShare(): number {
  const box = frame()?.getBoundingClientRect();
  const panel = document.querySelector("aside")?.getBoundingClientRect();
  return box && panel ? box.height / (panel.bottom - box.top) : 0;
}

beforeEach(async () => {
  __resetDraftJournalForTests();
  __resetDocumentBufferStoreForTests();
  window.localStorage.clear();
  primary.on = false;
  await page.viewport(1280, 800);
});
afterEach(() => {
  __resetDocumentBufferStoreForTests();
  __resetEnvironmentApiOverridesForTests();
});

describe("a page opens alone, its code comes by the button", () => {
  const botPage = makeBotDocFile({
    id: "doc-1",
    bot_id: "bot-1",
    title: "Report.html",
    kind: "html",
    content: HTML,
    version: 1,
    updated_by: "bot",
    updated_at: "2026-12-22T10:00:00Z",
  } as Parameters<typeof makeBotDocFile>[0]);

  it.each([
    ["an HTML file", onDisk("report.html", "html"), HTML],
    ["an SVG file", onDisk("logo.svg", "svg"), SVG],
    ["a bot's HTML doc", botPage, HTML],
  ])("%s", async (_name, file, content) => {
    computer(content);
    await open(file);
    await expect.poll(frame).not.toBeNull();
    await expect.element(showSource()).toBeVisible();
    expect(pageShare()).toBeCloseTo(1, 2);

    await showSource().click();
    await expect.element(editor()).toBeVisible();
    expect(pageShare()).toBeCloseTo(0.5, 1);

    await showPageOnly().click();
    await expect.element(editor()).not.toBeInTheDocument();
    expect(pageShare()).toBeCloseTo(1, 2);
  });

  it("a Mermaid file", async () => {
    computer("graph TD\n  A --> B\n");
    await open(onDisk("flow.mmd", "mermaid"));
    await expect.element(showSource()).toBeVisible();
    const diagram = () => document.querySelector("aside [data-markdown-mermaid]");
    await expect.poll(diagram, { timeout: 10_000 }).not.toBeNull();
    await expect.element(editor()).not.toBeInTheDocument();

    await showSource().click();
    await expect.element(editor()).toBeVisible();
    await showPageOnly().click();
    await expect.element(editor()).not.toBeInTheDocument();
  });

  it.each([
    ["a view-only HTML file", onDisk("report.html", "html")],
    [
      "a page from the chat",
      { id: "snippet-1", name: "page.html", kind: "html", content: HTML } satisfies PreviewFile,
    ],
  ])("%s", async (_name, file) => {
    computer(HTML, { writable: false });
    await open(file);
    await expect.poll(pageText).toContain("Report");

    await showSource().click();
    await expect.poll(frame).toBeNull();
    await expect.element(editor()).not.toBeInTheDocument();

    await showPageOnly().click();
    await expect.poll(pageText).toContain("Report");
  });

  it("Markdown still opens as the document", async () => {
    computer("# Notes\n");
    await open(onDisk("notes.md", "md"));
    await expect.element(page.getByRole("heading", { name: "Notes" })).toBeVisible();
    await showSource().click();
    await expect.element(editor()).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Show document" })).toBeVisible();
  });
});

describe("edits survive hiding the code and showing it again", () => {
  async function typeInCode(text: string): Promise<void> {
    await showSource().click();
    await userEvent.click(editor());
    await userEvent.keyboard(text);
  }

  it("hidden right after the last keystroke, with the computer unreachable", async () => {
    const disk = computer(HTML);
    disk.save.run = async () => {
      throw new Error("Computer unavailable");
    };
    await open(onDisk("report.html", "html"));
    await typeInCode("Draft words");
    await showPageOnly().click();

    await expect.element(editor()).not.toBeInTheDocument();
    await expect.poll(pageText).toContain("Draft words");
    expect(disk.writes).toEqual([]);

    await showSource().click();
    await expect.element(editor()).toHaveTextContent("Draft words");

    // Still the same document: the next save carries both edits.
    disk.save.run = async () => undefined;
    await userEvent.click(editor());
    await userEvent.keyboard("{End} and more");
    await expect
      .poll(() => disk.writes.at(-1), { timeout: 5_000 })
      .toMatch(/Draft words.* and more/);
  });

  it("on this computer the page is drawn from the edits until the file has them", async () => {
    primary.on = true;
    const disk = computer(HTML);
    let finishSave = () => undefined as void;
    disk.save.run = () => new Promise<void>((resolve) => (finishSave = resolve));
    await open(onDisk("report.html", "html"));
    const fromFolder = () => frame()?.dataset.testid === "html-preview-site";
    await expect.poll(fromFolder).toBe(true);

    await typeInCode("Draft words");
    await showPageOnly().click();
    await expect.poll(pageText).toContain("Draft words");
    expect(fromFolder()).toBe(false);

    finishSave();
    await expect.poll(fromFolder).toBe(true);
    expect(disk.writes.at(-1)).toContain("Draft words");
  });
});
