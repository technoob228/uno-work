import { describe, expect, it } from "vitest";

import type { HandoverInventoryResponse, HandoverPlan } from "../handoverTypes";
import {
  buildQuestion,
  foundProjectsFrom,
  type InterviewFindings,
  interviewProgress,
  nextQuestion,
  skipsPermissionPrompts,
  unconnectedFamilies,
} from "./interview";
import type { SetupScanV1 } from "./setupScanTypes";

function findings(over: Partial<InterviewFindings> = {}): InterviewFindings {
  return {
    projects: [
      { id: "uno-work-app", name: "uno-work-app", recentChats: 41 },
      { id: "fishcode", name: "fishcode", recentChats: 18 },
      { id: "uno-console", name: "uno-console", recentChats: 6 },
      { id: "notes", name: "notes", recentChats: 1 },
    ],
    signedInAgents: ["claude", "codex"],
    connectedFamilies: new Set(["chatgpt"]),
    telegramLinked: true,
    skipsPermissionPrompts: true,
    inProgress: { total: 9, waiting: 2 },
    ...over,
  };
}

const JARGON = /machine|node|\bCU\b|inventory|deal|thread|handover|опись|хвост/i;

describe("interview questions", () => {
  it("builds the focus question from the busiest projects, recommended first, plus free text", () => {
    const q = buildQuestion("focus", findings());
    expect(q).not.toBe("pending");
    if (!q || q === "pending") throw new Error("expected a question");
    expect(q.options.map((o) => o.label)).toEqual([
      "uno-work-app",
      "fishcode",
      "uno-console",
      "Something else…",
    ]);
    expect(q.options[0]?.recommended).toBe(true);
    expect(q.options[0]?.hint).toBe("41 chats");
    expect(q.options.at(-1)?.kind).toBe("text");
  });

  it("skips focus with fewer than two projects and waits while projects are unknown", () => {
    expect(buildQuestion("focus", findings({ projects: [{ id: "a", name: "a", recentChats: 3 }] }))).toBeNull();
    expect(buildQuestion("focus", findings({ projects: null }))).toBe("pending");
  });

  it("asks about a plan only for families used in a CLI but not connected to Uno", () => {
    expect(unconnectedFamilies(findings()).map((m) => m.family)).toEqual(["claude"]);
    const q = buildQuestion("ai", findings());
    if (!q || q === "pending") throw new Error("expected a question");
    expect(q.prompt).toBe("You use Claude Code. Let your bots use your Claude plan too?");
    expect(q.options.map((o) => o.id)).toEqual(["plan:claude", "uno"]);
    expect(buildQuestion("ai", findings({ connectedFamilies: new Set(["claude", "chatgpt"]) }))).toBeNull();
    expect(buildQuestion("ai", findings({ signedInAgents: [] }))).toBeNull();
    expect(buildQuestion("ai", findings({ signedInAgents: null }))).toBe("pending");
  });

  it("recommends Telegram only when it is already linked", () => {
    const linked = buildQuestion("reach", findings());
    const notLinked = buildQuestion("reach", findings({ telegramLinked: false }));
    if (!linked || linked === "pending" || !notLinked || notLinked === "pending") throw new Error();
    expect(linked.options[0]).toMatchObject({ id: "here_and_telegram", recommended: true });
    expect(notLinked.options[0]).toMatchObject({ id: "here", recommended: true });
  });

  it("shows evidence for freedom only when the person skips permission prompts", () => {
    const withEvidence = buildQuestion("freedom", findings());
    const without = buildQuestion("freedom", findings({ skipsPermissionPrompts: false }));
    if (!withEvidence || withEvidence === "pending" || !without || without === "pending") throw new Error();
    expect(withEvidence.evidence).toMatch(/skip permission prompts/);
    expect(without.evidence).toBeUndefined();
  });

  it("asks about work in progress only when there is some", () => {
    const q = buildQuestion("handover", findings());
    if (!q || q === "pending") throw new Error();
    expect(q.prompt).toBe("9 things are still in progress. Should bots carry them on?");
    expect(q.options[0]?.hint).toBe("2 wait for you");
    expect(buildQuestion("handover", findings({ inProgress: { total: 0, waiting: 0 } }))).toBeNull();
    expect(buildQuestion("handover", findings({ inProgress: null }))).toBe("pending");
  });

  it("keeps every prompt short and free of jargon", () => {
    for (const id of ["focus", "ai", "reach", "freedom", "handover"] as const) {
      const q = buildQuestion(id, findings());
      if (!q || q === "pending") continue;
      expect(q.prompt.split(/\s+/).length).toBeLessThanOrEqual(14);
      expect(`${q.prompt} ${q.options.map((o) => o.label).join(" ")}`).not.toMatch(JARGON);
    }
  });
});

describe("nextQuestion", () => {
  it("asks ready questions first and never blocks on pending ones", () => {
    const f = findings({ projects: null, signedInAgents: null, inProgress: null });
    const first = nextQuestion(f, {});
    expect(first.kind === "ask" && first.question.id).toBe("reach");
    const second = nextQuestion(f, { reach: { optionId: "here" } });
    expect(second.kind === "ask" && second.question.id).toBe("freedom");
    const third = nextQuestion(f, { reach: { optionId: "here" }, freedom: { optionId: "forks" } });
    expect(third.kind).toBe("waiting");
  });

  it("waits a moment for what reach and freedom are built from", () => {
    const f = findings({
      projects: null,
      signedInAgents: null,
      inProgress: null,
      telegramLinked: null,
      skipsPermissionPrompts: null,
    });
    expect(buildQuestion("reach", f)).toBe("pending");
    expect(buildQuestion("freedom", f)).toBe("pending");
    expect(nextQuestion(f, {}).kind).toBe("waiting");
  });

  it("is done when everything askable is answered", () => {
    const f = findings({ projects: [], signedInAgents: [], inProgress: { total: 0, waiting: 0 } });
    expect(nextQuestion(f, { reach: { optionId: "here" }, freedom: { optionId: "forks" } }).kind).toBe("done");
    expect(interviewProgress(f, { reach: { optionId: "here" } })).toEqual({ done: 1, total: 2 });
  });

  it("asks at most five questions", () => {
    expect(interviewProgress(findings(), {}).total).toBeLessThanOrEqual(5);
  });
});

describe("findings", () => {
  it("reads permission habits", () => {
    const base = { permissions: {} } as unknown as SetupScanV1;
    expect(skipsPermissionPrompts(null)).toBe(false);
    expect(skipsPermissionPrompts(base)).toBe(false);
    expect(
      skipsPermissionPrompts({ ...base, permissions: { claude_default_mode: "bypassPermissions" } }),
    ).toBe(true);
    expect(skipsPermissionPrompts({ ...base, permissions: { codex_approval_policy: "never" } })).toBe(true);
  });

  it("counts projects from chat lists before the plan, by name so answers still match later", () => {
    const inv = {
      projects: [{ id: "p1", name: "Uno-Work-App", path: "~/a", is_uno_project: true }],
      threads: [
        { project_id: "p1", title: "a" },
        { project_name: "fishcode", title: "b" },
        { project_id: "p1", title: "c" },
      ],
      cli_sessions: [{ cwd: "/home/x/projects/fishcode/" }],
      assistant: { present: false },
      automations: [],
    } as unknown as HandoverInventoryResponse;
    const early = foundProjectsFrom({ plan: null, inventories: [inv] });
    expect(early).toEqual([
      { id: "uno-work-app", name: "Uno-Work-App", recentChats: 2 },
      { id: "fishcode", name: "fishcode", recentChats: 2 },
    ]);
    const plan = {
      projects: [{ canonical_id: "uno-work-app", name: "Uno-Work-App", locations: [], auto_sync_eligible: true }],
      deals: [{ project_canonical_id: "uno-work-app" }],
    } as unknown as HandoverPlan;
    // With both: every recent chat counts, the plan only adds projects.
    expect(foundProjectsFrom({ plan, inventories: [inv] })).toEqual(early);
    expect(foundProjectsFrom({ plan, inventories: null })).toEqual([
      { id: "uno-work-app", name: "Uno-Work-App", recentChats: 1 },
    ]);
    expect(foundProjectsFrom({ plan: null, inventories: null })).toBeNull();
  });
});
