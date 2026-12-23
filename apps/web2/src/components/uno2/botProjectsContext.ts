/**
 * The projects of the bot whose chat is on screen: a file it names without a
 * project is one of theirs (`components/chat/CloudFileMention`).
 *
 * @module components/uno2/botProjectsContext
 */
import { createContext } from "react";

export const BotProjectsContext = createContext<ReadonlyArray<string>>([]);
