/**
 * Stills and films of the running app for `shots.mjs`. A film is what the
 * browser paints (CDP screencast), frame by frame. With `H264_ENCODER` set to
 * the web build of the npm package `h264-mp4-encoder` it becomes an .mp4;
 * without it the frames stay beside as .jpg.
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const FPS = 25;

/** A pointer drawn by the script: a headless browser has none to show. */
export const POINTER = () => {
  const put = () => {
    if (!document.documentElement || document.getElementById("shot-pointer")) return;
    const pointer = document.createElement("div");
    pointer.id = "shot-pointer";
    pointer.style.cssText =
      "position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;transform:translate(-100px,-100px)";
    pointer.innerHTML =
      '<svg width="22" height="28" viewBox="0 0 22 28"><path d="M2 2v19l5-4.6 3.4 7.9 3.7-1.6-3.4-7.7h7z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    document.documentElement.append(pointer);
    addEventListener(
      "mousemove",
      (event) =>
        (pointer.style.transform = `translate(${event.clientX - 2}px,${event.clientY - 2}px)`),
      true,
    );
    addEventListener(
      "mousedown",
      (event) => {
        const ring = document.createElement("div");
        ring.style.cssText = `position:fixed;left:${event.clientX - 14}px;top:${event.clientY - 14}px;width:28px;height:28px;border-radius:50%;border:2px solid #8b8b8b;z-index:2147483646;pointer-events:none`;
        document.documentElement.append(ring);
        ring
          .animate(
            [
              { transform: "scale(.4)", opacity: 0.9 },
              { transform: "scale(1.3)", opacity: 0 },
            ],
            { duration: 420 },
          )
          .finished.then(() => ring.remove());
      },
      true,
    );
  };
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", put);
  else put();
};

/** Films what happens in `act`; returns the length in seconds. */
export async function film(page, file, act) {
  const cdp = await page.context().newCDPSession(page);
  const shots = [];
  cdp.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
    shots.push({ at: metadata.timestamp, data });
    void cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => undefined);
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 94, everyNthFrame: 1 });
  const started = Date.now() / 1000;
  await page.waitForTimeout(200);
  let failure = null;
  try {
    await act();
  } catch (error) {
    failure = error;
  }
  await page.waitForTimeout(300);
  const ended = Date.now() / 1000;
  await cdp.send("Page.stopScreencast").catch(() => undefined);
  await cdp.detach().catch(() => undefined);
  if (failure) throw failure;

  // An even pace: every 40 ms shows the last thing painted by then.
  const frames = [];
  let index = 0;
  for (let time = started; time <= ended; time += 1 / FPS) {
    while (index + 1 < shots.length && shots[index + 1].at <= time) index += 1;
    frames.push(index);
  }
  await mkdir(dirname(file), { recursive: true });
  if (process.env.H264_ENCODER) await encode(page.context().browser(), file, shots, frames);
  else {
    await rm(`${file}.frames`, { recursive: true, force: true });
    await mkdir(`${file}.frames`, { recursive: true });
    for (const [number, shot] of shots.entries()) {
      await writeFile(
        `${file}.frames/${String(number).padStart(5, "0")}.jpg`,
        Buffer.from(shot.data, "base64"),
      );
    }
  }
  return frames.length / FPS;
}

/** The encoder works inside a blank page of its own: it sees pixels and nothing else. */
async function encode(browser, file, shots, frames) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.addScriptTag({ path: process.env.H264_ENCODER });
  await page.evaluate(
    async ({ first, fps }) => {
      const picture = await createImageBitmap(
        await (await fetch(`data:image/jpeg;base64,${first}`)).blob(),
      );
      const canvas = new OffscreenCanvas(picture.width & ~1, picture.height & ~1);
      const encoder = await window.HME.createH264MP4Encoder();
      encoder.width = canvas.width;
      encoder.height = canvas.height;
      encoder.frameRate = fps;
      encoder.quantizationParameter = 20;
      encoder.speed = 4;
      encoder.groupOfPictures = fps * 4;
      encoder.initialize();
      const brush = canvas.getContext("2d", { willReadFrequently: true });
      window.film = {
        encoder,
        async paint(data, times) {
          const next = await createImageBitmap(
            await (await fetch(`data:image/jpeg;base64,${data}`)).blob(),
          );
          brush.drawImage(next, 0, 0, canvas.width, canvas.height);
          const pixels = brush.getImageData(0, 0, canvas.width, canvas.height).data;
          for (let time = 0; time < times; time += 1) encoder.addFrameRgba(pixels);
        },
      };
    },
    { first: shots[0].data, fps: FPS },
  );
  for (let position = 0; position < frames.length; ) {
    let times = 1;
    while (frames[position + times] === frames[position]) times += 1;
    await page.evaluate(({ data, times }) => window.film.paint(data, times), {
      data: shots[frames[position]].data,
      times,
    });
    position += times;
  }
  const bytes = await page.evaluate(() => {
    const { encoder } = window.film;
    encoder.finalize();
    const file = encoder.FS.readFile(encoder.outputFilename);
    let text = "";
    for (let start = 0; start < file.length; start += 32768) {
      text += String.fromCharCode(...file.subarray(start, start + 32768));
    }
    return btoa(text);
  });
  await writeFile(file, withKeyframes(Buffer.from(bytes, "base64")));
  await context.close();
}

/** The boxes inside `box` (the whole file when there is none), as [type, start, header, end]. */
function* boxes(file, [, from, header, to] = ["", 0, 0, file.length]) {
  for (let start = from + header; start + 8 <= to; ) {
    const size = file.readUInt32BE(start) || to - start;
    yield [file.toString("latin1", start + 4, start + 8), start, 8, start + size];
    start += size;
  }
}

/**
 * The encoder leaves out which frames stand on their own (`stss`), and a player
 * then shows a wrong picture after every jump along the film. This writes it in.
 */
function withKeyframes(file) {
  const inside = (box, type) => [...boxes(file, box)].find(([name]) => name === type);
  const path = [];
  for (const type of ["moov", "trak", "mdia", "minf", "stbl"]) path.push(inside(path.at(-1), type));
  const table = path.at(-1);
  if (inside(table, "stss")) return file;
  const at = (type) => inside(table, type)[1] + 12;
  const [sizes, runs, chunks] = [at("stsz"), at("stsc"), at("stco")];
  const keys = [];
  let frame = 0;
  for (let chunk = 0; chunk < file.readUInt32BE(chunks); chunk += 1) {
    let run = file.readUInt32BE(runs) - 1;
    while (run > 0 && file.readUInt32BE(runs + 4 + run * 12) > chunk + 1) run -= 1;
    let offset = file.readUInt32BE(chunks + 4 + chunk * 4);
    for (let left = file.readUInt32BE(runs + 8 + run * 12); left > 0; left -= 1, frame += 1) {
      const size = file.readUInt32BE(sizes + 8 + frame * 4);
      for (let unit = offset; unit < offset + size; unit += 4 + file.readUInt32BE(unit)) {
        if ((file[unit + 4] & 31) === 5) {
          keys.push(frame + 1);
          break;
        }
      }
      offset += size;
    }
  }
  const added = Buffer.alloc(16 + keys.length * 4);
  added.writeUInt32BE(added.length, 0);
  added.write("stss", 4, "latin1");
  added.writeUInt32BE(keys.length, 12);
  keys.forEach((key, index) => added.writeUInt32BE(key, 16 + index * 4));
  for (const [, start, , end] of path) file.writeUInt32BE(end - start + added.length, start);
  return Buffer.concat([file.subarray(0, table[3]), added, file.subarray(table[3])]);
}

/** Moves the pointer the way a hand does, so a film can be followed. */
export async function glide(page, target, { steps = 22 } = {}) {
  const box = "x" in target ? target : await target.boundingBox();
  if (!box) throw new Error("nothing to point at");
  const x = box.x + (box.width ?? 0) / 2;
  const y = box.y + (box.height ?? 0) / 2;
  await page.mouse.move(x, y, { steps });
  return { x, y };
}
export async function press(page, target, options) {
  const point = await glide(page, target, options);
  await page.waitForTimeout(160);
  await page.mouse.click(point.x, point.y);
}
