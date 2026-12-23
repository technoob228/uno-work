import "../../index.css";

import { EnvironmentId, type FilesDriveShare } from "@t3tools/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";

import { FileShareForm } from "./FileSharePopover";

const drive = vi.hoisted(() => ({
  copies: [] as string[],
  shares: [] as unknown[],
  turnedOff: [] as number[],
  listFails: false,
}));

vi.mock("../files/filesApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../files/filesApi")>()),
  filesApi: () => ({
    driveState: async () => ({ available: true, bucketId: 7, message: null }),
    cloudCopyToCloud: async (input: { prefix: string }) => {
      drive.copies.push(input.prefix);
      return { files: 1, bytes: 1, skipped: [] };
    },
    driveShareCreate: async (input: { key: string; emails: string[]; domains: string[] }) => {
      const share = { ...link(50, input.key), ...input, access: "people" };
      drive.shares.push(share);
      return { ...share, url: "https://uno.test/d/new" };
    },
    driveShareList: async () => {
      if (drive.listFails) throw new Error("down");
      return { shares: [...drive.shares] };
    },
    driveShareRevoke: async ({ id }: { id: number }) => {
      drive.turnedOff.push(id);
      drive.shares = drive.shares.filter((share) => (share as FilesDriveShare).id !== id);
      return { ok: true };
    },
  }),
}));

function link(id: number, key: string): FilesDriveShare {
  return {
    id,
    key,
    url: null,
    expiresAt: "2027-01-05T10:00:00Z",
    downloads: 0,
    createdVia: "app",
    createdAt: "2026-12-12T10:00:00Z",
    hasPassword: false,
    access: "link",
  };
}

beforeEach(() => {
  drive.copies = [];
  drive.shares = [link(3, "Shared/report.pdf"), link(4, "Shared/plan.pdf")];
  drive.turnedOff = [];
  drive.listFails = false;
});

async function shareWithAna() {
  await page.viewport(700, 700);
  await render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <div className="w-96 p-4">
        <FileShareForm
          peopleOnly
          environmentId={EnvironmentId.make("env-1")}
          path="/home/me/private/report.pdf"
          name="report.pdf"
          route="cloud-copy"
          computerName="The computer"
        />
      </div>
    </QueryClientProvider>,
  );
  await userEvent.type(page.getByRole("textbox").first(), "ana@acme.test");
  await page.getByTestId("file-share-create").click();
  await expect.element(page.getByTestId("share-people-done")).toHaveTextContent(/ana@acme\.test/);
}

it("a new link gets a copy of its own, and Update copy writes there", async () => {
  await shareWithAna();
  expect(drive.copies).toHaveLength(1);
  expect(drive.copies[0]).toMatch(/^Shared\/[0-9a-f]{32}\/$/);
  expect((drive.shares.at(-1) as FilesDriveShare).key).toBe(`${drive.copies[0]}report.pdf`);
  await page.getByRole("button", { name: "Update copy" }).click();
  await expect.element(page.getByRole("button", { name: "Updated" })).toBeVisible();
  expect(drive.copies[1]).toBe(drive.copies[0]);
});

it("an older link anyone can open is named and turned off in one press", async () => {
  await shareWithAna();
  const older = page.getByTestId("older-links");
  await expect.element(older).toHaveTextContent(/An older link to “report\.pdf” still works/);
  await expect.element(older).toHaveTextContent(/Anyone with the link · made Dec 12 · until Jan 5/);
  expect(drive.turnedOff).toEqual([]);
  await older.getByRole("button", { name: "Turn off" }).click();
  await expect.element(older).not.toBeInTheDocument();
  expect(drive.turnedOff).toEqual([3]);
});

it("no list of links: says older ones may still work", async () => {
  drive.listFails = true;
  await shareWithAna();
  await expect
    .element(page.getByTestId("older-links"))
    .toHaveTextContent(/Couldn't check for older links/);
});
