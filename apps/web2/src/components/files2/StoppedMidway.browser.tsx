import "../../index.css";

import { EnvironmentId, type EnvironmentApi, type FilesEntry } from "@t3tools/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";

import {
  __resetEnvironmentApiOverridesForTests,
  __setEnvironmentApiOverrideForTests,
} from "../../environmentApi";
import { toastManager } from "../ui/toast";
import { moveDraggedFiles } from "./moveByDrag";
import { Uno2FilesDialogs } from "./Uno2FilesDialogs";
import type { FinderItem } from "./useFinderData";

const api = { move: vi.fn(), delete: vi.fn() };
const env = EnvironmentId.make("env-1");
const FROM = "/home/me/from";
const TO = "/home/me/to";
const file = (name: string) =>
  ({ name, path: `${FROM}/${name}`, kind: "file", hidden: false }) as unknown as FilesEntry;
const folder = {
  id: TO,
  name: "to",
  isFolder: true,
  target: { type: "fs", environmentId: env, path: TO },
} as unknown as FinderItem;

let queryClient: QueryClient;
const listKey = (path: string) => ["files", "list", env, path, false];
const isStale = (path: string) => queryClient.getQueryState(listKey(path))?.isInvalidated;
const toast = vi.spyOn(toastManager, "add").mockReturnValue("toast");

beforeEach(() => {
  vi.clearAllMocks();
  __setEnvironmentApiOverrideForTests(env, { files: api } as unknown as EnvironmentApi);
  queryClient = new QueryClient();
  for (const path of [FROM, TO]) queryClient.setQueryData(listKey(path), { path, entries: [] });
});

afterAll(__resetEnvironmentApiOverridesForTests);

const dialogs = (names: readonly string[], onGone = vi.fn(), onClose = vi.fn()) => ({
  onGone,
  onClose,
  ui: (
    <QueryClientProvider client={queryClient}>
      <Uno2FilesDialogs
        dialog={{ type: "delete", environmentId: env, entries: names.map(file) }}
        onClose={onClose}
        hand={null}
        driveBucket={null}
        location={{ place: "computer", environmentId: env, path: FROM } as never}
        openFilePath={undefined}
        selectedId={null}
        setPlace={vi.fn()}
        select={vi.fn()}
        locationOfFsPath={vi.fn()}
        onGone={onGone}
      />
    </QueryClientProvider>
  ),
});

it("a drag that stopped midway refreshes both folders and says how many moved", async () => {
  const message = "1 of 3 moved, the rest stayed. “b.txt”: The disk is full.";
  api.move.mockRejectedValue(new Error(message));
  const paths = ["a.txt", "b.txt", "c.txt"].map((name) => `${FROM}/${name}`);
  const moved = await moveDraggedFiles(
    queryClient,
    { environmentId: env, paths, folders: [] },
    folder,
  );
  expect(moved).toBeNull();
  expect(isStale(FROM)).toBe(true);
  expect(isStale(TO)).toBe(true);
  expect(toast).toHaveBeenCalledExactlyOnceWith({
    type: "error",
    title: "Couldn't move all 3 items",
    description: message,
  });
});

it("a delete that stopped midway closes, refreshes the folder and says how many are gone", async () => {
  await page.viewport(900, 600);
  const message = "1 of 2 deleted, the rest stayed. “b.txt”: You don't have permission.";
  api.delete.mockRejectedValue(new Error(message));
  const { ui, onGone, onClose } = dialogs(["a.txt", "b.txt"]);
  await render(ui);
  await page.getByRole("button", { name: "Delete" }).click();
  await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(onGone).toHaveBeenCalled();
  expect(isStale(FROM)).toBe(true);
  expect(toast).toHaveBeenCalledExactlyOnceWith({
    type: "error",
    title: "Couldn't delete all 2 items",
    description: message,
  });
});

it("one file that can't be deleted says why in the dialog", async () => {
  await page.viewport(900, 600);
  api.delete.mockRejectedValue(new Error("You don't have permission to do that here."));
  const { ui, onClose } = dialogs(["a.txt"]);
  await render(ui);
  await page.getByRole("button", { name: "Delete" }).click();
  await expect.element(page.getByText("You don't have permission")).toBeInTheDocument();
  expect(onClose).not.toHaveBeenCalled();
  expect(toast).not.toHaveBeenCalled();
});
