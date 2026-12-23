/**
 * Reads and writes the browser storage of an address nobody has open, with a
 * hidden page there (carryStorage.ts). The page is ours and empty: whoever
 * listens on that port is never asked for anything.
 */
import * as Crypto from "node:crypto";

import { BrowserWindow, type Session } from "electron";

import type { StoragePlaces } from "./carryStorage.ts";
import {
  readPageStorage,
  UNFINISHED_KEY,
  writePageStorage,
  type PageStorage,
} from "./pageStorage.ts";

const TIMEOUT_MS = 10_000;

/**
 * Only for the time before the app's own window: while `use` runs, every
 * `http:` request of this session ends here.
 */
export async function withStoragePlaces<T>(
  session: Session,
  use: (places: StoragePlaces) => Promise<T>,
): Promise<T> {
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
    const window = new BrowserWindow({
      show: false,
      webPreferences: { session, sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        window
          .loadURL(`http://127.0.0.1:${port}${path}`)
          .then(() => window.webContents.executeJavaScript(script) as Promise<R>),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error("took too long")), TIMEOUT_MS);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      window.destroy();
    }
  };

  try {
    return await use({
      read: (port) =>
        inPage<PageStorage>(port, `(${readPageStorage})(${JSON.stringify(UNFINISHED_KEY)})`),
      write: async (port, storage) => {
        const args = [storage.text, UNFINISHED_KEY].map((arg) => JSON.stringify(arg)).join(", ");
        await inPage(port, `(${writePageStorage})(${args})`);
        session.flushStorageData();
      },
    });
  } finally {
    session.protocol.unhandle("http");
  }
}
