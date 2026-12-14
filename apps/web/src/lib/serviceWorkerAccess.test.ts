import { describe, expect, it } from "vitest";

import { serviceWorkerContainer } from "./serviceWorkerAccess";

const fakeWindow = (input: { origin: string; secure?: boolean; throws?: boolean }) => {
  const navigator = {};
  Object.defineProperty(navigator, "serviceWorker", {
    get() {
      if (input.throws) throw new DOMException("sandboxed", "SecurityError");
      return { register: () => Promise.resolve() };
    },
  });
  return {
    origin: input.origin,
    isSecureContext: input.secure ?? true,
    navigator,
  } as unknown as Window & typeof globalThis;
};

describe("serviceWorkerContainer", () => {
  it("is null in a sandboxed frame (opaque origin) without touching the property", () => {
    expect(serviceWorkerContainer(fakeWindow({ origin: "null", throws: true }))).toBeNull();
  });

  it("is null when reading it throws, or the page isn't secure", () => {
    expect(serviceWorkerContainer(fakeWindow({ origin: "https://x", throws: true }))).toBeNull();
    expect(serviceWorkerContainer(fakeWindow({ origin: "http://x", secure: false }))).toBeNull();
  });

  it("returns it on a normal page", () => {
    expect(serviceWorkerContainer(fakeWindow({ origin: "https://x" }))).not.toBeNull();
  });
});
