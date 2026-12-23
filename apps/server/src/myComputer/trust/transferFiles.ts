/**
 * The files a curl or wget command sends or writes: `-d @x`, `-F a=@x`, `-T x`,
 * `-o x`, `file:///x`. What each costs is `tiers.ts`'s to say.
 *
 * @module myComputer/trust/transferFiles
 */
import type { Word } from "./shellParse.ts";

/** Short flags with a value: in `-sSo x` the `x` belongs to `-o`. */
const TRANSFER_SHORT: Readonly<Record<string, string>> = {
  curl: "AbcCdDeEFHKmoPQrtTuUwxXyYz",
  wget: "aABDeiIloOPQRtTUwX",
};
/**
 * Flags that name a file: `read` sends it out (or takes orders from it), `write`
 * puts the answer there, `at` reads only what follows an `@` (`-d @x`, `-F a=@x`).
 */
const TRANSFER_FILES: Readonly<Record<string, Readonly<Record<string, "read" | "write" | "at">>>> =
  {
    curl: {
      "-T": "read",
      "--upload-file": "read",
      "-K": "read",
      "--config": "read",
      "--netrc-file": "read",
      "-d": "at",
      "--data": "at",
      "--data-ascii": "at",
      "--data-binary": "at",
      "--data-urlencode": "at",
      "--url-query": "at",
      "--json": "at",
      "-F": "at",
      "--form": "at",
      "-H": "at",
      "--header": "at",
      "--variable": "at",
      "-w": "at",
      "--write-out": "at",
      "-o": "write",
      "--output": "write",
      "--output-dir": "write",
      "-D": "write",
      "--dump-header": "write",
      "-c": "write",
      "--cookie-jar": "write",
      "--trace": "write",
      "--trace-ascii": "write",
      "--stderr": "write",
      "--libcurl": "write",
    },
    wget: {
      "--post-file": "read",
      "--body-file": "read",
      "--config": "read",
      "-i": "read",
      "--input-file": "read",
      "-O": "write",
      "--output-document": "write",
      "-o": "write",
      "--output-file": "write",
      "-a": "write",
      "--append-output": "write",
      "-P": "write",
      "--directory-prefix": "write",
      "--save-cookies": "write",
    },
  };

/** curl takes `{a,b}` in `-T` and `-F`'s `@a,b` as several files. */
const several = (text: string) =>
  text
    .replace(/^\{(.*)\}$/s, "$1")
    .split(",")
    .map((part) => part.replace(/^"(.*)"$/s, "$1"))
    .filter(Boolean);

/** `@x`, `a=@x;type=y;headers=@z`, `a=<x`, `a=@x,y`, `name@x`: the files in such a value. */
function filesAt(flag: string, value: string): ReadonlyArray<string> {
  if (flag === "-F" || flag === "--form") {
    return [...value.matchAll(/=[@<]([^;]*)/g)].flatMap((found) => several(found[1]!));
  }
  if (flag === "--data-urlencode" || flag === "--url-query" || flag === "--variable") {
    const file = /^[^=@]*@(.*)$/s.exec(value)?.[1];
    return file === undefined ? [] : [file];
  }
  return value.startsWith("@") ? [value.slice(1)] : [];
}

/** The name `curl -O` and `wget` give the file: the address's last part. */
const nameOf = (address: string) =>
  address
    .replace(/^\w+:\/\//, "")
    .replace(/[?#].*$/s, "")
    .split("/")
    .slice(1)
    .at(-1) || "index.html";

export interface TransferFile {
  readonly path: Word;
  readonly op: "read" | "write";
}

export function transferFiles(key: string, args: ReadonlyArray<Word>): ReadonlyArray<TransferFile> {
  const flags = TRANSFER_FILES[key]!;
  const short = TRANSFER_SHORT[key]!;
  const out: Array<TransferFile> = [];
  const addresses: Array<Word> = [];
  /** The file is named after the address, in the command's folder. */
  let named =
    key === "wget"
      ? !args.some(({ text }) => /^(-[A-Za-z]*O|--output-document)/.test(text))
      : args.some(({ text }) => text.startsWith("--remote-name"));
  const file = (flag: string, value: Word, text: string) => {
    const kind = flags[flag];
    if (kind === undefined) return;
    for (const path of kind === "at" ? filesAt(flag, text) : several(text)) {
      if (path === "-" || path === "") continue;
      out.push({ path: { ...value, text: path }, op: kind === "write" ? "write" : "read" });
    }
  };
  for (let index = 0; index < args.length; index += 1) {
    const word = args[index]!;
    const text = word.text;
    const local = /^file:(?:\/\/(?:localhost)?)?(\/.*)$/is.exec(text)?.[1];
    if (local !== undefined) {
      out.push({ path: { ...word, text: local }, op: "read" });
      continue;
    }
    if (text.startsWith("--")) {
      const eq = text.indexOf("=");
      const flag = eq < 0 ? text : text.slice(0, eq);
      if (!(flag in flags)) continue;
      if (eq >= 0) file(flag, word, text.slice(eq + 1));
      else if (args[index + 1] !== undefined) {
        index += 1;
        file(flag, args[index]!, args[index]!.text);
      }
      continue;
    }
    if (!text.startsWith("-")) {
      addresses.push(word);
      continue;
    }
    if (key === "curl" && /^-[A-Za-z]*O/.test(text)) named = true;
    const at = [...text].findIndex((letter, place) => place > 0 && short.includes(letter));
    if (at < 0) continue;
    const flag = `-${text[at]!}`;
    if (text.length > at + 1) file(flag, word, text.slice(at + 1));
    else if (args[index + 1] !== undefined) {
      index += 1;
      file(flag, args[index]!, args[index]!.text);
    }
  }
  if (named) {
    for (const word of addresses) {
      out.push({ path: { ...word, text: `./${nameOf(word.text)}` }, op: "write" });
    }
  }
  return out;
}
