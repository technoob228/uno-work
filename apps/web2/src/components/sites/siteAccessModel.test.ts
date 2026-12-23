import { describe, expect, it } from "vitest";

import {
  SITE_ACCESS_UNKNOWN,
  SITE_PASSWORD_TO_PEOPLE_WARNING,
  sameSharePeople,
  siteAccessDecision,
  siteAccessLoadFailure,
  siteAccessSaveOutcome,
  siteOpenPrompt,
  sitePasswordPrompt,
  sitePeopleAddedOnly,
} from "./siteAccessModel";

const listed = { emails: ["ana@acme.com", "bob@beta.io"], domains: ["acme.com"] };
const base = { peopleReady: true, saving: false };

describe("sameSharePeople", () => {
  it("ignores case, order and a leading @ on domains", () => {
    expect(
      sameSharePeople(listed, { emails: ["BOB@beta.io", "Ana@Acme.com"], domains: ["@ACME.com"] }),
    ).toBe(true);
  });

  it("sees an added or removed entry", () => {
    expect(sameSharePeople(listed, { emails: ["ana@acme.com"], domains: ["acme.com"] })).toBe(
      false,
    );
    expect(sameSharePeople(listed, { ...listed, domains: ["acme.com", "beta.io"] })).toBe(false);
  });
});

describe("siteAccessDecision", () => {
  it("saves nothing while the site's access is unknown or failed to load", () => {
    expect(
      siteAccessDecision({ ...base, loaded: null, mode: "people", people: listed }),
    ).toMatchObject({ canSave: false });
    expect(
      siteAccessDecision({
        ...base,
        loaded: { mode: "people", ...listed },
        mode: null,
        people: listed,
      }),
    ).toMatchObject({ canSave: false });
  });

  it("an unchanged list sends no request (every save signs guests out)", () => {
    expect(
      siteAccessDecision({
        ...base,
        loaded: { mode: "people", ...listed },
        mode: "people",
        people: { emails: ["bob@beta.io", "ANA@acme.com"], domains: ["acme.com"] },
      }),
    ).toEqual({ canSave: false, needsConfirm: false, warning: null });
  });

  it("a changed list saves; a half-typed one or a save in flight doesn't", () => {
    const changed = { emails: ["ana@acme.com"], domains: ["acme.com"] };
    const loaded = { mode: "people" as const, ...listed };
    expect(siteAccessDecision({ ...base, loaded, mode: "people", people: changed }).canSave).toBe(
      true,
    );
    expect(
      siteAccessDecision({ ...base, peopleReady: false, loaded, mode: "people", people: changed })
        .canSave,
    ).toBe(false);
    expect(
      siteAccessDecision({ ...base, saving: true, loaded, mode: "people", people: changed })
        .canSave,
    ).toBe(false);
  });

  it("people → everyone asks to confirm first", () => {
    expect(
      siteAccessDecision({
        ...base,
        loaded: { mode: "people", ...listed },
        mode: "public",
        people: listed,
      }),
    ).toEqual({ canSave: true, needsConfirm: true, warning: null });
  });

  it("everyone → everyone and password → everyone aren't Save's job", () => {
    const none = { emails: [], domains: [] };
    expect(
      siteAccessDecision({
        ...base,
        loaded: { mode: "public", ...none },
        mode: "public",
        people: none,
      }).canSave,
    ).toBe(false);
    expect(
      siteAccessDecision({
        ...base,
        loaded: { mode: "password", ...none },
        mode: "public",
        people: none,
      }).canSave,
    ).toBe(false);
    expect(
      siteAccessDecision({
        ...base,
        loaded: { mode: "people", ...listed },
        mode: "password",
        people: listed,
      }).canSave,
    ).toBe(false);
  });

  it("password → people warns that the password and its links stop working", () => {
    expect(
      siteAccessDecision({
        ...base,
        loaded: { mode: "password", emails: [], domains: [] },
        mode: "people",
        people: listed,
      }),
    ).toEqual({ canSave: true, needsConfirm: false, warning: SITE_PASSWORD_TO_PEOPLE_WARNING });
    expect(
      siteAccessDecision({
        ...base,
        loaded: { mode: "public", emails: [], domains: [] },
        mode: "people",
        people: listed,
      }).warning,
    ).toBeNull();
  });
});

describe("siteAccessLoadFailure", () => {
  it("says why the choice can't be shown, never defaults to everyone", () => {
    expect(siteAccessLoadFailure({ loading: true, error: null, view: null })).toBeNull();
    expect(
      siteAccessLoadFailure({ loading: false, error: new Error("Network down"), view: null }),
    ).toBe("Network down");
    expect(
      siteAccessLoadFailure({
        loading: false,
        error: null,
        view: { ok: false, mode: null, message: "Sign in first." },
      }),
    ).toBe("Sign in first.");
    expect(
      siteAccessLoadFailure({
        loading: false,
        error: null,
        view: { ok: true, mode: null, message: null },
      }),
    ).toBe(SITE_ACCESS_UNKNOWN);
    expect(
      siteAccessLoadFailure({
        loading: false,
        error: null,
        view: { ok: true, mode: "public", message: null },
      }),
    ).toBeNull();
  });
});

describe("siteAccessSaveOutcome", () => {
  it("says only these people only when the console answers people", () => {
    expect(siteAccessSaveOutcome("people", { ok: true, mode: "people", message: null })).toEqual({
      ok: true,
      mode: "people",
    });
    expect(siteAccessSaveOutcome("people", { ok: true, mode: "public", message: null }).ok).toBe(
      false,
    );
    expect(siteAccessSaveOutcome("public", { ok: true, mode: "public", message: null })).toEqual({
      ok: true,
      mode: "public",
    });
    expect(
      siteAccessSaveOutcome("people", { ok: false, mode: null, message: "Too many domains." }),
    ).toEqual({ ok: false, message: "Too many domains." });
  });
});

describe("Ask Uno prompts", () => {
  const row = { slug: "team", url: "https://team.uno4.me" };

  it("a people site asks to replace the list with a password", () => {
    const prompt = sitePasswordPrompt(row, "people");
    expect(prompt).toContain("from its list of people to a password");
    expect(prompt).toContain("replace the list of people");
    expect(prompt).toContain("slug team");
  });

  it("other sites just get a password", () => {
    expect(sitePasswordPrompt(row)).toBe(
      "Protect my site https://team.uno4.me (slug team) with a password and give me the link that opens it.",
    );
    expect(sitePasswordPrompt(row, "public")).not.toContain("people");
    expect(siteOpenPrompt(row)).toContain("Remove the password from my site https://team.uno4.me");
  });
});

describe("sitePeopleAddedOnly (review 18.12)", () => {
  const loaded = { mode: "people" as const, emails: ["ana@acme.com"], domains: ["beta.io"] };

  it("only additions: those added, sent as a change", () => {
    expect(
      sitePeopleAddedOnly(loaded, {
        emails: ["Ana@Acme.com", "bob@acme.com"],
        domains: ["beta.io"],
      }),
    ).toEqual({ emails: ["bob@acme.com"], domains: [] });
  });

  it("someone taken off, no list yet, or nothing new: the whole list", () => {
    expect(sitePeopleAddedOnly(loaded, { emails: ["bob@acme.com"], domains: ["beta.io"] })).toBe(
      null,
    );
    expect(
      sitePeopleAddedOnly(
        { mode: "password", emails: [], domains: [] },
        { emails: ["bob@acme.com"], domains: [] },
      ),
    ).toBe(null);
    expect(sitePeopleAddedOnly(loaded, { emails: ["ana@acme.com"], domains: ["beta.io"] })).toBe(
      null,
    );
  });
});
