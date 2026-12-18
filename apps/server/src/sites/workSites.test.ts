import { describe, expect, it } from "vitest";

import { listWorkSites, parseWorkSites, unpublishWorkSite, workSiteAccess } from "./workSites.ts";

describe("work sites", () => {
  it("keeps hosting's live address, a custom domain first, and drops rows without a slug", () => {
    const parsed = parseWorkSites({
      deploys: [
        { slug: "our-cafe-bot", url: "https://our-cafe-bot.uno4.me", has_password: false },
        { slug: "shop", url: "https://shop.uno4.me/", custom_domain: "shop.example.com" },
        { slug: "old" },
        { url: "https://x.uno4.me/" },
      ],
      storage_used_bytes: 1200,
      storage_limit_bytes: 500_000_000,
    });
    expect(parsed.sites.map((site) => site.url)).toEqual([
      "https://our-cafe-bot.uno4.me/",
      "https://shop.example.com/",
      "https://old.uno4.me/",
    ]);
    expect(parsed.storageUsedBytes).toBe(1200);
  });

  it("asks to sign in on a computer without a token, never calling the console", async () => {
    let called = false;
    const result = await listWorkSites({ uno: { apiKey: "unollm_ai_key_only" } } as never, {
      fetchImpl: (async () => {
        called = true;
        return new Response("{}");
      }) as never,
    });
    expect(result.availability).toBe("not_linked");
    expect(called).toBe(false);
  });

  it("reads the console with the machine token", async () => {
    const seen: string[] = [];
    const result = await listWorkSites({ uno: { apiKey: "", boxToken: "uno_agt_box" } } as never, {
      baseUrl: "https://console.test",
      fetchImpl: (async (url: string, init: RequestInit) => {
        seen.push(`${url} ${(init.headers as Record<string, string>).authorization}`);
        return new Response(
          JSON.stringify({ deploys: [{ slug: "a", url: "https://a.uno4.me/" }] }),
        );
      }) as never,
    });
    expect(seen).toEqual(["https://console.test/api/v1/work/sites Bearer uno_agt_box"]);
    expect(result.sites).toHaveLength(1);
  });
});

describe("reports among the sites", () => {
  const body = { deploys: [{ slug: "menu" }, { slug: "r-0123456789" }] };

  it("stay off the person's list and come when asked for", () => {
    expect(parseWorkSites(body).sites.map((site) => site.slug)).toEqual(["menu"]);
    expect(parseWorkSites(body, { withReports: true }).sites.map((site) => site.slug)).toEqual([
      "menu",
      "r-0123456789",
    ]);
  });
});

describe("unpublish a site", () => {
  const settings = { uno: { apiKey: "", boxToken: "uno_agt_box" } } as never;
  it("deletes it on the console with the machine token", async () => {
    const seen: string[] = [];
    const result = await unpublishWorkSite(settings, "team-site", {
      baseUrl: "https://console.test",
      fetchImpl: (async (url: string, init?: RequestInit) => {
        seen.push(`${init?.method} ${url} ${new Headers(init?.headers).get("authorization")}`);
        return new Response('{"deleted":true}', { status: 200 });
      }) as never,
    });
    expect(result).toEqual({ ok: true, message: null });
    expect(seen).toEqual([
      "DELETE https://console.test/api/v1/deploys/team-site Bearer uno_agt_box",
    ]);
  });

  it("refuses a bad name without calling the console, and explains a refusal", async () => {
    let called = false;
    const fetchImpl = (async () => {
      called = true;
      return new Response("{}", { status: 403 });
    }) as never;
    expect((await unpublishWorkSite(settings, "../x", { fetchImpl })).ok).toBe(false);
    expect(called).toBe(false);
    const refused = await unpublishWorkSite(settings, "team-site", {
      baseUrl: "https://console.test",
      fetchImpl,
    });
    expect(refused.ok).toBe(false);
    expect(refused.message).toContain("Uno console");
  });
});

describe("who can open a site (Sites screen)", () => {
  const settings = { uno: { apiKey: "", boxToken: "uno_agt_box" } } as never;
  const answer = (status: number, body: unknown) => {
    const calls: Array<{ url: string; method: string; body: unknown }> = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({
        url,
        method: init?.method ?? "GET",
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return new Response(body === null ? null : JSON.stringify(body), { status });
    }) as unknown as typeof fetch;
    return { calls, fetchImpl };
  };

  it("lists a people site with its count and domains", () => {
    const parsed = parseWorkSites({
      deploys: [
        { slug: "deck", access: { mode: "people", emails_count: 3, domains: ["acme.com"] } },
      ],
    });
    expect(parsed.sites[0]?.access).toEqual({
      mode: "people",
      emailsCount: 3,
      domains: ["acme.com"],
    });
  });

  it("reads, sets (cleaned list) and removes", async () => {
    const read = answer(200, { mode: "people", emails: ["a@acme.com"], domains: [] });
    expect(
      await workSiteAccess(settings, "deck", undefined, {
        baseUrl: "https://c",
        fetchImpl: read.fetchImpl,
      }),
    ).toMatchObject({
      ok: true,
      mode: "people",
      emails: ["a@acme.com"],
    });
    expect(read.calls[0]).toMatchObject({
      url: "https://c/api/v1/deploys/deck/access",
      method: "GET",
    });

    const set = answer(200, {
      mode: "people",
      emails: ["a@acme.com"],
      domains: ["acme.com"],
      replaced_password: true,
    });
    const result = await workSiteAccess(
      settings,
      "deck",
      { emails: ["A@Acme.com"], domains: ["@acme.com"] },
      { baseUrl: "https://c", fetchImpl: set.fetchImpl },
    );
    expect(set.calls[0]).toMatchObject({
      method: "PUT",
      body: { emails: ["a@acme.com"], domains: ["acme.com"] },
    });
    expect(result.replacedPassword).toBe(true);

    const removed = answer(204, null);
    expect(
      await workSiteAccess(
        settings,
        "deck",
        { emails: [], domains: [], remove: true },
        { baseUrl: "https://c", fetchImpl: removed.fetchImpl },
      ),
    ).toMatchObject({ ok: true, mode: "public" });
    expect(removed.calls[0]?.method).toBe("DELETE");
  });

  it("says what is wrong in words, before and after the console", async () => {
    const never = answer(200, {});
    const gmail = await workSiteAccess(
      settings,
      "deck",
      { emails: [], domains: ["gmail.com"] },
      { fetchImpl: never.fetchImpl },
    );
    expect(gmail).toMatchObject({ ok: false });
    expect(gmail.message).toMatch(/public mail service/);
    expect(never.calls).toEqual([]);
    const refused = answer(400, { error: "EMPTY_ACCESS" });
    expect(
      (
        await workSiteAccess(
          settings,
          "deck",
          { emails: ["a@acme.com"], domains: [] },
          { baseUrl: "https://c", fetchImpl: refused.fetchImpl },
        )
      ).message,
    ).toMatch(/at least one/);
  });

  it("only additions go as a PATCH; a console without it gets the whole list (review 18.12)", async () => {
    const patched = answer(200, {
      mode: "people",
      emails: ["a@acme.com", "b@acme.com"],
      domains: [],
    });
    const result = await workSiteAccess(
      settings,
      "deck",
      {
        emails: ["a@acme.com", "b@acme.com"],
        domains: [],
        add: { emails: ["B@Acme.com"], domains: [] },
      },
      { baseUrl: "https://c", fetchImpl: patched.fetchImpl },
    );
    expect(result).toMatchObject({ ok: true, emails: ["a@acme.com", "b@acme.com"] });
    expect(patched.calls).toEqual([
      {
        url: "https://c/api/v1/deploys/deck/access",
        method: "PATCH",
        body: { add_emails: ["b@acme.com"], add_domains: [] },
      },
    ]);

    const calls: string[] = [];
    const oldConsole = (async (_url: string, init?: RequestInit) => {
      calls.push(init?.method ?? "GET");
      return init?.method === "PATCH"
        ? new Response("404 page not found", { status: 404 })
        : new Response(JSON.stringify({ mode: "people", emails: ["a@acme.com"], domains: [] }));
    }) as unknown as typeof fetch;
    await workSiteAccess(
      settings,
      "deck",
      { emails: ["a@acme.com"], domains: [], add: { emails: ["a@acme.com"], domains: [] } },
      { baseUrl: "https://c", fetchImpl: oldConsole },
    );
    expect(calls).toEqual(["PATCH", "PUT"]);
  });

  it("a server without the feature says so, not 'reopen from the console'", async () => {
    for (const [status, body] of [
      [403, { error: "WORK_MACHINE_ROUTE_RESTRICTED" }],
      [404, "404 page not found"],
    ] as const) {
      const old = answer(status, body);
      const result = await workSiteAccess(settings, "deck", undefined, {
        baseUrl: "https://c",
        fetchImpl: old.fetchImpl,
      });
      expect(result.message).toBe(
        "Sharing with specific people isn't available on this server yet.",
      );
    }
  });
});
