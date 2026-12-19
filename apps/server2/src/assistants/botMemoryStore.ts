/**
 * Structured long-term memory for Bots (microthread architecture, 0.0.208).
 *
 * Stored alongside the bot's local state under `<stateDir>/assistants/<id>/bot-memory.json`
 * (using the same serialized atomic JSON queue as `localAssistantStore.ts`), while also
 * reading any legacy `MEMORY.md` in the bot's workspace so existing assistants migrate
 * with zero memory loss.
 *
 * @module assistants/botMemoryStore
 */
import * as crypto from "node:crypto";
import * as fsp from "node:fs/promises";
import * as nodePath from "node:path";

import { assistantStoreDir, readStoreJson, updateStoreJson } from "./localAssistantStore.ts";

export type BotMemoryFactKind = "decision" | "preference" | "fact" | "convention";

export interface BotMemoryFact {
  readonly id: string;
  readonly kind: BotMemoryFactKind;
  readonly text: string;
  readonly sourceMessageId?: string;
  readonly updatedAt: string;
}

interface StoredBotMemory {
  readonly version: 1;
  readonly lastDistilledMessageId: string | null;
  readonly facts: ReadonlyArray<BotMemoryFact>;
}

const EMPTY_MEMORY: StoredBotMemory = {
  version: 1,
  lastDistilledMessageId: null,
  facts: [],
};

/** Max durable facts kept per bot (oldest evicted when exceeded). */
export const BOT_MEMORY_MAX_FACTS = 80;
/** Max characters rendered into Layer 1 of the microthread prompt. */
export const BOT_MEMORY_LAYER_MAX_CHARS = 6_000;
/** Jaccard word-overlap threshold above which two facts are treated as duplicates. */
const DEDUPE_JACCARD_THRESHOLD = 0.72;

const memoryFile = (stateDir: string, projectId: string) =>
  nodePath.join(assistantStoreDir(stateDir), encodeURIComponent(projectId), "bot-memory.json");

export async function readBotMemory(stateDir: string, projectId: string): Promise<StoredBotMemory> {
  const raw = await readStoreJson<Partial<StoredBotMemory>>(
    memoryFile(stateDir, projectId),
    EMPTY_MEMORY,
  );
  const facts = Array.isArray(raw.facts)
    ? raw.facts.filter(
        (entry): entry is BotMemoryFact =>
          entry !== null &&
          typeof entry === "object" &&
          typeof entry.id === "string" &&
          typeof entry.text === "string" &&
          entry.text.trim().length > 0 &&
          (entry.kind === "decision" ||
            entry.kind === "preference" ||
            entry.kind === "fact" ||
            entry.kind === "convention"),
      )
    : [];
  return {
    version: 1,
    lastDistilledMessageId:
      typeof raw.lastDistilledMessageId === "string" ? raw.lastDistilledMessageId : null,
    facts,
  };
}

export async function readLegacyMemoryMd(
  workspaceRoot: string | null | undefined,
): Promise<string> {
  if (!workspaceRoot) return "";
  try {
    const content = await fsp.readFile(nodePath.join(workspaceRoot, "MEMORY.md"), "utf8");
    return content.trim();
  } catch {
    return "";
  }
}

export async function readLegacySoulMd(workspaceRoot: string | null | undefined): Promise<string> {
  if (!workspaceRoot) return "";
  for (const name of ["SOUL.md", "PERSONA.md"]) {
    try {
      const content = await fsp.readFile(nodePath.join(workspaceRoot, name), "utf8");
      if (content.trim().length > 0) return content.trim().slice(0, 2_000);
    } catch {
      // try next
    }
  }
  return "";
}

function normalizeWords(text: string): ReadonlySet<string> {
  const cleaned = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .split(/\s+/)
    .filter((word) => word.length >= 2);
  return new Set(cleaned);
}

export function jaccardSimilarity(a: string, b: string): number {
  const left = normalizeWords(a);
  const right = normalizeWords(b);
  if (left.size === 0 || right.size === 0) return 0;
  let intersection = 0;
  for (const word of left) {
    if (right.has(word)) intersection += 1;
  }
  const union = left.size + right.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export function isDuplicateFact(
  existing: ReadonlyArray<Pick<BotMemoryFact, "text">>,
  candidate: string,
): boolean {
  const normalized = candidate.trim().toLowerCase();
  for (const fact of existing) {
    const other = fact.text.trim().toLowerCase();
    if (other === normalized) return true;
    if (jaccardSimilarity(other, normalized) >= DEDUPE_JACCARD_THRESHOLD) return true;
  }
  return false;
}

const PREFERENCE_PATTERNS = [
  /(?:^|[^\p{L}\p{N}_])(?:запомни|всегда|никогда|предпочитаю|не используй|пиши мне|отвечай мне)(?:$|[^\p{L}\p{N}_])/iu,
  /(?:^|[^\p{L}\p{N}_])(?:remember|always|never|i prefer|don't use|please always|keep replies)(?:$|[^\p{L}\p{N}_])/iu,
];

const DECISION_PATTERNS = [
  /(?:^|[^\p{L}\p{N}_])(?:решили|договорились|утверждаем|выбираем|оставляем|переезжаем на|берём вариант)(?:$|[^\p{L}\p{N}_])/iu,
  /(?:^|[^\p{L}\p{N}_])(?:decision:|decided|we agreed|approved|let's go with|we will use)(?:$|[^\p{L}\p{N}_])/iu,
];

const CONVENTION_PATTERNS = [
  /(?:^|[^\p{L}\p{N}_])(?:правило:|стандарт:|конвенция:|формат:)(?:$|[^\p{L}\p{N}_])/iu,
  /(?:^|[^\p{L}\p{N}_])(?:rule:|convention:|standard:|format:)(?:$|[^\p{L}\p{N}_])/iu,
];

function classifySentence(sentence: string): BotMemoryFactKind | null {
  if (sentence.length < 18 || sentence.length > 280) return null;
  if (sentence.endsWith("?")) return null;
  if (DECISION_PATTERNS.some((pattern) => pattern.test(sentence))) return "decision";
  if (CONVENTION_PATTERNS.some((pattern) => pattern.test(sentence))) return "convention";
  if (PREFERENCE_PATTERNS.some((pattern) => pattern.test(sentence))) return "preference";
  return null;
}

function splitCandidateSentences(text: string): ReadonlyArray<string> {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .split(/[\n\r]+|(?<=[.!])\s+/)
    .map((line) => line.replace(/^[-*•\d.)\s]+/, "").trim())
    .filter((line) => line.length >= 18 && line.length <= 280);
}

/**
 * Deterministic background distiller for a completed bot turn: pulls durable
 * user preferences, decisions, and conventions out of the turn without blocking
 * the reply or spending an extra LLM round-trip.
 */
export function extractMemoryFactsFromTurn(input: {
  readonly userText: string;
  readonly assistantText?: string;
  readonly sourceMessageId?: string;
  readonly nowIso?: string;
}): ReadonlyArray<BotMemoryFact> {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const out: BotMemoryFact[] = [];
  for (const sentence of splitCandidateSentences(input.userText)) {
    const kind = classifySentence(sentence);
    if (kind === null) continue;
    if (isDuplicateFact(out, sentence)) continue;
    out.push({
      id: `mem_${crypto.randomBytes(6).toString("hex")}`,
      kind,
      text: sentence,
      ...(input.sourceMessageId ? { sourceMessageId: input.sourceMessageId } : {}),
      updatedAt: nowIso,
    });
    if (out.length >= 4) break;
  }
  return out;
}

export async function distillBotMemoryTurn(input: {
  readonly stateDir: string;
  readonly projectId: string;
  readonly messageId: string;
  readonly userText: string;
  readonly assistantText?: string;
  readonly nowIso?: string;
}): Promise<ReadonlyArray<BotMemoryFact>> {
  const extracted = extractMemoryFactsFromTurn({
    userText: input.userText,
    ...(input.assistantText !== undefined ? { assistantText: input.assistantText } : {}),
    sourceMessageId: input.messageId,
    ...(input.nowIso !== undefined ? { nowIso: input.nowIso } : {}),
  });
  let added: ReadonlyArray<BotMemoryFact> = [];
  await updateStoreJson<StoredBotMemory>(
    memoryFile(input.stateDir, input.projectId),
    EMPTY_MEMORY,
    (current) => {
      if (current.lastDistilledMessageId === input.messageId) {
        return current;
      }
      const nextFacts = [...current.facts];
      const newlyAdded: BotMemoryFact[] = [];
      for (const fact of extracted) {
        if (isDuplicateFact(nextFacts, fact.text)) continue;
        nextFacts.push(fact);
        newlyAdded.push(fact);
      }
      added = newlyAdded;
      const trimmed =
        nextFacts.length > BOT_MEMORY_MAX_FACTS
          ? nextFacts.slice(nextFacts.length - BOT_MEMORY_MAX_FACTS)
          : nextFacts;
      return {
        version: 1,
        lastDistilledMessageId: input.messageId,
        facts: trimmed,
      };
    },
  );
  return added;
}

export async function addBotMemoryFact(input: {
  readonly stateDir: string;
  readonly projectId: string;
  readonly kind: BotMemoryFactKind;
  readonly text: string;
  readonly nowIso?: string;
}): Promise<BotMemoryFact> {
  const fact: BotMemoryFact = {
    id: `mem_${crypto.randomBytes(6).toString("hex")}`,
    kind: input.kind,
    text: input.text.trim(),
    updatedAt: input.nowIso ?? new Date().toISOString(),
  };
  await updateStoreJson<StoredBotMemory>(
    memoryFile(input.stateDir, input.projectId),
    EMPTY_MEMORY,
    (current) => {
      if (fact.text.length === 0 || isDuplicateFact(current.facts, fact.text)) return current;
      const next = [...current.facts, fact];
      return {
        ...current,
        facts:
          next.length > BOT_MEMORY_MAX_FACTS
            ? next.slice(next.length - BOT_MEMORY_MAX_FACTS)
            : next,
      };
    },
  );
  return fact;
}

export async function deleteBotMemoryFact(
  stateDir: string,
  projectId: string,
  factId: string,
): Promise<boolean> {
  let deleted = false;
  await updateStoreJson<StoredBotMemory>(
    memoryFile(stateDir, projectId),
    EMPTY_MEMORY,
    (current) => {
      const next = current.facts.filter((fact) => fact.id !== factId);
      deleted = next.length !== current.facts.length;
      return deleted ? { ...current, facts: next } : current;
    },
  );
  return deleted;
}

/**
 * Formats durable bot memory for Layer 1 of the microthread prompt.
 * Intentionally omits volatile timestamps so LLM prompt caches stay warm.
 */
export function formatBotMemoryLayer(
  facts: ReadonlyArray<BotMemoryFact>,
  legacyMemoryMd = "",
): string {
  const sections: string[] = [];
  if (facts.length > 0) {
    const lines = facts.map((fact) => `- [${fact.kind}] ${fact.text}`);
    sections.push(`Distilled memory:\n${lines.join("\n")}`);
  }
  const legacy = legacyMemoryMd.trim();
  if (legacy.length > 0) {
    sections.push(`Workspace MEMORY.md:\n${legacy}`);
  }
  const joined = sections.join("\n\n");
  if (joined.length <= BOT_MEMORY_LAYER_MAX_CHARS) return joined;
  return `${joined.slice(0, BOT_MEMORY_LAYER_MAX_CHARS - 20)}\n[memory truncated]`;
}
