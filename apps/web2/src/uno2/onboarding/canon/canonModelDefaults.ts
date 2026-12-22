/**
 * The model each proposed bot starts with on Review (founder, 21.12): the
 * person's own subscription first, Uno AI only when nothing else is
 * connected, and the card shows exactly what Launch applies.
 *
 * The default is resolved once into the bot's `modelPick`, so the card
 * (`withPick(account, "work", pick)`) and the apply path read the same pick:
 * no second rule behind the card. Defaults follow the plans as they load or
 * change; a model the person picked by hand is never moved.
 *
 * @module uno2/onboarding/canon/canonModelDefaults
 */
import {
  type AccountAiPrefs,
  type AiPick,
  DEFAULT_ACCOUNT_AI_PREFS,
  OPUS,
  plansInOrder,
  UNO_SOURCE_KEY,
  type YourAiPlan,
} from "../../aiSetup.logic";
import type { OnboardingReviewSelections } from "../onboardingApply";
import type {
  OnboardingProposalV1,
  OnboardingProposedModelRecommendation,
} from "../onboardingContract";

/**
 * One bot's starting model:
 * 1. the bot's recommendation, when it names one of the person's plans that
 *    can take work now (by its console source id or its key): that plan, on
 *    the recommended model (with its effort) when the plan lists it, else on
 *    the plan's strongest model;
 * 2. else the first plan that can take work, in the account's order
 *    (strongest first by default), on its strongest model;
 * 3. else Opus on Uno AI.
 */
export function defaultBotModelPick(
  rec: Pick<OnboardingProposedModelRecommendation, "work_source_id" | "work_model" | "work_effort">,
  plans: readonly YourAiPlan[],
  prefs: Pick<AccountAiPrefs, "mode" | "prefer"> = DEFAULT_ACCOUNT_AI_PREFS,
): AiPick {
  const order = plansInOrder(plans, prefs);
  const sourceId = rec.work_source_id?.trim();
  const recPlan = sourceId
    ? order.find((plan) => plan.sourceId === sourceId || plan.key === sourceId)
    : undefined;
  if (recPlan) {
    const model = rec.work_model
      ? recPlan.models.find((item) => item.id === rec.work_model)
      : undefined;
    return {
      source: recPlan.key,
      model: (model ?? recPlan.models[0]!).id,
      ...(model && rec.work_effort ? { effort: rec.work_effort } : {}),
    };
  }
  const first = order[0];
  if (first) return { source: first.key, model: first.models[0]!.id };
  return { source: UNO_SOURCE_KEY, model: OPUS.id };
}

const samePick = (a: AiPick, b: AiPick) =>
  a.source === b.source && a.model === b.model && (a.effort ?? null) === (b.effort ?? null);

/**
 * The selections with every bot the person hasn't picked by hand on its
 * default model. Returns the same object when nothing changes (safe to call
 * on every plans update).
 */
export function withDefaultModelPicks(
  selections: OnboardingReviewSelections,
  proposal: Pick<OnboardingProposalV1, "bots">,
  plans: readonly YourAiPlan[],
  handPicked: ReadonlySet<string>,
  prefs: Pick<AccountAiPrefs, "mode" | "prefer"> = DEFAULT_ACCOUNT_AI_PREFS,
): OnboardingReviewSelections {
  let bots: Record<string, OnboardingReviewSelections["bots"][string]> | null = null;
  for (const bot of proposal.bots) {
    const current = selections.bots[bot.temp_id];
    if (!current || handPicked.has(bot.temp_id)) continue;
    const pick = defaultBotModelPick(bot.model_recommendation, plans, prefs);
    if (current.modelPick && samePick(current.modelPick, pick)) continue;
    bots ??= { ...selections.bots };
    bots[bot.temp_id] = { ...current, modelPick: pick };
  }
  return bots ? { ...selections, bots } : selections;
}
