/**
 * Модель правой панели: в каких бакетах лежат вкладки и как выглядит панель в
 * каждом контексте. Чистые функции `(states, …) → states` — их зовёт
 * `PreviewPaneContext` и проверяют юнит-тесты.
 *
 * Правила (02.10, Миша: «что агент открыл в чате — живёт в этом чате»):
 *
 * 1. Вид панели (открыта ли, активная вкладка, фокус, ширина, бейдж) — у
 *    каждого чата свой: он лежит в бакете `chat:<threadId>`. Вне чата вид
 *    держит глобальный бакет, и видны там только вкладки «везде».
 * 2. Чат, где панель ещё ни разу не трогали, наследует «открыто» у
 *    закреплённых везде вкладок — если они есть и показаны. Иначе панель
 *    закрыта.
 * 3. Человек закрыл панель в чате → агент её больше не распахивает: вкладка
 *    добавляется, на кнопке панели в шапке чата загорается бейдж. Открыл
 *    человек — бейдж гаснет, агент снова может показывать.
 * 4. Панель «ходит за тобой» (Миша 18.10, `carryPanelOnChatSwitch`): открытая
 *    или закрытая человеком панель с вкладкой проекта переходит в другие чаты
 *    проекта, с вкладкой «везде» — в любые чаты; свежая вкладка агента чата,
 *    куда пришёл, важнее.
 */

import {
  chatScopeKey,
  GLOBAL_SCOPE_KEY,
  scopeKeyForTarget,
  scopeOfKey,
  viewScopeKey,
  visibleScopeKeys,
  type PreviewTabScope,
  type PreviewTabTarget,
} from "./previewTabScopes";
// Только типы: значения из PreviewPaneContext здесь импортировать нельзя —
// контекст сам импортирует этот модуль.
import type { BrowserContext, PreviewFile } from "./PreviewPaneContext";

/** Кто открывает вкладку: человек — всегда показываем; агент — если панель не закрыта человеком. */
export type PanelOpenSource = "person" | "agent";

/**
 * Бакет одного уровня (`previewTabScopes`): вкладки уровня плюс, для бакетов
 * вида (`viewScopeKey` — чат или глобальный), состояние панели этого контекста.
 */
export interface PreviewBucketState {
  open: boolean;
  previewLayoutMode: "sidebar" | "focus";
  files: ReadonlyArray<PreviewFile>;
  activeFileId: string | null;
  browserOpen: boolean;
  browserContext: BrowserContext;
  editingFileId: string | null;
  /** Файлы, показанные как исходный код вместо превью (для DUAL_VIEW_KINDS). */
  sourceViewFileIds: ReadonlyArray<string>;
  /** Панель в этом контексте уже открывали/закрывали — `open` действует сам, без наследования. */
  viewTouched: boolean;
  /** Человек закрыл панель здесь: агент вкладки добавляет, но панель не распахивает. */
  dismissed: boolean;
  /** Сколько вкладок агент добавил, пока панель была закрыта человеком (бейдж в шапке). */
  unseen: number;
  /** Ширина панели в этом контексте; null — общая ширина по умолчанию. */
  width: number | null;
  /**
   * Вкладка, которую агент этого чата показал последней и человек ещё не
   * видел, уходя из чата; null — нет. При входе в чат она важнее панели,
   * пришедшей за человеком из другого чата.
   */
  agentNews: string | null;
}

export const EMPTY_BROWSER_CONTEXT: BrowserContext = { environmentId: null, startPath: null };

export const DEFAULT_PREVIEW_BUCKET_STATE: PreviewBucketState = {
  open: false,
  previewLayoutMode: "sidebar",
  files: [],
  activeFileId: null,
  browserOpen: false,
  browserContext: EMPTY_BROWSER_CONTEXT,
  editingFileId: null,
  sourceViewFileIds: [],
  viewTouched: false,
  dismissed: false,
  unseen: 0,
  width: null,
  agentNews: null,
};

export type PreviewStates = Readonly<Record<string, PreviewBucketState>>;

export function getPreviewBucketState(states: PreviewStates, key: string): PreviewBucketState {
  return states[key] ?? DEFAULT_PREVIEW_BUCKET_STATE;
}

export function applyPreviewBucketPatch(
  states: PreviewStates,
  key: string,
  patch: Partial<PreviewBucketState>,
): Record<string, PreviewBucketState> {
  const current = getPreviewBucketState(states, key);
  return {
    ...states,
    [key]: { ...current, ...patch },
  };
}

/**
 * Бакет, в котором лежит вкладка. `preferredKeys` (обычно — видимые сейчас
 * бакеты) просматриваются первыми: один и тот же файл может быть открыт в
 * бакетах двух разных чатов, и закрывать/переносить надо ту копию, которую
 * пользователь видит, а не чужую. null — такой вкладки нет нигде.
 */
export function findTabScopeKey(
  states: PreviewStates,
  id: string,
  preferredKeys: ReadonlyArray<string> = [],
): string | null {
  for (const scopeKey of preferredKeys) {
    if (states[scopeKey]?.files.some((file) => file.id === id)) return scopeKey;
  }
  for (const [scopeKey, bucket] of Object.entries(states)) {
    if (bucket.files.some((file) => file.id === id)) return scopeKey;
  }
  return null;
}

/** Видимые вкладки в порядке отображения плюс карта «вкладка → уровень». */
export function collectVisibleTabs(
  states: PreviewStates,
  target: PreviewTabTarget,
): {
  readonly files: ReadonlyArray<PreviewFile>;
  readonly tabScopeById: Readonly<Record<string, PreviewTabScope>>;
} {
  const files: PreviewFile[] = [];
  const tabScopeById: Record<string, PreviewTabScope> = {};
  for (const scopeKey of visibleScopeKeys(target)) {
    const bucket = states[scopeKey];
    if (!bucket) continue;
    const scope = scopeOfKey(scopeKey);
    for (const file of bucket.files) {
      files.push(file);
      tabScopeById[file.id] = scope;
    }
  }
  return { files, tabScopeById };
}

/** Закреплённые везде вкладки показаны (вне чата и в «нетронутых» чатах). */
function pinnedPanelShown(states: PreviewStates): boolean {
  const global = getPreviewBucketState(states, GLOBAL_SCOPE_KEY);
  return global.open && global.files.length > 0;
}

/**
 * Открыта ли панель в контексте — с учётом наследования: чат, где панель не
 * трогали, показывает её, только если показаны закреплённые везде вкладки.
 */
export function isPanelOpen(states: PreviewStates, target: PreviewTabTarget): boolean {
  const viewKey = viewScopeKey(target);
  const view = getPreviewBucketState(states, viewKey);
  if (viewKey !== GLOBAL_SCOPE_KEY && !view.viewTouched) return pinnedPanelShown(states);
  return view.open;
}

/** Состояние вида контекста — то, что видит человек сейчас. */
export function resolvePanelView(
  states: PreviewStates,
  target: PreviewTabTarget,
): {
  readonly view: PreviewBucketState;
  readonly open: boolean;
  readonly files: ReadonlyArray<PreviewFile>;
  readonly tabScopeById: Readonly<Record<string, PreviewTabScope>>;
  /** Панель реально на экране: открыта и есть что показать. */
  readonly visible: boolean;
} {
  const view = getPreviewBucketState(states, viewScopeKey(target));
  const open = isPanelOpen(states, target);
  const { files, tabScopeById } = collectVisibleTabs(states, target);
  return { view, open, files, tabScopeById, visible: open && files.length > 0 };
}

function patchView(
  states: PreviewStates,
  viewKey: string,
  update: (view: PreviewBucketState) => PreviewBucketState,
): PreviewStates {
  const current = getPreviewBucketState(states, viewKey);
  const next = update(current);
  return next === current ? states : { ...states, [viewKey]: next };
}

function shownView(view: PreviewBucketState, activeFileId: string | null): PreviewBucketState {
  return {
    ...view,
    open: true,
    viewTouched: true,
    dismissed: false,
    unseen: 0,
    activeFileId: activeFileId ?? view.activeFileId,
  };
}

/**
 * Показать вкладку `id` (она уже лежит в `landedKey`) в виде контекста
 * `viewKey`. Агент в панель, закрытую человеком, не врывается: вкладка станет
 * активной, когда человек откроет панель, а пока — бейдж.
 */
function revealInView(
  states: PreviewStates,
  viewKey: string,
  id: string,
  source: PanelOpenSource,
  options: OpenTabOptions = {},
): PreviewStates {
  // On a phone the agent doesn't pop a closed panel over the chat (agent flow
  // 25.10: a 390 px chat squeezed into one letter per line); the tab waits
  // behind the chip above the composer. An open panel just switches tabs.
  const shownNow =
    viewKey === GLOBAL_SCOPE_KEY || getPreviewBucketState(states, viewKey).viewTouched
      ? getPreviewBucketState(states, viewKey).open
      : pinnedPanelShown(states);
  const holdClosed = options.holdAgentOpens === true && !shownNow;
  return patchView(states, viewKey, (view) => {
    const news = source === "agent" ? id : view.agentNews;
    if (source === "agent" && (view.dismissed || holdClosed)) {
      return {
        ...view,
        viewTouched: true,
        // Held on a phone: the panel stays closed (an untouched chat would
        // otherwise inherit the pinned panel's "open").
        ...(holdClosed ? { open: false } : {}),
        activeFileId: id,
        unseen: view.unseen + 1,
        agentNews: news,
      };
    }
    return { ...shownView(view, id), agentNews: news };
  });
}

function revealTab(
  states: PreviewStates,
  target: PreviewTabTarget,
  landedKey: string,
  id: string,
  source: PanelOpenSource,
  options: OpenTabOptions = {},
): PreviewStates {
  let next = states;
  const viewKey = viewScopeKey(target);
  // Вкладка, невидимая из вида цели (легаси-агент без треда положил её в
  // проект), вид не трогает: иначе вне чата «открылась» бы пустая панель.
  if (visibleScopeKeys(target).includes(landedKey)) {
    next = revealInView(next, viewKey, id, source, options);
  }
  // Закреплённая везде вкладка показывается и вне чатов.
  if (landedKey === GLOBAL_SCOPE_KEY && viewKey !== GLOBAL_SCOPE_KEY) {
    next = revealInView(next, GLOBAL_SCOPE_KEY, id, source, options);
  }
  return next;
}

/** Как открывать вкладки (флаги Labs). */
export interface OpenTabOptions {
  /**
   * Помечать вкладки, открытые агентом (`openedBy: "agent"`, значок в ряду
   * вкладок, флаг `panelTabGroups`). Без флага — как в 0.0.137, без пометки.
   * Пометка живёт только в памяти: `previewTabPersistence` её не сохраняет.
   */
  readonly markAgentTabs?: boolean;
  /**
   * A phone-width screen (`useIsMobile`): what the agent opens doesn't open a
   * closed panel — the tab is added, the badge and the chip above the
   * composer offer it. The person's own opens show as always.
   */
  readonly holdAgentOpens?: boolean;
}

/**
 * Положить вкладку в бакет её уровня и показать в виде цели. Уже открытая
 * вкладка (тот же id на любом видимом уровне) не дублируется.
 */
export function openTab(
  states: PreviewStates,
  target: PreviewTabTarget,
  scope: PreviewTabScope,
  file: PreviewFile,
  source: PanelOpenSource,
  options: OpenTabOptions = {},
): PreviewStates {
  const existingKey = visibleScopeKeys(target).find((scopeKey) =>
    (states[scopeKey]?.files ?? []).some((candidate) => candidate.id === file.id),
  );
  if (existingKey) {
    // A bot doc the bot just changed: the open tab shows the new version —
    // unless the person is editing it right now (their draft wins).
    const editing = getPreviewBucketState(states, viewScopeKey(target)).editingFileId === file.id;
    const refreshed =
      file.botDoc && !editing ? refreshTab(states, existingKey, file.id, file) : states;
    return revealTab(refreshed, target, existingKey, file.id, source, options);
  }
  const bucketKey = scopeKeyForTarget(target, scope);
  const bucket = getPreviewBucketState(states, bucketKey);
  // What the agent opened carries a small mark in the tab row (w0138 p4).
  const tab: PreviewFile =
    options.markAgentTabs === true && source === "agent" ? { ...file, openedBy: "agent" } : file;
  const next = { ...states, [bucketKey]: { ...bucket, files: [...bucket.files, tab] } };
  return revealTab(next, target, bucketKey, file.id, source, options);
}

/** Name, content and bot-doc metadata of an open tab replaced by `file`'s. */
function refreshTab(
  states: PreviewStates,
  scopeKey: string,
  id: string,
  file: PreviewFile,
): PreviewStates {
  return replaceTab(states, scopeKey, id, (existing) => ({
    ...existing,
    name: file.name,
    content: file.content,
    ...(file.botDoc ? { botDoc: file.botDoc } : {}),
  }));
}

function replaceTab(
  states: PreviewStates,
  scopeKey: string,
  id: string,
  updater: (file: PreviewFile) => PreviewFile,
): PreviewStates {
  const bucket = getPreviewBucketState(states, scopeKey);
  const index = bucket.files.findIndex((candidate) => candidate.id === id);
  if (index === -1) return states;
  const current = bucket.files[index]!;
  const updated = updater(current);
  if (updated === current) return states;
  const files = [...bucket.files.slice(0, index), updated, ...bucket.files.slice(index + 1)];
  return { ...states, [scopeKey]: { ...bucket, files } };
}

/**
 * Update a tab in place wherever it lives (a saved bot doc: new content and
 * version). Visible levels of `target` first; nothing to do when it is gone.
 */
export function updateTab(
  states: PreviewStates,
  target: PreviewTabTarget,
  id: string,
  updater: (file: PreviewFile) => PreviewFile,
): PreviewStates {
  const scopeKey = findTabScopeKey(states, id, visibleScopeKeys(target));
  return scopeKey ? replaceTab(states, scopeKey, id, updater) : states;
}

/**
 * Браузерная вкладка с URL: уже открытая с тем же адресом на видимом уровне
 * получает фокус, иначе добавляется `makeTab()` (id выдаёт вызывающий).
 */
export function openBrowserTab(
  states: PreviewStates,
  target: PreviewTabTarget,
  scope: PreviewTabScope,
  url: string,
  makeTab: () => PreviewFile,
  source: PanelOpenSource,
  options: OpenTabOptions = {},
): PreviewStates {
  if (url) {
    for (const scopeKey of visibleScopeKeys(target)) {
      const existing = (states[scopeKey]?.files ?? []).find(
        (file) => file.kind === "browser" && file.url === url,
      );
      if (existing) return revealTab(states, target, scopeKey, existing.id, source, options);
    }
  }
  return openTab(states, target, scope, makeTab(), source, options);
}

/** Человек открыл/закрыл панель в контексте цели. */
export function setPanelOpen(
  states: PreviewStates,
  target: PreviewTabTarget,
  open: boolean,
): PreviewStates {
  return patchView(states, viewScopeKey(target), (view) => {
    if (open) return shownView(view, null);
    if (view.viewTouched && !view.open && view.dismissed && view.previewLayoutMode === "sidebar") {
      return view;
    }
    // Closing the panel also ends its full screen (P1, 28.10): the chat must not
    // stay folded into the full-screen dock over a panel that is gone, and the
    // next open lands beside the chat.
    return {
      ...view,
      open: false,
      viewTouched: true,
      dismissed: true,
      previewLayoutMode: "sidebar",
    };
  });
}

/**
 * The layout the screen actually shows: "focus" (a tab over the whole window,
 * the chat folded into the dock) only while the panel is on screen, and never
 * on a phone, where the panel is a sheet. A stored "focus" with the panel
 * closed must not keep the chat without its header and with the dock (P1, 28.10).
 */
export function effectivePreviewLayoutMode(input: {
  readonly stored: PreviewBucketState["previewLayoutMode"];
  readonly panelShown: boolean;
  readonly panelIsSheet: boolean;
}): PreviewBucketState["previewLayoutMode"] {
  return input.stored === "focus" && input.panelShown && !input.panelIsSheet ? "focus" : "sidebar";
}

/** The person waved away "the agent opened X" (the phone chip): the badge goes, the tab stays. */
export function clearPanelNews(states: PreviewStates, target: PreviewTabTarget): PreviewStates {
  return patchView(states, viewScopeKey(target), (view) =>
    view.unseen === 0 ? view : { ...view, unseen: 0 },
  );
}

export function togglePanelOpen(states: PreviewStates, target: PreviewTabTarget): PreviewStates {
  return setPanelOpen(states, target, !isPanelOpen(states, target));
}

/** Поменять поля вида контекста (активная вкладка, фокус, ширина…), не трогая «открыто». */
export function updatePanelView(
  states: PreviewStates,
  target: PreviewTabTarget,
  update: (view: PreviewBucketState) => PreviewBucketState,
): PreviewStates {
  return patchView(states, viewScopeKey(target), update);
}

/**
 * Перенос вкладки между уровнями (выбор человека): id сохраняется, поэтому у
 * браузерной вкладки не перезагружается страница. Закреплённая «везде»
 * вкладка сразу видна и вне чатов.
 */
export function moveTabScope(
  states: PreviewStates,
  target: PreviewTabTarget,
  id: string,
  scope: PreviewTabScope,
  /** Put it before this tab of the group (dragged like in Chrome); null/absent — at the end. */
  beforeId: string | null = null,
): PreviewStates {
  const fromKey = findTabScopeKey(states, id, visibleScopeKeys(target));
  if (!fromKey) return states;
  const toKey = scopeKeyForTarget(target, scope);
  const from = getPreviewBucketState(states, fromKey);
  const tab = from.files.find((file) => file.id === id);
  if (!tab || beforeId === id) return states;
  let next: PreviewStates = {
    ...states,
    [fromKey]: { ...from, files: from.files.filter((file) => file.id !== id) },
  };
  const to = getPreviewBucketState(next, toKey);
  const at = beforeId === null ? -1 : to.files.findIndex((file) => file.id === beforeId);
  const files =
    at === -1 ? [...to.files, tab] : [...to.files.slice(0, at), tab, ...to.files.slice(at)];
  if (fromKey === toKey) {
    // Same group: only the order changes — or nothing, when it lands where it was.
    if (files.every((file, index) => file.id === from.files[index]?.id)) return states;
    return { ...next, [toKey]: { ...to, files } };
  }
  next = { ...next, [toKey]: { ...to, files } };
  return revealTab(next, target, toKey, id, "person");
}

/**
 * Чат закончен (Done, архив, удалён): всё, что жило в нём, — вкладки и вид
 * панели — уходит целиком (08.10, Миша: «чтобы у меня 100 чатов Done не висело
 * с открытыми вкладками»). Вкладки проекта и «везде» — не чата, их не трогаем.
 * Вернули чат из Done/архива — панель в нём начинается с чистого листа.
 *
 * `dropped` — вкладки, которых после чистки не осталось нигде (у них можно
 * освободить blob-URL и забыть прокрутку); копия того же файла в другом чате
 * живёт дальше.
 */
export function dropChatBuckets(
  states: PreviewStates,
  threadIds: ReadonlyArray<string>,
): { readonly states: PreviewStates; readonly dropped: ReadonlyArray<PreviewFile> } {
  const keys = new Set(threadIds.map(chatScopeKey));
  if (!Object.keys(states).some((key) => keys.has(key))) return { states, dropped: [] };
  const next: Record<string, PreviewBucketState> = {};
  const removed: PreviewFile[] = [];
  for (const [key, bucket] of Object.entries(states)) {
    if (keys.has(key)) removed.push(...bucket.files);
    else next[key] = bucket;
  }
  const remainingIds = new Set(
    Object.values(next).flatMap((bucket) => bucket.files.map((f) => f.id)),
  );
  const dropped = removed.filter((file) => !remainingIds.has(file.id));
  return { states: next, dropped };
}

/**
 * Закрыть вкладку (видимую копию, если она есть в нескольких бакетах) и
 * почистить вид контекста: активная вкладка, редактирование, режим исходника.
 */
export function closeTab(
  states: PreviewStates,
  target: PreviewTabTarget,
  id: string,
): { readonly states: PreviewStates; readonly closed: PreviewFile | null } {
  const scopeKey = findTabScopeKey(states, id, visibleScopeKeys(target));
  if (!scopeKey) return { states, closed: null };
  const bucket = getPreviewBucketState(states, scopeKey);
  const closed = bucket.files.find((file) => file.id === id) ?? null;
  if (!closed) return { states, closed: null };
  let next: PreviewStates = {
    ...states,
    [scopeKey]: { ...bucket, files: bucket.files.filter((file) => file.id !== id) },
  };
  const remaining = collectVisibleTabs(next, target).files;
  next = updatePanelView(next, target, (view) => ({
    ...view,
    activeFileId: view.activeFileId === id ? (remaining[0]?.id ?? null) : view.activeFileId,
    editingFileId: view.editingFileId === id ? null : view.editingFileId,
    sourceViewFileIds: view.sourceViewFileIds.filter((existing) => existing !== id),
  }));
  return { states: next, closed };
}

/**
 * Переход из чата `from` в чат `to` (Миша 18.10: панель «ходит за тобой»).
 * Состояние панели помнится на уровне самой широкой вкладки, которую человек
 * смотрел:
 *
 * 1. Смотрел вкладку проекта (в другой чат того же проекта) или «везде» (в
 *    любой чат), панель открыта → в `to` панель открыта с этой вкладкой, даже
 *    если там её закрывали.
 * 2. Закрыл панель сам с такой вкладкой → в `to` она тоже закрыта.
 * 3. Агент чата `to` показал вкладку, пока человек был не там → `to`
 *    открывается с ней: свежий результат важнее пришедшего «закрыто».
 * 4. Смотрел вкладку только своего чата → у `to` его собственная панель;
 *    открыта, а своих вкладок нет → вкладка проекта, иначе «везде», иначе
 *    закрыта.
 * 5. Ушёл в другой проект от вкладки проекта → она остаётся там; панель была
 *    открыта и есть вкладка «везде» → показать её, иначе панель `to`.
 *
 * Уходя, человек видел всё, что агент показал в `from`: его новости гаснут.
 */
export function carryPanelOnChatSwitch(
  states: PreviewStates,
  from: PreviewTabTarget,
  to: PreviewTabTarget,
): PreviewStates {
  if (!from.threadId || !to.threadId || from.threadId === to.threadId) return states;
  const fromKey = chatScopeKey(from.threadId);
  const toKey = chatScopeKey(to.threadId);
  const fromView = getPreviewBucketState(states, fromKey);
  let next = fromView.agentNews
    ? patchView(states, fromKey, (view) => ({ ...view, agentNews: null }))
    : states;

  const toView = getPreviewBucketState(next, toKey);
  const toTabs = collectVisibleTabs(next, to);
  // 3.
  const news = toView.agentNews;
  if (news !== null && toTabs.tabScopeById[news]) {
    return patchView(next, toKey, (view) => ({ ...shownView(view, news), agentNews: null }));
  }

  const fromTabs = collectVisibleTabs(states, from);
  const activeId =
    fromView.activeFileId !== null && fromTabs.tabScopeById[fromView.activeFileId]
      ? fromView.activeFileId
      : (fromTabs.files[0]?.id ?? null);
  const activeScope = activeId === null ? null : (fromTabs.tabScopeById[activeId] ?? null);
  const fromOpen = isPanelOpen(states, from) && fromTabs.files.length > 0;
  const closedByPerson = fromView.viewTouched && !fromView.open;
  const sameProject = from.projectKey === to.projectKey;
  const firstOf = (scope: PreviewTabScope) =>
    toTabs.files.find((file) => toTabs.tabScopeById[file.id] === scope)?.id ?? null;

  // 1, 2.
  if (
    activeId !== null &&
    (activeScope === "global" || (activeScope === "project" && sameProject))
  ) {
    if (fromOpen) {
      const carriedEditingId = fromView.editingFileId === activeId ? activeId : null;
      return patchView(next, toKey, (view) => ({
        ...shownView(view, activeId),
        ...(carriedEditingId !== null ? { editingFileId: carriedEditingId } : {}),
      }));
    }
    if (closedByPerson) {
      return patchView(next, toKey, (view) =>
        view.viewTouched && !view.open ? view : { ...view, open: false, viewTouched: true },
      );
    }
    return next;
  }
  // 5.
  if (activeScope === "project") {
    const pinned = fromOpen ? firstOf("global") : null;
    return pinned === null ? next : patchView(next, toKey, (view) => shownView(view, pinned));
  }
  // 4.
  if (isPanelOpen(next, to) && firstOf("chat") === null) {
    const active = toView.activeFileId;
    if (active !== null && toTabs.tabScopeById[active]) return next;
    const pinned = firstOf("project") ?? firstOf("global");
    next = patchView(next, toKey, (view) =>
      pinned === null
        ? { ...view, open: false, viewTouched: true }
        : { ...view, open: true, viewTouched: true, activeFileId: pinned },
    );
  }
  return next;
}
