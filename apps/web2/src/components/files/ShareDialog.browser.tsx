import "../../index.css";

import {
  EnvironmentId,
  type FilesDriveShare,
  type FilesEntry,
  type FilesShare,
} from "@t3tools/contracts";
import { newCopyFolder } from "@t3tools/shared/sharedCopy";
import { DRIVE_NOT_CONNECTED } from "@t3tools/shared/unoDrive";
import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";

import { ShareDialog } from "./ShareDialog";

const HERE = "env-1";
const PATH = "/home/me/Documents/offer.txt";

const uno = vi.hoisted(() => ({
  computer: [] as unknown[],
  drive: [] as unknown[],
  driveFails: false as boolean | string,
  /** Nothing answers, as when the browser has no network. */
  silent: false,
  driveAsked: 0,
  /** The names in the file's folder, and the folders asked for. */
  folder: [] as string[],
  folderFails: false,
  listed: [] as unknown[],
  turnedOff: [] as unknown[],
}));

vi.mock("../computer/computerQueries", () => ({
  computerStateQueryOptions: () => ({
    queryKey: ["computer-state-for-test"],
    queryFn: async () => ({ own: true, box: { address: "studio.app.uno4.dev" } }),
  }),
}));

vi.mock("./filesApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./filesApi")>()),
  filesListQueryOptions: (environmentId: string, path: string | null, hidden: boolean) => ({
    queryKey: ["files", "list", environmentId, path, hidden],
    queryFn: async () => {
      uno.listed.push(path);
      if (uno.folderFails) throw new Error("no answer");
      return {
        entries: uno.folder
          .filter((name) => hidden || !name.startsWith("."))
          .map((name) => ({ name })),
      };
    },
    retry: false,
  }),
  filesSharesQueryOptions: (environmentId: string, path: string | null) => ({
    queryKey: ["files", "shares", environmentId, path],
    queryFn: async () => {
      while (uno.silent) await new Promise((done) => setTimeout(done, 20));
      return {
        shares: (uno.computer as FilesShare[]).filter((share) => !path || share.path === path),
      };
    },
    enabled: true,
  }),
  filesApi: () => ({
    revokeShare: async ({ id }: { id: string }) => {
      uno.turnedOff.push(id);
      uno.computer = (uno.computer as FilesShare[]).filter((share) => share.id !== id);
    },
    driveState: async () => ({ available: true, bucketId: 7, message: null }),
    cloudCopyToCloud: async () => ({ files: 1, bytes: 1, skipped: [] }),
    driveShareCreate: async (input: { key: string; emails: string[]; domains: string[] }) => {
      const share = { ...inDrive(50, input.key), ...input, access: "people" };
      uno.drive = [share, ...uno.drive];
      return { ...share, url: "https://uno.test/d/new" };
    },
    driveShareList: async () => {
      uno.driveAsked += 1;
      while (uno.silent) await new Promise((done) => setTimeout(done, 20));
      if (uno.driveFails) throw new Error(uno.driveFails === true ? "down" : uno.driveFails);
      return { shares: [...uno.drive] };
    },
    driveShareRevoke: async ({ id }: { id: number }) => {
      uno.turnedOff.push(id);
      uno.drive = (uno.drive as FilesDriveShare[]).filter((share) => share.id !== id);
      return { ok: true };
    },
    cloudList: async ({ prefix }: { prefix: string }) => ({
      objects: [{ key: `${prefix}offer.txt`, name: "offer.txt", size: 2048, modifiedAt: null }],
      folders: [],
      truncated: false,
      listingSupported: true,
    }),
  }),
}));

function onComputer(id: string, more: Partial<FilesShare> = {}): FilesShare {
  return {
    id,
    token: id,
    path: PATH,
    name: "offer.txt",
    kind: "file",
    createdAt: "2026-12-23T10:07:00",
    expiresAt: null,
    revokedAt: null,
    hasPassword: false,
    access: "view",
    accessCount: 0,
    lastAccessedAt: null,
    urlPath: `/s/${id}`,
    ...more,
  } as FilesShare;
}

function inDrive(id: number, key: string, more: Partial<FilesDriveShare> = {}): FilesDriveShare {
  return {
    id,
    key,
    url: null,
    expiresAt: "2026-12-30T10:05:00",
    downloads: 0,
    createdVia: "app",
    createdAt: "2026-12-23T10:05:00",
    hasPassword: false,
    access: "link",
    ...more,
  };
}

const copyOf = (path: string, computer: string | null = HERE) =>
  `${newCopyFolder(path, { computer })}/offer.txt`;

async function openShare(kind: "file" | "directory" = "file", path = PATH) {
  await page.viewport(800, 1000);
  const name = path.split("/").pop()!;
  await render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ShareDialog
        open
        environmentId={EnvironmentId.make(HERE)}
        entry={{ path, name, kind } as FilesEntry}
        onOpenChange={() => undefined}
      />
    </QueryClientProvider>,
  );
  await expect.element(page.getByText(`Share “${name}”`)).toBeVisible();
}

const text = () => page.getByRole("dialog").element().textContent ?? "";

beforeEach(() => {
  uno.computer = [onComputer("one"), onComputer("two", { accessCount: 1 })];
  uno.drive = [];
  uno.driveFails = false;
  uno.silent = false;
  uno.driveAsked = 0;
  uno.folder = ["offer.txt"];
  uno.folderFails = false;
  uno.listed = [];
  uno.turnedOff = [];
});

afterEach(() => onlineManager.setOnline(true));

it("links to the copy in Uno Drive are in the list, with who, when, until and opens", async () => {
  uno.drive = [
    inDrive(8, copyOf(PATH), { access: "people", emails: ["anna@example.com"], domains: [] }),
    inDrive(7, copyOf(PATH), { downloads: 1 }),
    inDrive(6, "Reports/other.txt"),
  ];
  await openShare();
  await expect.element(page.getByText("4 links that work now")).toBeVisible();
  const rows = page.getByTestId("drive-link");
  await expect.poll(() => rows.elements().length).toBe(2);
  await expect
    .element(rows.first())
    .toHaveTextContent(
      /Copy in Uno Drive.*Only anna@example\.com · Made Dec 23, 10:05\sAM · Expires Dec 30, 10:05\sAM · Not opened yet/,
    );
  await expect
    .element(rows.nth(1))
    .toHaveTextContent(/Copy in Uno Drive.*Anyone with the link · Made .* · Opened 1 time/);
  expect(text()).not.toContain("other.txt");
  expect(text()).not.toContain("same name");
});

it("a link made in this window joins the list at once", async () => {
  await openShare();
  await expect.element(page.getByText("2 links that work now")).toBeVisible();
  await page.getByText("Only specific people").click();
  await userEvent.type(page.getByRole("textbox").first(), "ana@acme.test");
  await page.getByTestId("file-share-create").click();
  await expect.element(page.getByText("3 links that work now")).toBeVisible();
  await expect
    .element(page.getByTestId("drive-link"))
    .toHaveTextContent(/Copy in Uno Drive.*Only ana@acme\.test/);
  await expect
    .element(page.getByTestId("older-links"))
    .toHaveTextContent("Links made before still work for others. Turn them off in the list above.");
});

it("Stop sharing turns the Drive link off and the number goes down", async () => {
  uno.drive = [inDrive(7, copyOf(PATH), { downloads: 1 })];
  await openShare();
  await expect.element(page.getByText("3 links that work now")).toBeVisible();
  await page.getByTestId("drive-link").getByRole("button", { name: "Stop sharing" }).click();
  await expect.element(page.getByText("2 links that work now")).toBeVisible();
  await expect.element(page.getByTestId("link-is-off")).toHaveTextContent(/^Link is off/);
  expect(uno.turnedOff).toEqual([7]);
});

it("a file that only has the same name stands apart, in words, and isn't counted", async () => {
  uno.drive = [
    inDrive(9, copyOf(PATH)),
    inDrive(8, copyOf("/home/me/Old/offer.txt")),
    inDrive(7, copyOf(PATH, "another-computer")),
    inDrive(6, "Shared/offer.txt"),
    inDrive(5, "Clients/offer.txt"),
  ];
  await openShare();
  await expect.element(page.getByText("3 links that work now")).toBeVisible();
  await expect
    .element(page.getByTestId("maybe-links"))
    .toHaveTextContent(
      "Uno Drive also has 4 links to files named “offer.txt”. They may be copies of this file or other files with the same name.",
    );
  const rows = page.getByTestId("drive-link").elements();
  expect(rows).toHaveLength(5);
  expect(rows[4]!.textContent).toContain("Uno Drive → Clients/offer.txt");
  expect(rows.every((row) => row.textContent?.includes("Stop sharing"))).toBe(true);
});

it("no list from Uno Drive: says links may be missing and gives no number", async () => {
  uno.drive = [inDrive(7, copyOf(PATH))];
  uno.driveFails = true;
  await openShare();
  const missing = page.getByTestId("links-missing");
  await expect.element(missing).toHaveTextContent(/Couldn't load links from Uno Drive/);
  expect(text()).toContain("Links that work now");
  expect(text()).not.toMatch(/\d+ links that work now/);
  uno.driveFails = false;
  await missing.getByRole("button", { name: "Try again" }).click();
  await expect.element(page.getByText("3 links that work now")).toBeVisible();
  await expect.element(missing).not.toBeInTheDocument();
});

it("a browser without network: says links may be missing, and lists them once it's back", async () => {
  uno.drive = [inDrive(7, copyOf(PATH))];
  uno.silent = true;
  onlineManager.setOnline(false);
  await openShare();
  const missing = page.getByTestId("links-missing");
  await expect.element(missing).toHaveTextContent(/some may be missing here.*Try again/);
  expect(text()).not.toMatch(/links? that works? now/);
  uno.silent = false;
  onlineManager.setOnline(true);
  await expect.element(page.getByText("3 links that work now")).toBeVisible();
  await expect.element(missing).not.toBeInTheDocument();
});

it("a computer without an Uno account: its own links, one line about Uno Drive, no Try again", async () => {
  uno.driveFails = DRIVE_NOT_CONNECTED;
  await openShare();
  await expect
    .element(page.getByTestId("drive-not-connected"))
    .toHaveTextContent("The computer isn't connected to Uno");
  expect(page.getByRole("button", { name: "Stop sharing" }).elements()).toHaveLength(2);
  expect(text()).toContain("Links that work now");
  expect(page.getByTestId("links-missing").query()).toBeNull();
  expect(uno.driveAsked).toBe(1);
});

it("a file renamed after sharing: the copy under its old name stands apart, in words", async () => {
  const renamed = "/home/me/Documents/offer-final.txt";
  uno.computer = [onComputer("one", { path: renamed, name: "offer-final.txt" })];
  uno.drive = [
    inDrive(7, copyOf(PATH)),
    // Its file is still in the folder, so this one isn't it.
    inDrive(6, `${newCopyFolder("/home/me/Documents/plan.txt", { computer: HERE })}/plan.txt`),
  ];
  uno.folder = ["offer-final.txt", "plan.txt"];
  await openShare("file", renamed);
  await expect.element(page.getByTestId("renamed-links")).toHaveTextContent(/under its old name/);
  const rows = page.getByTestId("drive-link");
  expect(rows.elements()).toHaveLength(1);
  await expect.element(rows).toHaveTextContent(/Uno Drive → Shared\/offer\.txt.*Stop sharing/);
  expect(text()).toContain("Link that works now");
  expect(uno.listed).toEqual(["/home/me/Documents"]);
});

it("the folder doesn't answer: nobody says a file isn't there, and Try again asks once more", async () => {
  uno.drive = [
    inDrive(6, `${newCopyFolder("/home/me/Documents/plan.txt", { computer: HERE })}/plan.txt`),
  ];
  uno.folder = ["offer.txt"];
  uno.folderFails = true;
  await openShare();
  await expect
    .element(page.getByTestId("links-missing"))
    .toHaveTextContent(/Couldn't look into this file's folder/);
  expect(page.getByTestId("renamed-links").query()).toBeNull();
  expect(text()).not.toContain("isn't in this folder anymore");
  expect(text()).not.toMatch(/\d+ links? that works? now/);

  uno.folderFails = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect.element(page.getByTestId("renamed-links")).toHaveTextContent(/under its old name/);
  expect(page.getByTestId("links-missing").query()).toBeNull();
});

it("a file with a dot in front is still in its folder", async () => {
  uno.drive = [
    inDrive(6, `${newCopyFolder("/home/me/Documents/.plan.txt", { computer: HERE })}/.plan.txt`),
  ];
  uno.folder = ["offer.txt", ".plan.txt"];
  await openShare();
  await expect.element(page.getByText("2 links that work now")).toBeVisible();
  await expect.poll(() => uno.listed.length).toBe(1);
  expect(page.getByTestId("renamed-links").query()).toBeNull();
});

it("a list the console cut short isn't called full", async () => {
  uno.drive = Array.from({ length: 200 }, (_, at) => inDrive(at + 1, `Reports/${at}.txt`));
  await openShare();
  await expect.element(page.getByTestId("links-missing")).toHaveTextContent(/only 200 links/);
  expect(text()).not.toMatch(/\d+ links that work now/);
});

it("back in the window: the number of opens is asked for again", async () => {
  uno.drive = [inDrive(7, copyOf(PATH))];
  await openShare();
  await expect.element(page.getByText("3 links that work now")).toBeVisible();
  uno.computer = [onComputer("one", { accessCount: 5 }), onComputer("two", { accessCount: 1 })];
  uno.drive = [inDrive(7, copyOf(PATH), { downloads: 4 })];
  window.dispatchEvent(new Event("focus"));
  await expect.element(page.getByText(/Opened 5 times/)).toBeVisible();
  await expect.element(page.getByText(/Opened 4 times/)).toBeVisible();
});

it("a link to the folder around the file opens it too", async () => {
  uno.computer = [
    onComputer("dir", { path: "/home/me/Documents", name: "Documents", kind: "folder" }),
    onComputer("near", { path: "/home/me/Doc", name: "Doc", kind: "folder" }),
  ];
  await openShare();
  await expect.element(page.getByText("Link that works now")).toBeVisible();
  await expect.element(page.getByText("The whole folder “Documents”")).toBeVisible();
  expect(text()).not.toContain("“Doc”");
});

it("a folder has no copies in Uno Drive: its window doesn't ask or warn", async () => {
  uno.computer = [onComputer("dir", { path: "/home/me/Documents", kind: "folder" })];
  uno.driveFails = true;
  await openShare("directory", "/home/me/Documents");
  await expect.element(page.getByText("Link that works now")).toBeVisible();
  expect(uno.driveAsked).toBe(0);
  expect(page.getByTestId("links-missing").query()).toBeNull();
});
