import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { readRegisteredProjectRoots, verifyRegisteredProjectRoot } from "./summonProjectRoot.ts";

let tmpRoot = "";
let registeredDir = "";
let deletedDir = "";
let unregisteredDir = "";
let symlinkToRegistered = "";
let regularFile = "";
let dbPath = "";

beforeAll(() => {
  const baseTmp = process.platform === "win32" ? OS.tmpdir() : "/tmp";
  tmpRoot = FS.mkdtempSync(Path.join(baseTmp, "uno-project-root-"));
  registeredDir = Path.join(tmpRoot, "registered-project");
  deletedDir = Path.join(tmpRoot, "deleted-project");
  unregisteredDir = Path.join(tmpRoot, "unregistered-project");
  symlinkToRegistered = Path.join(tmpRoot, "symlink-to-registered");
  regularFile = Path.join(tmpRoot, "not-a-dir.txt");
  dbPath = Path.join(tmpRoot, "state.sqlite");

  FS.mkdirSync(registeredDir, { recursive: true });
  FS.mkdirSync(deletedDir, { recursive: true });
  FS.mkdirSync(unregisteredDir, { recursive: true });
  FS.symlinkSync(registeredDir, symlinkToRegistered);
  FS.writeFileSync(regularFile, "hello\n", "utf8");

  const db = new DatabaseSync(dbPath);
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
  db.prepare(
    `INSERT INTO projection_projects
      (project_id, title, workspace_root, scripts_json, created_at, updated_at, deleted_at)
     VALUES (?, ?, ?, '[]', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', ?)`,
  ).run("proj-active", "Active Project", registeredDir, null);
  db.prepare(
    `INSERT INTO projection_projects
      (project_id, title, workspace_root, scripts_json, created_at, updated_at, deleted_at)
     VALUES (?, ?, ?, '[]', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', ?)`,
  ).run("proj-deleted", "Deleted Project", deletedDir, "2026-01-02T00:00:00Z");
  db.close();
});

afterAll(() => {
  if (tmpRoot) {
    FS.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

describe("summonProjectRoot", () => {
  it("reads only active (non-deleted) project roots from state.sqlite", () => {
    expect(readRegisteredProjectRoots(dbPath)).toEqual([registeredDir]);
  });

  it("fails closed when state.sqlite is missing or has no projection_projects table", () => {
    expect(readRegisteredProjectRoots(Path.join(tmpRoot, "does-not-exist.sqlite"))).toEqual([]);
    const emptyDbPath = Path.join(tmpRoot, "empty.sqlite");
    const emptyDb = new DatabaseSync(emptyDbPath);
    emptyDb.close();
    expect(readRegisteredProjectRoots(emptyDbPath)).toEqual([]);
  });

  it("verifies an existing registered directory (including via symlink) to its realpath", () => {
    const expectedReal = FS.realpathSync(registeredDir);
    expect(
      verifyRegisteredProjectRoot(registeredDir, {
        registeredProjectRoots: () => readRegisteredProjectRoots(dbPath),
      }),
    ).toBe(expectedReal);
    expect(
      verifyRegisteredProjectRoot(symlinkToRegistered, {
        registeredProjectRoots: () => readRegisteredProjectRoots(dbPath),
      }),
    ).toBe(expectedReal);
  });

  it("rejects unregistered, deleted, missing, file, or relative paths", () => {
    const opts = { registeredProjectRoots: () => readRegisteredProjectRoots(dbPath) };
    expect(verifyRegisteredProjectRoot(unregisteredDir, opts)).toBeNull();
    expect(verifyRegisteredProjectRoot(deletedDir, opts)).toBeNull();
    expect(verifyRegisteredProjectRoot(Path.join(tmpRoot, "missing"), opts)).toBeNull();
    expect(verifyRegisteredProjectRoot(regularFile, opts)).toBeNull();
    expect(verifyRegisteredProjectRoot("relative/path", opts)).toBeNull();
    expect(verifyRegisteredProjectRoot(null, opts)).toBeNull();
    expect(verifyRegisteredProjectRoot("   ", opts)).toBeNull();
  });

  it("supports ~/ expansion when comparing against registered roots", () => {
    const fakeHome = tmpRoot;
    const expectedReal = FS.realpathSync(registeredDir);
    expect(
      verifyRegisteredProjectRoot("~/registered-project", {
        home: fakeHome,
        registeredProjectRoots: () => ["~/registered-project"],
      }),
    ).toBe(expectedReal);
  });
});
