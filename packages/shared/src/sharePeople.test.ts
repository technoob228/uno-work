import { describe, expect, it } from "vitest";

import {
  addedSharePeople,
  addShareEntries,
  describeSharePeople,
  isPublicEmailDomain,
  normalizeShareDomain,
  normalizeShareEmail,
  normalizeSharePeople,
  parseShareEntries,
  parseSiteAccessSummary,
  parseSiteAccessView,
  sharePeopleErrorMessage,
  sharePeopleProblem,
  sameSharePeople,
} from "./sharePeople.ts";

describe("parseShareEntries: one field for addresses and domains", () => {
  it("splits, lowercases, tells emails from domains and drops repeats", () => {
    expect(parseShareEntries("Ana@Acme.com, @acme.com; bob@x.io\nacme.com  ana@acme.com")).toEqual({
      emails: ["ana@acme.com", "bob@x.io"],
      domains: ["acme.com"],
      invalid: [],
    });
  });

  it("keeps what isn't an email or a domain apart", () => {
    expect(parseShareEntries("ana@, acme, @, x@y").invalid).toEqual(["ana@", "acme", "@", "x@y"]);
  });

  it("adds to an existing list", () => {
    const list = addShareEntries({ emails: ["a@acme.com"], domains: [] }, "b@acme.com @beta.io");
    expect(list.emails).toEqual(["a@acme.com", "b@acme.com"]);
    expect(list.domains).toEqual(["beta.io"]);
  });
});

describe("normalizeSharePeople: the agent's lists", () => {
  it("cleans a good list", () => {
    expect(normalizeSharePeople({ emails: [" Ana@Acme.com "], domains: ["@Acme.com"] })).toEqual({
      ok: true,
      people: { emails: ["ana@acme.com"], domains: ["acme.com"] },
    });
  });

  it("refuses public mail domains, but takes addresses there", () => {
    const domain = normalizeSharePeople({ domains: ["gmail.com"] });
    expect(domain.ok).toBe(false);
    if (!domain.ok) expect(domain.problem).toMatch(/List the people's addresses instead/);
    expect(normalizeSharePeople({ emails: ["ana@gmail.com"] }).ok).toBe(true);
    expect(isPublicEmailDomain("@Yandex.ru")).toBe(true);
    expect(isPublicEmailDomain("acme.com")).toBe(false);
  });

  it("an address in domains, an empty list and the limits", () => {
    const misplaced = normalizeSharePeople({ domains: ["ana@acme.com"] });
    expect(!misplaced.ok && misplaced.problem).toMatch(/put it in emails/);
    expect(sharePeopleProblem({ emails: [], domains: [] })).toMatch(/at least one/);
    const many = Array.from({ length: 201 }, (_, i) => `p${i}@acme.com`);
    expect(sharePeopleProblem({ emails: many, domains: [] })).toMatch(/At most 200/);
    const domains = Array.from({ length: 21 }, (_, i) => `d${i}.io`);
    expect(sharePeopleProblem({ emails: [], domains })).toMatch(/At most 20 domains/);
  });
});

describe("what people read", () => {
  it("describes who can open it", () => {
    expect(describeSharePeople({ emailsCount: 3, domains: ["acme.com"] })).toBe(
      "3 people · acme.com",
    );
    expect(describeSharePeople({ emailsCount: 1, emails: ["ana@acme.com"], domains: [] })).toBe(
      "ana@acme.com",
    );
    expect(describeSharePeople({ emailsCount: 0, domains: ["a.io", "b.io", "c.io"] })).toBe(
      "a.io +2",
    );
  });

  it("turns console codes into what to do", () => {
    expect(sharePeopleErrorMessage("PUBLIC_EMAIL_DOMAIN", "gmail.com is public")).toMatch(
      /^gmail\.com is a public mail service/,
    );
    expect(sharePeopleErrorMessage("ACCESS_CONFLICT")).toMatch(/pick one/);
    expect(sharePeopleErrorMessage("SOMETHING_ELSE")).toBeNull();
  });

  it("reads the console's access answers", () => {
    expect(
      parseSiteAccessView({
        mode: "people",
        emails: ["a@acme.com"],
        domains: [],
        replaced_password: true,
      }),
    ).toEqual({ mode: "people", emails: ["a@acme.com"], domains: [], replacedPassword: true });
    expect(parseSiteAccessView({ mode: "open" })).toBeNull();
    expect(
      parseSiteAccessSummary({ mode: "people", emails_count: 2, domains: ["acme.com"] }),
    ).toEqual({ mode: "people", emailsCount: 2, domains: ["acme.com"] });
  });
});

describe("the same rules as the console (shareaccess.Normalize)", () => {
  it("takes internationalized domains as punycode", () => {
    expect(normalizeShareDomain("компания.рф")).toBe("xn--80aqeigdi5k.xn--p1ai");
    expect(normalizeShareDomain("@Bücher.de")).toBe("xn--bcher-kva.de");
    expect(normalizeShareEmail("Ana@компания.рф")).toBe("ana@xn--80aqeigdi5k.xn--p1ai");
    expect(normalizeSharePeople({ domains: ["компания.рф"] })).toEqual({
      ok: true,
      people: { emails: [], domains: ["xn--80aqeigdi5k.xn--p1ai"] },
    });
  });

  it("takes a non-Latin name before @", () => {
    expect(normalizeShareEmail("Анна@acme.com")).toBe("анна@acme.com");
    expect(normalizeShareEmail("o'brien+work@acme.com")).toBe("o'brien+work@acme.com");
  });

  it("refuses what the console refuses", () => {
    for (const bad of [
      "a@b@acme.com",
      "@acme.com",
      ".ana@acme.com",
      "ana.@acme.com",
      "a..na@acme.com",
      "a(na)@acme.com",
      'a"na@acme.com',
      "ana@localhost",
      "ana@acme_co.com",
      `${"я".repeat(33)}@acme.com`, // 66 bytes before @
    ]) {
      expect(normalizeShareEmail(bad), bad).toBeNull();
    }
    for (const bad of ["localhost", "acme", "*.acme.com", "acme.com/x", "-acme.com", "ac me.com"]) {
      expect(normalizeShareDomain(bad), bad).toBeNull();
    }
  });
});

describe("who a new list lets in", () => {
  const current = { emails: ["ana@acme.com", "bob@beta.io"], domains: ["acme.com"] };
  it("an address at a listed domain or already listed adds nobody", () => {
    expect(
      addedSharePeople(current, { emails: ["cat@acme.com", "bob@beta.io"], domains: [] }),
    ).toEqual({ emails: [], domains: [] });
  });
  it("new addresses and domains are what it adds", () => {
    expect(
      addedSharePeople(current, { emails: ["dan@gamma.io"], domains: ["acme.com", "beta.io"] }),
    ).toEqual({ emails: ["dan@gamma.io"], domains: ["beta.io"] });
  });
  it("the same list in another order is the same", () => {
    expect(
      sameSharePeople(current, { emails: ["bob@beta.io", "ana@acme.com"], domains: ["acme.com"] }),
    ).toBe(true);
    expect(sameSharePeople(current, { emails: ["ana@acme.com"], domains: ["acme.com"] })).toBe(
      false,
    );
  });
});
