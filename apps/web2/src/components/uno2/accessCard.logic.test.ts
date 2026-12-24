import { describe, expect, it, vi } from "vitest";

import { AccountHttpError } from "../../account/unoAccount";
import type { BotChoiceCard } from "../../uno2/types";
import type { WorkComputerPolicyRecord } from "../../uno2/workComputersPolicy";
import {
  ACCESS_TEXT,
  accessCardAsk,
  foldersAfter,
  openOwnComputer,
  otherBotsThere,
  validFolder,
} from "./accessCard.logic";

const card = (meta: object): BotChoiceCard => ({
  kind: "choice",
  id: "access-a1",
  question: "?",
  options: [
    { label: "Allow", value: "allow_access", recommended: true },
    { label: "Not now", value: "deny_access" },
  ],
  meta: { kind: "access", bot_id: "garden", lang: "en", ...meta } as NonNullable<
    BotChoiceCard["meta"]
  >,
});
const laptop = (patch: Partial<WorkComputerPolicyRecord> = {}): WorkComputerPolicyRecord => ({
  id: "7",
  name: "Laptop",
  botExecEnabled: false,
  botAllowedFolders: [],
  localPolicy: null,
  ...patch,
});
const own = { need: "own_computer", computer_id: "7", name: "Laptop" };

describe("accessCardAsk", () => {
  it("takes only what needs the app's hands; a project stays an ordinary choice", () => {
    expect(accessCardAsk(card({ need: "project", name: "garden" }))).toBeNull();
    expect(accessCardAsk(card({ need: "computer", computer_id: "7" }))).toBeNull();
    expect(accessCardAsk(card({ ...own, kind: "other" }))).toBeNull();
    expect(accessCardAsk(card({ ...own, computer_id: "../7" }))).toBeNull();
    expect(accessCardAsk(card(own))).toMatchObject({ need: "own_computer", computerId: "7" });
  });

  it("drops folders that open everything, lead out, or point to always-closed places", () => {
    const ask = accessCardAsk(
      card({
        ...own,
        folders: [
          "~",
          "/",
          "~/",
          "~/../x",
          "~/.ssh",
          "~/Library",
          "~/Library/Mail",
          "~/projects/.git",
          "/etc/ssh",
          "~/work/",
          "~/work",
          "/a/./b",
          "x",
          5,
        ],
      }),
    );
    expect(ask?.askedFolders).toEqual(["~/work"]);
    expect(validFolder("~/a\u202eb")).toBeNull();
    expect(validFolder("~/.ssh")).toBeNull();
    expect(validFolder("~/Library/Mail")).toBeNull();
    expect(validFolder("~/Library/Mobile Documents")).toBe("~/Library/Mobile Documents");
    expect(validFolder("~/Library/CloudStorage/GoogleDrive")).toBe(
      "~/Library/CloudStorage/GoogleDrive",
    );
    expect(validFolder("  /Volumes/disk/site ")).toBe("/Volumes/disk/site");
  });
});

describe("what the card says", () => {
  it("shows the folders already open together with the asked ones", () => {
    expect(foldersAfter(laptop({ botAllowedFolders: ["~/docs"] }), ["~/work"], "~/x")).toEqual([
      "~/docs",
      "~/work",
      "~/x",
    ]);
    expect(foldersAfter(null, [], "~")).toEqual([]);
  });

  it("names the other bots that will see the same folders", () => {
    const bots = [
      { id: "garden", name: "Garden", allowed_computers: ["computer:7"] },
      { id: "money", name: "Money", allowed_computers: ["ephemeral", "computer:7"] },
      { id: "cloud", name: "Cloud", allowed_computers: ["*"] },
    ];
    expect(otherBotsThere(bots, { botId: "garden", computerId: "7" })).toEqual(["Money"]);
  });
});

describe("openOwnComputer", () => {
  const press = async (
    now: readonly WorkComputerPolicyRecord[],
    shown: readonly string[],
    update = vi.fn(async (_input: unknown): Promise<unknown> => null),
  ) => ({
    problem: await openOwnComputer({ computerId: "7" }, shown, { list: async () => now, update }),
    update,
  });

  it("turns the switch on with whole home ~", async () => {
    const { problem, update } = await press([laptop()], ["~"]);
    expect(problem).toBeNull();
    expect(update).toHaveBeenCalledExactlyOnceWith({
      computerId: "7",
      botExecEnabled: true,
      botAllowedFolders: ["~"],
    });
  });

  it("sends nothing when it is open already, gone, without a folder, or changed since it was shown", async () => {
    const open = laptop({ botExecEnabled: true, botAllowedFolders: ["~"] });
    for (const [now, shown, expected] of [
      [[open], ["~"], null],
      [[laptop({ id: "8" })], ["~"], "gone"],
      [[laptop()], [], "folder"],
      [[laptop({ botAllowedFolders: ["~/secret"] })], ["~"], "changed"],
    ] as const) {
      const { problem, update } = await press(now, shown);
      expect(problem).toBe(expected);
      expect(update).not.toHaveBeenCalled();
    }
  });

  it("says why it wasn't opened", async () => {
    const failing = (status: number) =>
      vi.fn(async (): Promise<unknown> => {
        throw new AccountHttpError(status, "no", null);
      });
    expect((await press([laptop()], ["~/.ssh"], failing(400))).problem).toBe("folder");
    expect((await press([laptop()], ["~/work"], failing(403))).problem).toBe("refused");
    expect((await press([laptop()], ["~/work"], failing(500))).problem).toBe("failed");
  });
});

describe("folders a card may open", () => {
  it.each([
    "/Users/misha",
    "/Users",
    "/home/misha",
    "/Users/misha/Library/Mail",
    "/Library/Keychains",
    "/private/var",
    "/Volumes",
  ])("not %s", (folder) => {
    expect(validFolder(folder)).toBeNull();
  });

  it.each(["/Users/misha/work", "/Volumes/Disk/work", "~/Library/Mobile Documents/x"])(
    "%s",
    (folder) => {
      expect(validFolder(folder)).toBe(folder);
    },
  );

  it("a folder or access closed in Settings while the card stood is not opened silently", async () => {
    const update = vi.fn(async (_input: unknown): Promise<unknown> => null);
    const list = async () => [laptop({ botExecEnabled: true, botAllowedFolders: ["~/docs"] })];
    const before = { botExecEnabled: true, botAllowedFolders: ["~/docs", "~/closed"] };
    expect(await openOwnComputer({ computerId: "7" }, ["~"], { list, update }, before)).toBe(
      "changed",
    );
    expect(update).not.toHaveBeenCalled();

    // Switch turned off in Settings while the card stood open.
    const turnedOff = async () => [laptop({ botExecEnabled: false, botAllowedFolders: ["~/docs"] })];
    expect(
      await openOwnComputer(
        { computerId: "7" },
        ["~"],
        { list: turnedOff, update },
        { botExecEnabled: true, botAllowedFolders: ["~/docs"] },
      ),
    ).toBe("changed");
    expect(update).not.toHaveBeenCalled();
  });
});

describe("ACCESS_TEXT honesty", () => {
  it("states honestly in ru and en whole home folder, personal files sent to AI model, commands without asking, and closed keys", () => {
    expect(ACCESS_TEXT.ru.openSummary).toContain("команды без вопросов");
    expect(ACCESS_TEXT.ru.openSummary).toContain("закрыть в любой момент");
    expect(ACCESS_TEXT.ru.wholeHomeFolders).toBe(
      "Вся домашняя папка: Загрузки, Документы, проекты",
    );
    expect(ACCESS_TEXT.ru.privacyNote).toContain("паспорт или договоры");
    expect(ACCESS_TEXT.ru.privacyNote).toContain("ИИ-модель");
    expect(ACCESS_TEXT.ru.alwaysClosed).toContain("Пароли");
    expect(ACCESS_TEXT.ru.alwaysClosed).toContain("связка ключей");
    expect(ACCESS_TEXT.ru.alwaysClosed).toContain("SSH-ключи");
    expect(ACCESS_TEXT.ru.alwaysClosed).toContain(".env");
    expect(ACCESS_TEXT.ru.alwaysClosed).not.toContain("всё вне этих папок");

    expect(ACCESS_TEXT.en.openSummary).toContain("run commands there without asking");
    expect(ACCESS_TEXT.en.openSummary).toContain("close access anytime");
    expect(ACCESS_TEXT.en.wholeHomeFolders).toBe(
      "Your whole home folder: Downloads, Documents, projects",
    );
    expect(ACCESS_TEXT.en.privacyNote).toContain("passport or contracts");
    expect(ACCESS_TEXT.en.privacyNote).toContain("AI model");
    expect(ACCESS_TEXT.en.alwaysClosed).toContain("Passwords");
    expect(ACCESS_TEXT.en.alwaysClosed).toContain("Keychain");
    expect(ACCESS_TEXT.en.alwaysClosed).toContain("SSH keys");
    expect(ACCESS_TEXT.en.alwaysClosed).toContain(".env");
    expect(ACCESS_TEXT.en.alwaysClosed).not.toContain("everything outside these folders");
  });
});
