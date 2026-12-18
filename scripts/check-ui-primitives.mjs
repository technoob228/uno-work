#!/usr/bin/env node
// Одни примитивы интерфейса (план strategy/uno-2.0/STYLE_UNIFICATION_PLAN.md).
//
// Слова Миши 14.12: «с тех пор как Gemini подключился, стили элементов в Uno
// Work неконсистентны: с одной стороны новое, с другой легаси». Чтобы стили не
// разъехались снова, эта проверка ловит самодельные копии общих примитивов.
//
// Храповик, как scripts/lint-ratchet.mjs: число нарушений по паре «правило +
// файл» записано в scripts/ui-primitives-baseline.json. Расти ему нельзя;
// старые места чинятся постепенно, и запись сама уменьшается при локальном
// запуске (не в CI). Осознанное исключение — пометка в той же строке или
// строкой выше: /* ui-primitives-ok: причина */ (для цвета-категории, например
// палитры лиц ботов, — /* palette-ok: причина */).
//
//   node scripts/check-ui-primitives.mjs            проверить
//   node scripts/check-ui-primitives.mjs --update   переписать запись (после
//                                                   переноса файлов; рост по
//                                                   правилу запись не пропустит)
//   node scripts/check-ui-primitives.mjs --list     показать все места
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const WEB_REL = existsSync(join(ROOT, "apps/web2/src")) ? "apps/web2/src" : "apps/web/src";
const SRC = join(ROOT, WEB_REL);
const BASELINE_PATH = fileURLToPath(new URL("./ui-primitives-baseline.json", import.meta.url));
const update = process.argv.includes("--update");
const list = process.argv.includes("--list");

const SKIP_DIRS = new Set(["node_modules", "dist", "__snapshots__", "__mocks__"]);
const SKIP_FILE = /\.(test|spec|browser)\.[jt]sx?$|\.d\.ts$|\.stories\.tsx$/;
const OK = /ui-primitives-ok/;
const PALETTE_OK = /palette-ok/;

// Где живут сами примитивы: им можно то, что запрещено остальным.
const PRIMITIVE_HOMES = [
  /^components\/ui\//,
  /^components\/uno2\/uno2Layout\.tsx$/,
  /^blocks\/sidebarRow\.ts$/,
  /^components\/uno2\/unifiedSettingsLayout\.tsx$/, // SegmentedTabs
];
const isHome = (file) => PRIMITIVE_HOMES.some((re) => re.test(file));
// Код 2.0 и настроек: тут акцент обязан идти через primary.
const ACCENT_SCOPE = /^(components\/uno2|blocks|components\/settings)\//;

const RULES = {
  "native-select":
    "нативный <select> со стрелкой браузера → используй Select из components/ui/select",
  "custom-button":
    "самодельная кнопка со своей высотой, скруглением и фоном/рамкой → используй <Button variant=…> из components/ui/button (в 2.0 — PrimaryButton / QuietButton / TextAction из uno2Layout)",
  "mono-primary":
    "чёрно-белая основная кнопка (bg-foreground + text-background) → основная кнопка — PrimaryButton / <Button> (bg-primary, цвет акцента)",
  "switch-recolor":
    "перекраска тумблера → Switch из components/ui/switch уже красится акцентом, класс цвета не нужен",
  "hardcoded-accent":
    "зашитый indigo/violet/purple/blue/sky не следует за выбранным акцентом → акцент — это primary (bg-primary, text-primary, ring-ring); цвет-категорию пометь /* palette-ok: причина */",
  "px-font-size":
    "размер шрифта в пикселях не растёт с настройкой Text size → text-3xs (10px) / text-2xs (11px) / text-xs / text-sm / text-base; для 13px — text-[0.8125rem]",
  "section-copy":
    "копия контейнера секции (rounded-xl/2xl + border + bg-card + divide-y) → используй Uno2Section (или SettingsSection) из uno2Layout / settingsLayout",
};

function walk(dir, out) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(tsx|ts)$/.test(name) && !SKIP_FILE.test(name)) out.push(p);
  }
  return out;
}

/** Opening JSX tags: name, text of the tag, start offset. Skips TS generics poorly but safely. */
function openingTags(text) {
  const tags = [];
  const re = /<([A-Za-z][\w.]*)(?=[\s/>])/g;
  let m;
  while ((m = re.exec(text))) {
    const start = m.index;
    let i = re.lastIndex;
    let depth = 0;
    let quote = null;
    for (; i < text.length; i += 1) {
      const c = text[i];
      if (quote) {
        if (c === "\\") i += 1;
        else if (c === quote) quote = null;
        continue;
      }
      if (c === '"' || c === "'" || c === "`") quote = c;
      else if (c === "{") depth += 1;
      else if (c === "}") depth -= 1;
      else if (c === ">" && depth === 0) break;
      if (depth < 0 || i - start > 6000) break;
    }
    if (depth < 0) continue;
    tags.push({ name: m[1], body: text.slice(start, i + 1), start });
  }
  return tags;
}

/** All class-like tokens from string literals inside a tag, with variant prefixes stripped off. */
function classTokens(body) {
  const tokens = [];
  for (const lit of body.matchAll(/"([^"]*)"|'([^']*)'|`([^`]*)`/g)) {
    const s = lit[1] ?? lit[2] ?? lit[3] ?? "";
    for (const raw of s.split(/\s+/)) if (raw) tokens.push(raw);
  }
  return tokens;
}
const base = (tokens) => tokens.filter((t) => !t.includes(":"));

const lineOf = (text, offset) => text.slice(0, offset).split("\n").length;
function marked(lines, line, re) {
  return re.test(lines[line - 1] ?? "") || re.test(lines[line - 2] ?? "");
}

const current = {};
const locations = {};
function report(rule, file, line, snippet) {
  current[rule] ??= {};
  current[rule][file] = (current[rule][file] ?? 0) + 1;
  (locations[`${rule}\n${file}`] ??= []).push(`${file}:${line}: ${snippet}`);
}

for (const path of walk(SRC, [])) {
  const file = relative(SRC, path);
  const text = readFileSync(path, "utf8");
  const lines = text.split("\n");
  const home = isHome(file);

  // Line rules.
  lines.forEach((lineText, i) => {
    const line = i + 1;
    if (marked(lines, line, OK)) return;
    const snippet = lineText.trim().slice(0, 140);
    if (/\btext-\[\d+(?:\.\d+)?px\]/.test(lineText)) {
      const count = lineText.match(/\btext-\[\d+(?:\.\d+)?px\]/g).length;
      for (let k = 0; k < count; k += 1) report("px-font-size", file, line, snippet);
    }
    if (
      ACCENT_SCOPE.test(file) &&
      !marked(lines, line, PALETTE_OK) &&
      /(?:^|[\s"'`:])(?:bg|text|border|ring|from|via|to|fill|stroke|outline|divide|shadow)-(?:indigo|violet|purple|blue|sky)-\d{2,3}\b/.test(
        lineText,
      )
    ) {
      report("hardcoded-accent", file, line, snippet);
    }
  });

  if (!file.endsWith(".tsx")) continue;

  // Tag rules.
  for (const tag of openingTags(text)) {
    const line = lineOf(text, tag.start);
    const tagLines = tag.body.split("\n").length;
    let skip = false;
    for (let k = line; k < line + tagLines; k += 1) if (marked(lines, k, OK)) skip = true;
    if (skip) continue;
    const snippet = tag.body.replace(/\s+/g, " ").slice(0, 140);
    const tokens = classTokens(tag.body);
    const plain = base(tokens);
    // Segments, chips, tabs and nav rows are other primitives (SegmentedTabs,
    // Chip, sidebarRow), not buttons: the button rules leave them alone.
    const toggleOrRow =
      /\brole=["{](?:"|`)?(?:tab|radio|option|menuitem\w*|switch|checkbox)\b/.test(tag.body) ||
      /\baria-(?:pressed|selected|checked|current)=/.test(tag.body) ||
      plain.includes("w-full");

    if (tag.name === "select" && !home) report("native-select", file, line, snippet);

    if (tag.name === "button" && !home && !toggleOrRow) {
      const h = plain.some((t) => /^h-(?:\d|\[)/.test(t));
      const r = plain.some((t) => /^rounded(?:-|$)/.test(t));
      const fill = plain.some((t) => /^bg-(?!transparent$)/.test(t) || t === "border");
      if (h && r && fill) report("custom-button", file, line, snippet);
    }

    if (
      (tag.name === "button" || tag.name === "Button") &&
      !toggleOrRow &&
      plain.includes("bg-foreground") &&
      plain.includes("text-background")
    ) {
      report("mono-primary", file, line, snippet);
    }

    if (
      tag.name === "Switch" &&
      (tokens.some((t) => /(?:^|:)data-checked:bg-/.test(t) || t.startsWith("data-checked:bg-")) ||
        /\bCALM_SWITCH_CLASS\b/.test(tag.body))
    ) {
      report("switch-recolor", file, line, snippet);
    }

    if (
      !home &&
      plain.some((t) => /^rounded-(?:xl|2xl)$/.test(t)) &&
      plain.includes("border") &&
      plain.includes("bg-card") &&
      plain.includes("divide-y")
    ) {
      report("section-copy", file, line, snippet);
    }
  }
}

const total = (counts) =>
  Object.values(counts ?? {}).reduce(
    (sum, files) => sum + Object.values(files).reduce((a, b) => a + b, 0),
    0,
  );
const sorted = (counts) =>
  Object.fromEntries(
    Object.keys(RULES)
      .filter((rule) => counts[rule])
      .map((rule) => [
        rule,
        Object.fromEntries(Object.entries(counts[rule]).toSorted(([a], [b]) => a.localeCompare(b))),
      ]),
  );
const save = (counts) =>
  writeFileSync(BASELINE_PATH, JSON.stringify(sorted(counts), null, 2) + "\n");
const summary = (counts) =>
  Object.keys(RULES)
    .map((rule) => `${rule} ${total({ [rule]: counts[rule] ?? {} })}`)
    .join(", ");

if (list) {
  for (const rule of Object.keys(RULES)) {
    for (const [key, where] of Object.entries(locations)) {
      if (!key.startsWith(`${rule}\n`)) continue;
      for (const w of where) console.log(`${rule}  ${w}`);
    }
  }
  console.log(`ui-primitives: ${summary(current)}`);
  process.exit(0);
}

const baseline = existsSync(BASELINE_PATH) ? JSON.parse(readFileSync(BASELINE_PATH, "utf8")) : null;

if (update) {
  if (baseline) {
    const grown = Object.keys(RULES).filter(
      (rule) => total({ r: current[rule] ?? {} }) > total({ r: baseline[rule] ?? {} }),
    );
    if (grown.length > 0) {
      console.error(
        `!! нарушений по правилам ${grown.join(", ")} стало больше, чем в записи: растить её нельзя. Почини новые (node scripts/check-ui-primitives.mjs покажет какие).`,
      );
      process.exit(1);
    }
  }
  save(current);
  console.log(`ui-primitives: запись обновлена (${summary(current)})`);
  process.exit(0);
}

if (baseline === null) {
  console.error(
    "!! нет scripts/ui-primitives-baseline.json: создай её командой node scripts/check-ui-primitives.mjs --update",
  );
  process.exit(1);
}

const added = [];
for (const [rule, files] of Object.entries(current)) {
  for (const [file, count] of Object.entries(files)) {
    const allowed = baseline[rule]?.[file] ?? 0;
    if (count > allowed) added.push({ rule, file, count, allowed });
  }
}

if (added.length > 0) {
  console.error(
    "!! Новые самодельные копии общих примитивов интерфейса. Старые чинить не обязательно, новые добавлять нельзя:",
  );
  for (const { rule, file, count, allowed } of added) {
    console.error(`\n   ${rule} в ${WEB_REL}/${file}: стало ${count}, было ${allowed}`);
    console.error(`   Что вместо: ${RULES[rule]}`);
    for (const where of locations[`${rule}\n${file}`]) console.error(`     ${where}`);
  }
  console.error(
    "\n   Почини эти места. Осознанное исключение — /* ui-primitives-ok: причина */ в той же строке. Файл только переехал: node scripts/check-ui-primitives.mjs --update.",
  );
  process.exit(1);
}

const before = total(baseline);
const now = total(current);
if (now < before && !process.env.CI) {
  // Shrink only: never let a file's allowance grow through the auto-save.
  const shrunk = {};
  for (const [rule, files] of Object.entries(current)) {
    for (const [file, count] of Object.entries(files)) {
      (shrunk[rule] ??= {})[file] = Math.min(count, baseline[rule]?.[file] ?? count);
    }
  }
  save(shrunk);
  console.log(
    `ui-primitives: нарушений стало меньше (${before} → ${now}), scripts/ui-primitives-baseline.json обновлена: закоммить её`,
  );
} else {
  console.log(`ui-primitives: новых нет (старых ${now}: ${summary(current)})`);
}
