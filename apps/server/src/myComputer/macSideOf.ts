/**
 * The person's switch and the log on their computer (chatRequests/macSide.ts),
 * read and written through the helper: for chats' tools and for bots.
 *
 * @module myComputer/macSideOf
 */
import { makeMacSide, type MacSide } from "../chatRequests/macSide.ts";
import type { MyComputerShape } from "./MyComputerService.ts";
import { MyComputerFailure } from "./myComputerCore.ts";

/**
 * The switch and the log on the person's computer, one per daemon (its
 * reading of the switch is cached a few seconds per computer).
 */
const macSides = new WeakMap<object, MacSide>();
export function macSideOf(api: Pick<MyComputerShape, "core">): MacSide {
  const known = macSides.get(api.core);
  if (known !== undefined) return known;
  const made = makeMacSide({
    read: async (computerId, filePath) => {
      try {
        const read = await api.core.read({
          computerId,
          path: filePath,
          maxBytes: 64 * 1024,
          quiet: true,
        });
        return read.data.toString("utf8");
      } catch (cause) {
        // The helper's "no such file" (`not_found`): no Uno Work there. Any
        // other failure can't tell, so the call is refused (gate.ts).
        if (
          cause instanceof MyComputerFailure &&
          cause.kind === "remote" &&
          /No such file/i.test(cause.message)
        ) {
          return null;
        }
        throw cause;
      }
    },
    append: async (computerId, filePath, text) => {
      await api.core.write({
        computerId,
        path: filePath,
        data: Buffer.from(text, "utf8"),
        append: true,
        mkdirs: true,
        quiet: true,
      });
    },
  });
  macSides.set(api.core, made);
  return made;
}
