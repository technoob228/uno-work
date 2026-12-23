/**
 * A small explicit-state model checker: every state that any order of events
 * can lead to, once. No sampling, so "holds" means "holds within the bounds".
 *
 * - `invariant` must hold in every state;
 * - a state from which nothing happens by itself any more (`settled`) must be
 *   a good one to end in: that is where "hangs for ever" and "lost without a
 *   word" show;
 * - what happens by itself must come to an end: no loop of such steps.
 */
export interface Step<S> {
  readonly name: string;
  readonly to: S;
  /** From outside (a person, a crash): may happen, nobody can count on it. */
  readonly outside?: boolean;
}

export interface Model<S> {
  readonly start: S;
  readonly steps: (state: S) => ReadonlyArray<Step<S>>;
  /** What is wrong with the state, or null. */
  readonly invariant: (state: S) => string | null;
  /** What is wrong with staying in the state for ever, or null. */
  readonly settled: (state: S) => string | null;
}

export interface Violation {
  readonly what: string;
  /** The shortest way there. */
  readonly trace: ReadonlyArray<string>;
  readonly state: unknown;
}

export interface Exploration {
  readonly states: number;
  readonly settledStates: number;
  readonly violation: Violation | null;
  /** The limit was reached: nothing can be concluded. */
  readonly cut: boolean;
}

export function explore<S>(model: Model<S>, limit = 5_000_000): Exploration {
  const seen = new Map<string, number>();
  const states: S[] = [];
  const cameFrom: number[] = [];
  const cameBy: string[] = [];
  /** Steps that happen by themselves, for the loop check. */
  const own: number[][] = [];
  let settledStates = 0;

  const add = (state: S, from: number, by: string): number => {
    const key = JSON.stringify(state);
    const known = seen.get(key);
    if (known !== undefined) return known;
    const id = states.length;
    seen.set(key, id);
    states.push(state);
    cameFrom.push(from);
    cameBy.push(by);
    return id;
  };
  const traceTo = (id: number): string[] => {
    const names: string[] = [];
    for (let at = id; at > 0; at = cameFrom[at]!) names.push(cameBy[at]!);
    return names.toReversed();
  };
  const found = (what: string, id: number): Exploration => ({
    states: states.length,
    settledStates,
    violation: { what, trace: traceTo(id), state: states[id] },
    cut: false,
  });

  add(model.start, -1, "");
  for (let id = 0; id < states.length; id += 1) {
    if (states.length > limit) {
      return { states: states.length, settledStates, violation: null, cut: true };
    }
    const state = states[id]!;
    const wrong = model.invariant(state);
    if (wrong !== null) return found(wrong, id);
    const next: number[] = [];
    for (const step of model.steps(state)) {
      const to = add(step.to, id, step.name);
      if (step.outside !== true) next.push(to);
    }
    own.push(next);
    if (next.length === 0) {
      settledStates += 1;
      const stuck = model.settled(state);
      if (stuck !== null) return found(stuck, id);
    }
  }

  const loop = findLoop(own);
  return loop === null
    ? { states: states.length, settledStates, violation: null, cut: false }
    : found("it goes round in circles by itself", loop);
}

/** Kahn's algorithm: what is left when nothing has a predecessor any more is a loop. */
function findLoop(edges: ReadonlyArray<ReadonlyArray<number>>): number | null {
  const waiting = new Uint32Array(edges.length);
  for (const next of edges) for (const to of next) waiting[to]! += 1;
  const free: number[] = [];
  for (let id = 0; id < edges.length; id += 1) if (waiting[id] === 0) free.push(id);
  let done = 0;
  for (let id = free.pop(); id !== undefined; id = free.pop()) {
    done += 1;
    for (const to of edges[id]!) {
      waiting[to]! -= 1;
      if (waiting[to] === 0) free.push(to);
    }
  }
  return done === edges.length ? null : waiting.findIndex((count) => count > 0);
}
