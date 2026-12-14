import { describe, expect, it } from "vitest";

import { PERSONA_FACES } from "../assistants/assistantAvatar.logic";
import {
  BOT_ROLE_TEMPLATES,
  botFace,
  botRoleLine,
  botRoleOf,
  botRolePatch,
  computerAllowed,
  DEFAULT_BOT_EMOJI,
  newBotEmoji,
  PICKED_ROBOT_EMOJI,
  seededRandom,
  storedEmojiFor,
  suggestBotName,
  toggleComputerAccess,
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
});

describe("face", () => {
  it("keeps a picked emoji and draws the same persona face for a bot still on the default", () => {
    expect(botFace({ id: "cooper", emoji: "🧭" }).emoji).toBe("🧭");
    const drawn = botFace({ id: "new-bot", emoji: DEFAULT_BOT_EMOJI });
    expect(PERSONA_FACES).toContain(drawn.emoji);
    expect(botFace({ id: "new-bot", emoji: DEFAULT_BOT_EMOJI })).toEqual(drawn);
    expect(botFace({ id: "new-bot", emoji: "" }).emoji).toBe(drawn.emoji);
    // The tone stays with the bot when its emoji changes.
    expect(botFace({ id: "new-bot", emoji: "🦊" }).tone).toBe(drawn.tone);
  });

  it("draws different faces for different ids (not all the same)", () => {
    const faces = new Set(
      ["a", "b", "c", "d", "e", "f", "g", "h"].map(
        (id) => botFace({ id, emoji: DEFAULT_BOT_EMOJI }).emoji,
      ),
    );
    expect(faces.size).toBeGreaterThan(1);
  });

  it("stores a robot picked on purpose apart from the default", () => {
    expect(storedEmojiFor(DEFAULT_BOT_EMOJI)).toBe(PICKED_ROBOT_EMOJI);
    expect(botFace({ id: "x", emoji: PICKED_ROBOT_EMOJI }).emoji).toBe(PICKED_ROBOT_EMOJI);
    expect(storedEmojiFor("🦊")).toBe("🦊");
  });

  it("gives a new bot a persona face not taken when it can", () => {
    const taken = PERSONA_FACES.slice(1);
    expect(newBotEmoji(() => 0.5, taken)).toBe(PERSONA_FACES[0]);
    expect(PERSONA_FACES).toContain(newBotEmoji(seededRandom("z"), []));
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
});
