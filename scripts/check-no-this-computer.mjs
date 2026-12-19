#!/usr/bin/env node
// Запрет «этот компьютер» в тексте веб-интерфейса Uno Work.
//
// Решение Миши (14.12.2026, десятый раз): веб — просто фронтенд, он не стоит
// «на» каком-то компьютере. Компьютеры — места, где идёт работа (имя,
// состояние, загрузка). Привязка к машине допустима только в десктопе.
//
// Ищет в apps/web/src (.ts, .tsx; без тестов) фразы, которые может увидеть
// человек: this machine / computer / mac / device (и 's), selected computer /
// machine. Комментарии вырезаются до поиска. Текст, который показывается
// только в десктопе, помечают на той же строке или строкой выше:
//   /* this-computer-ok: desktop only — причина */   (или // this-computer-ok: …)
//
//   node scripts/check-no-this-computer.mjs [папка ...]   (по умолчанию apps/web/src)
//
// Вторая проверка (ночь 18.12: «This machine» в Resources живого веба) — имена.
// Слово в интерфейс может прийти не текстом веба, а данными: сервер или
// десктоп дают компьютеру имя-заглушку («label: "This machine"»), оно
// записывается в реестр аккаунта и потом показывается как имя. Поэтому в
// apps/server/src, apps/desktop/src и packages ищутся присваивания имени
// (label / name / title / displayName) такой заглушке. Старые записи в реестре
// веб прячет сам: machineRows.isGenericMachineLabel.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const SKIP_DIRS = new Set(["node_modules", "dist", "build", "__tests__", "coverage"]);
const EXT = /\.(ts|tsx)$/;
const SKIP_FILE = /\.test\.|\.browser\.tsx$|\.d\.ts$/;
const PHRASE =
  /\b(?:this\s+(?:machine|computer|mac|device)|selected\s+(?:computer|machine))(?:'s)?\b/gi;
const MARKER = /this-computer-ok:?(.*)/;

function walk(dir, out) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (EXT.test(name) && !SKIP_FILE.test(name)) out.push(p);
  }
  return out;
}

// Заменяет комментарии пробелами (переводы строк сохраняются), строки и
// JSX-текст оставляет как есть. Регулярки распознаются эвристически.
function stripComments(src) {
  const out = src.split("");
  const blank = (from, to) => {
    for (let k = from; k < to; k++) if (out[k] !== "\n") out[k] = " ";
  };
  const REGEX_BEFORE = /[(,=:[!&|?{};+\-*%<>~^]$|(?:^|[^\w$])(?:return|typeof|case|in|of)$/;
  const templateDepth = []; // глубина фигурных скобок внутри ${…}
  let i = 0;
  let last = ""; // последний значимый фрагмент кода
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === "/" && d === "/") {
      const end = src.indexOf("\n", i);
      const stop = end === -1 ? n : end;
      blank(i, stop);
      i = stop;
      continue;
    }
    if (c === "/" && d === "*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end === -1 ? n : end + 2;
      blank(i, stop);
      i = stop;
      continue;
    }
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== "\n") j += src[j] === "\\" ? 2 : 1;
      i = j + 1;
      last = "x";
      continue;
    }
    if (c === "`" || (c === "}" && templateDepth.length && templateDepth.at(-1) === 0)) {
      if (c === "}") templateDepth.pop();
      let j = i + 1;
      while (j < n && src[j] !== "`") {
        if (src[j] === "\\") {
          j += 2;
          continue;
        }
        if (src[j] === "$" && src[j + 1] === "{") {
          templateDepth.push(0);
          j += 2;
          break;
        }
        j++;
      }
      if (src[j - 1] === "{" && src[j - 2] === "$") {
        i = j;
        last = "{";
        continue;
      }
      i = j + 1;
      last = "x";
      continue;
    }
    if (c === "/" && REGEX_BEFORE.test(last.trimEnd() || "(")) {
      let j = i + 1;
      let cls = false;
      while (j < n && src[j] !== "\n") {
        if (src[j] === "\\") {
          j += 2;
          continue;
        }
        if (src[j] === "[") cls = true;
        else if (src[j] === "]") cls = false;
        else if (src[j] === "/" && !cls) break;
        j++;
      }
      if (src[j] === "/") {
        i = j + 1;
        last = "x";
        continue;
      }
    }
    if (templateDepth.length) {
      if (c === "{") templateDepth[templateDepth.length - 1]++;
      else if (c === "}") templateDepth[templateDepth.length - 1]--;
    }
    if (!/\s/.test(c)) last = (last + c).slice(-12);
    i++;
  }
  return out.join("");
}

const defaultWebRoot = (() => {
  try {
    return statSync("apps/web2/src").isDirectory() ? "apps/web2/src" : "apps/web/src";
  } catch {
    return "apps/web/src";
  }
})();
const roots = process.argv.slice(2).length ? process.argv.slice(2) : [defaultWebRoot];
const bad = [];
const emptyReason = [];
for (const root of roots) {
  for (const file of walk(root, [])) {
    const text = readFileSync(file, "utf8");
    const lines = text.split("\n");
    const rel = relative(process.cwd(), file);
    lines.forEach((line, i) => {
      const m = MARKER.exec(line);
      if (!m) return;
      const reason = m[1].replace(/\*\/.*$/, "").trim();
      if (!reason) emptyReason.push(`${rel}:${i + 1}`);
    });
    const stripped = stripComments(text);
    const lineStarts = [0];
    for (let k = 0; k < text.length; k++) if (text[k] === "\n") lineStarts.push(k + 1);
    const lineOf = (idx) => {
      let lo = 0;
      let hi = lineStarts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (lineStarts[mid] <= idx) lo = mid;
        else hi = mid - 1;
      }
      return lo;
    };
    for (const m of stripped.matchAll(PHRASE)) {
      const ln = lineOf(m.index);
      if (MARKER.test(lines[ln]) || MARKER.test(lines[ln - 1] ?? "")) continue;
      bad.push(
        `${rel}:${ln + 1}: «${m[0].replace(/\s+/g, " ")}» — ${lines[ln].trim().slice(0, 120)}`,
      );
    }
  }
}

// Имена-заглушки в данных сервера и десктопа (см. шапку).
const NAME_PLACEHOLDER =
  /\b(?:label|name|title|displayName)\s*[:=]\s*["'`]this[\s-]+(?:machine|computer|mac|device)["'`]/gi;
const NAME_ROOTS = process.argv.slice(2).length
  ? []
  : ["apps/server2/src", "apps/desktop/src", "packages"].filter((root) => {
      try {
        return statSync(root).isDirectory();
      } catch {
        return false;
      }
    });
for (const root of NAME_ROOTS) {
  for (const file of walk(root, [])) {
    const text = readFileSync(file, "utf8");
    const lines = text.split("\n");
    const stripped = stripComments(text);
    for (const m of stripped.matchAll(NAME_PLACEHOLDER)) {
      const ln = stripped.slice(0, m.index).split("\n").length - 1;
      if (MARKER.test(lines[ln]) || MARKER.test(lines[ln - 1] ?? "")) continue;
      bad.push(
        `${relative(process.cwd(), file)}:${ln + 1}: имя-заглушка «${m[0]}» — компьютер называется своим именем`,
      );
    }
  }
}

if (bad.length || emptyReason.length) {
  console.error(
    "!! Веб-интерфейс не стоит «на» компьютере (решение Миши 14.12): никаких this machine / this computer / this Mac / this device / selected computer.",
  );
  console.error(
    "   Назови компьютер по имени (это место, где идёт работа) или покажи текст только в десктопе (useComputersLifecycleDesktop / isElectron)",
  );
  console.error("   и пометь /* this-computer-ok: desktop only — причина */.");
  for (const b of bad) console.error("   " + b);
  for (const e of emptyReason) console.error(`   ${e}: маркер this-computer-ok без причины`);
  console.error(`   Нарушений: ${bad.length + emptyReason.length}`);
  process.exit(1);
}
