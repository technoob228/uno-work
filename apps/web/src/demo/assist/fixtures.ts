/**
 * The assistants base (28.10): what the made-up account has in each world —
 * projects and chats on every computer, the Inbox, the assistants (Uno on
 * each computer + the personas a variant adds). Replaces the 16.10 mock's
 * heavy fixtures at the start (installAssistFixtures), so the real web
 * client renders them through the same wire shapes (heavyFixtures.ts).
 *
 * Made-up work of a small founder (a landing, an orders bot, a pitch deck);
 * no client data.
 */
import {
  ASSISTANT_PROJECT_ID,
  INBOX_PERSON_ANSWER_BODY_PREFIX,
  INBOX_PENDING_FOR_YOU_BODY_PREFIX,
  INBOX_PERSON_CALL_BODY_PREFIX,
} from "@t3tools/contracts";

import {
  CHATS,
  INBOX,
  PROJECTS,
  type ChatSpec,
  type MachineKey,
  type ProjectSpec,
} from "../heavyFixtures";
import { PLAN_LIMIT_CHAT } from "./plans";
import { pendingTrayChats } from "../pendingTrayDemo";
import { type AssistWorld, macOnline } from "./world";
import { teamDemoChats } from "../teamCollabDemo";

/** An assistant the demo has: its folder on one computer, how it looks, what its daemon keeps. */
export interface DemoPersona {
  /** Its folder id: `assistant-home` is Uno, others `assistant-<slug>`. */
  readonly projectId: string;
  readonly machine: MachineKey;
  readonly name: string;
  readonly emoji: string | null;
  readonly tone: string;
  readonly roles: ReadonlyArray<string>;
  readonly character: string;
  readonly duties: ReadonlyArray<string>;
  /** Set up already (its first click opens its chat), or the first click starts its setup. */
  readonly setUp: boolean;
  /** Its own chats (the first is its main one; Telegram talks to that one). */
  readonly chats: ReadonlyArray<ChatSpec>;
}

/**
 * The assistants of the demo, besides Uno. A variant adds its own here (in
 * `variant.ts`, before the demo starts) — any number, on any computer.
 */
export const DEMO_PERSONAS: DemoPersona[] = [];

const UNO_ROOT: Record<MachineKey, string> = {
  work: "/home/uno/.uno/assistant",
  product: "/home/uno/.uno/assistant",
  mac: "/Users/misha/.uno/assistant",
  own: "/home/uno/.uno/assistant",
};

const REPO = {
  landing: "github.com/misha-demo/landing",
  bot: "github.com/misha-demo/orders-bot",
  deck: "github.com/misha-demo/pitch-deck",
} as const;

function liveProjects(): Record<MachineKey, ProjectSpec[]> {
  return {
    work: [
      { id: "p-work-home", title: "Home folder", root: "/home/uno" },
      { id: ASSISTANT_PROJECT_ID, title: "Uno", root: UNO_ROOT.work },
      {
        id: "p-work-landing",
        title: "landing",
        root: "/home/uno/projects/landing",
        repo: REPO.landing,
      },
      {
        id: "p-work-bot",
        title: "orders-bot",
        root: "/home/uno/projects/orders-bot",
        repo: REPO.bot,
      },
    ],
    mac: [
      { id: "p-mac-home", title: "Home folder", root: "/Users/misha" },
      { id: ASSISTANT_PROJECT_ID, title: "Uno", root: UNO_ROOT.mac },
      {
        id: "p-mac-landing",
        title: "landing",
        root: "/Users/misha/projects/landing",
        repo: REPO.landing,
      },
      {
        id: "p-mac-deck",
        title: "pitch-deck",
        root: "/Users/misha/projects/pitch-deck",
        repo: REPO.deck,
      },
    ],
    // The Free computer is asleep: the page never reaches its daemon.
    product: [],
    own: [{ id: "p-own-home", title: "Home folder", root: "/home/uno" }],
  };
}

function newProjects(): Record<MachineKey, ProjectSpec[]> {
  return {
    work: [
      { id: "p-work-home", title: "Home folder", root: "/home/uno" },
      { id: ASSISTANT_PROJECT_ID, title: "Uno", root: UNO_ROOT.work },
    ],
    mac: [],
    product: [],
    own: [{ id: "p-own-home", title: "Home folder", root: "/home/uno" }],
  };
}

/** Uno's main chat on uno-work: yesterday's summary, a Telegram question, a task it ran on the Mac. */
const UNO_MAIN: ChatSpec = {
  id: "uno-main",
  machine: "work",
  project: ASSISTANT_PROJECT_ID,
  title: "Uno",
  minutesAgo: 40,
  state: "read",
  role: "assistant",
  messages: [
    [
      "assistant",
      "Good morning. 3 things today: Acme's invoice is 5 days late, the landing build on the MacBook failed overnight, and the orders-bot export ran fine (212 orders).",
    ],
    ["user", "📱 Telegram: fix the landing build"],
    [
      "assistant",
      "Fixed on the MacBook: a missing image in /public. The build is green, the preview is at landing-misha.uno4.me.",
    ],
    ["user", "Thanks. Remind me about Acme at 4 pm."],
    ["assistant", "Will do — at 16:00 here and in Telegram."],
  ],
};

/**
 * Ready / Needs you only when the person is really needed (Misha 13.11):
 * - a chat of theirs where agents talk among themselves — no Ready, the bot
 *   icon, hidden by Only mine;
 * - a chat an agent called them into, with the reason ("Needs you", Inbox);
 * - a chat whose helper is done but whose agent forgot to call them — Ready
 *   all the same (the safety net).
 */
const PERSON_NEEDED_CHATS: ChatSpec[] = [
  {
    id: "w-launch",
    machine: "work",
    project: "p-work-landing",
    title: "Pricing page: copy, checkout, launch",
    minutesAgo: 3,
    state: "read",
    role: "coordinator",
    messages: [
      [
        "user",
        "Ship the pricing page today: the copy, the checkout and a launch check. Split it between helpers.",
      ],
      [
        "assistant",
        "Started a helper on the copy; the checkout is next. I'll put the page together when both are in.",
      ],
      [
        "user",
        "From the copy helper: the headline and the three plans are written, checking them against the old page now.",
        "h-copy",
      ],
      ["assistant", "Good. Waiting for the copy check, then the checkout."],
      [
        "user",
        "Launch check done: all 14 links answer 200, the page loads in 1.1 s on 4G, Lighthouse 96. The OG image is missing on /pricing — added a ticket.",
        "h-launch-check",
      ],
      [
        "assistant",
        "The launch check is in. The checkout task needs your Stripe sign-in once; the copy is almost done.",
      ],
    ],
  },
  // Its other tasks (Misha 13.11: tasks inside the coordinator, not the sidebar).
  {
    id: "h-launch-check",
    machine: "work",
    project: "p-work-landing",
    title: "Launch check: links, speed, Lighthouse",
    minutesAgo: 2,
    state: "read",
    role: "helper",
    parent: "w-launch",
    kind: "subagent",
    messages: [
      ["user", "From the pricing page chat: check every link, the load time on 4G and Lighthouse."],
      [
        "assistant",
        "All 14 links answer 200, 1.1 s on 4G, Lighthouse 96. The OG image is missing on /pricing.",
      ],
    ],
  },
  {
    id: "h-checkout",
    machine: "work",
    project: "p-work-landing",
    title: "Checkout: Stripe test mode",
    minutesAgo: 2,
    state: "read",
    role: "helper",
    parent: "w-launch",
    call: "Sign in to Stripe once so the checkout can create test prices.",
    messages: [
      ["user", "From the pricing page chat: wire the three plans to Stripe Checkout in test mode."],
      [
        "assistant",
        "The checkout page and the webhook are ready. Stripe needs the person's sign-in once to create the test prices.",
      ],
    ],
  },
  {
    id: "h-og-image",
    machine: "work",
    project: "p-work-landing",
    title: "OG image for /pricing",
    minutesAgo: 1,
    state: "failed",
    role: "helper",
    parent: "w-launch",
    kind: "subagent",
    error: "The image service timed out twice.",
    errorClass: "provider_error",
    messages: [["user", "From the pricing page chat: make the OG image for /pricing, 1200×630."]],
  },
  // A short helper on another harness (Misha 14.11: subagents of any harness).
  {
    id: "h-copy-review",
    machine: "work",
    project: "p-work-landing",
    title: "Codex review of the pricing copy",
    minutesAgo: 2,
    state: "read",
    role: "helper",
    parent: "w-launch",
    kind: "subagent",
    messages: [
      ["user", "From the pricing page chat: a second opinion on the headline and the three plans."],
      ["assistant", "Clear and short. One fix: “per seat” reads better than “per user” on Team."],
    ],
  },
  // A chat of the person's they handed to its agent (Misha 14.11): out of the list.
  {
    id: "w-seo-weekly",
    machine: "work",
    project: "p-work-landing",
    title: "Weekly SEO report for the landing",
    minutesAgo: 30,
    state: "read",
    role: "solo",
    handler: "agent",
    messages: [
      ["user", "Every Monday check the landing's search positions and tell me what moved."],
      ["assistant", "This week: “pricing for small teams” up from 14 to 9; nothing dropped."],
    ],
  },
  // An agent's thread the person wrote in an hour ago (Misha 20.11): theirs
  // in Only mine although the coordinator's agent wrote after them.
  {
    id: "h-faq",
    machine: "work",
    project: "p-work-landing",
    title: "Pricing FAQ: refunds, seats, invoices",
    minutesAgo: 45,
    state: "read",
    role: "helper",
    parent: "w-launch",
    handler: "you",
    messages: [
      [
        "user",
        "From the pricing page chat: write the FAQ under the plans — refunds, seats, invoices.",
      ],
      ["assistant", "Six questions drafted. Refunds in days or in plain words?"],
      ["user", "Plain words. And add one about switching plans mid-month."],
      ["assistant", "Done: seven questions, refunds in plain words, switching plans added."],
      ["user", "From the pricing page chat: the copy now says “per seat”, match it.", "w-launch"],
      ["assistant", "Matched: “per seat” everywhere in the FAQ."],
    ],
  },
  {
    id: "h-copy",
    machine: "work",
    project: "p-work-landing",
    title: "Pricing page copy",
    minutesAgo: 1,
    runningFor: 8,
    state: "running",
    role: "helper",
    parent: "w-launch",
    now: "Checking the plans against the old page",
    messages: [
      ["user", "From the pricing page chat: write the headline and the three plans, plain words."],
      ["assistant", "Headline and plans written. Checking them against the old page."],
    ],
  },
  {
    id: "w-stripe",
    machine: "work",
    project: "p-work-bot",
    title: "Card payments in the orders bot",
    minutesAgo: 4,
    state: "read",
    role: "solo",
    call: "Stripe asks you to sign in once to finish connecting the account.",
    messages: [
      ["user", "Take card payments in the orders bot with Stripe."],
      [
        "assistant",
        "The /pay command is written and its tests are green. To go live Stripe needs your sign-in once — calling you in.",
      ],
    ],
  },
  {
    id: "w-backup",
    machine: "work",
    project: "p-work-bot",
    title: "Nightly backups of the orders DB — do they restore?",
    minutesAgo: 6,
    state: "unread",
    role: "coordinator",
    messages: [
      [
        "user",
        "Check that the nightly backups of the orders DB really restore. Use a helper for the restore test.",
      ],
      [
        "assistant",
        "Backups run every night at 03:00. Started a helper to restore the last three.",
      ],
      [
        "user",
        "From the restore test: 3 of 3 backups restore in under 4 min, row counts match.",
        "h-restore",
      ],
      ["assistant", "Checked: the backups run every night and restore in under 4 minutes."],
    ],
  },
  {
    id: "h-restore",
    machine: "work",
    project: "p-work-bot",
    title: "Restore test: the last three backups",
    minutesAgo: 9,
    state: "read",
    role: "helper",
    parent: "w-backup",
    kind: "subagent",
    messages: [
      [
        "user",
        "From the backups chat: restore the last three backups on a scratch DB, compare row counts.",
      ],
      ["assistant", "3 of 3 restored in under 4 min each, row counts match. Scratch DB removed."],
    ],
  },
];

/**
 * The answer holds (Misha 13.11): a chat that answered the person, then
 * talked with its helper three times — Ready until they open it ("Answer to
 * your question" in the Inbox; the chat opens at "Your answer", the
 * helper's talk folded).
 */
const PLANS_ANSWER =
  "Hetzner CX22 fits best: €4.50 a month, 2 vCPU, 4 GB, in the EU. DigitalOcean costs twice as much, Fly is cheaper but sleeps when idle. A helper is load-testing CX22 to be sure.";

const ANSWER_HELD_CHATS: ChatSpec[] = [
  {
    id: "w-plans",
    machine: "work",
    project: "p-work-bot",
    title: "A host for the orders bot",
    minutesAgo: 2,
    state: "read",
    role: "coordinator",
    messages: [
      ["user", "Pick a host for the orders bot: compare three plans. I'll decide tonight."],
      ["assistant", PLANS_ANSWER],
      ["user", "From the load test: 200 orders a minute, p95 140 ms. Trying 500 next.", "h-load"],
      ["assistant", "Good. Tell me the p95 at 500."],
      ["user", "From the load test: 500 orders a minute, p95 310 ms, no errors.", "h-load"],
      ["assistant", "Noted. One more run with the bot's real export job on top, please."],
      ["user", "From the load test: with the export job, p95 350 ms. Still fine.", "h-load"],
      ["assistant", "CX22 holds 500 orders a minute with the export running."],
    ],
  },
  {
    id: "h-load",
    machine: "work",
    project: "p-work-bot",
    title: "Load test: CX22 for the orders bot",
    minutesAgo: 1,
    runningFor: 14,
    state: "running",
    role: "helper",
    parent: "w-plans",
    now: "Cleaning up the test server",
    messages: [
      ["user", "From the hosting chat: load-test a Hetzner CX22 with the orders bot."],
      [
        "assistant",
        "CX22 holds 500 orders a minute, p95 350 ms with the export. Removing the test server.",
      ],
    ],
  },
];

function liveChats(world: AssistWorld): ChatSpec[] {
  const chats: ChatSpec[] = [
    UNO_MAIN,
    {
      id: "uno-acme",
      machine: "work",
      project: ASSISTANT_PROJECT_ID,
      title: "Acme invoice: what to write",
      minutesAgo: 60 * 20,
      state: "read",
      role: "solo",
      messages: [
        ["user", "Draft a polite reminder to Acme about invoice #1042."],
        [
          "assistant",
          "Draft is in Gmail → Drafts: “Invoice #1042 — a gentle reminder”. I didn't send it.",
        ],
      ],
    },
    {
      id: "w-checkout",
      machine: "work",
      project: "p-work-landing",
      title: "Checkout button does nothing on mobile",
      minutesAgo: 60 * 3,
      state: "done",
      role: "solo",
      messages: [
        ["user", "The checkout button does nothing on iPhone."],
        [
          "assistant",
          "The button was under a transparent banner on narrow screens. Fixed and deployed.",
        ],
      ],
    },
    {
      id: "w-export",
      machine: "work",
      project: "p-work-bot",
      title: "Daily orders export to Drive",
      minutesAgo: 60 * 9,
      state: "scheduled",
      role: "solo",
      schedule: {
        at: new Date(Date.now() + 60 * 60_000 * 14).toISOString(),
        every: "every day at 07:00",
      },
      messages: [
        ["user", "Every morning export yesterday's orders to Drive as a sheet."],
        [
          "assistant",
          "Done for today: 212 orders → Drive / Orders / 2026-10-27. Next run tomorrow at 07:00.",
        ],
        // An automation's run (29.10): the chat folds it to "Automation · …".
        [
          "user",
          "[Automation \"Export today's orders\" — it runs on its own: the person may not be watching this chat right now. Trigger: Mon, Wed, Fri at 19:00.]\nExport today's orders to Drive as orders-<date>.csv and tell me the total.\n\nDo the work here, then end with a short result (2–4 lines, links when there are some).",
        ],
        ["assistant", "orders-2026-10-28.csv saved to Drive · 41 orders, $3,180."],
      ],
    },
  ];
  chats.push(...PERSON_NEEDED_CHATS);
  chats.push(...ANSWER_HELD_CHATS);
  // T52: a long coordinator chat where three things wait for the person.
  chats.push(...pendingTrayChats());
  // Multi-computer variants (28.10): one chat at work on each computer that's on.
  chats.push({
    id: "w-refunds",
    machine: "work",
    project: "p-work-bot",
    title: "Add refunds to the orders bot",
    minutesAgo: 1,
    runningFor: 260,
    state: "running",
    role: "solo",
    now: "Running the bot's tests",
    messages: [["user", "Add a /refund command to the orders bot: refund by order number."]],
  });
  if (macOnline(world)) {
    chats.push(
      {
        id: "m-screens",
        machine: "mac",
        project: "p-mac-home",
        title: "Rename screenshots by date",
        minutesAgo: 1,
        runningFor: 90,
        state: "running",
        role: "solo",
        now: "Renamed 140 of 214",
        messages: [
          ["user", "Rename the screenshots on my Desktop by date, like 2026-10-28 14.03."],
        ],
      },
      {
        id: "m-landing-build",
        machine: "mac",
        project: "p-mac-landing",
        title: "Fix the landing build",
        minutesAgo: 70,
        state: "unread",
        role: "from-uno",
        messages: [
          ["user", "Uno: the landing build fails — fix it and tell me what it was."],
          [
            "assistant",
            "A missing image in /public/hero.webp. Added it back, `npm run build` is green.",
          ],
        ],
      },
      {
        id: "m-deck",
        machine: "mac",
        project: "p-mac-deck",
        title: "Slide 7: update the numbers",
        minutesAgo: 60 * 26,
        state: "read",
        role: "solo",
        messages: [
          ["user", "Update slide 7 with October revenue."],
          ["assistant", "Slide 7 now says $190 MRR, 12 paying. Exported pitch-deck.pdf."],
        ],
      },
    );
  }
  return chats;
}

function liveInbox(world: AssistWorld): (typeof INBOX)[number][] {
  const items: (typeof INBOX)[number][] = [
    {
      id: "i-morning",
      machine: "work",
      kind: "agent.done",
      minutesAgo: 40,
      chat: "uno-main",
      title: "Uno: your morning summary",
      body: "Acme is 5 days late · landing build fixed on the MacBook · 212 orders exported.",
    },
    {
      id: "i-stripe-call",
      machine: "work",
      kind: "agent.input",
      minutesAgo: 4,
      chat: "w-stripe",
      title: "Card payments in the orders bot",
      body: `${INBOX_PERSON_CALL_BODY_PREFIX}Stripe asks you to sign in once to finish connecting the account.`,
    },
    {
      // T52: the coordinator chat's "Waiting for you" item (the daemon keeps
      // it in step with the chat's list; here it is a fixed line).
      id: "i-t52-pending",
      machine: "work",
      kind: "agent.input",
      minutesAgo: 12,
      chat: "w-t52-launch",
      title: "Launch week — coordinator",
      body: `${INBOX_PENDING_FOR_YOU_BODY_PREFIX}3: Ship on Thursday? · Both hero banners are up · +1`,
    },
    {
      id: "i-backup",
      machine: "work",
      kind: "agent.done",
      minutesAgo: 6,
      chat: "w-backup",
      title: "Finished: Nightly backups of the orders DB — do they restore?",
      body: "The backups run every night and restore in under 4 minutes.",
    },
    {
      id: "i-export",
      machine: "work",
      kind: "agent.done",
      minutesAgo: 60 * 9,
      chat: "w-export",
      read: true,
      title: "Finished: Daily orders export to Drive",
      body: "212 orders → Drive / Orders / 2026-10-27.",
    },
    {
      id: "i-plans-answer",
      machine: "work",
      kind: "agent.done",
      minutesAgo: 23,
      chat: "w-plans",
      title: "A host for the orders bot",
      body: `${INBOX_PERSON_ANSWER_BODY_PREFIX}: ${PLANS_ANSWER.slice(0, 120)}…`,
    },
  ];
  if (macOnline(world)) {
    items.push({
      id: "i-mac-build",
      machine: "mac",
      kind: "agent.done",
      minutesAgo: 70,
      chat: "m-landing-build",
      title: "Finished on MacBook: Fix the landing build",
      body: "A missing image in /public. The build is green.",
    });
  } else {
    items.push({
      id: "i-mac-asleep",
      machine: "work",
      kind: "app",
      minutesAgo: 25,
      source: { kind: "system", id: "uno", name: "Uno", icon: "💤" },
      title: "Your MacBook is asleep",
      body: "Uno keeps working here on uno-work. Chats on the MacBook wait until it wakes.",
      open: null,
    });
  }
  if (world.connectors.gmail === "expired") {
    items.push({
      id: "i-gmail-expired",
      machine: "work",
      kind: "app",
      minutesAgo: 12,
      source: { kind: "system", id: "connectors", name: "Gmail", icon: "✉️" },
      title: "Gmail needs you to sign in again",
      body: "Google ended the sign-in. Uno can't read or send mail until you reconnect.",
      open: null,
    });
  }
  if (world.tier === "free") {
    items.push({
      id: "i-free-sleep",
      machine: "work",
      kind: "app",
      minutesAgo: 60 * 5,
      read: true,
      source: { kind: "system", id: "uno", name: "Uno", icon: "⏱" },
      title: "On Free, uno-work sleeps after 15 min without you",
      body: "Uno answers Telegram when it wakes (about 20 s). Plus keeps it on.",
      open: { kind: "url", url: "https://console.uno4.dev/billing?tab=plan" },
    });
  }
  return items;
}

/** A persona's folder and chats go in with the rest. */
function personaParts(persona: DemoPersona) {
  const slug = persona.projectId.replace(/^assistant-/, "");
  const home = persona.machine === "mac" ? "/Users/misha" : "/home/uno";
  return {
    project: {
      id: persona.projectId,
      title: persona.name,
      root: `${home}/UnoWork/Assistants/${slug}`,
    } satisfies ProjectSpec,
    chats: persona.chats,
  };
}

function replace<T>(target: T[], next: ReadonlyArray<T>) {
  target.length = 0;
  target.push(...next);
}

/**
 * The 16.10 mock's fixtures out, this world's in (CHATS, PROJECTS and INBOX
 * are what demoBoot builds every computer from). Called once, before boot.
 */
export function installAssistFixtures(world: AssistWorld) {
  const live = world.account === "live";
  const projects = live ? liveProjects() : newProjects();
  const chats = live ? [...liveChats(world), ...teamDemoChats()] : [];
  if (
    live &&
    (world.plans === "full" || world.plans === "accounts" || world.plans === "harnesses")
  ) {
    chats.push({
      ...PLAN_LIMIT_CHAT,
      project: "p-work-landing",
      messages: PLAN_LIMIT_CHAT.messages.map(([role, text]) => [role, text] as const),
    });
  }
  for (const persona of DEMO_PERSONAS) {
    if (!live && persona.machine !== "work") continue;
    if (persona.machine === "mac" && !macOnline(world)) continue;
    const parts = personaParts(persona);
    projects[persona.machine].push(parts.project);
    chats.push(...parts.chats);
  }
  for (const key of Object.keys(PROJECTS) as MachineKey[]) replace(PROJECTS[key], projects[key]);
  replace(CHATS, chats);
  replace(INBOX, live ? liveInbox(world) : []);
}

/** Uno, plus the personas on that computer, as the daemon lists them. */
export function assistantsOn(machine: MachineKey, world: AssistWorld): ReadonlyArray<DemoPersona> {
  const projects = PROJECTS[machine];
  if (!projects.some((project) => project.id === ASSISTANT_PROJECT_ID)) return [];
  const uno: DemoPersona = {
    projectId: ASSISTANT_PROJECT_ID,
    machine,
    name: "Uno",
    emoji: null,
    tone: "violet",
    roles: ["Personal assistant"],
    character: "Calm, short, says what matters first.",
    duties:
      world.account === "live" ? ["Morning summary at 08:00", "Watch the inbox for money"] : [],
    // A new account's Uno is there already and talks first (Duet): it is
    // never "not set up" — its first chat is its introduction.
    setUp: true,
    chats: [],
  };
  return [uno, ...DEMO_PERSONAS.filter((persona) => persona.machine === machine)];
}
