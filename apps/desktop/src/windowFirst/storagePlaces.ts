/**
 * Reads and writes the browser storage of an address nobody has open, with a
 * hidden page there (carryStorage.ts). The page is ours and empty: whoever
 * listens on that port is never asked for anything.
 *
 * A view without a window, on purpose: a hidden window is still one of "all
 * windows" for everything in the app that goes through them (themes, the Dock,
 * "the last window was closed").
 */
import * as Crypto from "node:crypto";

import { type Session, WebContentsView } from "electron";

import type { StoragePlaces } from "./carryStorage.ts";
import {
  readPageStorage,
  UNFINISHED_KEY,
  writePageStorage,
  type PageStorage,
} from "./pageStorage.ts";

/** One step, and all of them: the person has no window to look at meanwhile. */
const STEP_TIMEOUT_MS = 10_000;
const TOTAL_TIMEOUT_MS = 20_000;
/** Always left for a step: putting things back must get its chance. */
const LAST_TIMEOUT_MS = 3_000;

/**
 * Only for the time before the app's own window: while `use` runs, every
 * `http:` request of this session ends here.
 */
export async function withStoragePlaces<T>(
  session: Session,
  use: (places: StoragePlaces) => Promise<T>,
): Promise<T> {
  const startedAt = Date.now();
  const path = `/${Crypto.randomUUID()}`;
  session.protocol.handle("http", (request) =>
    new URL(request.url).pathname === path
      ? new Response("<!doctype html><title></title>", {
          headers: {
            "content-type": "text/html; charset=utf-8",
            "content-security-policy": "default-src 'none'",
            "cache-control": "no-store",
          },
        })
      : new Response(null, { status: 404 }),
  );

  const inPage = async <R>(port: number, script: string): Promise<R> => {
    // Held by name until the end: a view nobody refers to is collected as garbage, and its page
    // goes with it in the middle of loading ("ERR_FAILED").
    const view = new WebContentsView({
      webPreferences: { session, sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    const { webContents } = view;
    const left = TOTAL_TIMEOUT_MS - (Date.now() - startedAt);
    const timeoutMs = Math.max(LAST_TIMEOUT_MS, Math.min(STEP_TIMEOUT_MS, left));
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        webContents
          .loadURL(`http://127.0.0.1:${port}${path}`)
          .then(() => webContents.executeJavaScript(script) as Promise<R>),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error("took too long")), timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      if (!webContents.isDestroyed()) view.webContents.close();
    }
  };
  const change = async (port: number, script: string) => {
    await inPage(port, `(async () => { ${script}; })()`);
    session.flushStorageData();
  };

  try {
    return await use({
      read: (port) =>
        inPage<PageStorage>(port, `(${readPageStorage})(${JSON.stringify(UNFINISHED_KEY)})`),
      write: async (port, storage) => {
        const [text, key] = [storage.text, UNFINISHED_KEY].map((arg) => JSON.stringify(arg));
        // On the disk before anything is erased: after a crash in the middle
        // the place must still look unfinished.
        await change(port, `localStorage.setItem(${key}, "1")`);
        await change(port, `await (${writePageStorage})(${text}, ${key})`);
      },
      forget: (port, keys) =>
        change(port, `for (const key of ${JSON.stringify(keys)}) localStorage.removeItem(key)`),
    });
  } finally {
    session.protocol.unhandle("http");
  }
}
