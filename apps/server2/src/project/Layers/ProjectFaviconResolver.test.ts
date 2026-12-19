import * as NodeServices from "@effect/platform-node/NodeServices";
import { it, describe, expect } from "@effect/vitest";
import { Effect, FileSystem, Layer, Path } from "effect";

import { ProjectFaviconResolver } from "../Services/ProjectFaviconResolver.ts";
import { ProjectFaviconResolverLive } from "./ProjectFaviconResolver.ts";

const TestLayer = Layer.empty.pipe(
  Layer.provideMerge(ProjectFaviconResolverLive),
  Layer.provideMerge(NodeServices.layer),
);

const makeTempDir = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem.makeTempDirectoryScoped({
    prefix: "t3code-project-favicon-",
  });
});

const writeTextFile = Effect.fn("writeTextFile")(function* (
  cwd: string,
  relativePath: string,
  contents: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const absolutePath = path.join(cwd, relativePath);
  yield* fileSystem
    .makeDirectory(path.dirname(absolutePath), { recursive: true })
    .pipe(Effect.orDie);
  yield* fileSystem.writeFileString(absolutePath, contents).pipe(Effect.orDie);
});

it.layer(TestLayer)("ProjectFaviconResolverLive", (it) => {
  describe("resolvePath", () => {
    it.effect("prefers well-known favicon files", () =>
      Effect.gen(function* () {
        const resolver = yield* ProjectFaviconResolver;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "favicon.svg", "<svg>favicon</svg>");

        const resolved = yield* resolver.resolvePath(cwd);

        expect(resolved).not.toBeNull();
        expect(resolved).toContain("favicon.svg");
      }),
    );

    it.effect("resolves icon hrefs from project source files", () =>
      Effect.gen(function* () {
        const resolver = yield* ProjectFaviconResolver;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "index.html", '<link rel="icon" href="/brand/logo.svg">');
        yield* writeTextFile(cwd, "public/brand/logo.svg", "<svg>brand</svg>");

        const resolved = yield* resolver.resolvePath(cwd);

        expect(resolved).not.toBeNull();
        expect(resolved).toContain("public/brand/logo.svg");
      }),
    );

    it.effect("takes the icon the project names itself over a found favicon", () =>
      Effect.gen(function* () {
        const resolver = yield* ProjectFaviconResolver;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "favicon.svg", "<svg>favicon</svg>");
        yield* writeTextFile(cwd, ".uno/icon.png", "png");

        const resolved = yield* resolver.resolvePath(cwd);

        expect(resolved).toContain(".uno/icon.png");
      }),
    );

    it.effect("finds an icon kept below the root (a site or an app inside the project)", () =>
      Effect.gen(function* () {
        const resolver = yield* ProjectFaviconResolver;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "README.md", "# umbrella");
        yield* writeTextFile(cwd, "apps/marketing/public/favicon.ico", "ico");

        const resolved = yield* resolver.resolvePath(cwd);

        expect(resolved).toContain("apps/marketing/public/favicon.ico");
      }),
    );

    it.effect("prefers the nearest level, then a favicon over a logo, then the path", () =>
      Effect.gen(function* () {
        const resolver = yield* ProjectFaviconResolver;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "docs/logo.png", "png");
        yield* writeTextFile(cwd, "site/favicon.svg", "<svg>site</svg>");
        yield* writeTextFile(cwd, "landing/favicon.svg", "<svg>landing</svg>");
        yield* writeTextFile(cwd, "a/b/favicon.svg", "<svg>deeper</svg>");

        const resolved = yield* resolver.resolvePath(cwd);

        expect(resolved).toContain("landing/favicon.svg");
      }),
    );

    it.effect("ignores icons of dependencies, build output, hidden folders and symlinks", () =>
      Effect.gen(function* () {
        const resolver = yield* ProjectFaviconResolver;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const outside = yield* makeTempDir;
        yield* writeTextFile(outside, "favicon.svg", "<svg>outside</svg>");
        yield* fileSystem.symlink(outside, path.join(cwd, "linked")).pipe(Effect.orDie);
        yield* writeTextFile(cwd, "node_modules/pkg/favicon.ico", "ico");
        yield* writeTextFile(cwd, "dist/favicon.ico", "ico");
        yield* writeTextFile(cwd, "wt/copy/public/favicon.ico", "ico");
        yield* writeTextFile(cwd, ".cache/favicon.ico", "ico");
        yield* writeTextFile(cwd, "a/b/c/d/favicon.ico", "too deep");

        const resolved = yield* resolver.resolvePath(cwd);

        expect(resolved).toBeNull();
      }),
    );

    it.effect("skips a nested picture too big to be an icon", () =>
      Effect.gen(function* () {
        const resolver = yield* ProjectFaviconResolver;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "landing/logo.png", "x".repeat(1024 * 1024 + 1));
        yield* writeTextFile(cwd, "landing/assets/icon.png", "png");

        const resolved = yield* resolver.resolvePath(cwd);

        expect(resolved).toContain("landing/assets/icon.png");
      }),
    );

    it.effect("does not look below a home folder for some other project's icon", () =>
      Effect.gen(function* () {
        const resolver = yield* ProjectFaviconResolver;
        const home = yield* makeTempDir;
        yield* writeTextFile(home, "projects/shop/favicon.svg", "<svg>shop</svg>");
        const previousHome = process.env.HOME;
        const previousProfile = process.env.USERPROFILE;
        process.env.HOME = home;
        process.env.USERPROFILE = home;

        const resolved = yield* resolver.resolvePath(home).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              if (previousHome === undefined) delete process.env.HOME;
              else process.env.HOME = previousHome;
              if (previousProfile === undefined) delete process.env.USERPROFILE;
              else process.env.USERPROFILE = previousProfile;
            }),
          ),
        );

        expect(resolved).toBeNull();
      }),
    );

    it.effect("returns null when no icon is present", () =>
      Effect.gen(function* () {
        const resolver = yield* ProjectFaviconResolver;
        const cwd = yield* makeTempDir;

        const resolved = yield* resolver.resolvePath(cwd);

        expect(resolved).toBeNull();
      }),
    );
  });
});
