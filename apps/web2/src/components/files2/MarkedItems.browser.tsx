import "../../index.css";

import { EnvironmentId } from "@t3tools/contracts";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";

import { IconsView } from "./FinderBrowsers";
import { MarkedItemsBar, markedActions } from "./MarkedItemsBar";
import type { FinderItem } from "./useFinderData";
import { useMarkedItems } from "./useMarkedItems";

const item = (name: string): FinderItem =>
  ({
    id: name,
    name,
    isFolder: false,
    kind: "text",
    size: null,
    modifiedAt: null,
    hidden: false,
    target: {
      type: "fs",
      environmentId: EnvironmentId.make("env-1"),
      path: `/home/me/${name}`,
      entry: { name, path: `/home/me/${name}`, kind: "file" },
    },
  }) as unknown as FinderItem;

const FILES = [item("plan.txt"), item("photo.png"), item("notes.txt")];

function Folder(props: { readonly onDelete: (names: readonly string[]) => void }) {
  const [query, setQuery] = useState("");
  const marks = useMarkedItems("home", query.trim());
  const shown = FILES.filter((file) => file.name.includes(query.trim()));
  const none = () => {};
  return (
    <div className="flex h-96 w-[700px] flex-col">
      <input
        aria-label="Search"
        value={query}
        onChange={(event) => setQuery(event.currentTarget.value)}
      />
      <IconsView
        items={shown}
        selected={null}
        onLayout={none}
        handlers={{
          marked: marks.items,
          onPick: (picked, event) =>
            marks.click(picked, event, { list: null, ordered: shown, picked: null }),
          onOpen: none,
          onMenu: none,
        }}
      />
      {marks.on ? (
        <MarkedItemsBar
          count={marks.items.size}
          onClear={marks.clear}
          actions={markedActions(marks.entries, {
            move: none,
            download: none,
            delete: () => props.onDelete(marks.entries.map((entry) => entry.name)),
          })}
        />
      ) : null}
    </div>
  );
}

const tile = (name: string) => page.getByRole("option", { name });
const bar = () => page.getByRole("toolbar", { name: "Selected files" });
const mark = (name: string) => userEvent.click(tile(name), { modifiers: ["ControlOrMeta"] });

it("files marked before a search are not deleted with the ones it found", async () => {
  await page.viewport(900, 600);
  const onDelete = vi.fn();
  await render(<Folder onDelete={onDelete} />);
  await mark("photo.png");
  await expect.element(bar()).toHaveTextContent("1 selected");

  await page.getByRole("textbox", { name: "Search" }).fill("txt");
  await expect.element(tile("photo.png")).not.toBeInTheDocument();
  await expect.element(bar()).not.toBeInTheDocument();

  await mark("plan.txt");
  await bar().getByRole("button", { name: "Delete" }).click();
  expect(onDelete).toHaveBeenCalledExactlyOnceWith(["plan.txt"]);
});

it("the marks don't come back when the search is erased", async () => {
  await page.viewport(900, 600);
  await render(<Folder onDelete={vi.fn()} />);
  const search = page.getByRole("textbox", { name: "Search" });
  await mark("photo.png");
  await search.fill("txt");
  await expect.element(tile("photo.png")).not.toBeInTheDocument();
  await search.fill("");
  await expect.element(tile("photo.png")).toBeInTheDocument();
  await expect.element(bar()).not.toBeInTheDocument();
});

it("a space after the search changes nothing on screen and keeps the marks", async () => {
  await page.viewport(900, 600);
  await render(<Folder onDelete={vi.fn()} />);
  const search = page.getByRole("textbox", { name: "Search" });
  await search.fill("txt");
  await mark("plan.txt");
  await search.fill("txt ");
  await expect.element(bar()).toHaveTextContent("1 selected");
});
