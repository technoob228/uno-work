import { describe, expect, it } from "vitest";

import {
  avatarOfStored,
  BOT_AVATARS,
  BOT_ROLE_TEMPLATES,
  botFace,
  botFaceText,
  botRoleLine,
  botRoleOf,
  botRolePatch,
  computerAllowed,
  DEFAULT_BOT_EMOJI,
  drawnAvatar,
  newBotAvatar,
  normalizeBotName,
  PICKED_ROBOT_EMOJI,
  seededRandom,
  storedAvatar,
  storedEmojiFor,
  pickBotName,
  BOT_NAME_WORDS,
  suggestBotName,
  toggleComputerAccess,
  togglePersonalMacAccess,
} from "./botProfile.logic";

const COOPER_ROLE = "Main Uno orchestrator and dev/ops partner for the whole uno-project.";

describe("roles", () => {
  it("reads a template only from its exact text; anything else is Custom", () => {
    for (const template of BOT_ROLE_TEMPLATES) {
      expect(botRoleOf({ role: template.role })).toBe(template.id);
      expect(botRoleOf({ role: `  ${template.role}\n` })).toBe(template.id);
    }
    expect(botRoleOf({ role: COOPER_ROLE })).toBe("custom");
    expect(botRoleOf({ role: "" })).toBe("custom");
  });

  it("fills role, character and duties from a template", () => {
    const patch = botRolePatch("developer");
    expect(patch.role).toBe(BOT_ROLE_TEMPLATES[0]!.role);
    expect(patch.character).toBeTruthy();
    expect(patch.duties.length).toBeGreaterThan(0);
  });

  it("shows one short line: the template's name or the first few words of a custom role", () => {
    expect(botRoleLine({ role: botRolePatch("accounts").role })).toBe("Accounts manager");
    // At most five words, never ending on "and"/"for".
    expect(botRoleLine({ role: COOPER_ROLE })).toBe("Main Uno orchestrator and dev/ops");
    expect(botRoleLine({ role: "Seersite project lead: UX reviews, the design system" })).toBe(
      "Seersite project lead",
    );
    // A path in brackets or on its own never shows.
    expect(
      botRoleLine({ role: "Seersite project lead (~/seersite) — owns UX, design and releases" }),
    ).toBe("Seersite project lead");
    expect(botRoleLine({ role: "Works in ~/projects/uno and /srv/app daily" })).toBe("Works");
    expect(botRoleLine({ role: "Short role" })).toBe("Short role");
    expect(botRoleLine({ role: "One two three four five six seven" })).toBe(
      "One two three four five",
    );
    expect(botRoleLine({ role: "   " })).toBe("");
  });

  it("suggests a free name", () => {
    expect(suggestBotName("developer", ["Cooper"])).toBe("Dev");
    expect(suggestBotName("developer", ["dev", "Dev 2"])).toBe("Dev 3");
    expect(suggestBotName("helper", [])).toBe("Helper");
  });

  it("capitalizes all-lowercase bot names while preserving intentional casing", () => {
    expect(normalizeBotName("fusion")).toBe("Fusion");
    expect(normalizeBotName("  альфа  ")).toBe("Альфа");
    expect(normalizeBotName("qa-night-2331")).toBe("qa-night-2331");
    expect(normalizeBotName("dev2")).toBe("dev2");
    expect(normalizeBotName("iOS")).toBe("iOS");
    expect(normalizeBotName("myBot")).toBe("myBot");
    expect(normalizeBotName("GTM")).toBe("GTM");
    expect(normalizeBotName("   ")).toBe("");
  });
});

describe("face", () => {
  const emojiOf = (face: ReturnType<typeof botFace>) => (face.kind === "emoji" ? face.emoji : null);
  const avatarOf = (face: ReturnType<typeof botFace>) =>
    face.kind === "avatar" ? face.avatar : null;

  it("keeps a picked emoji or avatar; a bot without one gets the same drawn avatar every time", () => {
    expect(emojiOf(botFace({ id: "cooper", emoji: "🧭" }))).toBe("🧭");
    expect(avatarOf(botFace({ id: "cooper", emoji: storedAvatar("moon") }))).toBe("moon");
    const drawn = avatarOf(botFace({ id: "new-bot", emoji: DEFAULT_BOT_EMOJI }));
    expect(BOT_AVATARS).toContain(drawn);
    expect(avatarOf(botFace({ id: "new-bot", emoji: DEFAULT_BOT_EMOJI }))).toBe(drawn);
    expect(avatarOf(botFace({ id: "new-bot", emoji: "" }))).toBe(drawn);
    // A bare glyph that only stood in for a face (Uno's ✦, Seersite's ◈) is no face.
    expect(avatarOf(botFace({ id: "new-bot", emoji: "✦" }))).toBe(drawn);
    expect(avatarOf(botFace({ id: "new-bot", emoji: "avatar:nope" }))).toBe(drawn);
  });

  it("gives the bots of one list different drawn avatars", () => {
    const bots = ["cooper", "uno", "seersite", "a", "b", "c", "d", "e"].map((id) => ({
      id,
      emoji: DEFAULT_BOT_EMOJI,
    }));
    const faces = new Set(bots.map((bot) => avatarOf(botFace(bot, bots))));
    expect(faces.size).toBe(bots.length);
    // An avatar picked by another bot is not drawn for this one.
    const picked = { id: "x", emoji: storedAvatar(drawnAvatar("cooper")) };
    expect(avatarOf(botFace(bots[0]!, [picked, ...bots]))).not.toBe(drawnAvatar("cooper"));
  });

  it("stores a robot picked on purpose apart from the default, and shows text faces only for emoji", () => {
    expect(storedEmojiFor(DEFAULT_BOT_EMOJI)).toBe(PICKED_ROBOT_EMOJI);
    expect(emojiOf(botFace({ id: "x", emoji: PICKED_ROBOT_EMOJI }))).toBe(PICKED_ROBOT_EMOJI);
    expect(storedEmojiFor("🦊")).toBe("🦊");
    expect(botFaceText({ id: "x", emoji: "🦊" })).toBe("🦊");
    expect(botFaceText({ id: "x", emoji: storedAvatar("moon") })).toBe("");
    expect(avatarOfStored("avatar:moon")).toBe("moon");
  });

  it("gives a new bot a drawn avatar no other bot shows", () => {
    const bots = BOT_AVATARS.slice(1).map((name, index) => ({
      id: `b${index}`,
      emoji: storedAvatar(name),
    }));
    expect(newBotAvatar(() => 0.5, bots)).toBe(storedAvatar(BOT_AVATARS[0]!));
    expect(avatarOfStored(newBotAvatar(seededRandom("z"), []))).not.toBeNull();
  });
});

describe("computer access", () => {
  const ALL = ["computer:395", "computer:10"];

  it("reads * and the ways a computer can be named", () => {
    expect(computerAllowed(["*"], "computer:395")).toBe(true);
    expect(computerAllowed(["computer:395"], "computer:395")).toBe(true);
    expect(computerAllowed(["box:395"], "computer:395")).toBe(true);
    expect(computerAllowed(["395"], "computer:395")).toBe(true);
    expect(computerAllowed(["ephemeral", "spark"], "computer:395")).toBe(false);
  });

  it("opens * into a list without the computer switched off, Uno cloud kept", () => {
    expect(toggleComputerAccess(["*"], ALL, "computer:395", false)).toEqual([
      "ephemeral",
      "spark",
      "computer:10",
    ]);
  });

  it("goes back to * when every computer is on again", () => {
    expect(
      toggleComputerAccess(["ephemeral", "spark", "computer:10"], ALL, "computer:395", true),
    ).toEqual(["*"]);
  });

  it("keeps ids of computers not on screen and always keeps Uno cloud", () => {
    expect(toggleComputerAccess(["computer:77", "computer:10"], ALL, "computer:10", false)).toEqual(
      ["ephemeral", "spark", "computer:77"],
    );
    expect(toggleComputerAccess(["box:395"], ALL, "computer:395", false)).toEqual([
      "ephemeral",
      "spark",
    ]);
  });

  it("enforces double opt-in for personal Macs: OFF by default under *, preserved when toggling cloud boxes", () => {
    expect(computerAllowed(["*"], "computer:10", { personalMac: true })).toBe(false);
    expect(computerAllowed(["*", "computer:10"], "computer:10", { personalMac: true })).toBe(true);
    expect(computerAllowed(["*", "computer:10"], "computer:11", { personalMac: true })).toBe(false);

    // Explicit opt-in ON / OFF
    expect(togglePersonalMacAccess(["*"], "computer:10", true)).toEqual(["*", "computer:10"]);
    expect(togglePersonalMacAccess(["*", "computer:10"], "computer:10", false)).toEqual(["*"]);
    expect(togglePersonalMacAccess(["ephemeral", "spark"], "computer:10", true)).toEqual([
      "ephemeral",
      "spark",
      "computer:10",
    ]);

    // Toggling cloud box OFF and back ON preserves explicit personal Mac opt-in
    const cloudBoxes = ["computer:395"];
    const personalMacs = ["computer:10"];
    const cloudOff = toggleComputerAccess(
      ["*", "computer:10"],
      cloudBoxes,
      "computer:395",
      false,
      personalMacs,
    );
    expect(cloudOff).toEqual(["ephemeral", "spark", "computer:10"]);
    const cloudBackOn = toggleComputerAccess(
      cloudOff,
      cloudBoxes,
      "computer:395",
      true,
      personalMacs,
    );
    expect(cloudBackOn).toEqual(["*", "computer:10"]);
  });
});

describe("a new bot's name", () => {
  it("is a random word of 40–60, none ours, none taken, the dice never repeats", () => {
    expect(BOT_NAME_WORDS.length).toBeGreaterThanOrEqual(40);
    expect(BOT_NAME_WORDS.length).toBeLessThanOrEqual(60);
    for (const word of BOT_NAME_WORDS) expect(word).toMatch(/^[A-Z][a-z]+$/);
    expect(BOT_NAME_WORDS.some((word) => /^(uno|spark|work)$/i.test(word))).toBe(false);
    expect(pickBotName(() => 0, [])).toBe(BOT_NAME_WORDS[0]);
    expect(pickBotName(() => 0, ["vision"])).toBe(BOT_NAME_WORDS[1]);
    expect(pickBotName(() => 0, [], "Vision")).not.toBe("Vision");
    expect(pickBotName(() => 0, BOT_NAME_WORDS)).toBe(`${BOT_NAME_WORDS[0]} 2`);
  });
});
