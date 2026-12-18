import { describe, expect, it, vi } from "vitest";

import {
  PEOPLE_SHARE_NOT_CONFIRMED,
  checkPeopleShare,
  confirmPeopleShare,
} from "./peopleShareCheck";

const asked = { emails: ["ana@acme.com"], domains: ["beta.io"] };

describe("checkPeopleShare", () => {
  it("shows the link when people were asked and the console answers people", () => {
    expect(
      checkPeopleShare({
        asked,
        share: { id: 7, access: "people", emails: ["ana@acme.com"], domains: ["beta.io"] },
      }),
    ).toEqual({ ok: true, people: { emails: ["ana@acme.com"], domains: ["beta.io"] } });
  });

  it("says who the console stored, falling back to the list sent when it doesn't echo it", () => {
    expect(
      checkPeopleShare({ asked, share: { id: 7, access: "people", emails: ["x@acme.com"] } }),
    ).toEqual({ ok: true, people: { emails: ["x@acme.com"], domains: [] } });
    expect(checkPeopleShare({ asked, share: { id: 7, access: "people" } })).toEqual({
      ok: true,
      people: asked,
    });
  });

  it("refuses and turns the link off when people were asked but access is missing", () => {
    expect(checkPeopleShare({ asked, share: { id: 7 } })).toEqual({
      ok: false,
      error: PEOPLE_SHARE_NOT_CONFIRMED,
      revokeId: 7,
    });
  });

  it("refuses and turns the link off when people were asked but the link opens for anyone", () => {
    expect(checkPeopleShare({ asked, share: { id: 9, access: "link" } })).toEqual({
      ok: false,
      error: PEOPLE_SHARE_NOT_CONFIRMED,
      revokeId: 9,
    });
    expect(checkPeopleShare({ asked, share: { access: "password" } })).toMatchObject({
      ok: false,
      revokeId: null,
    });
  });

  it("leaves an ordinary link alone", () => {
    expect(checkPeopleShare({ asked: null, share: { id: 3, access: "link" } })).toEqual({
      ok: true,
      people: null,
    });
    expect(checkPeopleShare({ asked: null, share: {} })).toEqual({ ok: true, people: null });
  });
});

describe("confirmPeopleShare", () => {
  it("returns the confirmed people without revoking", async () => {
    const revoke = vi.fn(async () => undefined);
    await expect(confirmPeopleShare({ ok: true, people: asked }, revoke)).resolves.toEqual(asked);
    expect(revoke).not.toHaveBeenCalled();
  });

  it("revokes the unconfirmed link and throws, even if revoking fails", async () => {
    const revoke = vi.fn(async () => {
      throw new Error("offline");
    });
    await expect(
      confirmPeopleShare({ ok: false, error: "nope", revokeId: 5 }, revoke),
    ).rejects.toThrow("nope");
    expect(revoke).toHaveBeenCalledWith(5);
  });

  it("throws without revoking when no link id came back", async () => {
    const revoke = vi.fn(async () => undefined);
    await expect(
      confirmPeopleShare({ ok: false, error: "nope", revokeId: null }, revoke),
    ).rejects.toThrow("nope");
    expect(revoke).not.toHaveBeenCalled();
  });
});
