/**
 * Dialogs for creating a new Fluid Bot and importing an existing Hermes
 * assistant (`SOUL.md`, `MEMORY.md`, `daily_logs`) into the cloud BotStore.
 *
 * @module components/uno2/BotDialogs
 */
import { useState } from "react";

import { useBotMutations } from "../../uno2/useUno2Data";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";

const EMOJI_CHOICES = ["🧠", "🤖", "☁️", "🎬", "🛡️", "⚡", "🧭", "🛠️"] as const;

export function CreateBotDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreated?: (botId: string) => void;
}) {
  const { createBot } = useBotMutations();
  const [name, setName] = useState("");
  const [emoji, setEmoji] = useState<string>("🤖");
  const [role, setRole] = useState("");
  const [projectsText, setProjectsText] = useState("uno-2.0");
  const [computersText, setComputersText] = useState("*");
  const [workerTier, setWorkerTier] = useState<"coder" | "deep">("coder");

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!name.trim() || !role.trim()) return;
    try {
      const projects = projectsText
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
      const allowedComputers = computersText
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
      const created = await createBot.mutateAsync({
        name: name.trim(),
        emoji,
        role: role.trim(),
        projects,
        allowed_computers: allowedComputers.length > 0 ? allowedComputers : ["*"],
        worker_tier: workerTier,
      });
      toastManager.add({
        type: "success",
        title: `Бот «${created.name}» создан`,
        description: "Хранится в облачном BotStore (KV + S3) без привязки к ВМ.",
      });
      props.onOpenChange(false);
      setName("");
      setRole("");
      props.onCreated?.(created.id);
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Не удалось создать бота",
        description: error instanceof Error ? error.message : String(error),
      });
    }
  };

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="max-w-lg" data-testid="create-bot-dialog">
        <DialogHeader>
          <DialogTitle>Новый Флюидный Бот</DialogTitle>
          <DialogDescription>
            Живёт в облаке (KV + S3), отвечает мгновенным Голосом и выносит работу в сфокусированные
            задачи без компактов.
          </DialogDescription>
        </DialogHeader>
        <form
          id="uno2-create-bot-form"
          className="flex flex-col gap-3.5 px-6 pb-4"
          onSubmit={(event) => void handleSubmit(event)}
        >
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-foreground">Иконка</span>
            <div className="flex flex-wrap gap-1.5">
              {EMOJI_CHOICES.map((choice) => (
                <button
                  key={choice}
                  type="button"
                  onClick={() => setEmoji(choice)}
                  className={
                    emoji === choice
                      ? "grid size-8 cursor-pointer place-items-center rounded-lg border border-primary bg-primary/12 text-base"
                      : "grid size-8 cursor-pointer place-items-center rounded-lg border border-border bg-card text-base hover:bg-accent"
                  }
                >
                  {choice}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium" htmlFor="uno2-bot-name">
              Имя бота
            </label>
            <Input
              id="uno2-bot-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Например: Продуктовый аналитик"
              required
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium" htmlFor="uno2-bot-role">
              Роль и границы
            </label>
            <Textarea
              id="uno2-bot-role"
              value={role}
              onChange={(event) => setRole(event.target.value)}
              placeholder="За что отвечает бот, какие решения принимает сам, что эскалирует"
              rows={3}
              required
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium" htmlFor="uno2-bot-projects">
                Проекты (через запятую)
              </label>
              <Input
                id="uno2-bot-projects"
                value={projectsText}
                onChange={(event) => setProjectsText(event.target.value)}
                placeholder="uno-2.0, fishcode"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium" htmlFor="uno2-bot-computers">
                Разрешённые руки
              </label>
              <Input
                id="uno2-bot-computers"
                value={computersText}
                onChange={(event) => setComputersText(event.target.value)}
                placeholder="* или computer:macbook-pro"
              />
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium">Класс интеллекта для задач</span>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  { id: "coder", title: "coder", desc: "Быстрый исполнитель кода" },
                  { id: "deep", title: "deep", desc: "Глубокий анализ и архитектура" },
                ] as const
              ).map((option) => (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => setWorkerTier(option.id)}
                  className={
                    workerTier === option.id
                      ? "flex cursor-pointer flex-col rounded-xl border border-primary bg-primary/10 px-3 py-2 text-left"
                      : "flex cursor-pointer flex-col rounded-xl border border-border bg-card px-3 py-2 text-left hover:bg-accent/60"
                  }
                >
                  <span className="text-xs font-semibold">{option.title}</span>
                  <span className="text-[11px] text-muted-foreground">{option.desc}</span>
                </button>
              ))}
            </div>
          </div>
        </form>
        <DialogFooter>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => props.onOpenChange(false)}
            disabled={createBot.isPending}
          >
            Отмена
          </Button>
          <Button
            size="sm"
            type="submit"
            form="uno2-create-bot-form"
            disabled={createBot.isPending || !name.trim() || !role.trim()}
          >
            {createBot.isPending ? "Создаю…" : "Создать бота"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function ImportHermesDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onImported?: (botId: string) => void;
}) {
  const { importHermes } = useBotMutations();
  const [name, setName] = useState("Джарвис (из Hermes)");
  const [soulMd, setSoulMd] = useState("");
  const [memoryMd, setMemoryMd] = useState("");
  const [dailyLogs, setDailyLogs] = useState("");

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!name.trim() || !soulMd.trim()) return;
    try {
      const imported = await importHermes.mutateAsync({
        name: name.trim(),
        soul_md: soulMd,
        ...(memoryMd.trim() ? { memory_md: memoryMd } : {}),
        ...(dailyLogs.trim() ? { daily_logs: dailyLogs } : {}),
      });
      toastManager.add({
        type: "success",
        title: `Импортирован бот «${imported.name}»`,
        description: "SOUL.md и MEMORY.md перенесены в облачный BotStore (engine: fluid).",
      });
      props.onOpenChange(false);
      setSoulMd("");
      setMemoryMd("");
      setDailyLogs("");
      props.onImported?.(imported.id);
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Не удалось импортировать из Hermes",
        description: error instanceof Error ? error.message : String(error),
      });
    }
  };

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="max-w-lg" data-testid="import-hermes-dialog">
        <DialogHeader>
          <DialogTitle>Импорт из Hermes</DialogTitle>
          <DialogDescription>
            Мягкая миграция старого ассистента с ВМ в Флюидного Бота (POST /v1/bots/import-hermes).
            Старый ассистент не удаляется.
          </DialogDescription>
        </DialogHeader>
        <form
          id="uno2-import-hermes-form"
          className="flex flex-col gap-3 px-6 pb-4"
          onSubmit={(event) => void handleSubmit(event)}
        >
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium" htmlFor="hermes-name">
              Имя нового бота
            </label>
            <Input
              id="hermes-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium" htmlFor="hermes-soul">
              SOUL.md (роль и границы)
            </label>
            <Textarea
              id="hermes-soul"
              value={soulMd}
              onChange={(event) => setSoulMd(event.target.value)}
              placeholder="# SOUL&#10;Главный ассистент Миши по стартапу UNO..."
              rows={4}
              required
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium" htmlFor="hermes-memory">
              MEMORY.md (опционально)
            </label>
            <Textarea
              id="hermes-memory"
              value={memoryMd}
              onChange={(event) => setMemoryMd(event.target.value)}
              placeholder="- Решение по Uno 2.0&#10;- Предпочтения по отчётам"
              rows={3}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium" htmlFor="hermes-daily">
              Дневники / daily_logs (опционально)
            </label>
            <Textarea
              id="hermes-daily"
              value={dailyLogs}
              onChange={(event) => setDailyLogs(event.target.value)}
              placeholder="Свежие заметки из дневников Hermes для дистилляции"
              rows={2}
            />
          </div>
        </form>
        <DialogFooter>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => props.onOpenChange(false)}
            disabled={importHermes.isPending}
          >
            Отмена
          </Button>
          <Button
            size="sm"
            type="submit"
            form="uno2-import-hermes-form"
            disabled={importHermes.isPending || !name.trim() || !soulMd.trim()}
          >
            {importHermes.isPending ? "Импортирую…" : "Импортировать в облако"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
