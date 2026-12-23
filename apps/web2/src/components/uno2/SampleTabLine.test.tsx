import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-dom")>();
  return {
    ...actual,
    createPortal: (node: unknown) => node,
  };
});

import { Dialog, DialogBackdrop } from "../ui/dialog";
import { Sheet, SheetBackdrop } from "../ui/sheet";
import { SampleTabLine } from "./SampleTabLine";

function extractZIndex(classList: string): number {
  const arbitrary = /(?:^|\s)z-\[(\d+)\](?:\s|$)/.exec(classList);
  if (arbitrary) return Number(arbitrary[1]);
  const scale = /(?:^|\s)z-(\d+)(?:\s|$)/.exec(classList);
  if (scale) return Number(scale[1]);
  return 0;
}

function classOf(html: string, marker: string): string {
  const escaped = marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const tag = new RegExp(`<[^>]*${escaped}[^>]*>`).exec(html)?.[0] ?? "";
  return /class="([^"]*)"/.exec(tag)?.[1] ?? "";
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("SampleTabLine", () => {
  it("stacks above dialogs, sheets and mobile sidebar portals and stays interactive", () => {
    vi.stubGlobal("document", { body: {} });
    const barHtml = renderToStaticMarkup(<SampleTabLine onLeave={() => {}} />);
    const dialogHtml = renderToStaticMarkup(
      <Dialog open>
        <DialogBackdrop />
      </Dialog>,
    );
    const sheetHtml = renderToStaticMarkup(
      <Sheet open>
        <SheetBackdrop />
      </Sheet>,
    );

    const barClasses = classOf(barHtml, 'data-testid="sample-tab-line"');
    const dialogBackdropZ = extractZIndex(classOf(dialogHtml, 'data-slot="dialog-backdrop"'));
    const sheetBackdropZ = extractZIndex(classOf(sheetHtml, 'data-slot="sheet-backdrop"'));
    const barZ = extractZIndex(barClasses);

    expect(dialogBackdropZ).toBeGreaterThan(0);
    expect(sheetBackdropZ).toBeGreaterThan(0);
    expect(barZ).toBeGreaterThan(Math.max(dialogBackdropZ, sheetBackdropZ));
    expect(barClasses).toContain("pointer-events-auto");
    expect(barHtml).toContain('aria-live="off"');
  });

  it("accurately states what is a sample and what is real", () => {
    vi.stubGlobal("document", { body: {} });
    const html = renderToStaticMarkup(<SampleTabLine onLeave={() => {}} />);
    const text = html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();

    expect(text).toContain(
      "Bots, tasks and AI plans here are samples. Chats, files and apps are yours and real.",
    );
    expect(text).not.toContain("nothing you do with them is saved");
  });
});
