/**
 * The demo bots' talks with others.
 *
 * @module uno2/botTalksDemo
 */
import type { BotTalk, BotTalkLine, BotTalkPage, BotTalksResponse } from "./types";

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

type Seed = Pick<BotTalk, "id" | "title" | "people" | "direct"> & {
  readonly lines: readonly BotTalkLine[];
};
const TALKS: Readonly<Record<string, readonly Seed[]>> = {
  scout: [
    {
      id: "tg:-1001",
      title: "Bakery team",
      people: ["Nora", "Tom"],
      direct: false,
      lines: [
        { seq: 1, who: "Nora", text: "Is the order form ready for the weekend?", at: ago(190) },
        { seq: 2, who: null, text: "Yes. It takes orders until Friday, 18:00.", at: ago(190) },
        { seq: 3, who: "Tom", text: "Send me the supplier's last email.", at: ago(64) },
        {
          seq: 4,
          who: null,
          text: "Mail isn't open to the team. The owner can forward it to you.",
          at: ago(64),
          note: { kind: "refused", what: "gmail" },
        },
      ],
    },
    {
      id: "tg:77",
      title: "Lena",
      people: ["Lena"],
      direct: true,
      lines: [
        { seq: 5, who: "Lena", text: "When do you open on Sunday?", at: ago(1500) },
        { seq: 6, who: null, text: "At nine. The first bread is out by half past.", at: ago(1500) },
      ],
    },
  ],
};

const shown = ({ lines, ...talk }: Seed): BotTalk => {
  const { who, text, at } = lines.at(-1)!;
  return {
    ...talk,
    place: "telegram",
    last: { who, text, at },
    refused: lines.filter(({ note }) => note?.kind === "refused").length,
  };
};

export function demoTalks(botId: string): BotTalksResponse {
  const talks = TALKS[botId] ?? [];
  return {
    talks: talks.map(shown),
    team: {
      known: talks.length
        ? [
            { id: "telegram:1001", name: "Nora", where: "Bakery team" },
            { id: "telegram:1002", name: "Tom", where: "Bakery team" },
            { id: "telegram:77", name: "Lena", where: "" },
          ]
        : [],
    },
    refused: talks.flatMap((talk) =>
      talk.lines.flatMap((line, index) => {
        const ask = talk.lines[index - 1];
        return line.note?.kind === "refused" && ask
          ? [
              {
                talk_id: talk.id,
                title: talk.title,
                seq: line.seq,
                ask_seq: ask.seq,
                who: ask.who,
                text: ask.text,
                at: line.at,
                what: line.note.what ?? "",
              },
            ]
          : [];
      }),
    ),
  };
}

export function demoTalkPage(
  botId: string,
  talkId: string,
  params?: { readonly limit?: number; readonly before?: number },
): BotTalkPage {
  const talk = (TALKS[botId] ?? []).find(({ id }) => id === talkId);
  if (!talk) throw new Error("HTTP 404");
  const all = talk.lines.filter(({ seq }) => seq < (params?.before ?? Infinity));
  const lines = all.slice(-(params?.limit ?? 50));
  return {
    talk: shown(talk),
    lines,
    more: all.length > lines.length,
    newer: lines.at(-1)?.seq !== talk.lines.at(-1)?.seq,
  };
}
