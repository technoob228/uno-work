import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const electronMocks = vi.hoisted(() => {
  let userDataDir = "/tmp";
  const createdWindows: Array<{
    readonly webContents: {
      send: ReturnType<typeof vi.fn>;
      isLoadingMainFrame: () => boolean;
      on: ReturnType<typeof vi.fn>;
      once: ReturnType<typeof vi.fn>;
      focus: ReturnType<typeof vi.fn>;
      setWindowOpenHandler: ReturnType<typeof vi.fn>;
    };
    isDestroyed: () => boolean;
    isVisible: () => boolean;
    isFocused: () => boolean;
    destroy: ReturnType<typeof vi.fn>;
    on: ReturnType<typeof vi.fn>;
    once: ReturnType<typeof vi.fn>;
    loadURL: ReturnType<typeof vi.fn>;
    setVisibleOnAllWorkspaces: ReturnType<typeof vi.fn>;
    setAlwaysOnTop: ReturnType<typeof vi.fn>;
    setBounds: ReturnType<typeof vi.fn>;
    getBounds: () => { x: number; y: number; width: number; height: number };
  }> = [];

  class FakeBrowserWindow {
    destroyed = false;
    webContents = {
      send: vi.fn(),
      isLoadingMainFrame: () => false,
      on: vi.fn(),
      once: vi.fn(),
      focus: vi.fn(),
      setWindowOpenHandler: vi.fn(),
    };
    constructor(_opts?: unknown) {
      createdWindows.push(this);
    }
    isDestroyed() {
      return this.destroyed;
    }
    isVisible() {
      return false;
    }
    isFocused() {
      return false;
    }
    destroy = vi.fn(() => {
      this.destroyed = true;
    });
    on = vi.fn();
    once = vi.fn();
    loadURL = vi.fn(async () => undefined);
    setVisibleOnAllWorkspaces = vi.fn();
    setAlwaysOnTop = vi.fn();
    setBounds = vi.fn();
    getBounds = () => ({ x: 0, y: 0, width: 520, height: 64 });
  }

  return {
    getUserDataDir: () => userDataDir,
    setUserDataDir: (dir: string) => {
      userDataDir = dir;
    },
    createdWindows,
    FakeBrowserWindow,
  };
});

vi.mock("electron", () => ({
  app: {
    isPackaged: false,
    getName: () => "Uno Work",
    getPath: () => electronMocks.getUserDataDir(),
  },
  BrowserWindow: electronMocks.FakeBrowserWindow,
  clipboard: {
    readText: vi.fn(() => ""),
    writeText: vi.fn(),
  },
  desktopCapturer: {
    getSources: vi.fn(async () => []),
  },
  dialog: {
    showMessageBox: vi.fn(async () => ({ response: 0 })),
  },
  globalShortcut: {
    register: vi.fn(() => true),
    unregister: vi.fn(),
  },
  screen: {
    getCursorScreenPoint: () => ({ x: 0, y: 0 }),
    getDisplayNearestPoint: () => ({
      workArea: { x: 0, y: 0, width: 1440, height: 900 },
    }),
    getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1440, height: 900 } }],
  },
  shell: {
    openExternal: vi.fn(async () => undefined),
  },
  systemPreferences: {
    getMediaAccessStatus: vi.fn(() => "granted"),
    isTrustedAccessibilityClient: vi.fn(() => true),
    askForMediaAccess: vi.fn(async () => true),
  },
}));

import { createMacosComputerActionsController } from "./macosComputerActions.ts";
import { readRegisteredProjectRoots } from "./summonProjectRoot.ts";
import { createSummonController, type SummonController } from "./summonWindow.ts";

type ConfirmShellFn = NonNullable<
  NonNullable<Parameters<typeof createMacosComputerActionsController>[0]>["confirmShell"]
>;

let tmpRoot = "";
let userDataDir = "";
let projectRoot = "";
let secondProjectRoot = "";
let outsideDir = "";
let dbPath = "";

const activeControllers: SummonController[] = [];

function createProjectsDb(filePath: string, roots: ReadonlyArray<{ id: string; root: string }>) {
  if (FS.existsSync(filePath)) FS.rmSync(filePath, { force: true });
  const db = new DatabaseSync(filePath);
  db.exec(`
    CREATE TABLE projection_projects (
      project_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      workspace_root TEXT NOT NULL,
      default_model TEXT,
      scripts_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT
    );
  `);
  const insert = db.prepare(
    `INSERT INTO projection_projects
      (project_id, title, workspace_root, scripts_json, created_at, updated_at, deleted_at)
     VALUES (?, ?, ?, '[]', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', NULL)`,
  );
  for (const entry of roots) {
    insert.run(entry.id, entry.id, entry.root);
  }
  db.close();
}

beforeAll(() => {
  // Always use `/tmp` on POSIX so `realpath` resolves under `/tmp` (or `/private/tmp` on
  // macOS, which normalizes to `/tmp`), never `/var/...` (blocked as a system directory).
  const baseTmp = process.platform === "win32" ? OS.tmpdir() : "/tmp";
  tmpRoot = FS.mkdtempSync(Path.join(baseTmp, "uno-computer-actions-"));
  userDataDir = Path.join(tmpRoot, "userdata");
  projectRoot = Path.join(tmpRoot, "project-alpha");
  secondProjectRoot = Path.join(tmpRoot, "project-beta");
  outsideDir = Path.join(tmpRoot, "outside");
  dbPath = Path.join(tmpRoot, "state.sqlite");

  electronMocks.setUserDataDir(userDataDir);
  FS.mkdirSync(userDataDir, { recursive: true });
  FS.mkdirSync(projectRoot, { recursive: true });
  FS.mkdirSync(secondProjectRoot, { recursive: true });
  FS.mkdirSync(outsideDir, { recursive: true });

  FS.writeFileSync(Path.join(projectRoot, "README.md"), "# Project Alpha\n", "utf8");
  FS.writeFileSync(Path.join(secondProjectRoot, "README.md"), "# Project Beta\n", "utf8");
  FS.writeFileSync(Path.join(outsideDir, "secret.txt"), "outside-secret\n", "utf8");

  FS.symlinkSync(Path.join(outsideDir, "secret.txt"), Path.join(projectRoot, "link-to-outside"));
  FS.symlinkSync(outsideDir, Path.join(projectRoot, "link-to-outside-dir"));

  createProjectsDb(dbPath, [
    { id: "proj-alpha", root: projectRoot },
    { id: "proj-beta", root: secondProjectRoot },
  ]);
});

afterEach(() => {
  for (const controller of activeControllers.splice(0)) {
    controller.dispose();
  }
  electronMocks.createdWindows.length = 0;
  createProjectsDb(dbPath, [
    { id: "proj-alpha", root: projectRoot },
    { id: "proj-beta", root: secondProjectRoot },
  ]);
});

afterAll(() => {
  if (tmpRoot) {
    FS.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

describe("macosComputerActions run_shell project root containment", () => {
  it("runs `cat README.md` inside selected project without confirmation", async () => {
    const confirmShell = vi.fn(async () => false);
    const controller = createMacosComputerActionsController({
      platform: "darwin",
      confirmShell,
      getProjectRoot: () => projectRoot,
    });

    const result = await controller.execute({
      type: "run_shell",
      command: "cat README.md",
    });

    expect(confirmShell).not.toHaveBeenCalled();
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.output).toContain("# Project Alpha");
    }
  });

  it("asks for confirmation for `cat README.md` when no project is selected", async () => {
    const confirmShell = vi.fn<ConfirmShellFn>(async () => false);
    const controller = createMacosComputerActionsController({
      platform: "darwin",
      confirmShell,
      getProjectRoot: () => null,
    });

    const result = await controller.execute({
      type: "run_shell",
      command: "cat README.md",
      cwd: projectRoot,
    });

    expect(confirmShell).toHaveBeenCalledTimes(1);
    expect(confirmShell.mock.calls[0]?.[0]?.decision).toMatchObject({
      kind: "confirm-change",
      reason: "no project folder is selected",
    });
    expect(result).toMatchObject({ ok: false, reason: "cancelled" });
  });

  it("asks for confirmation when path escapes the selected project directly or through a symlink", async () => {
    const confirmShell = vi.fn(async () => false);
    const controller = createMacosComputerActionsController({
      platform: "darwin",
      confirmShell,
      getProjectRoot: () => projectRoot,
    });

    const relativeEscape = await controller.execute({
      type: "run_shell",
      command: "cat ../outside/secret.txt",
    });
    expect(relativeEscape).toMatchObject({ ok: false, reason: "cancelled" });

    const symlinkFileEscape = await controller.execute({
      type: "run_shell",
      command: "cat link-to-outside",
    });
    expect(symlinkFileEscape).toMatchObject({ ok: false, reason: "cancelled" });

    const symlinkCwdEscape = await controller.execute({
      type: "run_shell",
      command: "cat secret.txt",
      cwd: Path.join(projectRoot, "link-to-outside-dir"),
    });
    expect(symlinkCwdEscape).toMatchObject({ ok: false, reason: "cancelled" });

    const modelOutsideCwd = await controller.execute({
      type: "run_shell",
      command: "cat secret.txt",
      cwd: outsideDir,
    });
    expect(modelOutsideCwd).toMatchObject({ ok: false, reason: "cancelled" });

    expect(confirmShell).toHaveBeenCalledTimes(4);
  });
});

describe("summonController end-to-end project root plumbing", () => {
  function makeSummonController(options?: {
    readonly confirmShell?: ReturnType<typeof vi.fn<ConfirmShellFn>>;
    readonly mainWindow?: InstanceType<typeof electronMocks.FakeBrowserWindow> | null;
  }) {
    const confirmShell = options?.confirmShell ?? vi.fn<ConfirmShellFn>(async () => false);
    const mainWin =
      options?.mainWindow === undefined
        ? new electronMocks.FakeBrowserWindow()
        : options.mainWindow;
    const controller = createSummonController({
      preloadPath: "/tmp/preload.cjs",
      getAppBaseUrl: () => "http://127.0.0.1:13773",
      getMainWindow: () => mainWin as unknown as Electron.BrowserWindow | null,
      revealMainWindow: vi.fn(),
      getAppDisplayName: () => "Uno Work",
      isQuitting: () => false,
      getInitialConfig: () => ({
        enabled: false,
        toggleShortcut: "",
        voiceShortcut: "",
        screenShortcut: "",
        botShortcuts: {},
      }),
      persistConfig: vi.fn(),
      appBaseDir: tmpRoot,
      disableGlobalHotkeys: true,
      listRegisteredProjectRoots: () => readRegisteredProjectRoots(dbPath),
      createComputerActions: (opts) =>
        createMacosComputerActionsController({
          ...opts,
          platform: "darwin",
          confirmShell,
        }),
      log: vi.fn(),
    });
    activeControllers.push(controller);
    return { controller, confirmShell, mainWin };
  }

  it("executes `cat README.md` without confirmation once a registered project is selected, and requires confirmation when cleared or escaping", async () => {
    const { controller, confirmShell, mainWin } = makeSummonController();

    // 1. No project selected yet → confirmation required.
    const beforeSelect = await controller.executeComputerAction({
      type: "run_shell",
      command: "cat README.md",
      cwd: projectRoot,
    });
    expect(beforeSelect).toMatchObject({ ok: false, reason: "cancelled" });
    expect(confirmShell).toHaveBeenCalledTimes(1);

    // 2. Main window reports the human-selected registered project → `cat README.md` runs silently.
    const accepted = controller.setProjectRoot(
      projectRoot,
      mainWin!.webContents as unknown as Electron.WebContents,
    );
    expect(accepted).toBe(FS.realpathSync(projectRoot));

    const insideRes = await controller.executeComputerAction({
      type: "run_shell",
      command: "cat README.md",
    });
    expect(insideRes.ok).toBe(true);
    if (insideRes.ok) {
      expect(insideRes.output).toContain("# Project Alpha");
    }
    expect(confirmShell).toHaveBeenCalledTimes(1);

    // 3. Even with project selected, escaping directly or via symlink requires confirmation.
    const escapeDirect = await controller.executeComputerAction({
      type: "run_shell",
      command: "cat ../outside/secret.txt",
    });
    expect(escapeDirect).toMatchObject({ ok: false, reason: "cancelled" });

    const escapeSymlink = await controller.executeComputerAction({
      type: "run_shell",
      command: "cat link-to-outside",
    });
    expect(escapeSymlink).toMatchObject({ ok: false, reason: "cancelled" });
    expect(confirmShell).toHaveBeenCalledTimes(3);

    // 4. Clearing selection sends `cat README.md` back to confirmation.
    expect(
      controller.setProjectRoot(null, mainWin!.webContents as unknown as Electron.WebContents),
    ).toBeNull();
    const afterClear = await controller.executeComputerAction({
      type: "run_shell",
      command: "cat README.md",
    });
    expect(afterClear).toMatchObject({ ok: false, reason: "cancelled" });
    expect(confirmShell).toHaveBeenCalledTimes(4);
  });

  it("rejects unregistered folders, unrecognized senders, and soft-deleted projects", async () => {
    const { controller, confirmShell, mainWin } = makeSummonController();
    const unknownSender = { id: 999 } as unknown as Electron.WebContents;

    // Unrecognized sender cannot set even a valid registered project.
    expect(controller.setProjectRoot(projectRoot, unknownSender)).toBeNull();
    expect(controller.getProjectRoot()).toBeNull();

    // Main window reporting an existing folder NOT in projection_projects is rejected.
    expect(
      controller.setProjectRoot(
        outsideDir,
        mainWin!.webContents as unknown as Electron.WebContents,
      ),
    ).toBeNull();
    expect(controller.getProjectRoot()).toBeNull();

    // Select a registered project, then soft-delete it in state.sqlite → revoked immediately.
    expect(
      controller.setProjectRoot(
        projectRoot,
        mainWin!.webContents as unknown as Electron.WebContents,
      ),
    ).toBe(FS.realpathSync(projectRoot));

    const db = new DatabaseSync(dbPath);
    db.prepare(
      "UPDATE projection_projects SET deleted_at = '2026-02-01T00:00:00Z' WHERE project_id = ?",
    ).run("proj-alpha");
    db.close();

    const afterDelete = await controller.executeComputerAction({
      type: "run_shell",
      command: "cat README.md",
    });
    expect(afterDelete).toMatchObject({ ok: false, reason: "cancelled" });
    expect(confirmShell).toHaveBeenCalledTimes(1);
  });

  it("prefers the Quick Bar selection over main window selection and falls back when pill clears", async () => {
    const { controller, confirmShell, mainWin } = makeSummonController();
    controller.warmUp();
    const pillWin = electronMocks.createdWindows.find((w) => w !== mainWin);
    expect(pillWin).toBeDefined();

    // Main window selects Project Alpha; pill selects Project Beta.
    controller.setProjectRoot(projectRoot, mainWin!.webContents as unknown as Electron.WebContents);
    controller.setProjectRoot(
      secondProjectRoot,
      pillWin!.webContents as unknown as Electron.WebContents,
    );

    const betaRes = await controller.executeComputerAction({
      type: "run_shell",
      command: "cat README.md",
    });
    expect(confirmShell).not.toHaveBeenCalled();
    expect(betaRes.ok).toBe(true);
    if (betaRes.ok) {
      expect(betaRes.output).toContain("# Project Beta");
    }

    // Pill switches to a general bot with no project (null) → falls back to main window's Project Alpha.
    controller.setProjectRoot(null, pillWin!.webContents as unknown as Electron.WebContents);

    const alphaRes = await controller.executeComputerAction({
      type: "run_shell",
      command: "cat README.md",
    });
    expect(confirmShell).not.toHaveBeenCalled();
    expect(alphaRes.ok).toBe(true);
    if (alphaRes.ok) {
      expect(alphaRes.output).toContain("# Project Alpha");
    }
  });
});
