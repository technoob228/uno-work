/**
 * Chats start chats, on other computers too. What a person hands over is the
 * first one with all it started: a bot leads that one, and it goes on leading
 * its own. Here every chat gets its place: handed over, listed under the one
 * that started it, or left alone.
 *
 * - While anything below a chat works or waits, the chat is at work, also when
 *   its own turn is long over. One that has been silent for days while those
 *   below only come back to their work now and then leads them no more: each
 *   of them stands for itself, with what it started.
 * - A chat handed to another one (Hand to…) is below that one.
 * - Nobody gets a second leader: under a chat that has a handler all is left
 *   as it is, and a chat below another is never offered beside it.
 * - Nothing the person started is lost: when the chat above is finished and
 *   nothing works below, a chat they wrote in stands by its own rule.
 *
 * Pure, tested in chatTree.test.ts.
 *
 * @module uno2/onboarding/pickup/chatTree
 */
import { isAssistantProjectId } from "@t3tools/contracts";

import type { HandoverInventoryThread } from "../handoverTypes";
import { type LiveReason, STANDSTILL_DAYS } from "./chatLife";
import { type Alive, aliveAs, type PickupReading } from "./pickupPlan";

const DAY_MS = 86_400_000;
/** What was finished this recently is still shown under the one that started it. */
const DONE_DAYS = 2;

/** An open chat another one started, or one that has just finished. */
export interface StartedChat {
  readonly threadId: string;
  readonly environmentId: string;
  readonly computerName: string;
  readonly title: string;
  readonly reason: LiveReason | "done";
}

export type ChatPlace =
  | "plan"
  | {
      readonly alive: Alive;
      readonly started: readonly StartedChat[];
      /** The chat that started it, on a computer that wasn't read. */
      readonly startedBy?: { readonly threadId: string; readonly computerName: string } | undefined;
    };

interface Node {
  readonly thread: HandoverInventoryThread;
  readonly reading: PickupReading;
  alive: Alive | "plan" | null;
  parent: Node | null;
  readonly children: Node[];
}

/** Put away by the person, or the assistant's own: what it started stands for itself. */
const leadsNobody = (thread: HandoverInventoryThread): boolean =>
  thread.archived ||
  thread.agents_closed ||
  Boolean(thread.project_id && isAssistantProjectId(thread.project_id));

/** Somebody else leads it, or it was put away: not one that has simply finished. */
const isLed = (thread: HandoverInventoryThread): boolean =>
  Boolean(thread.handler_kind) || leadsNobody(thread);

/** A step of it runs or waits for the person now. */
const isAtWork = ({ alive }: Node): boolean =>
  alive !== null &&
  alive !== "plan" &&
  !alive.between &&
  (alive.reason === "working" || alive.reason === "allow" || alive.reason === "answer");

/** What was put away works for nobody here, in passes or not. */
const goesOn = (node: Node): boolean =>
  isAtWork(node) || (node.thread.passes === true && !leadsNobody(node.thread));

/** Chats that are nowhere in the answer are left alone. */
export function chatTree(
  readings: readonly PickupReading[],
  now: number,
): ReadonlyMap<HandoverInventoryThread, ChatPlace> {
  const life = (thread: HandoverInventoryThread, reading: PickupReading) =>
    aliveAs(thread, now, reading.inventory.tells_standstill === true);
  const nodes = readings.flatMap((reading) =>
    reading.inventory.threads.map((thread): Node => ({
      thread,
      reading,
      alive: life(thread, reading),
      parent: null,
      children: [],
    })),
  );
  const byId = new Map<string, Node[]>();
  for (const node of nodes) {
    byId.set(node.thread.thread_id, [...(byId.get(node.thread.thread_id) ?? []), node]);
  }
  for (const node of nodes) {
    const { parent, handler_kind, handler_id } = node.thread;
    const handedTo = handler_kind === "chat" ? handler_id : undefined;
    const id = handedTo ?? (handler_kind ? undefined : parent?.thread_id);
    const above = id === undefined ? [] : (byId.get(id) ?? []).filter((one) => one !== node);
    // A copy of a computer has the same chats: the one that is meant, else any other.
    const name = handedTo === undefined ? parent?.computer_name : undefined;
    const here = above.find((one) => one.reading === node.reading);
    const found =
      handedTo === undefined && name === undefined
        ? here
        : (above.find((one) => one.reading.inventory.computer.name === name) ??
          (handedTo === undefined ? undefined : here) ??
          above.find((one) => one.reading !== node.reading));
    if (!found || leadsNobody(found.thread) || isAbove(node, found)) continue;
    if (handedTo !== undefined) {
      node.alive = life({ ...node.thread, handler_kind: null }, node.reading);
    }
    node.parent = found;
    found.children.push(node);
  }

  const places = new Map<HandoverInventoryThread, ChatPlace>();
  const isRecent = ({ thread }: Node, days: number) =>
    now - (Date.parse(thread.last_active_at) || 0) <= days * DAY_MS;
  const startedBy = (node: Node) => {
    const { parent, handler_kind } = node.thread;
    return node.parent === null && parent && !handler_kind && parent.computer_name
      ? { startedBy: { threadId: parent.thread_id, computerName: parent.computer_name } }
      : {};
  };
  /** `isFirst`: nobody is above it, or nobody who leads it any more. */
  const alone = (node: Node, isFirst: boolean) => {
    if (node.alive === null) return;
    const { by_agent, helper, handler_kind } = node.thread;
    if (handler_kind) return;
    // Another agent's work, cut off from it: only while it goes on, and no helper.
    // An older computer doesn't say whose it is.
    const cutOff = isFirst && node.reading.inventory.tells_tree === true;
    if (by_agent && !(cutOff && !helper && goesOn(node))) return;
    places.set(
      node.thread,
      node.alive === "plan" ? "plan" : { alive: node.alive, started: [], ...startedBy(node) },
    );
  };
  const placeFirst = (root: Node) => {
    const below = under(root);
    if (below.length === 0) return alone(root, true);
    if (root.thread.handler_kind || leadsNobody(root.thread)) return;
    const silent = root.alive === null && !isRecent(root, STANDSTILL_DAYS);
    if (silent && below.some(goesOn) && !below.some(isAtWork)) {
      for (const child of root.children) placeFirst(child);
      return;
    }
    const works = below.some(goesOn);
    if (root.alive === "plan") {
      places.set(root.thread, "plan");
      return;
    }
    if (!works && root.alive === null) {
      for (const node of below) alone(node, false);
      return;
    }
    // It waits for those below: that is no request left without an answer.
    const waits =
      root.alive === null ||
      (works && root.alive.dropped === true) ||
      (root.alive.between === true && below.some(isAtWork));
    places.set(root.thread, {
      alive: waits ? { reason: "working" } : (root.alive as Alive),
      started: below.flatMap((node) => {
        const { thread, reading, alive } = node;
        const done =
          alive === null && !thread.helper && !isLed(thread) && isRecent(node, DONE_DAYS);
        if (alive === "plan" || (alive === null && !done)) return [];
        return [
          {
            threadId: thread.thread_id,
            environmentId: reading.computer.environmentId,
            computerName: reading.computer.name,
            title: thread.title.trim() || "Untitled chat",
            reason: alive?.reason ?? "done",
          },
        ];
      }),
      ...startedBy(root),
    });
  };
  for (const root of nodes) if (root.parent === null) placeFirst(root);
  return places;
}

/** `node` is `from` or somewhere above it. */
function isAbove(node: Node, from: Node): boolean {
  for (let at: Node | null = from; at !== null; at = at.parent) if (at === node) return true;
  return false;
}

/** All below it, nearest first. A chat led by a bot or an assistant is nobody's child. */
function under(root: Node): readonly Node[] {
  const found = [...root.children];
  for (const node of found) found.push(...node.children);
  return found;
}
