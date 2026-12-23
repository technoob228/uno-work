import { describe, expect, it } from "vitest";

import { buildInitialReviewSelections } from "../onboardingApply";
import {
  buildFallbackOnboardingProposal,
  createDefaultQuizAnswers,
  onboardingProjectSelectionKey,
} from "../onboardingContract";
import {
  canonAccountKey,
  clearCanonDraft,
  hasCanonDraft,
  NO_EDITS,
  readCanonDraft,
  saveCanonDraft,
  withCanonEdits,
} from "./canonDraft";

function memory() {
  const kept = new Map<string, string>();
  return {
    kept,
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  };
}

describe("where the person stopped", () => {
  it("comes back with the step and the choices, and goes away when setup is done", () => {
    const store = memory();
    const edits = { ...NO_EDITS, extensions: { uno: ["shop"] } };
    const answers = { focus: "shop", morning: "09:00", replies: "brief" } as const;
    const asked = ["focus", "morning", "replies"];
    saveCanonDraft({ account: "7", step: "start", answers, asked, edits }, store, 1_000);
    expect(readCanonDraft("7", store, 2_000)).toEqual({
      at: 1_000,
      account: "7",
      step: "start",
      answers,
      asked,
      edits,
    });
    // A Start that was cut short is remembered too.
    saveCanonDraft({ account: "7", step: "start", edits, startTried: true }, store, 1_000);
    expect(readCanonDraft("7", store, 2_000)?.startTried).toBe(true);
    clearCanonDraft(store);
    expect(readCanonDraft("7", store, 2_000)).toBeNull();
  });

  it("keeps the project an older build saved, and drops answers it doesn't know", () => {
    const store = memory();
    const key = "uno2.setup-draft.v1";
    const old = { at: 1_000, account: "7", step: "review", edits: NO_EDITS };
    store.setItem(key, JSON.stringify({ ...old, focus: "shop" }));
    expect(readCanonDraft("7", store, 2_000)).toMatchObject({
      answers: { focus: "shop" },
      asked: [],
    });
    store.setItem(
      key,
      JSON.stringify({ ...old, answers: { morning: "03:00", replies: 5, goal: "Ship it" } }),
    );
    expect(readCanonDraft("7", store, 2_000)?.answers).toEqual({ goal: "Ship it" });
  });

  it("is forgotten after a week, and a broken one is no draft", () => {
    const store = memory();
    saveCanonDraft({ account: "7", step: "review", edits: NO_EDITS }, store, 0);
    expect(readCanonDraft("7", store, 8 * 86_400_000)).toBeNull();
    for (const broken of [
      "{",
      "[]",
      '{"at":1,"account":"7","step":"nope","edits":{}}',
      '{"at":1,"account":"7","step":"ai"}',
    ]) {
      store.setItem("uno2.setup-draft.v1", broken);
      expect(readCanonDraft("7", store, 2)).toBeNull();
    }
    expect(readCanonDraft("7", null)).toBeNull();
  });
});

describe("somebody else on the same computer", () => {
  const edits = { ...NO_EDITS, bots: { main: { name: "Anna's helper" } } };

  it("never sees the first person's step and choices, and doesn't take them away by looking", () => {
    const store = memory();
    saveCanonDraft({ account: "7", step: "start", edits }, store, 1_000);
    expect(readCanonDraft("8", store, 2_000)).toBeNull();
    // Something is there; whose it is isn't known until the account answers.
    expect(hasCanonDraft(store, 2_000)).toBe(true);
    expect(readCanonDraft(null, store, 2_000)).toBeNull();
    expect(readCanonDraft("7", store, 2_000)?.step).toBe("start");
  });

  it("a draft that doesn't say whose it is is nobody's", () => {
    const store = memory();
    store.setItem("uno2.setup-draft.v1", JSON.stringify({ at: 1, step: "review", edits }));
    expect(readCanonDraft("7", store, 2)).toBeNull();
    expect(hasCanonDraft(store, 2)).toBe(false);
  });

  it("the account's number says whose it is; a build without an account has one name", () => {
    expect(canonAccountKey(7, true)).toBe("7");
    expect(canonAccountKey(undefined, true)).toBeNull();
    expect(canonAccountKey(undefined, false)).toBe("no-account");
  });
});

describe("choices on bots picked again", () => {
  const proposal = buildFallbackOnboardingProposal({
    manifests: [
      {
        schema_version: 1,
        environment_id: "mac",
        environment_label: "Mac",
        environment_kind: "mac",
        scanned_at: "2026-12-22T00:00:00Z",
        duration_ms: 1,
        provider_usage: [],
        recent_sessions: [],
        projects: [["atlas", 40] as const, ["shop-api", 12] as const].map(([slug, sessions]) => ({
          slug,
          name: slug,
          path: `/home/me/${slug}`,
          auto_sync_eligible: true,
          session_count_30d: sessions,
          git_remote: null,
          stack_hints: ["Go"],
          recent_commits: [],
          readme_excerpt: null,
        })),
        scan_audit: {
          roots_checked: [],
          session_files_peeked: 0,
          project_dirs_inspected: 0,
          sensitive_files_skipped: 0,
          secrets_redacted_count: 0,
          payload_bytes: 0,
        },
      },
    ],
    quiz: createDefaultQuizAnswers(),
    connected_ai_sources: [],
    connected_environments: [{ id: "mac", label: "Mac", kind: "mac" }],
    connected_connectors: ["github"],
    existing_bot_ids: ["pilot", "shop"],
    existing_bots: [
      { id: "pilot", name: "Pilot", projects: ["home"] },
      { id: "shop", name: "Shop", projects: ["shop"] },
    ],
  });
  const fresh = buildInitialReviewSelections(proposal);
  const atlas = proposal.bots.find((bot) => bot.projects.includes("atlas"))!;
  const cloudKey = onboardingProjectSelectionKey(
    proposal.projects.find((project) => project.slug === "atlas")!,
  );

  it("are applied over the fresh ones", () => {
    const back = withCanonEdits(fresh, proposal, {
      bots: { [atlas.temp_id]: { included: false, connectors: [] } },
      projects: { [cloudKey]: false },
      extensions: { shop: [] },
    });
    expect(back.bots[atlas.temp_id]).toMatchObject({ included: false, connectors: [] });
    expect(back.projectAutoUnigit[cloudKey]).toBe(false);
    expect(back.extensions).toMatchObject({ shop: [] });
  });

  it("never give a bot something this screen doesn’t show", () => {
    const back = withCanonEdits(fresh, proposal, {
      bots: {
        [atlas.temp_id]: { projects: ["atlas", "secret"], allowed_computers: ["other"] },
        gone: { included: true },
      },
      projects: { "elsewhere::x": true },
      extensions: { shop: ["shop-api", "secret"], gone: ["atlas"] },
    });
    expect(back.bots[atlas.temp_id]).toMatchObject({ projects: ["atlas"], allowed_computers: [] });
    expect(Object.keys(back.bots)).toEqual(Object.keys(fresh.bots));
    expect(back.projectAutoUnigit).toEqual(fresh.projectAutoUnigit);
    expect(back.extensions).toEqual({ shop: ["shop-api"] });
  });
});
