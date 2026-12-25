// What the stand's bot service answers with: one invented bakery, its bot Scout
// and the work it does. Everything here is made up. Every task carries the old
// fields too, so a build that knows nothing of the new ones shows the same work.

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();

const OPUS = "claude-opus-5-6";
const NEON = "gemini-4-neon-xhigh";
const GPT = "gpt-6-sol";
const SMALL_GPT = "gpt-6-luna";
const CLAUDE_MAX = { id: "plan_claude", label: "Claude Max" };
const GEMINI = { id: "plan_gemini", label: "Gemini Ultra" };
const CHATGPT = { id: "plan_chatgpt", label: "ChatGPT Pro" };
const DEMO_WORK = { id: "101", name: "demo-work", kind: "cloud" };
const SPARE = { id: "102", name: "spare-1", kind: "temporary" };
const LAPTOP = { id: "103", name: "Front desk laptop", kind: "own" };

const SHOP = { id: "project:shop", title: "Online shop" };
const LETTERS = { id: "project:letters", title: "Newsletter" };
const BOOKS = { id: "project:books", title: "Bookkeeping" };

export const PREVIEW_SITE = "https://preview.juniper-bakery.example/pricing";
export const PULL_REQUEST = "https://github.com/example/bakery-shop/pull/12";

const PRICES_CSV = `Item,Counter,Online
Country loaf,6.20,6.20
Rye with seeds,6.80,6.80
Cinnamon bun,3.40,3.40
Almond croissant,3.90,3.90
Apple pie,24.00,24.00
Holiday stollen,28.00,28.00
`;
const VAT_CSV = `Supplier,Net,VAT
Mill & Sons,2140.00,449.40
Dairy Farm,1310.00,275.10
Packaging Co,980.00,205.80
Power,1686.67,354.20
`;

const PRICES_REPORT = `# Pricing page: what was done

The page is ready and shows the same 14 prices as the counter board. It opens in under a second on a phone.

## Look at it

- **Page:** a preview with your real prices
- **Pull request:** goes live once it is merged
- **Price list:** the table the page is built from

## What changed

| Item | Was online | Now |
| --- | --- | --- |
| Country loaf | 5.90 | 6.20 |
| Rye with seeds | not there | 6.80 |
| Holiday stollen | not there | 28.00 |

## Checked

1. Every price against the photo of the board
2. The page on a phone and on a laptop
3. An order with two items, up to the payment

## Left for later

Photos for five items. They come with the menu photos task.
`;

const VAT_REPORT = `# VAT for November

You owe **1 284.50**. It is due on 20 January.

| Supplier | Net | VAT |
| --- | --- | --- |
| Mill & Sons | 2 140.00 | 449.40 |
| Dairy Farm | 1 310.00 | 275.10 |
| Packaging Co | 980.00 | 205.80 |
| Power | 1 686.67 | 354.20 |

Two receipts have no VAT number, so I left them out: a taxi on the 4th and flowers on the 19th.
`;

const HOURS_MD = `# Opening hours

| Day | From | To |
| --- | --- | --- |
| Monday to Friday | 7:00 | 19:00 |
| Saturday | 8:00 | 18:00 |
| Sunday | closed | closed |

On holidays the shop opens an hour later.
`;

const LETTER_MD = `# Holiday letter

Dear neighbours,

the ovens are on, the stollen is resting, and the first trays of cinnamon stars are cooling by the window.

Order by Friday and your box waits for you on the 23rd, from seven in the morning.

See you at the counter,
Maya
`;

const PHONE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="780" height="980" viewBox="0 0 390 490">
<rect width="390" height="490" fill="#faf6ef"/><rect width="390" height="64" fill="#3b2a1e"/>
<text x="24" y="40" font-family="Georgia,serif" font-size="20" fill="#fff">Juniper Bakery</text>
<text x="24" y="108" font-family="Georgia,serif" font-size="26" fill="#3b2a1e">Our prices</text>
${[
  ["Country loaf", "6.20"],
  ["Rye with seeds", "6.80"],
  ["Cinnamon bun", "3.40"],
  ["Almond croissant", "3.90"],
  ["Apple pie", "24.00"],
  ["Holiday stollen", "28.00"],
]
  .map(
    ([name, price], i) =>
      `<g transform="translate(24 ${132 + i * 56})"><rect width="342" height="46" rx="10" fill="#fff" stroke="#e8dccb"/><text x="16" y="29" font-family="Georgia,serif" font-size="16" fill="#3b2a1e">${name}</text><text x="326" y="29" text-anchor="end" font-family="Georgia,serif" font-size="16" fill="#a0522d">${price}</text></g>`,
  )
  .join("")}
</svg>`;

export const BOT = {
  id: "scout",
  name: "Scout",
  emoji: "",
  role: "Runs the shop's online side",
  projects: ["bakery-shop"],
  allowed_computers: ["101"],
  model_roles: { voice: "voice", worker: "coder", distill: "distill" },
  engine: "fluid",
  character: "Direct",
  duties: [],
};

const ACCESS = (since) => ({
  id: "access-a_1",
  kind: "access",
  text: "Allow running commands on “demo-work”",
  detail:
    "Scout works on your plan from the cloud. On this computer it runs commands and changes files in the bakery-shop folder.",
  since,
  action: {
    type: "press_card",
    card_id: "access-a_1",
    label: "Allow",
    value: "allow_access",
    decline: { label: "Not now", value: "deny_access" },
  },
});

const task = (id, now, ago, more) => ({
  id,
  bot_id: "scout",
  mode: "focused",
  role_tier: "coder",
  rules: [],
  summary: "",
  created_at: iso(now - ago - 20 * MIN),
  updated_at: iso(now - ago),
  ...more,
});

const run = (id, now, startAgo, minutes, more) => ({
  id,
  status: "done",
  started_at: iso(now - startAgo),
  ...(minutes === null ? {} : { ended_at: iso(now - startAgo + minutes * MIN) }),
  ...more,
});

/** What a whole task spent, as the bot service adds it up. `null`: unknown, or on a plan. */
const spent = (tokens_in, tokens_out, cost_usd = null) => ({
  tokens_in,
  tokens_out,
  cached_tokens: Math.round(tokens_in * 0.6),
  by_model: {},
  cost_usd,
  harness_minutes: 0,
  missing: { tokens: 0, cached: 0, cost: cost_usd === null ? 1 : 0 },
});

const waits = (id, now, ago, title, stream) =>
  task(id, now, ago, {
    status: "waiting_user",
    title,
    wish: title,
    headline: "Waits for your Allow",
    workstream: stream,
    waiting_question:
      "To work on “demo-work” I need your permission to run commands there. Ask me about this work in the chat in Uno Work and I will show a card with a button.",
    needs_you: ACCESS(iso(now - 25 * MIN)),
    runs_total: 1,
    runs: [
      run(`${id}_r1`, now, ago + 2 * MIN, null, {
        status: "waiting",
        model: OPUS,
        subscription: CLAUDE_MAX,
      }),
    ],
  });

function mainTasks(now) {
  return [
    task("t_prices", now, 12 * MIN, {
      status: "done",
      title: "Pricing page",
      wish: "Make a page with our prices, the same as on the counter board. Photos can wait.",
      headline: "The pricing page is ready, the change waits in a pull request",
      workstream: SHOP,
      result: `The pricing page is ready. It shows the same 14 prices as the counter board.\n\nPreview: ${PREVIEW_SITE}\nPull request: ${PULL_REQUEST}`,
      artifact_urls: [
        PULL_REQUEST,
        PREVIEW_SITE,
        "/v1/artifacts/scout/files/price-list.csv",
        "/v1/artifacts/scout/files/pricing-on-a-phone.svg",
      ],
      deliverables: [
        { id: "d1", kind: "pr", title: "Pricing page", url: PULL_REQUEST },
        { id: "d2", kind: "site", title: "Preview", url: PREVIEW_SITE },
        {
          id: "d3",
          kind: "file",
          title: "price-list.csv",
          url: "/v1/artifacts/scout/files/price-list.csv",
        },
      ],
      report: {
        title: "Pricing page: what was done",
        doc_id: "doc_prices",
        updated_at: iso(now - 12 * MIN),
      },
      usage_summary: spent(251_000, 13_400),
      runs_total: 3,
      runs: [
        run("p1", now, 52 * MIN, 21, {
          model: OPUS,
          subscription: CLAUDE_MAX,
          computer: DEMO_WORK,
          part: "The page",
          usage: { tokens_in: 182_000, tokens_out: 9_400 },
        }),
        run("p2", now, 30 * MIN, 8, {
          model: NEON,
          subscription: GEMINI,
          computer: SPARE,
          part: "Check on a phone",
          usage: { tokens_in: 41_000, tokens_out: 1_900 },
        }),
        run("p3", now, 22 * MIN, 10, {
          model: SMALL_GPT,
          computer: DEMO_WORK,
          part: "Small fixes",
          usage: { tokens_in: 28_000, tokens_out: 2_100, cost_usd: 0.42 },
        }),
      ],
    }),
    task("t_photos", now, 1 * MIN, {
      status: "running",
      title: "Menu photos",
      wish: "Crop the menu photos to one size and make them lighter",
      workstream: SHOP,
      live_snapshot: {
        phase: "running",
        step: 9,
        max_steps: 40,
        current_action: "Cropping photo 9 of 14",
        updated_at: iso(now),
      },
      runs_total: 1,
      runs: [
        run("ph1", now, 9 * MIN, null, {
          status: "running",
          model: NEON,
          subscription: GEMINI,
          computer: DEMO_WORK,
          part: "Crop and light",
          usage: { tokens_in: 64_000, tokens_out: 3_100 },
        }),
      ],
    }),
    task("t_zones", now, 4 * MIN, {
      status: "running",
      title: "Delivery zones on the map",
      wish: "Show on a map where we deliver",
      workstream: SHOP,
      live_snapshot: {
        phase: "running",
        step: 3,
        current_action: "Drawing the zones from the courier's list",
        updated_at: iso(now),
      },
      runs_total: 2,
      runs: [
        run("z1", now, 14 * MIN, null, {
          status: "running",
          model: OPUS,
          subscription: CLAUDE_MAX,
          computer: DEMO_WORK,
          part: "The map",
          usage: { tokens_in: 71_000, tokens_out: 4_000 },
        }),
      ],
    }),
    task("t_letter", now, 6 * MIN, {
      status: "waiting_user",
      title: "Holiday letter",
      wish: "Write the holiday letter for the regulars",
      headline: "Two openings are ready, one goes out on Friday",
      workstream: LETTERS,
      waiting_question: "Which opening goes into the holiday letter?",
      question_id: "card_7",
      waiting_options: [
        { label: "Warm and short", value: "warm@card_7", recommended: true },
        { label: "The story of the first oven", value: "story@card_7" },
      ],
      needs_you: {
        id: "ask-card_7",
        kind: "answer",
        text: "Which opening goes into the holiday letter?",
        since: iso(now - 6 * MIN),
        action: {
          type: "answer",
          question_id: "card_7",
          options: [
            { label: "Warm and short", value: "warm@card_7", recommended: true },
            { label: "The story of the first oven", value: "story@card_7" },
          ],
        },
      },
      deliverables: [{ id: "l1", kind: "file", title: "Holiday letter", doc_id: "doc_letter" }],
      runs_total: 1,
      runs: [
        run("l1", now, 16 * MIN, 10, {
          model: OPUS,
          subscription: CLAUDE_MAX,
          part: "Two openings",
        }),
      ],
    }),
    task("t_ads", now, 35 * MIN, {
      status: "failed",
      title: "Compare two ads",
      wish: "Compare the two ads we ran in November",
      headline: "One of the two ads was never published, so there is nothing to compare it with",
      error: "One of the two ads was never published, so there is nothing to compare it with.",
      workstream: LETTERS,
      runs_total: 2,
      runs: [
        run("a2", now, 40 * MIN, 5, {
          status: "failed",
          model: GPT,
          subscription: CHATGPT,
          part: "Second try, by the calendar",
          note: "The second ad is still a draft",
          usage: { tokens_in: 22_000, tokens_out: 900 },
        }),
      ],
    }),
    task("t_vat", now, 48 * MIN, {
      status: "done",
      title: "VAT for November",
      wish: "Count the VAT for November from the receipts folder",
      headline: "1 284.50 to pay by 20 January, the table is ready",
      workstream: BOOKS,
      result: "VAT for November is 1 284.50, due on 20 January.",
      artifact_urls: ["/v1/artifacts/scout/files/vat-november.csv"],
      deliverables: [
        {
          id: "v1",
          kind: "file",
          title: "vat-november.csv",
          url: "/v1/artifacts/scout/files/vat-november.csv",
        },
      ],
      report: { title: "VAT for November", updated_at: iso(now - 48 * MIN) },
      usage_summary: spent(96_000, 5_200),
      runs_total: 1,
      runs: [
        run("v1", now, 70 * MIN, 22, {
          model: GPT,
          subscription: CHATGPT,
          computer: DEMO_WORK,
          usage: { tokens_in: 96_000, tokens_out: 5_200 },
        }),
      ],
    }),
    waits("t_invoices", now, 20 * MIN, "Unpaid invoices", BOOKS),
    waits("t_bank", now, 21 * MIN, "Bank statement for December", BOOKS),
    waits("t_receipts", now, 22 * MIN, "Sort the receipts folder", BOOKS),
    task("t_supplier", now, 3 * MIN, {
      status: "queued",
      title: "Letter to the mill",
      wish: "Ask the mill about flour prices for January",
      workstream: BOOKS,
      waiting: {
        reason: "limit",
        text: "Claude is at its limit, goes on at 18:00",
        until: iso(now + 2 * HOUR),
      },
      runs_total: 1,
      runs: [
        run("s1", now, 8 * MIN, null, { status: "waiting", model: OPUS, subscription: CLAUDE_MAX }),
      ],
    }),
    // Finished and accepted before today.
    task("t_hours", now, 1 * DAY, {
      status: "done",
      title: "Opening hours page",
      headline: "The hours are on the site and in the maps",
      workstream: SHOP,
      result: "The hours are on the site and in the maps.",
      closed_at: iso(now - 20 * HOUR),
      deliverables: [{ id: "h1", kind: "file", title: "Opening hours", doc_id: "doc_hours" }],
      runs_total: 1,
      runs: [run("h1", now, DAY + 20 * MIN, 15, { model: NEON, computer: DEMO_WORK })],
    }),
    task("t_subscribers", now, 2 * DAY, {
      status: "done",
      title: "How many subscribers opened the last letter",
      headline: "412 of 960 opened it, most of them before nine in the morning",
      workstream: LETTERS,
      only_looked: true,
      result: "412 of 960 opened it, most of them before nine in the morning.",
      runs_total: 1,
      runs: [run("u1", now, 2 * DAY + 10 * MIN, 4, { model: NEON, subscription: GEMINI })],
    }),
  ];
}

const DETAIL_ONLY = {
  t_vat: { report_text: VAT_REPORT },
  t_ads: {
    runs: (now) => [
      run("a1", now, 58 * MIN, 9, {
        status: "failed",
        model: OPUS,
        subscription: CLAUDE_MAX,
        part: "First try, by the ad account",
        note: "Only one ad had numbers",
        usage: { tokens_in: 31_000, tokens_out: 1_200 },
      }),
    ],
  },
  t_zones: {
    runs: (now) => [
      run("z0", now, 26 * MIN, 11, {
        model: NEON,
        subscription: GEMINI,
        part: "Read the courier's list",
        usage: { tokens_in: 18_000, tokens_out: 700 },
      }),
    ],
  },
};

const TRACE = {
  t_prices: [
    { step: 1, kind: "think", provider: "anthropic" },
    {
      step: 2,
      kind: "exec",
      label: "Read the board photo",
      hand_label: "demo-work",
      duration_ms: 900,
    },
    {
      step: 3,
      kind: "exec",
      label: "Built the page",
      hand_label: "demo-work",
      command: "bun run build",
      exit_code: 0,
      duration_ms: 14_200,
    },
    { step: 4, kind: "result", label: "Finished" },
  ],
  t_ads: [
    { step: 1, kind: "think", provider: "openai" },
    { step: 2, kind: "error", label: "Nothing to compare with" },
  ],
};

function messages(now) {
  let seq = 0;
  const at = (ago) => ({ seq: (seq += 1), id: `m${seq}`, created_at: iso(now - ago) });
  const ended = (ago, id, text) => ({ ...at(ago), sender: "system", text, task_ids: [id] });
  return [
    {
      ...at(75 * MIN),
      sender: "user",
      text: "Let's get ready for the holidays: the prices, the photos, the letter and the November papers.",
    },
    {
      ...at(74 * MIN),
      sender: "bot",
      text: "On it. The shop comes first, the letter and the papers go next to it.",
      task_ids: ["t_prices", "t_photos", "t_zones"],
      route: { provider: "anthropic", model: OPUS, role: "voice" },
    },
    ended(
      48 * MIN,
      "t_vat",
      "**VAT for November**\n\nVAT for November is 1 284.50, due on 20 January.",
    ),
    ended(35 * MIN, "t_ads", "**Compare two ads**\n\nOne of the two ads was never published."),
    ended(12 * MIN, "t_prices", "**Pricing page**\n\nThe pricing page is ready."),
    {
      ...at(5 * MIN),
      sender: "bot",
      text: "The pricing page is ready to look at. For the letter I need one choice from you, it is in Tasks.",
      route: { provider: "anthropic", model: OPUS, role: "voice" },
    },
  ];
}

/** The one summary the bot keeps while the person is away, as the service sends it. */
const DIGEST = [
  ["t_letter", "Holiday letter", "needs_you", "Which opening goes into the letter?"],
  ["t_prices", "Pricing page", "done", "The same 14 prices as on the counter board"],
  ["t_vat", "VAT for November", "done", "1 284.50 to pay by 20 January"],
  ["t_ads", "Compare two ads", "failed", "One of the two was never published"],
  ["t_photos", "Menu photos", "working"],
  ["t_zones", "Delivery zones on the map", "working"],
].map(([task_id, title, state, line]) => ({ task_id, title, state, ...(line ? { line } : {}) }));
const DIGEST_TEXT = `1 of 6 needs your answer, 2 are ready, 1 didn't work out, 2 are at work.

- Needs your answer: **Holiday letter**
- **Pricing page**: The same 14 prices as on the counter board
- **VAT for November**: 1 284.50 to pay by 20 January
- Didn't work out: **Compare two ads** - one of the two was never published
- At work: **Menu photos, Delivery zones on the map**`;

/** The chat as a newer service writes it: ends of tasks from the engine, one summary from the bot. */
function talkWithDigest(now) {
  const before = messages(now).slice(0, -1);
  return [
    ...before,
    {
      seq: before.length + 1,
      id: "m_digest",
      created_at: iso(now - 5 * MIN),
      sender: "bot",
      text: DIGEST_TEXT,
      own: "",
      digest: { updated_at: iso(now - MIN), items: DIGEST },
      task_ids: DIGEST.filter(({ state }) => state !== "working").map(({ task_id }) => task_id),
    },
  ];
}

const doc = (id, now, title, content, more = {}) => ({
  id,
  bot_id: "scout",
  title,
  kind: "markdown",
  content,
  version: 1,
  updated_by: "bot",
  created_at: iso(now - DAY),
  updated_at: iso(now - 12 * MIN),
  ...more,
});

const schedules = (now) => [
  {
    id: "s_orders",
    bot_id: "scout",
    name: "Orders of the day",
    cron: "0 7 * * *",
    label: "Every day at 7:00",
    prompt: "Sum up the orders",
    enabled: true,
    next_run_at: iso(now + 11 * HOUR),
    created_at: iso(now - 9 * DAY),
    updated_at: iso(now - DAY),
  },
];

const show = (id, kind, text, label, now, detail) => ({
  id,
  kind,
  text,
  ...(detail ? { detail } : {}),
  since: iso(now - 15 * MIN),
  action: { type: "show_card", card_id: id, label },
});

/** Things this version of the app has never heard of, and addresses that must not open. */
function oddTasks(now) {
  const odd = (id, ago, title, more) =>
    task(id, now, ago * MIN, {
      status: "waiting_user",
      title,
      wish: title,
      workstream: SHOP,
      ...more,
    });
  return [
    odd("o_signin", 3, "Holiday banner", {
      headline: "Waits for a sign-in",
      needs_you: show("access-b_2", "sign_in", "Sign in to ChatGPT Pro again", "Show in chat", now),
    }),
    odd("o_laptop", 4, "Scan the paper receipts", {
      headline: "Waits for your laptop",
      needs_you: show(
        "access-c_3",
        "computer",
        "Open the Receipts folder on “Front desk laptop” to Scout",
        "Show in chat",
        now,
        "Only this one folder. Nothing is copied from the laptop.",
      ),
      runs_total: 1,
      runs: [run("ol1", now, 6 * MIN, null, { status: "waiting", model: OPUS, computer: LAPTOP })],
    }),
    odd("o_action", 5, "A need with an unknown button", {
      needs_you: {
        id: "n_odd",
        kind: "telepathy",
        text: "Think of a number",
        since: iso(now),
        action: { type: "telepathy", label: "Send the thought", value: "42" },
      },
    }),
    odd("o_status", 6, "A state nobody knows yet", {
      status: "hibernating",
      headline: "Sleeps through the winter",
      runs_total: 1,
      runs: [run("os1", now, 9 * MIN, 3, { status: "dreaming", model: "llama-9-giant" })],
    }),
    odd("o_waiting", 7, "Waits for something new", {
      status: "running",
      waiting: { reason: "full_moon", text: "Waits for the full moon" },
    }),
    odd("o_links", 8, "Addresses that must not open", {
      status: "done",
      headline: "Only the last three may open",
      result: "Done.",
      deliverables: [
        {
          id: "x1",
          kind: "site",
          title: "Script address",
          url: "javascript:document.title='pwned'",
        },
        { id: "x2", kind: "site", title: "Plain http", url: "http://insecure.example/page" },
        {
          id: "x3",
          kind: "file",
          title: "Data address",
          url: "data:text/html,<script>alert(1)</script>",
        },
        { id: "x4", kind: "site", title: "Another host in disguise", url: "//evil.example/v1/x" },
        { id: "x5", kind: "file", title: "Out of the service's folder", url: "/v1/../admin" },
        { id: "x6", kind: "file", title: "Another path", url: "/etc/passwd" },
        { id: "x7", kind: "hologram", title: "A kind nobody knows", url: PREVIEW_SITE },
        {
          id: "x8",
          kind: "image",
          title: "Prices on a phone",
          url: "/v1/artifacts/scout/files/pricing-on-a-phone.svg",
        },
        {
          id: "x9",
          kind: "file",
          title: "price-list.csv",
          url: "/v1/artifacts/scout/files/price-list.csv",
        },
        { id: "x10", kind: "file", title: "Nothing to open" },
      ],
      report: {
        title: "Report at a bad address",
        url: "javascript:alert(2)",
        updated_at: iso(now),
      },
    }),
    odd("o_page", 9, "Report on a page of its own", {
      status: "done",
      headline: "The report is a page",
      result: "Done.",
      workstream: undefined,
      report: { title: "Winter menu, the report", url: PREVIEW_SITE, updated_at: iso(now) },
    }),
    // Not one of the new fields is what the contract says.
    odd("o_broken", 10, "Broken in every field", {
      status: "running",
      headline: 5,
      workstream: { id: ["a"], title: { a: 1 } },
      needs_you: "yes",
      waiting: ["limit"],
      runs: { id: "x" },
      runs_total: "many",
      deliverables: [null, 7, { title: { a: 1 } }, { id: "d", url: 5 }],
      report: "words",
      usage_summary: "a lot",
    }),
    odd("o_twice", 11, "The same id twice", {
      status: "done",
      headline: "Three things under one id",
      result: "Done.",
      runs: [
        run("same", now, 20 * MIN, 5, { status: "done", model: "claude-opus-5-6" }),
        run("same", now, 10 * MIN, 5, { status: "done", model: "gemini-4-neon" }),
      ],
      runs_total: 2,
      deliverables: ["one", "two", "three"].map((title) => ({
        id: "same",
        kind: "site",
        title,
        url: `${PREVIEW_SITE}?${title}`,
      })),
    }),
  ];
}

const LONG =
  "Проверить, что на странице цен в магазине все четырнадцать позиций совпадают с доской у прилавка, включая ржаной с семечками, и переписать описания, которые длиннее двух строк";

const NEW_FIELDS = new Set([
  "headline",
  "workstream",
  "needs_you",
  "waiting",
  "runs",
  "runs_total",
  "deliverables",
  "report",
]);

/** The new fields taken away: what an older bot service sends. */
const asOldService = (item) =>
  Object.fromEntries(Object.entries(item).filter(([key]) => !NEW_FIELDS.has(key)));

/** The same talk about a longer list: it names tasks that are in the list. */
function talkAbout(tasks, now) {
  const titles = new Map(mainTasks(now).map((item) => [item.id, `${item.title} `]));
  const inList = (id) => tasks.find((item) => item.title.startsWith(titles.get(id)))?.id;
  return messages(now).flatMap((message) => {
    if (!message.task_ids) return [message];
    const task_ids = message.task_ids.flatMap((id) => inList(id) ?? []);
    return task_ids.length > 0 ? [{ ...message, task_ids }] : [];
  });
}

const HANDS = [
  { model: OPUS, subscription: CLAUDE_MAX },
  { model: NEON, subscription: GEMINI },
  { model: GPT, subscription: CHATGPT },
];

function crowdTasks(now) {
  const question = (id, text, ago) => ({
    id,
    kind: "answer",
    text,
    since: iso(now - ago),
    action: {
      type: "answer",
      question_id: id,
      options: [
        { label: "The new one", value: `new@${id}`, recommended: true },
        { label: "The old one", value: `old@${id}` },
      ],
    },
  });
  return [
    task("t_swarm", now, MIN, {
      status: "running",
      title: "The shop in the new design",
      wish: "Move every page of the shop to the new design",
      workstream: SHOP,
      live_snapshot: {
        phase: "running",
        step: 300,
        current_action: "282 of 300 pages are ready",
        updated_at: iso(now),
      },
      deliverables: Array.from({ length: 60 }, (_, i) => ({
        id: `s${i}`,
        kind: "pr",
        title: `Pages ${i * 5 + 1} to ${i * 5 + 5}`,
        url: PULL_REQUEST.replace(/\d+$/, String(i + 20)),
      })),
      runs: Array.from({ length: 300 }, (_, i) =>
        run(`w${i}`, now, (320 - i) * MIN, i < 282 ? 12 : null, {
          ...HANDS[i % 3],
          status: i >= 282 ? "running" : i % 45 === 7 ? "failed" : "done",
          ...(i < 282 && i % 45 === 7 ? { note: "The photo of this page is missing" } : {}),
          computer: { id: `w${i % 40}`, name: `worker-${(i % 40) + 1}`, kind: "temporary" },
          part: `Page ${i + 1}`,
          usage: { tokens_in: 9_000, tokens_out: 600 },
        }),
      ),
    }),
    // Started by the task above: the person sees the one task, and what this one needs.
    task("t_gallery", now, 2 * MIN, {
      status: "waiting_user",
      parent_task_id: "t_swarm",
      title: "The gallery",
      wish: "Move the gallery to the new design",
      workstream: SHOP,
      needs_you: question("ask-gallery", "Which gallery stays on the site?", 50 * MIN),
    }),
    ...Array.from({ length: 200 }, (_, i) =>
      task(`j_${i}`, now, 3 * MIN, {
        status: i < 20 ? "running" : i % 40 === 27 ? "failed" : "done",
        title: `Card ${i + 1}`,
        wish: "Translate the cards of all our products",
        burst_id: "b_cards",
        burst_title: "Product cards in Spanish",
        burst_index: i,
        workstream: SHOP,
        ...(i < 20
          ? {}
          : i % 40 === 27
            ? { headline: "The card has no text to translate" }
            : {
                headline: "Translated and checked",
                deliverables: [
                  {
                    id: `c${i}`,
                    kind: "file",
                    title: `card-${i + 1}.csv`,
                    url: "/v1/artifacts/scout/files/price-list.csv",
                  },
                ],
              }),
        runs: [
          run(`j${i}`, now, 30 * MIN, i < 20 ? null : 6, {
            ...HANDS[i % 2],
            status: i < 20 ? "running" : i % 40 === 27 ? "failed" : "done",
          }),
        ],
      }),
    ),
    ...Array.from({ length: 20 }, (_, i) =>
      task(`q_${i}`, now, 5 * MIN, {
        status: "waiting_user",
        title: `Shop window ${i + 1}`,
        wish: `Make shop window ${i + 1}`,
        workstream: LETTERS,
        needs_you: question(
          `ask-window-${i}`,
          `Which photo goes into window ${i + 1}?`,
          (40 - i) * MIN,
        ),
      }),
    ),
    ...mainTasks(now).filter(({ id }) => id === "t_vat" || id === "t_prices"),
  ];
}

const SCENARIOS = {
  main: (now) => ({ tasks: mainTasks(now), messages: messages(now), schedules: schedules(now) }),
  talk: (now) => ({ tasks: mainTasks(now), messages: talkWithDigest(now), schedules: schedules(now) }),
  /** Eight tasks stand because of one missing permission. */
  eight: (now) => ({
    tasks: [
      ...["Unpaid invoices", "Bank statement for December", "Sort the receipts folder"].map(
        (t, i) => waits(`w_b${i}`, now, (20 + i) * MIN, t, BOOKS),
      ),
      ...[
        "Check the order form",
        "Update the shop's footer",
        "Redirect the old menu",
        "Speed up the front page",
      ].map((t, i) => waits(`w_s${i}`, now, (24 + i) * MIN, t, SHOP)),
      waits("w_l0", now, 30 * MIN, "Clean the mailing list", LETTERS),
    ],
    messages: messages(now).slice(0, 1),
  }),
  empty: () => ({ tasks: [], messages: [] }),
  odd: (now) => ({
    tasks: oddTasks(now),
    messages: [
      ...messages(now).slice(0, 1),
      {
        seq: 40,
        id: "m40",
        sender: "bot",
        created_at: iso(now - 14 * MIN),
        text: "For the banner I need you to sign in again.",
        cards: [
          {
            kind: "choice",
            id: "access-b_2",
            question: "Sign in to ChatGPT Pro again?",
            options: [
              { label: "Sign in", value: "allow_access", recommended: true },
              { label: "Not now", value: "deny_access" },
            ],
          },
        ],
      },
    ],
  }),
  old: (now) => ({
    tasks: mainTasks(now).map(asOldService),
    messages: messages(now),
    schedules: schedules(now),
  }),
  thirty: (now) => {
    const tasks = Array.from({ length: 30 }, (_, i) => {
      const base = mainTasks(now)[i % 6];
      const streams = [SHOP, LETTERS, BOOKS, undefined];
      return {
        ...base,
        id: `n_${i}`,
        title: `${base.title} ${i + 1}`,
        wish: `${base.wish} ${i + 1}`,
        workstream: streams[i % 4],
        ...(base.needs_you ? { needs_you: { ...base.needs_you, id: `ask-${i}` } } : {}),
        updated_at: iso(now - (i + 1) * MIN),
      };
    });
    return { tasks, messages: talkAbout(tasks, now) };
  },
  /** One bot with a thousand: a hundred at work, forty to look at, the rest over. */
  thousand: (now) => {
    const tasks = Array.from({ length: 1_000 }, (_, i) => {
      const kinds = mainTasks(now);
      const base =
        i < 100 ? kinds[1 + (i % 2)] : i < 108 ? kinds[6 + (i % 3)] : kinds[i % 2 ? 0 : 5];
      const over = i >= 148;
      return {
        ...base,
        id: `k_${i}`,
        title: `${base.title} ${i + 1}`,
        wish: `${base.wish} ${i + 1}`,
        workstream: { id: `project:${i % 6}`, title: `Direction ${(i % 6) + 1}` },
        created_at: iso(now - (i + 1) * 7 * MIN),
        updated_at: iso(now - (i + 1) * 5 * MIN),
        ...(over ? { closed_at: iso(now - i * 4 * MIN) } : {}),
      };
    });
    return { tasks, messages: talkAbout(tasks, now) };
  },
  /** Many hands in one: three hundred goes at one task, two hundred parts of one job, twenty questions. */
  crowd: (now) => ({ tasks: crowdTasks(now), messages: messages(now).slice(0, 1) }),
  long: (now) => ({
    tasks: mainTasks(now).map((item) => ({
      ...item,
      title: `${LONG} (${item.title})`,
      headline: `${LONG}, ${LONG}`.slice(0, 160),
      ...(item.workstream ? { workstream: { ...item.workstream, title: LONG.slice(0, 90) } } : {}),
      ...(item.deliverables
        ? {
            deliverables: item.deliverables.map((d) => ({
              ...d,
              title: `${LONG.slice(0, 80)}.csv`,
            })),
          }
        : {}),
      ...(item.needs_you
        ? {
            needs_you: { ...item.needs_you, text: LONG.slice(0, 160), detail: `${LONG}. ${LONG}.` },
          }
        : {}),
    })),
    messages: messages(now),
  }),
};

export function makeState(scenario, now = Date.now()) {
  const made = (SCENARIOS[scenario] ?? SCENARIOS.main)(now);
  return {
    scenario,
    bot: { ...BOT, created_at: iso(now - 30 * DAY), updated_at: iso(now - DAY) },
    tasks: made.tasks,
    messages: made.messages,
    schedules: made.schedules ?? [],
    docs: [
      doc("doc_prices", now, "Pricing page: what was done", PRICES_REPORT),
      doc("doc_letter", now, "Holiday letter", LETTER_MD, { version: 2 }),
      doc("doc_hours", now, "Opening hours", HOURS_MD, { version: 3, updated_at: iso(now - DAY) }),
    ],
    files: {
      "price-list.csv": ["text/csv", PRICES_CSV],
      "vat-november.csv": ["text/csv", VAT_CSV],
      "pricing-on-a-phone.svg": ["image/svg+xml", PHONE_SVG],
    },
    trace: TRACE,
    detail: DETAIL_ONLY,
    now,
  };
}

/** One task as `GET /tasks/{id}` gives it: every run and the report's text. */
export function fullTask(state, item) {
  if (state.scenario === "old") return item;
  const more = state.detail[item.id];
  if (!more) return item;
  const earlier = more.runs?.(state.now) ?? [];
  return {
    ...item,
    ...(item.runs
      ? { runs: [...earlier, ...item.runs], runs_total: earlier.length + item.runs.length }
      : {}),
    ...(more.report_text && item.report
      ? { report: { ...item.report, text: more.report_text } }
      : {}),
  };
}

/** The short form of a task in lists: only its last run. */
export function shortTask(item) {
  if (!Array.isArray(item.runs)) return item;
  return {
    ...item,
    runs: item.runs.slice(-1),
    runs_total: Math.max(item.runs_total ?? 0, item.runs.length),
  };
}

/** What stands behind the preview's address: a page of the made-up shop. */
export const PREVIEW_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Our prices</title>
<style>body{margin:0;background:#faf6ef;color:#3b2a1e;font:16px/1.5 Georgia,serif}header{background:#3b2a1e;color:#fff;padding:18px 24px;font-size:20px}main{max-width:640px;margin:0 auto;padding:24px}h1{font-weight:500;margin:0 0 16px}ul{list-style:none;margin:0;padding:0;display:grid;gap:8px}li{display:flex;justify-content:space-between;background:#fff;border:1px solid #e8dccb;border-radius:12px;padding:12px 16px}b{color:#a0522d;font-weight:500}</style></head>
<body><header>Juniper Bakery</header><main><h1>Our prices</h1><ul>${PRICES_CSV.trim()
  .split("\n")
  .slice(1)
  .map((line) => line.split(","))
  .map(([name, , price]) => `<li><span>${name}</span><b>${price}</b></li>`)
  .join("")}</ul></main></body></html>`;

export const PULL_REQUEST_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Pricing page by scout · Pull Request #12</title>
<style>body{margin:0;background:#fff;color:#1f2328;font:14px/1.5 system-ui,sans-serif}header{background:#f6f8fa;border-bottom:1px solid #d1d9e0;padding:12px 24px;color:#59636e}main{max-width:760px;margin:0 auto;padding:24px}h1{font-size:24px;font-weight:400;margin:0 0 8px}h1 span{color:#59636e}.open{display:inline-block;background:#1f883d;color:#fff;border-radius:999px;padding:3px 12px;font-weight:500;margin-right:8px}.diff{border:1px solid #d1d9e0;border-radius:8px;margin-top:20px;font:12px/1.7 ui-monospace,monospace;overflow:hidden}.diff p{margin:0;padding:0 12px;white-space:pre}.add{background:#dafbe1}.del{background:#ffebe9}.file{background:#f6f8fa;border-bottom:1px solid #d1d9e0;padding:6px 12px!important}</style></head>
<body><header>example / bakery-shop</header><main><h1>Pricing page <span>#12</span></h1><p><span class="open">Open</span>wants to merge 3 commits</p>
<div class="diff"><p class="file">pages/pricing.html</p><p class="add">+ &lt;h1&gt;Our prices&lt;/h1&gt;</p><p class="add">+ &lt;price-list src="price-list.csv"&gt;&lt;/price-list&gt;</p><p class="del">- &lt;p&gt;Ask at the counter&lt;/p&gt;</p></div></main></body></html>`;
