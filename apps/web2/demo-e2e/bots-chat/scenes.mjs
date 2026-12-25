/**
 * Who talks to whom in the pretend bot service (`service.mjs`): the bots of a
 * made-up bakery, each with one kind of conversation to look at, plus a long
 * and an empty one. Nothing here comes from a real chat.
 */
import {
  ECONOMY_VERSIONS,
  FLOW_VERSIONS,
  HERO_COUNTER,
  HERO_HOSTILE,
  HERO_MENU,
  HERO_NIGHT,
  SCHEME_VERSIONS,
  SCHEME_WORDS,
} from "./pages.mjs";

const at = (minutesAgo) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const ROUTE = { provider: "anthropic", model: "claude-opus-5-6" };

const profile = (id, name, avatar, role) => ({
  id,
  name,
  emoji: `avatar:${avatar}`,
  role,
  projects: ["bakery"],
  allowed_computers: ["*"],
  model_roles: { voice: "voice", worker: "coder", distill: "distill" },
  engine: "fluid",
  created_at: at(60 * 24 * 30),
  updated_at: at(60),
});

/** Messages of one chat, numbered as they come. */
function talk(botId) {
  const messages = [];
  const add = (sender, minutesAgo, text, more = {}) => {
    const seq = messages.length + 1;
    messages.push({
      seq,
      id: `${botId}-m${seq}`,
      sender,
      text,
      created_at: at(minutesAgo),
      ...(sender === "bot" ? { route: ROUTE } : {}),
      ...more,
    });
  };
  return {
    messages,
    user: (minutesAgo, text, more) => add("user", minutesAgo, text, more),
    bot: (minutesAgo, text, more) => add("bot", minutesAgo, text, more),
    system: (minutesAgo, text, more) => add("system", minutesAgo, text, more),
  };
}

const task = (botId, id, title, status, minutesAgo, more = {}) => ({
  id,
  bot_id: botId,
  title,
  wish: title,
  mode: "focused",
  status,
  role_tier: "coder",
  rules: [],
  summary: "",
  created_at: at(minutesAgo + 20),
  updated_at: at(minutesAgo),
  ...more,
});

// ── Olive: an answer glued together by the engine ────────────────────────────

/** Word for word what `notReadyLine` of the bot engine makes of made-up tasks. */
export const WALL_RU =
  "Ещё в работе: Собрать фото хлеба для витрины.\nСделано не всё: Проверить оплату заказа с телефона - чтобы работать на «demo-work», мне нужно твоё разрешение выполнять там команды. Попроси меня об этой работе в чате в Uno Work: покажу карточку с кнопкой.\nНе вышло: Обновить цены в меню - чтобы работать на «demo-work», мне нужно твоё разрешение выполнять там команды. Попроси меня об этой работе в чате в Uno Work: покажу карточку с кнопкой.\nСделано не всё: Письмо постоянным покупателям - чтобы работать на «demo-work», мне нужно твоё разрешение выполнять там команды. Попроси меня об этой работе в чате в Uno Work: покажу карточку с кнопкой.\nНе вышло: Список адресов самовывоза - чтобы работать на «demo-work», мне нужно твоё разрешение выполнять там команды. Попроси меня об этой работе в чате в Uno Work: покажу карточку с кнопкой.\nНе вышло: Страница предзаказа на праздники - не удалось подключиться к твоему компьютеру.\nЖдёт твоего ответа: День открытия предзаказов.";
export const WALL_EN =
  "Still in progress: Photos for the shop window, Holiday poster.\nNot all of it is done: Check paying from a phone - to work on “demo-work” I need your permission to run commands there. Ask me for this work in the chat in Uno Work: I'll show a card with the button.\nIt didn't work out: Update prices in the menu - to work on “demo-work” I need your permission to run commands there. Ask me for this work in the chat in Uno Work: I'll show a card with the button.\nNot all of it is done: Letter to regulars - to work on “demo-work” I need your permission to run commands there. Ask me for this work in the chat in Uno Work: I'll show a card with the button.\nIt didn't work out: Pickup addresses - to work on “demo-work” I need your permission to run commands there. Ask me for this work in the chat in Uno Work: I'll show a card with the button.";

function olive() {
  const { messages, user, bot } = talk("olive");
  user(190, "And what about the poster and the rest?");
  // An older message: the engine did not mark which words are the bot's own then.
  bot(189, `The window photos look good, two are picked.\n\n${WALL_EN}`);
  user(62, "Как там предзаказы? Всё готово?");
  const own = "Картинки для витрины готовы, текст страницы тоже. Остальное встало.";
  bot(61, `${own}\n\n${WALL_RU}`, { own });
  return { profile: profile("olive", "Olive", "moss", "Shop assistant"), messages, tasks: [] };
}

// ── Pip: a long answer with everything in it ─────────────────────────────────

const WEEK = `## Неделя в двух словах

Продали **412 буханок**, на 9 % больше прошлой недели. Вырос только ржаной, бриошь просела.

### Что продавалось

| Хлеб | Штук | К прошлой неделе | Выручка |
|:--|--:|--:|--:|
| Ржаной | 186 | +31 % | 59 520 ₽ |
| Бриошь | 94 | −12 % | 38 540 ₽ |
| С орехами | 77 | +2 % | 34 650 ₽ |
| Багет | 55 | 0 % | 9 900 ₽ |

### Почему так

1. **Ржаной** попал в рассылку во вторник: 64 заказа за вечер.
2. **Бриошь** дважды кончилась к полудню. Спрос был, хлеба не было:
   - вторник, последняя в 11:40
   - суббота, последняя в 10:55
3. Остальное в пределах обычного.

> Пришла в одиннадцать, бриоши уже нет. Третий раз.
> Отзыв на карте, суббота

### Что предлагаю

- Печь бриоши на **20 штук больше** по вторникам и субботам.
- Включить \`stock_alert\` на 10 штук, чтобы страница честно писала, что осталось мало.

\`\`\`js
// меню: показать остаток
if (left <= 10) label = \`Осталось \${left}\`;
\`\`\`

Поставить это на завтра?`;

function pip() {
  const { messages, user, bot } = talk("pip");
  user(49, "Доброе утро. Что нового?");
  bot(
    48,
    "Доброе. Ночью пришло 6 заказов, оплаты прошли все. Витрина открыта, хлеб на вторник заказан.",
  );
  user(31, "Как прошла неделя? С цифрами, но по делу");
  bot(30, WEEK);
  return {
    profile: profile("pip", "Pip", "ember", "Sales analyst"),
    messages,
    tasks: [],
    replies: [
      {
        think: 2200,
        interim: {
          text: "Смотрю остатки на складе",
          eta: "~10 сек",
          tools: ["query_db"],
          ms: 3200,
        },
        text: "Ставлю. **Бриоши будет на 20 больше** со вторника, пекарня подтвердила.\n\nОстаток на странице включаю сейчас:\n\n- порог 10 штук\n- проверю на телефоне\n- напишу, когда заработает",
        speed: 26,
        start: [
          task("pip", "pip-stock", "Остаток на странице меню", "running", 0, {
            live_snapshot: {
              phase: "work",
              step: 2,
              current_action: "Меняю подпись у товара",
              updated_at: at(0),
            },
          }),
        ],
      },
      {
        think: 900,
        text: "Договорились, пишу числом.",
        speed: 24,
      },
    ],
  };
}

// ── Basil: a morning of tasks ────────────────────────────────────────────────

const PAGE = "https://example.com/preorder";

function basil() {
  const { messages, user, bot, system } = talk("basil");
  const tasks = [
    task("basil", "b-page", "Страница предзаказов", "done", 24, {
      summary: `Страница предзаказов готова: 12 хлебов, у каждого фото и цена.\n\nСтраница: ${PAGE}`,
      artifact_urls: [PAGE],
    }),
    task("basil", "b-photos", "Фото хлеба для витрины", "done", 31, {
      summary: "Отобрал 12 фото из 40, выровнял свет.",
      artifact_urls: ["/v1/artifacts/basil/photos/shelf.svg"],
    }),
    task("basil", "b-prices", "Цены в меню", "done", 36, {
      summary: "Цены обновлены в 12 позициях: menu/prices.csv",
    }),
    task("basil", "b-letter", "Письмо постоянным покупателям", "failed", 18, {
      error: "The computer it was working on stopped answering.",
    }),
    task("basil", "b-pay", "Проверка оплаты с телефона", "running", 3, {
      live_snapshot: {
        phase: "work",
        step: 3,
        current_action: "Оформляю пробный заказ",
        updated_at: at(1),
      },
    }),
    task("basil", "b-day", "День открытия предзаказов", "waiting_user", 12, {
      waiting_question: "Когда открываем предзаказы?",
      question_id: "card_day",
      waiting_options: [
        { label: "В пятницу для своих", value: "friday@card_day", recommended: true },
        { label: "Сразу всем", value: "all@card_day" },
      ],
    }),
    ...["Мука", "Масло", "Орехи", "Упаковка", "Доставка", "Аренда печи"].map((name, index) =>
      task("basil", `b-s${index}`, `Поставщик: ${name}`, index < 4 ? "done" : "running", 6, {
        burst_id: "b-burst",
        burst_title: "Цены шести поставщиков",
        burst_index: index,
        burst_total: 6,
        ...(index < 4 ? { summary: `${name}: цена та же` } : {}),
      }),
    ),
  ];
  user(56, "Подготовь предзаказы к праздникам: страница, фото, цены, письмо постоянным");
  bot(55, "Взял в работу. Начну с фото и цен, страницу соберу на них.", {
    task_ids: ["b-page", "b-photos", "b-prices", "b-letter"],
  });
  system(36, "", { task_ids: ["b-prices"], for_bot: "**Цены в меню**\nЦены обновлены" });
  system(31, "", { task_ids: ["b-photos"], for_bot: "**Фото**\nОтобрал 12 фото" });
  bot(
    24,
    `Страница готова: 12 хлебов, у каждого фото и цена. С телефона открывается за секунду.\n\n[Открыть страницу](${PAGE})`,
    { task_ids: ["b-page", "b-photos", "b-prices"] },
  );
  bot(
    18,
    "Письмо не ушло: компьютер, где лежит список адресов, перестал отвечать. Попробую ещё раз через час.",
    {
      task_ids: ["b-letter"],
    },
  );
  user(16, "Хорошо. И сравни цены у поставщиков, пока ждём");
  bot(15, "Проверяю шестерых сразу. Заодно пройду оплату с телефона.", {
    task_ids: ["b-s0", "b-s1", "b-s2", "b-s3", "b-s4", "b-s5", "b-pay"],
  });
  bot(12, "Пока это идёт, нужен один ответ.", {
    task_ids: ["b-day"],
    cards: [
      {
        kind: "choice",
        id: "card_day",
        question: "Когда открываем предзаказы?",
        task_id: "b-day",
        options: [
          {
            label: "В пятницу для своих",
            description: "Постоянные получат ссылку на день раньше",
            value: "friday@card_day",
            recommended: true,
          },
          { label: "Сразу всем", description: "Ссылка сегодня на главной", value: "all@card_day" },
        ],
      },
    ],
  });
  return {
    profile: profile("basil", "Basil", "tide", "Runs the shop"),
    messages,
    tasks,
    replies: [{ think: 900, text: "Принял, открываем в пятницу.", speed: 24 }],
  };
}

/** Thirty at once, a dozen of them over: what the feed does with that. */
function thirty() {
  const { messages, user, bot, system } = talk("thirty");
  const names = ["Меню", "Витрина", "Касса", "Рассылка", "Склад", "Доставка"];
  const tasks = Array.from({ length: 30 }, (_, index) => {
    const over = index < 12;
    const long =
      index === 3
        ? "Собрать все отзывы о бриоши за последние два года, разложить по причинам и предложить, что менять в рецепте и в расписании выпечки"
        : `${names[index % 6]}: проверка ${index + 1}`;
    return task(
      "thirty",
      `t-${index}`,
      long,
      over ? (index % 4 === 3 ? "failed" : "done") : "running",
      over ? 20 - index : 2,
      over && index % 4 !== 3 ? { summary: `Проверено: checks/${index + 1}.md` } : {},
    );
  });
  user(40, "Проверь всё перед открытием");
  bot(39, "Запустил тридцать проверок. Напишу, что нашёл.", {
    task_ids: tasks.map((item) => item.id),
  });
  for (const item of tasks.slice(0, 12))
    system(20, "", { task_ids: [item.id], for_bot: item.title });
  bot(6, "Половина проверок позади. Меню и касса в порядке, у доставки не отвечает партнёр.", {
    task_ids: tasks.slice(0, 12).map((item) => item.id),
  });
  return { profile: profile("thirty", "Thirty", "hoot", "Checks"), messages, tasks };
}

// ── Fern: eight tasks wait for one permission ────────────────────────────────

const ALLOW_ID = "access-shop";

/** What the bot service will say about tasks: `needs_you` and `waiting`. */
function fern() {
  const { messages, user, bot } = talk("fern");
  const needsYou = {
    id: ALLOW_ID,
    kind: "access",
    text: "Разреши выполнять команды на «demo-work»",
    detail:
      "Бот работает по твоей подписке из облака, а команды выполняет и файлы меняет на этом компьютере.",
    since: at(9),
    action: {
      type: "press_card",
      card_id: ALLOW_ID,
      label: "Разрешить",
      value: "allow_access",
      decline: { label: "Не сейчас", value: "deny_access" },
    },
  };
  const names = [
    "Фото хлеба для витрины",
    "Оплата с телефона",
    "Цены в меню",
    "Письмо постоянным покупателям",
    "Адреса самовывоза",
    "Страница предзаказа",
    "Остатки на складе",
    "Праздничный плакат",
  ];
  const tasks = [
    ...names.map((name, index) =>
      task("fern", `f-${index}`, name, "waiting_user", 9, {
        needs_you: needsYou,
        headline: "Ждёт разрешения выполнять команды",
      }),
    ),
    task("fern", "f-limit", "Отзывы за год", "queued", 7, {
      waiting: { reason: "limit", text: "Лимит Claude, продолжу в 18:00", until: at(-90) },
    }),
    task("fern", "f-map", "Карта пекарен рядом", "running", 2, {
      live_snapshot: { phase: "work", step: 2, current_action: "Сверяю адреса", updated_at: at(1) },
    }),
  ];
  user(12, "Подготовь магазин к праздникам, всё по списку");
  bot(9, "Разложил на восемь дел. Чтобы начать, нужно одно разрешение: оно общее для всех.", {
    task_ids: tasks.map((item) => item.id),
    cards: [
      {
        kind: "choice",
        id: ALLOW_ID,
        question:
          "Разрешить боту Fern выполнять команды на «demo-work»?\nБот работает по твоей подписке из облака, а команды выполняет и файлы меняет на этом компьютере. Спрошу один раз. Забрать разрешение: закрой этот компьютер в настройках бота.",
        options: [
          { label: "Разрешить", value: "allow_access", recommended: true },
          { label: "Не сейчас", value: "deny_access" },
        ],
        meta: { kind: "access", need: "computer", name: "demo-work", bot_id: "fern", lang: "ru" },
      },
    ],
  });
  return {
    profile: profile("fern", "Fern", "pebble", "Runs the shop"),
    messages,
    tasks,
    replies: [{ think: 700, text: "Спасибо. Все восемь пошли в работу.", speed: 24 }],
  };
}

/** One short exchange: what the line under the box says about its tasks (`LINE_STATES`). */
function wren() {
  const { messages, user, bot } = talk("wren");
  user(30, "Займись магазином");
  bot(29, "Взялся. Напишу, когда будет что показать.");
  return { profile: profile("wren", "Wren", "peak", "Runs the shop"), messages, tasks: [] };
}

const plain = (id, title, status, more) => task("wren", id, title, status, 2, more);
const many = (count, status, more = () => ({})) =>
  Array.from({ length: count }, (_, index) =>
    plain(`w-${status}-${index}`, `Проверка ${index + 1}`, status, more(index)),
  );
/** Every case of the line about tasks, by name: which tasks the bot has then. */
export const LINE_STATES = {
  "one works": [plain("w-1", "Страница предзаказов", "running")],
  "thirty work": many(30, "running"),
  "a batch": many(6, "running", (index) => ({
    burst_id: "w-burst",
    burst_title: "Цены шести поставщиков",
    burst_index: index,
    burst_total: 6,
    ...(index < 4 ? { status: "done", summary: "Цена та же" } : {}),
  })),
  "one is ready": [
    plain("w-1", "Страница предзаказов", "done", {
      summary: `Готово: ${"https://example.com/preorder"}`,
      artifact_urls: ["https://example.com/preorder"],
    }),
  ],
  "ready, and more goes on": [
    plain("w-1", "Страница предзаказов", "done", {
      summary: "Готово",
      artifact_urls: ["https://example.com/preorder"],
    }),
    ...many(3, "running"),
  ],
  "one failed": [
    plain("w-1", "Письмо постоянным покупателям", "failed", {
      error: "The computer it was working on stopped answering.",
    }),
  ],
  "one question": [
    plain("w-1", "День открытия предзаказов", "waiting_user", {
      waiting_question: "Когда открываем?",
      question_id: "q1",
    }),
  ],
  "one permission for eight": many(8, "waiting_user", () => ({
    needs_you: {
      id: ALLOW_ID,
      kind: "access",
      text: "Разреши выполнять команды на «demo-work»",
      since: at(3),
    },
  })),
  "waits for a limit": [
    plain("w-1", "Отзывы за год", "queued", {
      waiting: { reason: "limit", text: "Лимит Claude, продолжу в 18:00", until: at(-90) },
    }),
  ],
  "a very long name": [
    plain(
      "w-1",
      "Собрать все отзывы о бриоши за последние два года, разложить по причинам и предложить, что менять в рецепте",
      "running",
    ),
  ],
};

// ── Juniper: what happened while the person was away ─────────────────────────

const MAIL_DOWN = "Сервис рассылки не отвечает";
/** As the service sends it: what needs the person first, then what is ready, what fell, what is at work. */
const DIGEST = [
  {
    task_id: "j-day",
    title: "День открытия",
    state: "needs_you",
    line: "В пятницу для своих или сразу всем?",
  },
  {
    task_id: "j-page",
    title: "Страница предзаказов",
    state: "done",
    line: "12 хлебов, у каждого фото и цена. Открыть страницу",
  },
  { task_id: "j-photos", title: "Фото для витрины", state: "done", line: "Отобрал 12 из 40" },
  { task_id: "j-letter", title: "Письмо постоянным", state: "failed", line: MAIL_DOWN },
  { task_id: "j-remind", title: "Напоминание о заказе", state: "failed", line: MAIL_DOWN },
  { task_id: "j-poster", title: "Афиша для подписчиков", state: "failed", line: MAIL_DOWN },
  { task_id: "j-pay", title: "Проверка оплаты", state: "working" },
  { task_id: "j-menu", title: "Перевод меню", state: "working" },
  { task_id: "j-talk", title: "Отзывы за год", state: "working" },
];
/** The same in the text, word for word in the service's own form: a client without `digest` shows it. */
const DIGEST_TEXT = `Нужен твой ответ по 1 из 9, готово 2, не вышло 3, в работе 3.

- Ждёт твоего ответа: **День открытия**
- **Страница предзаказов**: 12 хлебов, у каждого фото и цена. [Открыть страницу](${PAGE})
- **Фото для витрины**: Отобрал 12 из 40
- Не вышло: **Письмо постоянным, Напоминание о заказе, Афиша для подписчиков** - сервис рассылки не отвечает
- В работе: **Проверка оплаты, Перевод меню, Отзывы за год**`;

function juniper() {
  const { messages, user, bot } = talk("juniper");
  const done = (id) => ["j-page", "j-photos"].includes(id);
  const tasks = DIGEST.map((item) =>
    task(
      "juniper",
      item.task_id,
      item.title,
      { done: "done", failed: "failed", needs_you: "waiting_user", working: "running" }[item.state],
      6,
      {
        headline: item.line,
        ...(done(item.task_id)
          ? { summary: `${item.line}\n\nСтраница: ${PAGE}`, artifact_urls: [PAGE] }
          : {}),
        ...(item.state === "failed"
          ? { error: "The computer it was working on stopped answering." }
          : {}),
        ...(item.state === "needs_you"
          ? {
              waiting_question: item.line,
              question_id: "card_open_day",
              needs_you: {
                id: "answer-j-day",
                kind: "answer",
                text: item.line,
                since: at(6),
                action: { type: "answer", question_id: "card_open_day" },
              },
            }
          : {}),
      },
    ),
  );
  user(70, "Я на пару часов отойду. Доделай предзаказы");
  bot(69, "Хорошо. Соберу всё в одно сообщение.", { task_ids: DIGEST.map((item) => item.task_id) });
  bot(6, DIGEST_TEXT, {
    // None of it is the bot's own words.
    own: "",
    digest: { updated_at: at(1), items: DIGEST },
    task_ids: DIGEST.filter((item) => item.state !== "working").map((item) => item.task_id),
  });
  return {
    profile: profile("juniper", "Juniper", "orbit", "Runs the shop"),
    messages,
    tasks,
    replies: [{ think: 700, text: "Принял, открываем в пятницу.", speed: 24 }],
  };
}

// ── Maple: which one do you like better ──────────────────────────────────────

const heroCard = () => ({
  kind: "choice",
  id: "card_hero",
  question: "Какая первая страница нравится больше?",
  options: [
    {
      label: "Тёплый прилавок",
      description: "Крупный хлеб и одна кнопка",
      value: "counter",
      recommended: true,
      preview: { kind: "html", html: HERO_COUNTER, width: 960, height: 500 },
    },
    {
      label: "Ночь у печи",
      description: "Настроение и три факта",
      value: "night",
      preview: { kind: "html", html: HERO_NIGHT, width: 960, height: 500 },
    },
    {
      label: "Сразу меню",
      description: "Хлеб с ценами без вступления",
      value: "menu",
      preview: { kind: "html", html: HERO_MENU, width: 960, height: 500 },
    },
  ],
});

function maple() {
  const { messages, user, bot } = talk("maple");
  user(44, "Какое фото поставить на обложку?");
  bot(43, "Два варианта из сегодняшней съёмки.", {
    cards: [
      {
        kind: "choice",
        id: "card_cover",
        question: "Какое фото на обложку?",
        selected: "table",
        options: [
          {
            label: "На полке",
            value: "shelf",
            preview: {
              kind: "image",
              url: "/v1/artifacts/maple/covers/shelf.svg",
              alt: "Хлеб на полке",
            },
          },
          {
            label: "На столе",
            value: "table",
            preview: {
              kind: "image",
              url: "/v1/artifacts/maple/covers/table.svg",
              alt: "Хлеб на столе",
            },
          },
        ],
      },
    ],
  });
  user(42, "На столе");
  bot(41, "Поставил на обложку. Берусь за первую страницу.");
  user(22, "Покажи варианты первой страницы");
  bot(21, "Собрал три. Все живые, можно развернуть и посмотреть целиком.", { cards: [heroCard()] });
  return {
    profile: profile("maple", "Maple", "bloom", "Designer"),
    messages,
    tasks: [],
    replies: [
      {
        think: 1400,
        text: "Беру её. Соберу страницу целиком и покажу на телефоне.",
        speed: 24,
      },
    ],
  };
}

/** The same question put badly: a page that tries to answer by itself, a picture that is gone, no picture. */
function traps() {
  const { messages, user, bot } = talk("traps");
  user(12, "Покажи варианты");
  bot(11, "Четыре варианта.", {
    cards: [
      {
        kind: "choice",
        id: "card_traps",
        question: "Какой вариант берём?",
        options: [
          {
            label: "Навязчивый",
            value: "1",
            preview: { kind: "html", html: HERO_HOSTILE, width: 960, height: 500 },
          },
          {
            label: "Картинка пропала",
            value: "2",
            preview: { kind: "image", url: "/v1/artifacts/traps/gone.png", alt: "Обложка" },
          },
          { label: "Без картинки", description: "Только слова", value: "3" },
          {
            label:
              "Очень длинное название варианта, которое не помещается в одну строку и продолжается дальше",
            description:
              "И такое же длинное описание, которое объясняет всё подробно и тоже не помещается в строку",
            value: "4",
            preview: { kind: "html", html: HERO_MENU, width: 960, height: 500 },
          },
        ],
      },
    ],
  });
  return {
    profile: profile("traps", "Traps", "prism", "Tries to break it"),
    messages,
    tasks: [],
    replies: [{ think: 600, text: "Принято.", speed: 20 }],
  };
}

// ── Clove: no, not like that ─────────────────────────────────────────────────

/** What the person says between the redraws (typed by the capture script). */
export const ASKS = [
  "Нарисуй, как человек оформляет предзаказ",
  "не, не то. Оплата должна быть в конце",
  "длинно, давай короче",
  "а если человек уже заказывал?",
];
/** Then the talk turns to money: a table of figures, and two corrections of it. */
export const MONEY_ASKS = [
  "а сколько остаётся с буханки?",
  "упаковку и доставку забыл",
  "подними цены",
];

const flowBlock = (version) => ({
  kind: "html",
  id: `flow-${version}`,
  title: "Путь предзаказа",
  html: FLOW_VERSIONS[version - 1],
  height: 120,
  card_key: "путь предзаказа",
  card_version: version,
});

/** As the engine of today sends it: pages with a key and a version. */
function clove() {
  const { messages, user, bot } = talk("clove");
  user(9, ASKS[0]);
  bot(8, SCHEME_WORDS[0], { blocks: [flowBlock(1)] });
  return {
    profile: profile("clove", "Clove", "honey", "Thinks with a pencil"),
    messages,
    tasks: [],
    replies: FLOW_VERSIONS.slice(1)
      .map((_, index) => index + 2)
      .map((version) => ({
        think: 1500,
        interim: { text: "Перерисовываю", eta: "", tools: ["compose_block"], ms: 1500 },
        text: SCHEME_WORDS[version - 1],
        speed: 24,
        blocks: [flowBlock(version)],
      })),
  };
}

const schemeBlock = (version) => ({
  kind: "sketch",
  id: `scheme-${version}`,
  title: "Путь предзаказа",
  format: "mermaid",
  source: SCHEME_VERSIONS[version - 1],
  card_key: "путь предзаказа",
  card_version: version,
});
const economyBlock = (version) => ({
  kind: "sketch",
  id: `economy-${version}`,
  title: "Сколько остаётся с буханки",
  format: "table",
  table: ECONOMY_VERSIONS[version - 1],
  card_key: "экономика буханки",
  card_version: version,
});

/** With the new drawing block: a diagram, then a table of figures. */
function sketch() {
  const { messages, user, bot } = talk("sketch");
  user(9, ASKS[0]);
  bot(8, SCHEME_WORDS[0], { blocks: [schemeBlock(1)] });
  const redraw = (version) => ({
    think: 1500,
    interim: {
      text: "Перерисовываю",
      eta: "",
      tools: ["compose_block"],
      card_key: "путь предзаказа",
      ms: 1500,
    },
    text: SCHEME_WORDS[version - 1],
    speed: 24,
    blocks: [schemeBlock(version)],
  });
  return {
    profile: profile("sketch", "Clover", "kite", "Thinks with a pencil"),
    messages,
    tasks: [],
    replies: [
      ...SCHEME_VERSIONS.slice(1).map((_, index) => redraw(index + 2)),
      {
        think: 1200,
        text: "Посчитал по трём самым ходовым. С ржаного остаётся меньше всего.",
        speed: 24,
        blocks: [economyBlock(1)],
      },
      {
        think: 1200,
        interim: {
          text: "Пересчитываю",
          eta: "",
          tools: ["compose_block"],
          card_key: "экономика буханки",
          ms: 1200,
        },
        text: "Добавил упаковку и доставку: минус 48 ₽ с каждой.",
        speed: 24,
        blocks: [economyBlock(2)],
      },
      {
        think: 1200,
        text: "С новыми ценами остаётся 37–39 %.",
        speed: 24,
        blocks: [economyBlock(3)],
      },
    ],
  };
}

// ── Rye: a long history ──────────────────────────────────────────────────────

export const LONG = 260;

function rye() {
  const { messages, user, bot, system } = talk("rye");
  const tasks = [];
  for (let index = 0; messages.length < LONG; index += 1) {
    const ago = (LONG - messages.length) * 9;
    user(ago, `Вопрос ${index + 1}: как дела с партией ${100 + index}?`);
    const kind = index % 8;
    if (kind === 0) {
      bot(ago - 1, WEEK);
    } else if (kind === 1) {
      const id = `r-${index}`;
      tasks.push(
        task("rye", id, `Партия ${100 + index}`, "done", ago - 3, {
          summary: `Партия проверена: batches/${index}.md`,
        }),
      );
      bot(ago - 1, "Проверяю, напишу.", { task_ids: [id] });
      system(ago - 3, "", { task_ids: [id], for_bot: "готово" });
    } else if (kind === 2) {
      bot(ago - 1, `Партия в порядке.\n\n${WALL_RU}`, { own: "Партия в порядке." });
    } else if (kind === 3) {
      bot(ago - 1, "Нужен ответ.", {
        cards: [
          {
            kind: "choice",
            id: `card_r${index}`,
            question: "Печь ещё такую же?",
            selected: "yes",
            options: [
              { label: "Да", value: "yes" },
              { label: "Нет", value: "no" },
            ],
          },
        ],
      });
    } else if (kind === 4) {
      bot(ago - 1, "Вот путь партии.", {
        blocks: [
          {
            ...flowBlock(1 + (index % 3)),
            id: `flow-${index}`,
            card_key: `партия ${index}`,
            card_version: 1,
          },
        ],
      });
    } else {
      bot(
        ago - 1,
        `Партия ${100 + index} вышла в 6:40.\n\n- ржаной, 40 штук\n- бриошь, 24 штуки\n\nОстаток к вечеру: **${index % 9}**.`,
      );
    }
  }
  return {
    profile: profile("rye", "Rye", "dawn", "Keeps the diary"),
    messages,
    tasks,
    replies: Array.from({ length: 8 }, () => ({ think: 500, text: WEEK, speed: 12 })),
  };
}

function sage() {
  return { profile: profile("sage", "Sage", "moon", "New here"), messages: [], tasks: [] };
}

export const SCENES = {
  olive,
  pip,
  basil,
  fern,
  wren,
  juniper,
  maple,
  clove,
  sketch,
  thirty,
  traps,
  rye,
  sage,
};
