import "../../index.css";

import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";

import { IconsView } from "./FinderBrowsers";
import type { FinderItem, FolderListing } from "./useFinderData";

const item = (name: string, isFolder: boolean, environment = "env-1"): FinderItem =>
  ({
    id: `${environment}:${name}`,
    name,
    isFolder,
    kind: isFolder ? "folder" : "text",
    size: null,
    modifiedAt: null,
    hidden: false,
    target: {
      type: "fs",
      environmentId: EnvironmentId.make(environment),
      path: `/home/me/${name}`,
      entry: { name, path: `/home/me/${name}` },
    },
  }) as unknown as FinderItem;

it("a file dragged onto a folder moves there, onto a file or another computer does not", async () => {
  await page.viewport(900, 600);
  const onMoveInto = vi.fn();
  const items = [
    item("a.txt", false),
    item("b.txt", false),
    item("Docs", true),
    item("Remote", true, "env-2"),
  ];
  await render(
    <div className="h-96 w-[700px]">
      <IconsView
        {...({
          listing: { items, isLoading: false, error: null } as unknown as FolderListing,
          empty: "Empty",
          selected: null,
          onLayout: () => {},
          handlers: { onPick: vi.fn(), onOpen: vi.fn(), onMenu: vi.fn(), onMoveInto },
        } as unknown as React.ComponentProps<typeof IconsView>)}
      />
    </div>,
  );
  const tile = (name: string) => page.getByRole("option", { name });
  await userEvent.dragAndDrop(tile("a.txt"), tile("b.txt"));
  await userEvent.dragAndDrop(tile("a.txt"), tile("Remote"));
  expect(onMoveInto).not.toHaveBeenCalled();
  await userEvent.dragAndDrop(tile("a.txt"), tile("Docs"));
  expect(onMoveInto).toHaveBeenCalledOnce();
  expect(onMoveInto.mock.calls[0]?.[0]).toEqual({
    environmentId: "env-1",
    path: "/home/me/a.txt",
  });
});
