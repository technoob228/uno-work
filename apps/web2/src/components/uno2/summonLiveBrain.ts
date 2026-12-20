/**
 * The quick bar's live brain (stage 2): one Sonnet call answers and acts instead of
 * router → planner → bot. Off by default until it is accepted by voice on a machine
 * with a microphone and hands on; switched without a rebuild:
 * `localStorage["uno-work:summon:live-brain"] = "1"`.
 *
 * @module components/uno2/summonLiveBrain
 */

export const LIVE_BRAIN_STORAGE_KEY = "uno-work:summon:live-brain";

export function isSummonLiveBrainOn(
  storage: Pick<Storage, "getItem"> | null = typeof localStorage === "undefined"
    ? null
    : localStorage,
): boolean {
  try {
    return storage?.getItem(LIVE_BRAIN_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * The phrase points at the screen ("это", "тут", "посмотри", "on the screen"): only then
 * does a window snapshot go to the model — mail or a bank may be on screen, and it costs.
 */
const SCREEN_WORDS =
  /(?:^|[^\p{L}])(?:это|этот|эта|эту|этого|этой|эти|этих|тут|здесь|вот|посмотри|глянь|взгляни|видишь|на экране|экран[а-я]*|в окне|this|that|these|those|here|look|see|screen|window)(?=$|[^\p{L}])/iu;

export function refersToScreen(text: string): boolean {
  return SCREEN_WORDS.test(text);
}

/** The brain came back with nothing to say or do. */
export const EMPTY_BRAIN_REPLY = "Didn't get that — try again.";

/** The bits of the bots client a stop needs. */
export interface StoppableBotTasks {
  readonly listTasks: (
    botId: string,
  ) => Promise<readonly { readonly id: string; readonly status: string }[]>;
  readonly steerTask: (
    botId: string,
    taskId: string,
    input: { readonly text: string; readonly cancel: boolean },
  ) => Promise<unknown>;
}

/** "Стоп" from the pill: the bot's running and queued tasks stop, like Stop on each. */
export async function cancelRunningBotTasks(
  client: StoppableBotTasks,
  botId: string,
): Promise<number> {
  const tasks = await client.listTasks(botId).catch(() => []);
  const running = tasks.filter((task) => task.status === "running" || task.status === "queued");
  await Promise.all(
    running.map((task) =>
      client.steerTask(botId, task.id, { text: "Stopped by you", cancel: true }).catch(() => null),
    ),
  );
  return running.length;
}

/**
 * Ask the live brain; if its call fails (400/404, a limit, a timeout) ask the same words the
 * old way, silently. A failure to hear the words is not the model's: it is passed on.
 */
export async function askWithLiveFallback<T>(
  live: boolean,
  ask: (live: boolean) => Promise<T>,
  isHearingFailure: (error: unknown) => boolean,
): Promise<{ readonly result: T; readonly live: boolean }> {
  if (!live) return { result: await ask(false), live: false };
  try {
    return { result: await ask(true), live: true };
  } catch (error) {
    if (isHearingFailure(error)) throw error;
    return { result: await ask(false), live: false };
  }
}
