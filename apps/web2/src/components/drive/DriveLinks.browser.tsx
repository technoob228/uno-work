import "../../index.css";

import { EnvironmentId, type FilesDriveShare } from "@t3tools/contracts";
import { newCopyFolder } from "@t3tools/shared/sharedCopy";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";

import { DriveLinks } from "./DriveLinks";

const COPY = `${newCopyFolder("offer.pdf")}/offer.pdf`;

const drive = vi.hoisted(() => ({ files: [] as string[], shares: [] as unknown[] }));

vi.mock("../files/filesApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../files/filesApi")>()),
  filesApi: () => ({
    driveState: async () => ({ available: true, bucketId: 7, message: null }),
    driveShareList: async () => ({ shares: [...drive.shares] }),
    driveShareRevoke: async ({ id }: { id: number }) => {
      drive.shares = drive.shares.filter((share) => (share as FilesDriveShare).id !== id);
      return { ok: true };
    },
    cloudList: async ({ prefix }: { prefix: string }) => {
      const under = drive.files.filter((key) => key.startsWith(prefix));
      return {
        folders: under
          .filter((key) => key.slice(prefix.length).includes("/"))
          .map((key) => ({ prefix: key.slice(0, key.lastIndexOf("/") + 1), name: "" })),
        objects: under
          .filter((key) => !key.slice(prefix.length).includes("/"))
          .map((key) => ({ key, name: "", size: 2_097_152, modifiedAt: "2026-12-21T07:08:00" })),
        truncated: false,
        listingSupported: true,
      };
    },
    cloudDelete: async ({ key }: { key: string }) => {
      drive.files = drive.files.filter((file) => file !== key);
      return { deleted: 1 };
    },
  }),
}));

function link(id: number, key: string, more: Partial<FilesDriveShare> = {}): FilesDriveShare {
  return {
    id,
    key,
    url: null,
    expiresAt: "2026-12-30T10:00:00",
    downloads: 0,
    createdVia: "app",
    createdAt: "2026-12-23T07:07:00",
    hasPassword: false,
    access: "link",
    ...more,
  };
}

/** A page of its own each time: nothing remembered from before, like after a reload. */
async function openLinks() {
  await page.viewport(900, 600);
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <DriveLinks environmentId={EnvironmentId.make("env-1")} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  drive.files = [COPY, "Shared/old.pdf"];
  drive.shares = [
    link(9, "Reports/new.pdf", { createdAt: "2026-12-21T09:00:00" }),
    link(5, COPY, { createdAt: "2026-12-21T07:07:00" }),
    link(2, "Reports/older.pdf", { createdAt: "2026-12-20T09:00:00" }),
  ];
});

it("Delete copy is still there after a reload, at the link's old place, until the copy is gone", async () => {
  const first = await openLinks();
  await first.getByRole("button", { name: "Turn off" }).nth(1).click();
  await expect.element(first.getByRole("button", { name: "Delete copy" })).toBeVisible();
  await first.unmount();

  const second = await openLinks();
  await expect
    .element(second.getByTestId("link-is-off"))
    .toHaveTextContent("Link is off. The copy still takes 2.0 MB");
  const rows = [...document.querySelectorAll("li")].map((row) => row.textContent ?? "");
  expect(rows[1]).toContain("Shared/offer.pdf");
  await second.getByRole("button", { name: "Delete copy" }).click();
  await expect.poll(() => drive.files).toEqual(["Shared/old.pdf"]);
  await second.unmount();

  const third = await openLinks();
  await expect.element(third.getByText("Reports/new.pdf")).toBeVisible();
  await expect.element(third.getByRole("button", { name: "Delete copy" })).not.toBeInTheDocument();
});

it("links that work have no Delete copy, and two to one file differ on screen", async () => {
  drive.shares = [
    link(6, "Reports/offer.pdf", { createdAt: "2026-12-23T16:40:00" }),
    link(5, "Reports/offer.pdf", { downloads: 3 }),
    link(4, COPY),
  ];
  const screen = await openLinks();
  await expect
    .element(screen.getByText(/Made Dec 23, 4:40\sPM · until Dec 30 · 0 opens/))
    .toBeVisible();
  await expect
    .element(screen.getByText(/Made Dec 23, 7:07\sAM · until Dec 30 · 3 opens/))
    .toBeVisible();
  expect(screen.getByRole("button", { name: "Delete copy" }).query()).toBeNull();
});
