import { Button } from "../ui/button";
import { Select, SelectTrigger, SelectValue, SelectPopup, SelectItem } from "../ui/select";
import { useState, useEffect } from "react";

type Request = { id: string; text: string; done: boolean };

function readList(key: string): Request[] {
  const raw = localStorage.getItem(key);
  if (!raw) return [];
  const list: unknown = JSON.parse(raw);
  if (
    !Array.isArray(list) ||
    !list.every(
      (row) =>
        row &&
        typeof row.text === "string" &&
        typeof row.id === "string" &&
        typeof row.done === "boolean",
    )
  )
    throw new Error("Invalid list");
  return list as Request[];
}

export function AccountRequests(props: {
  account: number | string;
  botId: string;
  projects: readonly string[];
  draft: string;
  edit: (text: string) => void;
}) {
  const [project, select] = useState("");
  const options = props.projects.filter((p) => p !== "*");
  const selected = options.includes(project)
    ? project
    : options.length === 1
      ? (options[0] ?? "")
      : "";
  const storageKey = JSON.stringify(["uno.requests.1", props.account, props.botId, selected]);
  return (
    <RequestList
      key={storageKey}
      storageKey={storageKey}
      draft={props.draft}
      edit={props.edit}
      project={selected}
      options={options}
      select={select}
    />
  );
}

function RequestList({
  storageKey,
  draft,
  edit,
  project,
  options,
  select,
}: {
  storageKey: string;
  draft: string;
  edit: (text: string) => void;
  project: string;
  options: readonly string[];
  select: (p: string) => void;
}) {
  const [items, setItems] = useState(() => {
    try {
      return readList(storageKey);
    } catch {
      return null;
    }
  });
  const [open, setOpen] = useState(() => Boolean(items?.some((row) => !row.done)));
  useEffect(() => {
    const reload = () => {
      try {
        setItems(readList(storageKey));
      } catch {
        setItems(null);
      }
    };
    window.addEventListener("storage", reload);
    window.addEventListener("uno-requests-changed", reload);
    return () => {
      window.removeEventListener("storage", reload);
      window.removeEventListener("uno-requests-changed", reload);
    };
  }, [storageKey]);
  const [error, setError] = useState(false);
  if (!items) return <div role="alert">Не удалось прочитать поручения на этом устройстве</div>;
  function save(next: Request[]) {
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
      setItems(next);
      window.dispatchEvent(new Event("uno-requests-changed"));
      setError(false);
      return true;
    } catch {
      setError(true);
      return false;
    }
  }
  const remaining = items.filter((row) => !row.done);
  const append = (text: string) =>
    edit(
      [draft.trimEnd(), project ? "Проект «" + project + "»" : "", text].filter(Boolean).join("\n"),
    );
  const button = "rounded-md px-2 py-1 hover:bg-accent disabled:opacity-40";
  return (
    <section className="mb-1 rounded-xl border border-border/60 bg-background px-2 py-1 text-xs text-foreground">
      <div className="flex flex-wrap items-center gap-1">
        <Button
          variant="ghost"
          size="xs"
          type="button"
          className={button}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          Поручения · {remaining.length} {open ? "⌃" : "⌄"}
        </Button>
        {options.length > 1 ? (
          <Select value={project} onValueChange={(v) => select(v ?? "")}>
            <SelectTrigger aria-label="Проект поручений" className="max-w-40">
              <SelectValue>{project || "Общие"}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="">Общие</SelectItem>
              {options.map((p) => (
                <SelectItem value={p} key={p}>
                  {p}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        ) : (
          <span className="truncate text-muted-foreground">{project}</span>
        )}
        <Button
          variant="ghost"
          size="xs"
          type="button"
          className={button + " ml-auto"}
          disabled={!draft.trim()}
          onClick={() => {
            if (save([...items, { id: crypto.randomUUID(), text: draft.trim(), done: false }])) {
              edit("");
              setOpen(true);
            }
          }}
        >
          На потом
        </Button>
      </div>
      {error && <div role="alert">Не удалось сохранить. Текст остался в чате.</div>}
      {open && (
        <div className="max-h-48 overflow-auto p-1">
          <p className="mb-1 text-muted-foreground">
            Список на этом устройстве. «На потом» сохраняет текст без отправки. Готовое отметь
            галочкой.
          </p>
          {items.map((row) => (
            <div key={row.id} className="flex items-start gap-2 py-1">
              <input
                type="checkbox"
                aria-label="Выполнено"
                checked={row.done}
                onChange={() =>
                  save(items.map((x) => (x.id === row.id ? { ...x, done: !x.done } : x)))
                }
              />
              <span
                className={
                  "flex-1 whitespace-pre-wrap break-words " +
                  (row.done ? "text-muted-foreground line-through" : "")
                }
              >
                {row.text}
              </span>
              <Button
                variant="ghost"
                size="xs"
                type="button"
                className={button}
                onClick={() => append(row.text)}
              >
                В черновик
              </Button>
            </div>
          ))}
          {remaining.length > 1 && (
            <Button
              variant="ghost"
              size="xs"
              type="button"
              className={button}
              onClick={() =>
                append(
                  "Пройди по каждому поручению и верни результат по пунктам.\n" +
                    remaining.map((x, i) => String(i + 1) + ". " + x.text).join("\n"),
                )
              }
            >
              Все открытые в черновик
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
