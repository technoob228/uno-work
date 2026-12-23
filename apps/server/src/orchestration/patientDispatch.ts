import { whenWritable } from "../persistence/whenWritable.ts";
import type { OrchestrationEngineShape } from "./Services/OrchestrationEngine.ts";

/**
 * The same engine, for the server's own reactors: `dispatch` waits for a
 * database that cannot write now (whenWritable.ts). Trying again is safe: a
 * command is one transaction, a failed one left nothing behind.
 */
export const patientEngine = (engine: OrchestrationEngineShape): OrchestrationEngineShape => ({
  ...engine,
  // Every read is a subscription of its own: a spread would share one.
  get streamDomainEvents() {
    return engine.streamDomainEvents;
  },
  dispatch: (command, options) => whenWritable(command.type, engine.dispatch(command, options)),
});
