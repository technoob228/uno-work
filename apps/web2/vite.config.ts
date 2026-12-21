import { readFileSync } from "node:fs";
import tailwindcss from "@tailwindcss/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import babel from "@rolldown/plugin-babel";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import { defineConfig } from "vite";
import pkg from "./package.json" with { type: "json" };

/**
 * `dist/manifest.json` with the build time as `serial`: the desktop shell
 * compares it with a downloaded interface (UI over the air) so a newer app
 * release beats an older cached UI. Unsigned on purpose — the files here are
 * part of the signed app itself.
 */
function builtinUiManifest() {
  return {
    name: "uno-builtin-ui-manifest",
    apply: "build" as const,
    generateBundle(this: { emitFile: (file: { type: "asset"; fileName: string; source: string }) => void }) {
      const serial = Number(new Date().toISOString().replace(/\D/g, "").slice(0, 14));
      this.emitFile({
        type: "asset",
        fileName: "manifest.json",
        source: `${JSON.stringify({ format: "uno-ui-builtin/1", app: "work2", serial }, null, 2)}\n`,
      });
    },
  };
}

const appVersion = (() => {
  try {
    const raw = readFileSync(new URL("../server/package.json", import.meta.url), "utf8");
    const parsed = JSON.parse(raw) as { version?: unknown };
    if (typeof parsed.version === "string" && parsed.version.trim().length > 0) {
      return parsed.version.trim();
    }
  } catch {
    // fallback to package.json version
  }
  return pkg.version;
})();

const port = Number(process.env.PORT ?? 5734);
const host = process.env.HOST?.trim() || "localhost";
const configuredHttpUrl = process.env.VITE_HTTP_URL?.trim();
const configuredWsUrl = process.env.VITE_WS_URL?.trim();
const configuredHostedAppUrl = (() => {
  if (process.env.VERCEL_ENV === "production" && process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  }
  if (process.env.VERCEL_URL) {
    return `https://${process.env.VERCEL_URL}`;
  }
  return process.env.VITE_HOSTED_APP_URL?.trim();
})();
const sourcemapEnv = process.env.T3CODE_WEB_SOURCEMAP?.trim().toLowerCase();

const buildSourcemap =
  sourcemapEnv === "0" || sourcemapEnv === "false"
    ? false
    : sourcemapEnv === "hidden"
      ? "hidden"
      : true;

function resolveDevProxyTarget(wsUrl: string | undefined): string | undefined {
  if (!wsUrl) {
    return undefined;
  }

  try {
    const url = new URL(wsUrl);
    if (url.protocol === "ws:") {
      url.protocol = "http:";
    } else if (url.protocol === "wss:") {
      url.protocol = "https:";
    }
    url.pathname = "";
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return undefined;
  }
}

const devProxyTarget = resolveDevProxyTarget(configuredWsUrl);

export default defineConfig(({ mode }) => {
  // Web lite (src/lite): My Uno only, for app.uno4.work without a cloud
  // computer. `vite build --mode lite` (or VITE_UNO_WORK_LITE=1) → dist-lite.
  const lite = mode === "lite" || process.env.VITE_UNO_WORK_LITE?.trim() === "1";
  return {
    plugins: [
      builtinUiManifest(),
      tanstackRouter(),
      react(),
      babel({
        // We need to be explicit about the parser options after moving to @vitejs/plugin-react v6.0.0
        // This is because the babel plugin only automatically parses typescript and jsx based on relative paths (e.g. "**/*.ts")
        // whereas the previous version of the plugin parsed all files with a .ts extension.
        // This is causing our packages/ directory to fail to parse, as they are not relative to the CWD.
        parserOpts: { plugins: ["typescript", "jsx"] },
        presets: [reactCompilerPreset()],
      }),
      tailwindcss(),
    ],
    optimizeDeps: {
      include: [
        "@pierre/diffs",
        "@pierre/diffs/react",
        "@pierre/diffs/worker/worker.js",
        "effect/Array",
        "effect/Order",
      ],
    },
    define: {
      "import.meta.env.VITE_HTTP_URL": JSON.stringify(configuredHttpUrl ?? ""),
      // In dev mode, tell the web app where the WebSocket server lives
      "import.meta.env.VITE_WS_URL": JSON.stringify(configuredWsUrl ?? ""),
      "import.meta.env.VITE_HOSTED_APP_URL": JSON.stringify(configuredHostedAppUrl ?? ""),
      "import.meta.env.APP_VERSION": JSON.stringify(appVersion),
      // Set by the over-the-air publish build (deploy-work-ui.sh --version).
      "import.meta.env.UNO_UI_VERSION": JSON.stringify(process.env.UNO_UI_VERSION?.trim() ?? ""),
      "import.meta.env.VITE_UNO_WORK_LITE": JSON.stringify(lite ? "1" : ""),
    },
    resolve: {
      tsconfigPaths: true,
    },
    server: {
      host,
      port,
      strictPort: true,
      ...(devProxyTarget
        ? {
            proxy: {
              "/.well-known": {
                target: devProxyTarget,
                changeOrigin: true,
              },
              "/api": {
                target: devProxyTarget,
                changeOrigin: true,
              },
              "/attachments": {
                target: devProxyTarget,
                changeOrigin: true,
              },
              "/office-engine": {
                target: devProxyTarget,
                changeOrigin: true,
              },
            },
          }
        : {}),
      hmr: {
        // Explicit config so Vite's HMR WebSocket connects reliably
        // inside Electron's BrowserWindow. Vite 8 uses console.debug for
        // connection logs — enable "Verbose" in DevTools to see them.
        protocol: "ws",
        host,
      },
    },
    build: {
      outDir: lite ? "dist-lite" : "dist",
      assetsDir: "assets2",
      emptyOutDir: true,
      sourcemap: buildSourcemap,
      rollupOptions: {
        input: lite
          ? { main: "index.html" }
          : {
              main: "index.html",
              // The page behind a share link to a Word/Excel/PowerPoint file; the
              // daemon serves it at /s/<token> (apps/server/src/files/http.ts).
              officeShare: "office-share.html",
            },
      },
    },
  };
});
