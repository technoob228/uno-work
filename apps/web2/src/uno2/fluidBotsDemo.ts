/**
 * Stateful local demo of the Fluid Bots service: used when no live service URL
 * is configured (or `?demo=1` asks for it), and by unit and screenshot tests.
 * Behaves like the real service (WORK_V2_OVERHAUL.md §2.1): answering a choice
 * resumes its task, the inbox follows the tasks, schedules can run now, and
 * the workspace UI keeps a 10-step undo history like `workspace:ui:v1`.
 *
 * @module uno2/fluidBotsDemo
 */
import { rollupBotTasksAndBursts } from "./botBursts.logic";
import {
  type FluidBotsClient,
  OnboardingJournalVersionConflictError,
  inboxItemIdFor,
  isActiveBotTask,
} from "./fluidBotsApi";
import { demoTalkPage, demoTalks } from "./botTalksDemo";
import { DEMO_VOICE_ROUTE, type DemoBotRecord, seedDemoBots } from "./fluidBotsDemoSeed";
import { synthesizeAccountSharedBoard } from "./sharedBoard.logic";
import type {
  BotBlock,
  BotBurst,
  BotCard,
  BotDoc,
  BotDocSummary,
  BotInboxItem,
  BotMessage,
  BotPanelAction,
  BotProfile,
  BotProjectChat,
  BotSchedule,
  BotTask,
  MemoryFact,
  OnboardingApplyJournal,
  SendBotMessageInput,
  WorkspaceLook,
  WorkspaceUIPatch,
  WorkspaceUISettings,
} from "./types";
import {
  type ApplyWorkspaceUIPatchResult,
  addBlock,
  applyWorkspaceUIPatch,
  createDefaultWorkspaceUI,
  MAX_WORKSPACE_UI_HISTORY,
  moveBlock,
  restoreWorkspaceUI,
} from "./workspaceUiModel";

function slugifyId(name: string): string {
  const ascii = name
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-+|-+$/g, "");
  return ascii || `bot-${Math.random().toString(36).slice(2, 7)}`;
}

function shouldSpawnDemoTask(text: string): boolean {
  return /(сделай|запусти|почини|проверь|рендер|собери|разверни|обнови|исправь|build|fix|run|deploy|test|check|render|review)/i.test(
    text,
  );
}

/** One calm line of a doc for the saved docs list: no Markdown marks, no tags. */
export function docExcerpt(doc: Pick<BotDoc, "kind" | "content">): string {
  const text =
    doc.kind === "html"
      ? doc.content.replaceAll(/<(style|script)[\s\S]*?<\/\1>/gi, " ").replaceAll(/<[^>]+>/g, " ")
      : doc.content;
  const line =
    text
      .split("\n")
      .map((row) =>
        row
          .replace(/^\s*(#+|[-*]\s+\[[ x]\]|[-*]|\|)\s*/i, "")
          .replaceAll(/[*_`|]/g, " ")
          .replaceAll(/\s+/g, " ")
          .trim(),
      )
      .find((row) => row.length > 0 && !/^-+$/.test(row)) ?? "";
  return line.length > 120 ? `${line.slice(0, 119).trimEnd()}…` : line;
}

function docSummary(doc: BotDoc): BotDocSummary {
  return {
    id: doc.id,
    bot_id: doc.bot_id,
    title: doc.title,
    kind: doc.kind,
    ...(doc.language ? { language: doc.language } : {}),
    excerpt: docExcerpt(doc),
    version: doc.version,
    updated_by: doc.updated_by,
    updated_at: doc.updated_at,
  };
}

function artifactBlock(doc: BotDoc, action: "created" | "updated"): BotBlock {
  return {
    kind: "artifact",
    id: `block_${doc.id}_v${doc.version}`,
    doc_id: doc.id,
    title: doc.title,
    doc_kind: doc.kind,
    excerpt: docExcerpt(doc),
    version: doc.version,
    action,
  };
}

function openDocAction(doc: BotDoc): BotPanelAction {
  return { action: "open", doc_id: doc.id, title: doc.title, kind: doc.kind };
}

const OPEN_INTENT = /\b(open|show)\b|открой|покажи/i;
const DRAFT_INTENT =
  /\b(draft|write up|create (a )?doc)|набросай|черновик|создай документ|напиши план/i;
const EDIT_INTENT =
  /\b(add|update|edit|change|fix|rewrite)\b|добавь|обнови|поправь|измени|перепиши/i;

/** The doc the person names (`open the launch plan`), by title words. */
function findMentionedDoc(docs: readonly BotDoc[], text: string): BotDoc | undefined {
  const lower = text.toLowerCase();
  return docs.find((doc) => {
    const words = doc.title
      .replace(/\.[a-z]+$/i, "")
      .toLowerCase()
      .split(/[^a-z0-9а-яё]+/i)
      .filter((word) => word.length > 3);
    return words.some((word) => lower.includes(word));
  });
}

function draftTitle(text: string): string {
  const topic = text
    .replace(DRAFT_INTENT, "")
    .replace(/^[\s:,-]*(a|an|the|for|про|для)?\s*/i, "")
    .trim()
    .replace(/[.!?]+$/, "");
  const words = topic.split(/\s+/).filter(Boolean).slice(0, 5).join(" ");
  const title = words ? words.charAt(0).toUpperCase() + words.slice(1) : "Draft";
  return `${title}.md`;
}

// ── Workspace requests (demo voice; the service's `customize_workspace`) ────

/** Only a message about the workspace itself is a workspace request. */
const WORKSPACE_NOUN =
  /\b(sidebar|workspace|layout|interface|appearance|accent)\b|сайдбар|боков\S* панел|интерфейс|раскладк|оформлени|акцент/i;
const WORKSPACE_GENERIC =
  /\b(customi[sz]e|rearrange|reorgani[sz]e|personali[sz]e)\b|настрой|перестрой|переставь|поменяй/i;

const PRESET_WORDS: ReadonlyArray<readonly [RegExp, WorkspaceUIPatch["preset"]]> = [
  [/\bfounder\b|фаундер|основател/i, "founder"],
  [/\bdeveloper\b|разработчик/i, "developer"],
  [/\bminimal\b|минимал/i, "minimal"],
  [/\b(default|reset)\b|по умолчанию|сбрось/i, "default"],
];

const ACCENT_WORDS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bindigo\b|индиго/i, "indigo"],
  [/\b(emerald|green)\b|изумруд|зел[её]н/i, "emerald"],
  [/\b(amber|orange)\b|янтар|оранж/i, "amber"],
  [/\b(rose|pink)\b|розов/i, "rose"],
  [/\b(sky|blue)\b|голуб|небесн|син(ий|им|его|ей)\b/i, "sky"],
  [/\b(violet|purple)\b|фиолет/i, "violet"],
  [/\b(graphite|gr[ae]y|monochrome)\b|графит|сер(ый|ым|ого)\b/i, "graphite"],
];

/** The change a workspace request asks for; null when it isn't one (or names nothing to do). */
export function workspacePatchFor(
  text: string,
  current: WorkspaceUISettings,
): WorkspaceUIPatch | null {
  if (!WORKSPACE_NOUN.test(text)) return null;
  const preset = PRESET_WORDS.find(([pattern]) => pattern.test(text))?.[1];
  const hex = /#[0-9a-fA-F]{6}\b/.exec(text)?.[0];
  const accent = hex ?? ACCENT_WORDS.find(([pattern]) => pattern.test(text))?.[1];
  const look: { -readonly [K in keyof WorkspaceLook]?: WorkspaceLook[K] } = {};
  if (accent) look.accent = accent;
  if (/\btint(ed)?\b|тонир|подкрас/i.test(text)) look.sidebar = "tinted";
  else if (/\bplain\b/i.test(text)) look.sidebar = "plain";
  if (/\b(compact|dense)\b|компакт|плотн/i.test(text)) look.density = "compact";
  else if (/\bcomfortable\b|просторн/i.test(text)) look.density = "normal";
  if (/\b(bigger|larger) text\b|крупн\S* (текст|шрифт)/i.test(text)) look.text_size = "l";
  else if (/\bsmaller text\b|мелк\S* (текст|шрифт)/i.test(text)) look.text_size = "s";
  const hasLook = Object.keys(look).length > 0;
  if (preset || hasLook) {
    return { ...(preset ? { preset } : {}), ...(hasLook ? { look } : {}) };
  }
  if (!WORKSPACE_GENERIC.test(text)) return null;
  // "Customize my workspace" with nothing named: what waits for you goes on top.
  const withNeedsYou = addBlock(
    current.sidebar,
    { id: "needs-you", type: "needs-you", label: "Needs you" },
    0,
  );
  return {
    sidebar: moveBlock(withNeedsYou, "needs-you", 0),
    summary: "Put Needs you on top of your sidebar",
  };
}

/** "Pin <url | path | doc title>" / "Закрепи …": the service's `pin_item`; null when it isn't one. */
export function pinRequestFor(
  text: string,
  botId: string,
  docs: readonly Pick<BotDoc, "id" | "title">[],
): WorkspaceUIPatch | null {
  const match = /^(?:please\s+)?(?:pin|закрепи|запинь)\s+(.+)$/i.exec(text.trim());
  const rawTarget = match?.[1]?.trim().replace(/[.!]+$/, "");
  if (!rawTarget) return null;
  const target = rawTarget.replace(/\s+(?:to|in) (?:the )?sidebar$|\s+в сайдбар\S*$/i, "").trim();
  if (/^https?:\/\//i.test(target)) {
    return { pin_item: { kind: "site", url: target, pinned_by: "bot" } };
  }
  if (/^(?:~|\/)\S*$/.test(target)) {
    const last = target.split("/").findLast(Boolean) ?? "";
    const kind = !target.endsWith("/") && /\.[A-Za-z0-9]{1,8}$/.test(last) ? "file" : "folder";
    return { pin_item: { kind, path: target, pinned_by: "bot" } };
  }
  const wanted = target.replace(/^(?:the|my)\s+/i, "").toLowerCase();
  const doc = docs.find((item) => item.title.toLowerCase().includes(wanted));
  if (!doc) return null;
  return {
    pin_item: { kind: "doc", bot_id: botId, doc_id: doc.id, label: doc.title, pinned_by: "bot" },
  };
}

function parseHermesMemoryFacts(memoryMd: string | undefined, now: string): MemoryFact[] {
  if (!memoryMd?.trim()) return [];
  return memoryMd
    .split("\n")
    .map((line) => line.replace(/^\s*[-*•]\s*/, "").trim())
    .filter((line) => line.length >= 6 && !line.startsWith("#"))
    .slice(0, 12)
    .map((text, index) => ({
      id: `mem_hermes_${index + 1}`,
      kind: index === 0 ? "decision" : "fact",
      text,
      updated_at: now,
    }));
}

/**
 * Demo stand-in for the service's BotFather check: a token shaped like
 * `123456:ABC…` connects the bot as `@<name>_bot`; anything else is refused.
 */
function demoTelegramBinding(
  profile: BotProfile,
  token: string,
): NonNullable<BotProfile["telegram"]> {
  if (!/^\d{5,}:[\w-]{20,}$/.test(token.trim())) {
    throw new Error("Telegram didn't accept that token. Copy it again from @BotFather.");
  }
  return {
    ...profile.telegram,
    connected: true,
    username: `@${slugifyId(profile.name).replaceAll("-", "_")}_bot`,
  };
}

/** Marks a choice card (by taskId or cardId) as answered with `answer`. */
function markChoiceAnswered(
  messages: BotMessage[],
  match: { readonly taskId?: string; readonly cardId?: string },
  answer: string,
): BotMessage[] {
  const matches = (card: BotCard) =>
    card.kind === "choice" &&
    ((match.taskId !== undefined && card.task_id === match.taskId) ||
      (match.cardId !== undefined && card.id === match.cardId));
  return messages.map((msg) => {
    if (!msg.cards?.some(matches)) return msg;
    const cards: BotCard[] = msg.cards.map((card) =>
      matches(card) ? { ...card, selected: answer } : card,
    );
    return { ...msg, cards };
  });
}

function inboxItemsOf(rec: DemoBotRecord): BotInboxItem[] {
  const out: BotInboxItem[] = [];
  for (const task of rec.tasks) {
    const base = {
      id: inboxItemIdFor(rec.profile.id, task.id),
      bot_id: rec.profile.id,
      bot_name: rec.profile.name,
      task_id: task.id,
      title: task.title,
      created_at: task.created_at,
      updated_at: task.updated_at,
    };
    if (task.status === "waiting_user") {
      out.push({
        ...base,
        kind: "needs_input",
        summary: task.waiting_question ?? task.summary,
        ...(task.waiting_options ? { options: task.waiting_options } : {}),
      });
    } else if (task.status === "done" || task.status === "failed") {
      out.push({
        ...base,
        kind: task.status === "done" ? "completed" : "failed",
        summary: task.summary,
      });
    }
  }
  return out;
}

export function createDemoFluidBotsStore(): FluidBotsClient {
  const bots = seedDemoBots();
  const dismissed = new Set<string>();
  let counter = 0;
  const nextId = (prefix: string) => {
    counter += 1;
    return `${prefix}_${Date.now().toString(36)}${counter}`;
  };

  const requireBot = (botId: string): DemoBotRecord => {
    const rec = bots.get(botId);
    if (!rec) throw new Error(`Bot "${botId}" not found.`);
    return rec;
  };
  const requireSchedule = (rec: DemoBotRecord, scheduleId: string): BotSchedule => {
    const schedule = rec.schedules.find((item) => item.id === scheduleId);
    if (!schedule) throw new Error(`Schedule "${scheduleId}" not found.`);
    return schedule;
  };
  const requireDoc = (rec: DemoBotRecord, docId: string): BotDoc => {
    const doc = rec.docs.find((item) => item.id === docId);
    if (!doc) throw new Error(`Doc "${docId}" not found.`);
    return doc;
  };
  const saveDoc = (rec: DemoBotRecord, doc: BotDoc): BotDoc => {
    rec.docs = rec.docs.some((item) => item.id === doc.id)
      ? rec.docs.map((item) => (item.id === doc.id ? doc : item))
      : [...rec.docs, doc];
    return doc;
  };
  let workspaceUI = createDefaultWorkspaceUI();
  let workspaceHistory: WorkspaceUISettings[] = [];
  let onboardingJournal: OnboardingApplyJournal | null = null;
  let onboardingJournalVersion = 0;
  const botsByIdempotencyKey = new Map<string, string>();
  const patchWorkspace = (patch: WorkspaceUIPatch): ApplyWorkspaceUIPatchResult => {
    const result = applyWorkspaceUIPatch(workspaceUI, patch);
    if (!result.mutated) return result;
    const { can_undo: _canUndo, ...snapshot } = workspaceUI;
    workspaceHistory = [...workspaceHistory, snapshot].slice(-MAX_WORKSPACE_UI_HISTORY);
    workspaceUI = { ...result.ui, can_undo: true };
    return { ...result, ui: workspaceUI };
  };
  /** A workspace request changes the UI at once and answers with an undoable change card. */
  const workspaceReply = (
    rec: DemoBotRecord,
    input: SendBotMessageInput,
    now: string,
  ): Omit<BotMessage, "seq" | "id"> | null => {
    const patch =
      pinRequestFor(input.text, rec.profile.id, rec.docs) ??
      workspacePatchFor(input.text.trim(), workspaceUI);
    if (!patch) return null;
    const result = patchWorkspace({
      ...patch,
      changed_by: {
        kind: "bot",
        label: rec.profile.name,
        ...(patch.summary ? { summary: patch.summary } : {}),
        at: now,
      },
    });
    if (!result.mutated) {
      return {
        sender: "bot",
        text: "Your workspace already looks like that — nothing to change.",
        route: DEMO_VOICE_ROUTE,
        created_at: now,
      };
    }
    return {
      sender: "bot",
      text: `Done: ${result.summary}. Undo brings the old one back.`,
      blocks: [
        {
          kind: "workspace_change",
          id: `ws_${result.ui.version}`,
          summary: result.summary,
          version: result.ui.version,
          changes: result.changes,
        },
      ],
      route: DEMO_VOICE_ROUTE,
      created_at: now,
    };
  };
  /**
   * Replies about docs, like the real voice: open one, draft one, or change
   * the one open on the right. Null — an ordinary message.
   */
  const docReply = (
    rec: DemoBotRecord,
    input: SendBotMessageInput,
    now: string,
  ): Omit<BotMessage, "seq" | "id"> | null => {
    const text = input.text.trim();
    const panel = input.active_panel;
    const panelDoc =
      panel?.source === "bot_doc" && panel.doc_id
        ? rec.docs.find((doc) => doc.id === panel.doc_id)
        : undefined;
    if (panelDoc && EDIT_INTENT.test(text)) {
      const updated = saveDoc(rec, {
        ...panelDoc,
        content:
          panelDoc.kind === "csv"
            ? panelDoc.content
            : `${panelDoc.content.trimEnd()}\n\n${panelDoc.kind === "markdown" ? "- " : ""}${text}\n`,
        version: panelDoc.version + 1,
        updated_by: "bot",
        updated_at: now,
      });
      return {
        sender: "bot",
        text: `Updated **${updated.title}** — it's open on the right.`,
        blocks: [artifactBlock(updated, "updated")],
        panel_action: openDocAction(updated),
        route: DEMO_VOICE_ROUTE,
        created_at: now,
      };
    }
    if (DRAFT_INTENT.test(text)) {
      const created = saveDoc(rec, {
        id: nextId("doc"),
        bot_id: rec.profile.id,
        title: draftTitle(text),
        kind: "markdown",
        content: `# ${draftTitle(text).replace(/\.md$/, "")}\n\n${text}\n\n## Next steps\n\n- [ ] Review together\n`,
        version: 1,
        updated_by: "bot",
        created_at: now,
        updated_at: now,
      });
      return {
        sender: "bot",
        text: `Drafted **${created.title}**. Edit it on the right — I'll see your changes.`,
        blocks: [artifactBlock(created, "created")],
        panel_action: openDocAction(created),
        route: DEMO_VOICE_ROUTE,
        created_at: now,
      };
    }
    const mentioned = OPEN_INTENT.test(text) ? findMentionedDoc(rec.docs, text) : undefined;
    if (mentioned) {
      return {
        sender: "bot",
        text: `Here's **${mentioned.title}**.`,
        panel_action: openDocAction(mentioned),
        route: DEMO_VOICE_ROUTE,
        created_at: now,
      };
    }
    if (panel) {
      return {
        sender: "bot",
        text: `Looking at **${panel.title}** with you. ${
          panel.updated_by_user ? "I see your latest edits. " : ""
        }Tell me what to change and I'll do it there.`,
        route: DEMO_VOICE_ROUTE,
        created_at: now,
      };
    }
    return null;
  };
  const appendMessage = (rec: DemoBotRecord, msg: Omit<BotMessage, "seq" | "id">): BotMessage => {
    const seq = (rec.messages.at(-1)?.seq ?? 0) + 1;
    const full: BotMessage = { ...msg, seq, id: `msg_${rec.profile.id}_${seq}` };
    rec.messages = [...rec.messages, full];
    return full;
  };
  const startTask = (
    rec: DemoBotRecord,
    input: { title: string; project?: string | undefined; hand?: string | undefined },
  ): BotTask => {
    const now = new Date().toISOString();
    const id = nextId(`task_${rec.profile.id}`);
    const hand =
      input.hand ??
      rec.profile.default_hand ??
      (rec.profile.allowed_computers.includes("*")
        ? "ephemeral"
        : (rec.profile.allowed_computers[0] ?? "spark"));
    const task: BotTask = {
      id,
      bot_id: rec.profile.id,
      title: input.title.slice(0, 72),
      ...(input.project ? { project: input.project } : {}),
      mode: "focused",
      status: "running",
      role_tier: rec.profile.model_roles.worker,
      target_hand: hand,
      rules: ["One focused session", "Report a short summary when done"],
      summary: "Started · gathering context",
      steering_queue: [],
      created_at: now,
      updated_at: now,
    };
    rec.tasks = [task, ...rec.tasks];
    rec.traces[id] = [
      {
        step: 1,
        kind: "think",
        label: "Plan the work",
        provider: "gemini",
        duration_ms: 900,
        at: now,
      },
    ];
    return task;
  };

  const client: FluidBotsClient = {
    getMode: () => "demo",
    getBaseUrl: () => null,
    getApiKey: () => null,
    async listBots() {
      return [...bots.values()].map((entry) => entry.profile);
    },
    async createBot(input) {
      const idempotencyKey = input.idempotency_key?.trim() || null;
      if (idempotencyKey) {
        const existingId = botsByIdempotencyKey.get(idempotencyKey);
        const existingRec = existingId ? bots.get(existingId) : undefined;
        if (existingRec) {
          return existingRec.profile;
        }
      }
      const now = new Date().toISOString();
      const baseId = slugifyId(input.name);
      let id = baseId;
      let n = 2;
      while (bots.has(id)) {
        id = `${baseId}-${n}`;
        n += 1;
      }
      const profile: BotProfile = {
        id,
        name: input.name.trim(),
        emoji: input.emoji?.trim() || "🤖",
        role: input.role.trim(),
        projects: input.projects?.filter(Boolean) ?? [],
        // Never grant wildcard computer access when omitted (Contract G §3).
        allowed_computers: input.allowed_computers ? [...input.allowed_computers] : [],
        model_roles: { voice: "voice", worker: input.worker_tier ?? "coder", distill: "distill" },
        engine: "fluid",
        ...(input.instruction !== undefined ? { instruction: input.instruction } : {}),
        ...(input.allowed_secrets !== undefined ? { allowed_secrets: input.allowed_secrets } : {}),
        ...(input.workspace_paths !== undefined ? { workspace_paths: input.workspace_paths } : {}),
        ...(input.default_hand !== undefined ? { default_hand: input.default_hand } : {}),
        ...(input.connectors !== undefined ? { connectors: [...input.connectors] } : {}),
        ...(input.character !== undefined ? { character: input.character } : {}),
        ...(input.duties !== undefined ? { duties: [...input.duties] } : {}),
        ...(input.routing_rules !== undefined ? { routing_rules: [...input.routing_rules] } : {}),
        created_at: now,
        updated_at: now,
      };
      const memory: DemoBotRecord["memory"] = {
        bot: {
          updated_at: now,
          facts: [
            {
              id: `mem_${id}_role`,
              kind: "convention",
              text: `Role: ${profile.role}`,
              updated_at: now,
            },
          ],
        },
      };
      for (const fact of input.initial_memory_facts ?? []) {
        const scope = fact.scope?.trim() || "bot";
        const current = memory[scope]?.facts ?? [];
        memory[scope] = {
          updated_at: now,
          facts: [
            ...current,
            {
              id: nextId("mem"),
              kind: fact.kind,
              text: fact.text.trim(),
              updated_at: now,
            },
          ],
        };
      }
      bots.set(id, {
        profile,
        messages: [
          {
            seq: 1,
            id: `msg_${id}_welcome`,
            sender: "bot",
            text: `Hi, I'm ${profile.name}. Write here anytime — I answer right away and hand longer work to background tasks.`,
            route: { provider: "gemini", model: "gemini-3-flash", role: "voice" },
            created_at: now,
          },
        ],
        tasks: [],
        memory,
        schedules: [],
        traces: {},
        docs: [],
      });
      if (idempotencyKey) {
        botsByIdempotencyKey.set(idempotencyKey, id);
      }
      return profile;
    },
    async updateBot(botId, patch) {
      const rec = requireBot(botId);
      const {
        worker_tier: workerTier,
        telegram_bot_token: telegramToken,
        telegram: telegramPatch,
        ...rest
      } = patch;
      const cleaned = Object.fromEntries(
        Object.entries(rest).filter(([, value]) => value !== undefined),
      ) as Partial<BotProfile>;
      // Like the service: the token decides the bot; a typed username / chat wins.
      const telegram = telegramToken
        ? {
            ...demoTelegramBinding(rec.profile, telegramToken),
            ...telegramPatch,
            connected: true,
          }
        : telegramPatch;
      rec.profile = {
        ...rec.profile,
        ...cleaned,
        ...(telegram !== undefined ? { telegram } : {}),
        ...(patch.name !== undefined ? { name: patch.name.trim() || rec.profile.name } : {}),
        ...(patch.emoji !== undefined ? { emoji: patch.emoji.trim() || rec.profile.emoji } : {}),
        ...(patch.role !== undefined ? { role: patch.role.trim() } : {}),
        ...(workerTier !== undefined
          ? { model_roles: { ...rec.profile.model_roles, worker: workerTier } }
          : {}),
        updated_at: new Date().toISOString(),
      };
      return rec.profile;
    },
    async createTelegramLink(botId) {
      const username = requireBot(botId).profile.telegram?.username?.replace(/^@/, "");
      if (!username) throw new Error('HTTP 409: {"error":"TELEGRAM_BOT_UNKNOWN"}');
      const code = crypto.randomUUID().replaceAll("-", "");
      return {
        url: `https://t.me/${username}?start=${code}`,
        username,
        expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
      };
    },
    async deleteBot(botId) {
      bots.delete(botId);
      for (const [key, mappedId] of botsByIdempotencyKey.entries()) {
        if (mappedId === botId) {
          botsByIdempotencyKey.delete(key);
        }
      }
    },
    async getStream(botId, params) {
      const rec = requireBot(botId);
      const limit = params?.limit ?? 50;
      const before = params?.before;
      const filtered =
        before !== undefined ? rec.messages.filter((msg) => msg.seq < before) : rec.messages;
      return { messages: filtered.slice(-limit), active_tasks: rec.tasks.filter(isActiveBotTask) };
    },
    async listTalks(botId) {
      requireBot(botId);
      return demoTalks(botId);
    },
    async getTalk(botId, talkId, params) {
      requireBot(botId);
      return demoTalkPage(botId, talkId, params);
    },
    async sendMessage(botId, input) {
      const rec = requireBot(botId);
      const now = new Date().toISOString();
      const text = input.text.trim();
      if (input.card_id) {
        rec.messages = markChoiceAnswered(rec.messages, { cardId: input.card_id }, text);
      }
      const userMessage = appendMessage(rec, {
        sender: "user",
        text,
        ...(input.surface === "quick" ? { surface: "quick" as const } : {}),
        created_at: now,
      });
      const aboutWorkspace = workspaceReply(rec, input, now);
      if (aboutWorkspace) {
        const reply = appendMessage(rec, aboutWorkspace);
        return {
          reply,
          user_message: userMessage,
          mode: "reply",
          spawned_tasks: [],
          steered_tasks: [],
          memory_updates: [],
        };
      }
      const aboutDocs = docReply(rec, input, now);
      if (aboutDocs) {
        const reply = appendMessage(rec, aboutDocs);
        return {
          reply,
          user_message: userMessage,
          mode: "reply",
          spawned_tasks: [],
          steered_tasks: [],
          memory_updates: [],
        };
      }
      const spawned = shouldSpawnDemoTask(text)
        ? [startTask(rec, { title: text, project: input.project_hint || rec.profile.projects[0] })]
        : [];
      const reply = appendMessage(rec, {
        sender: "bot",
        text:
          spawned.length > 0
            ? `On it. I started “${spawned[0]!.title}” in the background — you can steer it while it runs.`
            : "Noted. If you want me to do something on a computer, just say so and I'll start a task for it.",
        ...(spawned.length > 0 ? { task_ids: spawned.map((item) => item.id) } : {}),
        route: DEMO_VOICE_ROUTE,
        created_at: now,
      });
      return {
        reply,
        user_message: userMessage,
        mode: "reply",
        spawned_tasks: spawned,
        steered_tasks: [],
        memory_updates: [],
      };
    },
    async sendMessageStream(botId, input, callbacks) {
      const result = await this.sendMessage(botId, input);
      if (result.reply?.text) {
        callbacks?.onDelta?.(1, result.reply.text);
      }
      return result;
    },
    async recordMessages(botId, items) {
      const rec = requireBot(botId);
      const now = new Date().toISOString();
      const recorded = [];
      for (const item of items.slice(0, 10)) {
        const clean = item.text.trim().slice(0, 8000);
        if (!clean) continue;
        recorded.push(
          appendMessage(rec, {
            sender: item.sender,
            text: clean,
            ...(item.task_ids && item.task_ids.length > 0 ? { task_ids: item.task_ids } : {}),
            ...(item.surface ? { surface: item.surface } : {}),
            created_at: now,
          }),
        );
      }
      return { messages: recorded };
    },
    async listTasks(botId) {
      return [...requireBot(botId).tasks];
    },
    async createTask(botId, input) {
      const rec = requireBot(botId);
      const now = new Date().toISOString();
      const task: BotTask = {
        id: input.id?.trim() || nextId("task"),
        bot_id: botId,
        title: input.title.trim() || "Task",
        ...(input.goal ? { goal: input.goal } : {}),
        ...(input.wish ? { wish: input.wish } : {}),
        ...(input.project ? { project: input.project } : {}),
        mode: input.mode ?? "focused",
        status: "running",
        role_tier: "coder",
        ...(input.target_hand ? { target_hand: input.target_hand } : {}),
        rules: [],
        summary: input.summary ?? input.title,
        created_at: now,
        updated_at: now,
      };
      rec.tasks = [task, ...rec.tasks];
      return task;
    },
    async handoverImport(botId, input) {
      const rec = requireBot(botId);
      const now = new Date().toISOString();
      let factsAdded = 0;
      let factsSkipped = 0;
      for (const text of input.facts ?? []) {
        const clean = text.trim();
        if (!clean) {
          factsSkipped += 1;
          continue;
        }
        const current = rec.memory["bot"]?.facts ?? [];
        rec.memory["bot"] = {
          updated_at: now,
          facts: [...current, { id: nextId("mem"), kind: "fact", text: clean, updated_at: now }],
        };
        factsAdded += 1;
      }
      let automationsCreated = 0;
      let automationsSkipped = 0;
      const createdSchedules: BotSchedule[] = [];
      for (const auto of input.automations ?? []) {
        if (!auto.title.trim()) {
          automationsSkipped += 1;
          continue;
        }
        const schedule: BotSchedule = {
          id: nextId("sch"),
          bot_id: botId,
          name: auto.title.trim(),
          cron: auto.schedule?.trim() || "0 9 * * *",
          prompt: auto.prompt_excerpt?.trim() || auto.title.trim(),
          ...(auto.project ? { project: auto.project } : {}),
          enabled: true,
          created_at: now,
          updated_at: now,
        };
        rec.schedules = [...rec.schedules, schedule];
        createdSchedules.push(schedule);
        automationsCreated += 1;
      }
      return {
        ok: true,
        bot_id: botId,
        facts_added: factsAdded,
        facts_skipped: factsSkipped,
        automations_created: automationsCreated,
        automations_skipped: automationsSkipped,
        secrets_redacted_count: 0,
        schedules: createdSchedules,
      };
    },
    async getTask(botId, taskId) {
      const task = requireBot(botId).tasks.find((item) => item.id === taskId);
      if (!task) throw new Error(`Task "${taskId}" not found.`);
      return { task, trace_url: `/v1/bots/${botId}/tasks/${taskId}/trace` };
    },
    async getTaskTrace(botId, taskId) {
      return { task_id: taskId, entries: [...(requireBot(botId).traces[taskId] ?? [])] };
    },
    async steerTask(botId, taskId, input) {
      const rec = requireBot(botId);
      const now = new Date().toISOString();
      const index = rec.tasks.findIndex((item) => item.id === taskId);
      if (index === -1) throw new Error(`Task "${taskId}" not found.`);
      const existing = rec.tasks[index]!;
      const text = input.text.trim();
      const wasWaiting = existing.status === "waiting_user";
      const next: BotTask = input.cancel
        ? { ...existing, status: "cancelled", summary: text || "Stopped by you", updated_at: now }
        : {
            ...existing,
            status: wasWaiting ? "running" : existing.status,
            steering_queue: [...(existing.steering_queue ?? []), text],
            summary: wasWaiting ? `Resumed with your answer: ${text}` : `Steer received: ${text}`,
            updated_at: now,
          };
      if (wasWaiting && !input.cancel) {
        const { waiting_question: _q, waiting_options: _o, ...rest } = next;
        rec.tasks[index] = rest;
        rec.messages = markChoiceAnswered(rec.messages, { taskId }, text);
        dismissed.add(inboxItemIdFor(botId, taskId));
        return rest;
      }
      rec.tasks[index] = next;
      return next;
    },
    async getMemory(botId) {
      const rec = requireBot(botId);
      const entries = Object.entries(rec.memory);
      const scopes = Object.fromEntries(
        entries.map(([scope, data]) => [
          scope,
          { scope, updated_at: data.updated_at, facts: [...data.facts] },
        ]),
      );
      const index = entries.map(([scope, data]) => ({
        scope,
        summary:
          data.facts
            .slice(0, 2)
            .map((item) => item.text)
            .join(" · ") || "Empty",
        fact_count: data.facts.length,
        updated_at: data.updated_at,
      }));
      return { index, scopes };
    },
    async addMemoryFact(botId, input) {
      const rec = requireBot(botId);
      const now = new Date().toISOString();
      const scope = input.scope?.trim() || "bot";
      const created: MemoryFact = {
        id: nextId("mem"),
        kind: input.kind,
        text: input.text.trim(),
        updated_at: now,
      };
      const current = rec.memory[scope]?.facts ?? [];
      rec.memory[scope] = { updated_at: now, facts: [...current, created] };
      return created;
    },
    async deleteMemoryFact(botId, factId, scope) {
      const rec = requireBot(botId);
      const data = rec.memory[scope];
      if (!data) return;
      rec.memory[scope] = {
        updated_at: new Date().toISOString(),
        facts: data.facts.filter((item) => item.id !== factId),
      };
    },
    async confirmMemoryFact(botId, factId, scope) {
      const rec = requireBot(botId);
      const data = rec.memory[scope];
      if (!data) return;
      rec.memory[scope] = {
        ...data,
        facts: data.facts.map(({ awaits_confirmation, ...item }) =>
          item.id === factId || !awaits_confirmation ? item : { ...item, awaits_confirmation },
        ),
      };
    },
    async distillMemory(botId) {
      const rec = requireBot(botId);
      let removed = 0;
      for (const [scope, data] of Object.entries(rec.memory)) {
        const seen = new Set<string>();
        const facts = data.facts.filter((item) => {
          const key = item.text.trim().toLowerCase();
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        removed += data.facts.length - facts.length;
        rec.memory[scope] = { updated_at: new Date().toISOString(), facts };
      }
      return { ok: true, facts_added: 0, facts_removed: removed };
    },
    async listSchedules(botId) {
      return [...requireBot(botId).schedules];
    },
    async createSchedule(botId, input) {
      const rec = requireBot(botId);
      const now = new Date().toISOString();
      const schedule: BotSchedule = {
        id: nextId("sch"),
        bot_id: botId,
        name: input.name.trim(),
        cron: input.cron.trim(),
        prompt: input.prompt.trim(),
        enabled: input.enabled ?? true,
        ...(input.timezone ? { timezone: input.timezone } : {}),
        ...(input.label ? { label: input.label } : {}),
        ...(input.project ? { project: input.project } : {}),
        ...(input.target_hand ? { target_hand: input.target_hand } : {}),
        created_at: now,
        updated_at: now,
      };
      rec.schedules = [...rec.schedules, schedule];
      return schedule;
    },
    async updateSchedule(botId, scheduleId, patch) {
      const rec = requireBot(botId);
      const existing = requireSchedule(rec, scheduleId);
      const cleaned = Object.fromEntries(
        Object.entries(patch).filter(([, value]) => value !== undefined),
      ) as Partial<BotSchedule>;
      const next: BotSchedule = { ...existing, ...cleaned, updated_at: new Date().toISOString() };
      rec.schedules = rec.schedules.map((item) => (item.id === scheduleId ? next : item));
      return next;
    },
    async deleteSchedule(botId, scheduleId) {
      const rec = requireBot(botId);
      rec.schedules = rec.schedules.filter((item) => item.id !== scheduleId);
    },
    async runScheduleNow(botId, scheduleId) {
      const rec = requireBot(botId);
      const existing = requireSchedule(rec, scheduleId);
      const task = startTask(rec, {
        title: existing.name,
        project: existing.project,
        hand: existing.target_hand,
      });
      const now = new Date().toISOString();
      const schedule: BotSchedule = {
        ...existing,
        last_run_at: now,
        last_task_id: task.id,
        updated_at: now,
      };
      rec.schedules = rec.schedules.map((item) => (item.id === scheduleId ? schedule : item));
      appendMessage(rec, {
        sender: "system",
        text: `Started “${existing.name}” on request.`,
        task_ids: [task.id],
        created_at: now,
      });
      return { schedule, task };
    },
    async listDocs(botId) {
      return requireBot(botId)
        .docs.toSorted((a, b) => b.updated_at.localeCompare(a.updated_at))
        .map(docSummary);
    },
    async createDoc(botId, input) {
      const rec = requireBot(botId);
      const now = new Date().toISOString();
      return saveDoc(rec, {
        id: input.id ?? nextId("doc"),
        bot_id: botId,
        title: input.title.trim() || "Untitled",
        kind: input.kind,
        ...(input.language ? { language: input.language } : {}),
        content: input.content,
        version: 1,
        updated_by: input.updated_by ?? "user",
        created_at: now,
        updated_at: now,
      });
    },
    async getDoc(botId, docId) {
      return requireDoc(requireBot(botId), docId);
    },
    async updateDoc(botId, docId, patch) {
      const rec = requireBot(botId);
      const existing = requireDoc(rec, docId);
      return saveDoc(rec, {
        ...existing,
        ...(patch.title !== undefined ? { title: patch.title.trim() || existing.title } : {}),
        ...(patch.content !== undefined ? { content: patch.content } : {}),
        ...(patch.kind !== undefined ? { kind: patch.kind } : {}),
        ...(patch.language !== undefined ? { language: patch.language } : {}),
        version: existing.version + 1,
        updated_by: patch.updated_by ?? "user",
        updated_at: new Date().toISOString(),
      });
    },
    async deleteDoc(botId, docId) {
      const rec = requireBot(botId);
      rec.docs = rec.docs.filter((item) => item.id !== docId);
    },
    async getInbox() {
      const items = [...bots.values()]
        .flatMap(inboxItemsOf)
        .filter((item) => !dismissed.has(item.id))
        .toSorted((a, b) => {
          if (a.kind === "needs_input" && b.kind !== "needs_input") return -1;
          if (b.kind === "needs_input" && a.kind !== "needs_input") return 1;
          return b.updated_at.localeCompare(a.updated_at);
        });
      const waiting = items.filter((item) => item.kind === "needs_input").length;
      return { items, waiting_count: waiting, unread_count: items.length };
    },
    async dismissInboxItem(itemId) {
      dismissed.add(itemId);
    },
    async importHermes(input) {
      const now = new Date().toISOString();
      const lines = input.soul_md
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      const firstBodyLine = lines.find((line) => !line.startsWith("#"));
      const firstLine =
        firstBodyLine ?? lines[0]?.replace(/^#+\s*/, "").trim() ?? "Imported assistant";
      const profile = await client.createBot({
        name: input.name,
        emoji: input.emoji ?? "🕊️",
        role: firstLine.slice(0, 180),
        projects: input.projects ?? [],
      });
      const rec = requireBot(profile.id);
      const importedFacts = parseHermesMemoryFacts(input.memory_md, now);
      if (importedFacts.length > 0) {
        rec.memory.bot = {
          updated_at: now,
          facts: [...(rec.memory.bot?.facts ?? []), ...importedFacts],
        };
      }
      appendMessage(rec, {
        sender: "system",
        text: `Imported with ${importedFacts.length} memory notes.`,
        created_at: now,
      });
      return profile;
    },
    async getWorkspaceUI() {
      return workspaceUI;
    },
    async patchWorkspaceUI(patch) {
      return patchWorkspace(patch).ui;
    },
    async undoWorkspaceUI() {
      const previous = workspaceHistory.at(-1);
      if (!previous) {
        workspaceUI = { ...workspaceUI, can_undo: false };
        return { ui: workspaceUI, undone: false };
      }
      workspaceHistory = workspaceHistory.slice(0, -1);
      workspaceUI = restoreWorkspaceUI(workspaceUI, previous, {
        canUndo: workspaceHistory.length > 0,
      });
      return { ui: workspaceUI, undone: true };
    },
    async resetWorkspaceUI() {
      const summary = "Reset workspace to default";
      return patchWorkspace({
        preset: "default",
        summary,
        changed_by: { kind: "reset", label: "You", summary },
      }).ui;
    },
    async getOnboardingJournal() {
      return {
        version: onboardingJournalVersion,
        journal: onboardingJournal ? structuredClone(onboardingJournal) : null,
      };
    },
    async saveOnboardingJournal(journal, expectedVersion) {
      if (expectedVersion !== onboardingJournalVersion) {
        throw new OnboardingJournalVersionConflictError(
          onboardingJournalVersion,
          onboardingJournal ? structuredClone(onboardingJournal) : null,
        );
      }
      onboardingJournalVersion += 1;
      onboardingJournal = structuredClone(journal);
      return {
        version: onboardingJournalVersion,
        journal: structuredClone(onboardingJournal),
      };
    },
    async getKnowledgeProjects() {
      return { projects: [], total_chunks: 0, updated_at: new Date().toISOString() };
    },
    async listBursts(botId) {
      const rec = requireBot(botId);
      const rolled = rollupBotTasksAndBursts(rec.tasks);
      return rolled.bursts.map(
        (entry): BotBurst => ({
          id: entry.burst.id,
          bot_id: botId,
          title: entry.burst.title,
          task_ids: entry.tasks.map((task) => task.id),
          total: entry.burst.total,
          done: entry.burst.done,
          failed: entry.burst.failed,
          cancelled: entry.burst.cancelled,
          status: entry.burst.status,
          created_at: entry.tasks[0]?.created_at ?? entry.updatedAt,
          updated_at: entry.updatedAt,
        }),
      );
    },
    async getBurst(botId, burstId) {
      const rec = requireBot(botId);
      const rolled = rollupBotTasksAndBursts(rec.tasks);
      const found = rolled.bursts.find((entry) => entry.burst.id === burstId);
      if (!found) throw new Error(`Burst "${burstId}" not found.`);
      return {
        burst: {
          id: found.burst.id,
          bot_id: botId,
          title: found.burst.title,
          task_ids: found.tasks.map((task) => task.id),
          total: found.burst.total,
          done: found.burst.done,
          failed: found.burst.failed,
          cancelled: found.burst.cancelled,
          status: found.burst.status,
          created_at: found.tasks[0]?.created_at ?? found.updatedAt,
          updated_at: found.updatedAt,
        },
        tasks: found.tasks,
      };
    },
    async getProjectChats(botId) {
      const rec = bots.get(botId);
      if (!rec) {
        return {
          bot_id: botId,
          projects: [],
          synced_at: "2026-12-10T14:00:00Z",
          stale: false,
          chats: [],
          computers: [],
          counts: { total: 0, running: 0, waiting_user: 0, done: 0, error: 0 },
        };
      }
      const projects = new Set(rec.profile.projects.map((p) => p.toLowerCase()));
      const allDemoChats: readonly BotProjectChat[] = [
        {
          id: "mac-1:demo-thread-checkout",
          thread_id: "demo-thread-checkout",
          project: "bakery",
          title: "Mobile checkout spacing & receipt PDF",
          computer_id: "mac-1",
          computer_name: "Mac",
          is_own_computer: true,
          computer: "Mac",
          computer_kind: "mac",
          app: "Uno Work",
          status: "running",
          updated_at: "2026-12-10T13:57:00Z",
          last_assistant_snippet: "Testing responsive payment button on iPhone viewport",
          last_summary: "Testing responsive payment button on iPhone viewport",
          source: "daemon_sync",
        },
        {
          id: "395:demo-thread-preorders",
          thread_id: "demo-thread-preorders",
          project: "shop-site",
          title: "Holiday pre-orders banner & stock guard",
          computer_id: "395",
          computer_name: "Cloud · studio",
          is_own_computer: false,
          computer: "Cloud · studio",
          computer_kind: "cloud",
          app: "Claude Code",
          status: "done",
          updated_at: "2026-12-10T13:30:00Z",
          ended_note: "Verified sold-out toggle on staging preview",
          last_summary: "Verified sold-out toggle on staging preview",
          source: "cloud_scan",
        },
        {
          id: "mac-1:demo-thread-menu",
          thread_id: "demo-thread-menu",
          project: "menu",
          title: "Winter bread photography & allergen tags",
          computer_id: "mac-1",
          computer_name: "Mac",
          is_own_computer: true,
          computer: "Mac",
          computer_kind: "mac",
          app: "Uno Work",
          status: "done",
          updated_at: "2026-12-10T12:15:00Z",
          ended_note: "Compressed 12 loaf photos to WebP under 90 KB each",
          last_summary: "Compressed 12 loaf photos to WebP under 90 KB each",
          source: "daemon_sync",
        },
      ];
      const chats = allDemoChats.filter((chat) => projects.has(chat.project.toLowerCase()));
      return {
        bot_id: botId,
        projects: [...rec.profile.projects],
        synced_at: "2026-12-10T14:00:00Z",
        stale: false,
        chats,
        computers: [
          {
            computer_id: "mac-1",
            computer_name: "Mac",
            is_own_computer: true,
            state: "ok",
            synced_at: "2026-12-10T14:00:00Z",
            chats_count: chats.filter((c) => c.is_own_computer).length,
          },
        ],
        counts: {
          total: chats.length,
          running: chats.filter((c) => c.status === "running").length,
          waiting_user: chats.filter((c) => c.status === "waiting_user" || c.status === "waiting")
            .length,
          done: chats.filter((c) => c.status === "done" || c.status === "idle").length,
          error: chats.filter((c) => c.status === "error").length,
        },
      };
    },
    async listProjectChats(botId) {
      return (await this.getProjectChats!(botId)).chats;
    },
    async syncProjectChats(input) {
      return {
        ok: true,
        computer_id: input.computer_id,
        synced_count: input.chats.length,
        synced_at: "2026-12-10T14:00:00Z",
      };
    },
    async getSharedBoard(params) {
      const allBots = [...bots.values()].map((rec) => rec.profile);
      const tasksByBot: Record<string, readonly BotTask[]> = {};
      for (const rec of bots.values()) tasksByBot[rec.profile.id] = rec.tasks;
      return synthesizeAccountSharedBoard({
        bots: allBots,
        tasksByBot,
        includeAll: params?.status === "all",
        limit: params?.limit,
        reviewWindowHours: params?.hours,
      });
    },
  };
  return client;
}
