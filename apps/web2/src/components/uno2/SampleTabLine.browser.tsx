import "../../index.css";

import { page } from "vitest/browser";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { addressWithoutSamples } from "../../uno2/leaveSamples";
import { Dialog, DialogPopup } from "../ui/dialog";
import { Sheet, SheetPopup } from "../ui/sheet";
import { SampleTabLine } from "./SampleTabLine";

function Screen() {
  return (
    <div className="flex h-dvh! w-full flex-col" data-testid="screen">
      <div className="min-h-0 flex-1" />
      <button type="button" data-testid="composer" className="h-10 shrink-0">
        Send
      </button>
      <div className="fixed right-0 bottom-0 h-6 w-20" data-testid="docked" />
    </div>
  );
}

const box = (id: string) =>
  document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect();

describe("SampleTabLine", () => {
  let root: HTMLElement | null = null;
  afterEach(() => {
    root?.remove();
    root = null;
  });

  for (const width of [360, 1280]) {
    it(`stays under the screen at ${width}px and covers nothing of it`, async () => {
      await page.viewport(width, 700);
      root = document.createElement("div");
      root.id = "root";
      document.body.append(root);
      const onLeave = vi.fn();
      const screen = await render(
        <>
          <Screen />
          <SampleTabLine onLeave={onLeave} />
        </>,
        { container: root },
      );
      await expect.element(page.getByTestId("sample-tab-line")).toBeVisible();

      const line = box("sample-tab-line");
      expect(line.bottom).toBe(700);
      expect(line.height).toBeGreaterThanOrEqual(28);
      expect(box("composer").bottom).toBeLessThanOrEqual(line.top);
      expect(box("docked").bottom).toBeLessThanOrEqual(line.top);
      // The words that matter are whole on a phone too.
      const words = document.querySelector('[data-testid="sample-tab-line"] p')!;
      expect(words.scrollWidth).toBeLessThanOrEqual(words.clientWidth);

      await page.getByRole("button", { name: "Leave samples" }).click();
      expect(onLeave).toHaveBeenCalledOnce();

      await screen.unmount();
      expect(document.documentElement.dataset.sampleTab).toBeUndefined();
    });
  }

  it("stays visible and clickable over an open dialog and a mobile sheet", async () => {
    await page.viewport(360, 700);
    root = document.createElement("div");
    root.id = "root";
    document.body.append(root);
    const onLeave = vi.fn();
    const screen = await render(
      <>
        <Dialog open>
          <DialogPopup>Dialog body</DialogPopup>
        </Dialog>
        <SampleTabLine onLeave={onLeave} />
      </>,
      { container: root },
    );

    await expect.element(page.getByTestId("sample-tab-line")).toBeVisible();
    await page.getByRole("button", { name: "Leave samples" }).click();
    expect(onLeave).toHaveBeenCalledTimes(1);

    await screen.rerender(
      <>
        <Sheet open>
          <SheetPopup side="left">Mobile sidebar</SheetPopup>
        </Sheet>
        <SampleTabLine onLeave={onLeave} />
      </>,
    );

    await expect.element(page.getByTestId("sample-tab-line")).toBeVisible();
    await page.getByRole("button", { name: "Leave samples" }).click();
    expect(onLeave).toHaveBeenCalledTimes(2);
    await screen.unmount();
  });

  it("leaves to Home without the samples", () => {
    expect(addressWithoutSamples("https://app.uno4.work/bots/scout?demo=1&x=2", false)).toBe(
      "https://app.uno4.work/?x=2",
    );
    expect(addressWithoutSamples("uno-work://app/index.html?demo=1#/bots/scout", true)).toBe(
      "uno-work://app/index.html#/",
    );
  });
});
