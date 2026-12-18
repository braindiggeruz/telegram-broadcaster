import { useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import PhotoAttachmentPicker from "@/components/PhotoAttachmentPicker";
import type { PhotoAttachment } from "@shared/media";
import { renderCopy } from "@shared/crm";
import CrmImport from "./CrmImport";
import "./crm.css";

const pages = {
  import: "Импорт",
  contacts: "Контакты и сегменты",
  new: "Кампания",
  reports: "Аналитика",
};
const filters = {
  language: "Язык",
  service: "Услуга",
  status: "Статус",
  source: "Источник",
  tags: "Тег",
  batches: "База",
  campaigns: "Кампания",
  telegram: "Telegram",
  access: "Подписка",
  consent: "Согласие CRM",
  reply: "Ответ",
};
type Filter = keyof typeof filters;
export default function Crm() {
  const [path, go] = useLocation(),
    section = path.split("/")[2] || "contacts";
  const [choices, select] = useState<Partial<Record<Filter, string>>>({}),
    [since, start] = useState(""),
    [until, end] = useState(""),
    [page, turn] = useState(0);
  const [request, renew] = useState<string>(crypto.randomUUID()),
    [name, title] = useState(""),
    [text, write] = useState(""),
    [link, url] = useState(""),
    [button, caption] = useState("");
  const [photo, attach] = useState<PhotoAttachment | null>(null),
    [blocked, block] = useState(false),
    [notice, say] = useState(""),
    [test, testing] = useState(false);
  const [version, refresh] = useState(0),
    [loading, load] = useState(true),
    [failure, fail] = useState(false);
  const api = trpc.useUtils().client;
  type Person = Awaited<
    ReturnType<typeof api.crm.contacts.query>
  >["people"][number];
  const [people, set] = useState<Person[]>([]);
  const status = trpc.crm.status.useQuery(undefined, {
    refetchInterval: 15000,
  });
  const reports = trpc.crm.reports.useQuery(undefined, {
    enabled: section === "reports",
    refetchInterval: 10000,
  });
  const templates = trpc.crm.templates.useQuery(undefined, {
    enabled: section === "new",
  });
  const preview = trpc.crm.preview.useMutation({ gcTime: 0, retry: false }),
    confirm = trpc.crm.confirm.useMutation({ gcTime: 0, retry: false });
  const busy = preview.isPending || confirm.isPending;
  // Do not display pre-launch audience totals beside fresh campaign receipts.
  // React Query keeps the same data reference for unchanged reports.
  const reportSnapshot = section === "reports" ? reports.data : undefined;
  useEffect(() => {
    let active = true;
    load(true);
    fail(false);
    void (async () => {
      const all: Person[] = [];
      let after: string | undefined;
      do {
        const data = await api.crm.contacts.query({ after });
        if (!active) return;
        all.push(...data.people);
        after = data.next ?? undefined;
      } while (after);
      set(all);
      load(false);
    })().catch(() => {
      if (active) {
        fail(true);
        load(false);
        set([]);
      }
    });
    return () => {
      active = false;
    };
  }, [api, version, reportSnapshot]);
  function values(p: Person, k: Filter): string[] {
    if (k === "reply") return [p.replied ? "Есть ответ" : "Нет ответа"];
    if (k === "access") return [p.reason || "Есть подписка"];
    if (k === "telegram") return [p.telegram_id || p.username ? "Есть" : "Нет"];
    if (k === "tags") return p.tags?.split(/[,;]/).map(t => t.trim()) || [];
    if (k === "consent")
      return [
        p.consent === "granted"
          ? "Заявлено"
          : p.consent === "revoked"
            ? "Отказ"
            : "Неизвестно",
      ];
    if (k === "batches" || k === "campaigns") return p[k];
    return p[k] ? [p[k]!] : [];
  }
  const keys = Object.keys(filters) as Filter[];
  const options = useMemo(
    () =>
      Object.fromEntries(
        keys.map(k => [
          k,
          [...new Set(people.flatMap(p => values(p, k)))].sort(),
        ])
      ) as Record<Filter, string[]>,
    [people]
  );
  const segment = useMemo(
    () =>
      people.filter(
        p =>
          keys.every(k => !choices[k] || values(p, k).includes(choices[k]!)) &&
          (!since || (!!p.date && p.date >= since)) &&
          (!until || (!!p.date && p.date <= until))
      ),
    [choices, since, until, people]
  );
  const ready = segment.filter(p => !p.reason && !p.ownerTest),
    self = people.find(p => p.ownerTest && !p.reason);
  const flags = status.data;
  const draft = {
    name,
    text,
    link: link || undefined,
    button: button || undefined,
    photo: photo?.id,
  };
  const plan = {
    ...draft,
    request,
    ids: (test && self ? [self] : ready).map(p => p.id),
    test,
    segment: JSON.stringify({ choices, since, until }),
  };
  const selected = section === "new" ? ready : segment;
  const sample = selected[page * 25] ?? ready[0];
  let copy = "";
  try {
    copy = renderCopy(text, sample ?? {});
  } catch {
    copy = "Добавьте текст и проверьте переменные.";
  }
  function clear() {
    preview.reset();
    confirm.reset();
    say("");
    turn(0);
  }
  async function act(task: () => Promise<unknown>) {
    say("");
    try {
      await task();
    } catch (e) {
      say((e as Error).message);
    }
  }
  const current =
    preview.data && JSON.stringify(preview.variables) === JSON.stringify(plan)
      ? preview.data
      : null;
  const navigate = (k: string) => {
    clear();
    go("/crm/" + k);
  };
  return (
    <div className="crm">
      <h1>CRM · Telegram</h1>
      <div className="row">
        <strong>
          {!flags
            ? "Статус не получен"
            : flags.stopped
              ? "Аварийный стоп"
              : !flags.connected
                ? "Бот не подключён"
                : flags.live
                  ? "Ручная отправка разрешена"
                  : "Отправка выключена"}
        </strong>
        <Link href="/bot-token">Настроить бота</Link>
        <Link href="/user-account">Личный аккаунт</Link>
        <button
          className="danger"
          disabled={!flags || flags.stopped}
          onClick={() =>
            void act(async () => {
              if (
                window.confirm(
                  "Заблокировать новые исходящие операции этого владельца? Снять стоп сможет администратор."
                )
              ) {
                await api.crm.stop.mutate();
                await status.refetch();
                clear();
              }
            })
          }
        >
          Аварийный стоп
        </button>
      </div>
      <p>
        Только Bot API и прямая подписка /subscribe. Номер и ник не разрешают
        рассылку. Отписки принимаются независимо от отправки.
      </p>
      <nav className="row">
        {Object.entries(pages).map(([k, v]) => (
          <button
            key={k}
            aria-pressed={section === k}
            onClick={() => navigate(k)}
          >
            {v}
          </button>
        ))}
      </nav>
      {notice && <p role="alert">{notice}</p>}
      {section === "import" ? (
        <CrmImport
          done={batch => {
            refresh(n => n + 1);
            select({ batches: batch });
            start("");
            end("");
            navigate("contacts");
          }}
        />
      ) : (
        <>
          {loading ? (
            <p>Загружаем все страницы…</p>
          ) : failure ? (
            <p role="alert">
              База недоступна. Проверьте подключение и миграцию.
            </p>
          ) : (
            <>
              <section>
                <div className="cols">
                  {[
                    ["В CRM", people.length],
                    ["Сегмент", segment.length],
                    ["По подписке", ready.length],
                    ["Исключено", segment.length - ready.length],
                  ].map(([k, v]) => (
                    <div key={k}>
                      <small>{k}</small>
                      <h2>{v}</h2>
                    </div>
                  ))}
                </div>
                <p>
                  Отказ или запрет:{" "}
                  {segment.filter(p => p.reason === "Отказ или запрет").length}{" "}
                  · Без ID:{" "}
                  {
                    segment.filter(p => p.reason === "Нет личного Telegram ID")
                      .length
                  }{" "}
                  · Без прямой подписки:{" "}
                  {
                    segment.filter(p => p.reason === "Нет прямой подписки")
                      .length
                  }{" "}
                  · Только для теста:{" "}
                  {segment.filter(p => p.ownerTest && !p.reason).length} ·
                  Неизвестный исход:{" "}
                  {segment.filter(p => p.reason.startsWith("Исход")).length} ·
                  Дублей ID среди допущенных:{" "}
                  {ready.length - new Set(ready.map(p => p.telegram_id)).size}
                </p>
                <details open={section === "contacts"}>
                  <summary>Фильтры сегмента</summary>
                  <div className="cols">
                    {keys.map(k => (
                      <label key={k}>
                        {filters[k]}
                        <select
                          value={choices[k] || ""}
                          onChange={e => {
                            select({ ...choices, [k]: e.target.value });
                            clear();
                          }}
                        >
                          <option value="">Все</option>
                          {options[k].map(v => (
                            <option key={v} value={v}>
                              {k === "batches" ? v.slice(0, 8) : v}
                            </option>
                          ))}
                        </select>
                      </label>
                    ))}
                    <label>
                      Обращение с
                      <input
                        type="date"
                        value={since}
                        onChange={e => {
                          start(e.target.value);
                          clear();
                        }}
                      />
                    </label>
                    <label>
                      По
                      <input
                        type="date"
                        value={until}
                        onChange={e => {
                          end(e.target.value);
                          clear();
                        }}
                      />
                    </label>
                  </div>
                  <div className="row">
                    <button
                      onClick={() => {
                        select({});
                        start("");
                        end("");
                        clear();
                      }}
                    >
                      Сбросить
                    </button>
                    <button
                      onClick={() => {
                        clear();
                        refresh(n => n + 1);
                      }}
                    >
                      Обновить
                    </button>
                  </div>
                </details>
                {section !== "reports" && (
                  <>
                    <h2>
                      {section === "new"
                        ? "Точный список по подписке"
                        : "Контакты"}
                    </h2>
                    <div className="scroll">
                      <table>
                        <thead>
                          <tr>
                            {[
                              "Контакт",
                              "Услуга",
                              "Подписка",
                              "Источник",
                              "Теги",
                            ].map(k => (
                              <th key={k}>{k}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {selected.slice(page * 25, page * 25 + 25).map(p => (
                            <tr key={p.id}>
                              <td>
                                {p.first_name} {p.last_name}
                                <br />
                                <small>
                                  {p.telegram_id || p.username || p.phone} ·{" "}
                                  {p.language}
                                </small>
                              </td>
                              <td>{p.service}</td>
                              <td>{p.reason || "Есть подписка"}</td>
                              <td>
                                {p.source} {p.date}
                              </td>
                              <td>
                                {p.tags}
                                <button
                                  onClick={() =>
                                    void act(async () => {
                                      const tags = window.prompt(
                                        "Добавить теги через запятую"
                                      );
                                      if (!tags) return;
                                      await api.crm.importPart.mutate({
                                        part: 0,
                                        batch: crypto.randomUUID(),
                                        rows: [
                                          {
                                            telegram_id: p.telegram_id,
                                            phone: p.phone,
                                            username: p.username,
                                            tags,
                                          },
                                        ],
                                      });
                                      refresh(n => n + 1);
                                    })
                                  }
                                >
                                  + Тег
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div className="row">
                      <button disabled={!page} onClick={() => turn(page - 1)}>
                        Назад
                      </button>
                      {page + 1} /{" "}
                      {Math.max(1, Math.ceil(selected.length / 25))}
                      <button
                        disabled={25 * (page + 1) >= selected.length}
                        onClick={() => turn(page + 1)}
                      >
                        Далее
                      </button>
                      {section !== "new" && (
                        <button className="go" onClick={() => navigate("new")}>
                          Создать кампанию →
                        </button>
                      )}
                    </div>
                  </>
                )}
              </section>
              {section === "new" && (
                <section>
                  <h2>Сообщение · Бот</h2>
                  <fieldset disabled={busy}>
                    <label>
                      Шаблон
                      <select
                        value=""
                        onChange={e => {
                          const t = templates.data?.find(
                            t => t.id === e.target.value
                          );
                          if (t) {
                            title(t.name);
                            write(t.text);
                            url(t.link || "");
                            caption(t.button || "");
                            attach(null);
                            clear();
                          }
                        }}
                      >
                        <option value="">Выберите текстовый шаблон</option>
                        {templates.data?.map(t => (
                          <option key={t.id} value={t.id}>
                            {t.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Название
                      <input
                        value={name}
                        onChange={e => title(e.target.value)}
                        maxLength={100}
                      />
                    </label>
                    <div className="row">
                      {["first_name", "company", "service", "language"].map(
                        k => (
                          <button
                            key={k}
                            onClick={() => write(text + ` {{${k}}}`)}
                          >{`{{${k}}}`}</button>
                        )
                      )}
                    </div>
                    <textarea
                      aria-label="Сообщение"
                      value={text}
                      placeholder="Здравствуйте, {{first_name}}!"
                      onChange={e => write(e.target.value)}
                    />
                    <div className="cols">
                      <label>
                        Ссылка с UTM
                        <input
                          value={link}
                          placeholder="https://gptbot.uz/"
                          onChange={e => url(e.target.value)}
                        />
                      </label>
                      <label>
                        Подпись кнопки
                        <input
                          value={button}
                          onChange={e => caption(e.target.value)}
                        />
                      </label>
                    </div>
                    <PhotoAttachmentPicker
                      photo={photo}
                      onChange={attach}
                      onSelectionStart={() => preview.reset()}
                      onBlockedChange={block}
                      onPreviewChange={() => {}}
                    />
                    <button
                      disabled={!name || !text}
                      onClick={() =>
                        void act(async () => {
                          await api.crm.saveTemplate.mutate({
                            ...draft,
                            photo: undefined,
                            id: crypto.randomUUID(),
                          });
                          await templates.refetch();
                          say("Текстовый шаблон сохранён");
                        })
                      }
                    >
                      Сохранить текст и ссылку
                    </button>
                    <h2>
                      Предпросмотр{" "}
                      {current ? `· ${current.count} получ.` : "· пример"}
                    </h2>
                    <div className="bubble">
                      {current?.sample || copy}
                      {(current?.button || button) && (
                        <p>
                          {current?.button?.text || button} →{" "}
                          {current?.button?.url || link}
                        </p>
                      )}
                    </div>
                    <p>
                      Без подтверждения отправки не будет. Для запуска нужен
                      принятый тест текущего текста за 24 часа. Личный аккаунт
                      для кампаний закрыт.
                    </p>
                    {!self && (
                      <p>
                        Для теста настройте ID владельца на сервере и
                        подпишитесь на бота.
                      </p>
                    )}
                    <div className="row">
                      {[true, false].map(t => (
                        <button
                          key={String(t)}
                          disabled={
                            blocked ||
                            !text ||
                            !name ||
                            (t ? !self : !ready.length)
                          }
                          onClick={() =>
                            void act(async () => {
                              testing(t);
                              const id = crypto.randomUUID();
                              renew(id);
                              await preview.mutateAsync({
                                ...plan,
                                request: id,
                                test: t,
                                ids: t ? [self!.id] : ready.map(p => p.id),
                              });
                            })
                          }
                        >
                          {t ? "Проверить тест себе" : "Проверить кампанию"}
                        </button>
                      ))}
                    </div>
                    {current && (
                      <button
                        className="go"
                        disabled={
                          !flags?.live ||
                          !current.flags.live ||
                          !current.flags.connected ||
                          blocked
                        }
                        onClick={() =>
                          void act(async () => {
                            if (
                              !window.confirm(
                                test
                                  ? "Отправить один реальный тест себе?"
                                  : `Отправить ${current.count} получателям?`
                              )
                            )
                              return;
                            const id = await confirm.mutateAsync({
                              ...plan,
                              hash: current.hash,
                              confirmed: true,
                            });
                            clear();
                            say(`В очереди №${id}. Статус — в аналитике.`);
                          })
                        }
                      >
                        {test
                          ? "Подтвердить тест себе"
                          : `Подтвердить запуск · ${current.count}`}
                      </button>
                    )}
                  </fieldset>
                </section>
              )}
              {section === "reports" && (
                <section>
                  <h2>Кампании · все сегменты</h2>
                  <p>
                    Выбранный сегмент: с принятым сообщением —{" "}
                    {
                      segment.filter(p => !p.ownerTest && p.campaigns.length)
                        .length
                    }
                    , с ответом на сообщение —{" "}
                    {segment.filter(p => !p.ownerTest && p.replied).length}.
                    Тестовый аккаунт не учитывается. Принято API не означает
                    доставку, прочтение или продажу.
                  </p>
                  {reports.isError ? (
                    <p role="alert">Отчёт недоступен</p>
                  ) : reports.data?.length === 0 ? (
                    <p>Пока нет запусков CRM</p>
                  ) : (
                    reports.data?.map(r => (
                      <section key={r.id}>
                        <h2>
                          №{r.id} · {r.name}
                        </h2>
                        <strong>{r.phase}</strong>
                        <p>
                          Всего: {r.total} · В очереди: {r.pending} · В работе:{" "}
                          {r.inflight} · Принято API: {r.accepted} · Ошибок:{" "}
                          {r.failed} · Исключено: {r.skipped} · Исход
                          неизвестен: {r.unknown} · Отменено или истёк срок:{" "}
                          {r.cancelled} · Ответов: {r.replies}
                        </p>
                        {!r.stopped &&
                          ["running", "queued"].includes(r.status) && (
                            <div className="row">
                              {(
                                [
                                  r.paused ? "resume" : "pause",
                                  "cancel",
                                ] as const
                              ).map(action => (
                                <button
                                  key={action}
                                  onClick={() =>
                                    void act(async () => {
                                      if (
                                        action !== "pause" &&
                                        !window.confirm("Подтвердить действие?")
                                      )
                                        return;
                                      await api.crm.control.mutate({
                                        id: r.id,
                                        action,
                                      });
                                      await reports.refetch();
                                    })
                                  }
                                >
                                  {action === "cancel"
                                    ? "Отменить"
                                    : action === "pause"
                                      ? "Пауза"
                                      : "Продолжить"}
                                </button>
                              ))}
                            </div>
                          )}
                      </section>
                    ))
                  )}
                </section>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
