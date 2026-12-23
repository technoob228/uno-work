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
  deleted: [] as string[],
  listFails: false,
}));

const computer = vi.hoisted(() => ({ address: null as string | null, answers: true }));

vi.mock("../computer/computerQueries", () => ({
  computerStateQueryOptions: () => ({
    queryKey: ["computer-state-for-test"],
    queryFn: async () => {
      if (!computer.answers) return new Promise(() => undefined);
      return { own: true, box: { address: computer.address } };
    },
  }),
}));

vi.mock("../files/filesApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../files/filesApi")>()),
  filesSharesQueryOptions: () => ({
    queryKey: ["files", "shares"],
    queryFn: async () => ({ shares: [] }),
  }),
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
    cloudList: async ({ prefix }: { prefix: string }) => ({
      objects: [
        { key: `${prefix}report.pdf`, name: "report.pdf", size: 2_097_152, modifiedAt: null },
      ],
      truncated: false,
      listingSupported: true,
    }),
    cloudDelete: async ({ key }: { key: string }) => {
      drive.deleted.push(key);
      return { deleted: 1 };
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
  drive.deleted = [];
  drive.listFails = false;
  computer.address = "studio.app.uno4.dev";
  computer.answers = true;
});

async function shareWithAna() {
  await page.viewport(700, 700);
  await render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <div className="w-96 p-4">
        <FileShareForm
          environmentId={EnvironmentId.make("env-1")}
          path="/home/me/private/report.pdf"
          name="report.pdf"
          route="cloud-copy"
          computerName="The computer"
        />
      </div>
    </QueryClientProvider>,
  );
  await page.getByTestId("share-audience-people").click();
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
  await expect
    .element(older)
    .toHaveTextContent(/Anyone with the link · made Dec 12.* · until Jan 5 · not opened yet/);
  expect(drive.turnedOff).toEqual([]);
  await older.getByRole("button", { name: "Turn off" }).click();
  await expect.element(older).toHaveTextContent(/Older links to “report\.pdf” are off/);
  expect(drive.turnedOff).toEqual([3]);
  // A copy from before links had their own: it is never offered for deletion.
  await expect.element(page.getByTestId("link-is-off")).toHaveTextContent("Link is off");
  expect(older.getByRole("button", { name: "Delete copy" }).query()).toBeNull();
});

it("the copy of a link turned off stays until the person deletes it", async () => {
  const key = `Shared/${"a1".repeat(16)}/report.pdf`;
  drive.shares = [link(3, "Shared/report.pdf"), link(6, key)];
  await shareWithAna();
  const older = page.getByTestId("older-links");
  await expect.element(older).toHaveTextContent(/2 older links to “report\.pdf” still work/);
  await older.getByRole("button", { name: "Turn off" }).nth(1).click();
  await expect.element(older).toHaveTextContent(/An older link .* still works/);
  await expect
    .element(page.getByTestId("link-is-off"))
    .toHaveTextContent("Link is off. The copy still takes 2.0 MB");
  expect(drive.turnedOff).toEqual([6]);
  expect(drive.deleted).toEqual([]);
  await older.getByRole("button", { name: "Delete copy" }).click();
  await expect.element(page.getByTestId("link-is-off")).toHaveTextContent(/The copy is deleted/);
  expect(drive.deleted).toEqual([key]);
});

it("no list of links: says older ones may still work", async () => {
  drive.listFails = true;
  await shareWithAna();
  await expect
    .element(page.getByTestId("older-links"))
    .toHaveTextContent(/Couldn't check for older links/);
});

it("two links anyone can open are told apart by when they were made and how often opened", async () => {
  const [first, second] = [link(3, "Shared/report.pdf"), link(6, "Shared/report.pdf")];
  drive.shares = [
    { ...first, createdAt: "2026-12-12T10:05:00", downloads: 4 },
    { ...second, createdAt: "2026-12-12T16:40:00", downloads: 1 },
  ];
  await shareWithAna();
  const older = page.getByTestId("older-links");
  await expect
    .element(older)
    .toHaveTextContent(/made Dec 12, 10:05\sAM · until Jan 5 · opened 4 times/);
  await expect
    .element(older)
    .toHaveTextContent(/made Dec 12, 4:40\sPM · until Jan 5 · opened once/);
});

function anyoneForm() {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <div className="w-96 p-4">
        <FileShareForm
          environmentId={EnvironmentId.make("env-1")}
          path="/home/me/report.pdf"
          name="report.pdf"
          route="cloud-copy"
          computerName="This computer"
        />
      </div>
    </QueryClientProvider>,
  );
}

it("a computer that opens from the internet isn't called unreachable", async () => {
  const screen = await anyoneForm();
  await expect.element(screen.getByText(/opens even when the computer is off/)).toBeVisible();
  expect(document.body.textContent).not.toContain("can't be reached from the internet");
});

it("nor one that hasn't answered yet", async () => {
  computer.answers = false;
  const screen = await anyoneForm();
  await expect.element(screen.getByText(/opens even when the computer is off/)).toBeVisible();
  expect(document.body.textContent).not.toContain("can't be reached from the internet");
});
