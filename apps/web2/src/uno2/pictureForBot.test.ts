import { describe, expect, it, vi } from "vitest";

import { MAX_PICTURE_BYTES, needsRedraw, pictureForBot } from "./pictureForBot";

const file = (name: string, type: string, size = 4) =>
  new File([new Uint8Array(size)], name, { type });

describe("a picture the bot can read", () => {
  it("leaves ordinary pictures alone", async () => {
    const shot = file("shot.png", "image/png");
    const redraw = vi.fn(async () => null);
    expect(await pictureForBot(shot, redraw)).toBe(shot);
    expect(needsRedraw(file("shot.png", ""))).toBe(false);
    expect(redraw).not.toHaveBeenCalled();
  });

  it("redraws what the bot's eyes can't take: BMP, AVIF, a huge screenshot", async () => {
    const redraw = vi.fn(async () => new Blob(["jpeg"], { type: "image/jpeg" }));
    for (const picture of [
      file("scan.bmp", "image/bmp"),
      file("photo.avif", "image/avif"),
      file("wall.png", "image/png", MAX_PICTURE_BYTES + 1),
    ]) {
      const ready = await pictureForBot(picture, redraw);
      expect(ready.type).toBe("image/jpeg");
      expect(ready.name).toBe(picture.name.replace(/\.\w+$/, ".jpg"));
    }
  });

  it("sends what the browser can't open as it is", async () => {
    const photo = file("photo.heic", "image/heic");
    const ready = await pictureForBot(photo, async () => {
      throw new Error("can't decode");
    });
    expect(ready).toBe(photo);
  });
});
