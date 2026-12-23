import { fileURLToPath } from "node:url";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig, mergeConfig } from "vitest/config";

import viteConfig from "./vite.config";

const srcPath = fileURLToPath(new URL("./src", import.meta.url));

// vite.config.ts exports a config function (it reads `mode`); resolve it first.
export default defineConfig((env) =>
  mergeConfig(
    viteConfig(env),
    defineConfig({
      // The test server has no app page to show. Uno Work looks into every new
      // local port ("app discovery" asks for "/"), and Vite answered with the
      // app's index.html and compiled the whole app for it: a minute of work in
      // the process that also passes the clicks on, so any test could hang.
      appType: "custom",
      resolve: {
        alias: {
          "~": srcPath,
        },
      },
      server: {
        // The app dev server uses a fixed port, but browser tests need to allow
        // concurrent runs to claim the next available port.
        strictPort: false,
      },
      test: {
        include: ["src/components/**/*.browser.tsx"],
        browser: {
          enabled: true,
          provider: playwright(),
          instances: [{ browser: "chromium" }],
          headless: true,
          api: {
            strictPort: false,
          },
        },
        // One file at a time: side by side, a click sometimes waited until the
        // 30 s timeout, in a different test each run.
        fileParallelism: false,
        testTimeout: 30_000,
        hookTimeout: 30_000,
      },
    }),
  ),
);
