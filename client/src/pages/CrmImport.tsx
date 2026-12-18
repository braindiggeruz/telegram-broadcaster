import { useMemo, useState } from "react";
import { fields, labels, preview, infer } from "@shared/crm";
import { parseRecipientCsv } from "@shared/recipients";
import { crmFile } from "@/lib/crmFile";
import { trpc } from "@/lib/trpc";

export default function CrmImport({ done }: { done: (batch: string) => void }) {
  const [sheets, setSheets] = useState<{ name: string; rows: string[][] }[]>(
      []
    ),
    [rows, setRows] = useState<string[][]>([]);
  const [mapping, map] = useState<string[]>([]),
    [header, head] = useState(true),
    [paste, setPaste] = useState("");
  const [busy, work] = useState(false),
    [message, report] = useState(""),
    [batch, setBatch] = useState(crypto.randomUUID()),
    [finished, finish] = useState(false);
  const save = trpc.crm.importPart.useMutation({ gcTime: 0, retry: false });
  const check = useMemo(() => {
    try {
      return { ...preview(rows, mapping, header), issue: "" };
    } catch (e) {
      return {
        contacts: [],
        errors: [],
        duplicates: 0,
        issue: (e as Error).message,
      };
    }
  }, [rows, mapping, header]);
  function choose(data: string[][]) {
    const x = infer(data);
    map(x.mapping);
    head(x.header);
    setRows(data);
    setBatch(crypto.randomUUID());
    finish(false);
    report("");
  }
  async function load(file?: File) {
    if (busy) return;
    work(true);
    setRows([]);
    setSheets([]);
    finish(false);
    report("");
    try {
      if ((file && file.size > 5242880) || (!file && paste.length > 5242880))
        throw Error("До 5 МБ");
      const list = file
        ? await crmFile(await file.arrayBuffer())
        : [{ name: "Текст", rows: parseRecipientCsv(paste) }];
      if (!list.length) throw Error("Нет листов с данными");
      choose(list[0].rows);
      setSheets(list);
      setPaste("");
    } catch (e) {
      report((e as Error).message.slice(0, 160));
    } finally {
      work(false);
    }
  }
  async function submit() {
    work(true);
    let created = 0,
      updated = 0,
      revoked = 0;
    try {
      for (let offset = 0; offset < check.contacts.length; offset += 250) {
        const r = await save.mutateAsync({
          batch,
          part: offset / 250,
          rows: check.contacts.slice(offset, offset + 250),
        });
        created += r.created;
        updated += r.updated;
        revoked += r.revoked;
        report(`Сохранено ${created + updated} из ${check.contacts.length}`);
      }
      report(
        `Создано: ${created} · Обновлено: ${updated} · Запретов: ${revoked} · Дубликатов в файле: ${check.duplicates}`
      );
      finish(true);
    } catch (e) {
      report(
        `Подтверждено ${created + updated}. ${(e as Error).message} Повтор без изменений безопасен.`
      );
    } finally {
      work(false);
      save.reset();
    }
  }
  const display = check.errors.length
    ? check.errors.slice(0, 10).map(e => e.row)
    : rows.map((_, i) => i).slice(Number(header), Number(header) + 5);
  return (
    <section>
      <h2>1. Загрузите базу</h2>
      <p>
        Файл разбирается в браузере. На сервер попадут только сопоставленные
        поля после подтверждения. Согласие из CRM не заменяет личную подписку.
      </p>
      <fieldset disabled={busy}>
        <label
          className="drop"
          onDragOver={e => e.preventDefault()}
          onDrop={e => {
            e.preventDefault();
            const f = e.dataTransfer.files[0];
            if (f) void load(f);
          }}
        >
          Перетащите XLSX, XLS, CSV или TXT · до 5 МБ
          <input
            type="file"
            accept=".xlsx,.xls,.csv,.txt"
            onChange={e => {
              const f = e.target.files?.[0];
              if (f) void load(f);
              e.target.value = "";
            }}
          />
        </label>
        <textarea
          aria-label="Вставить контакты"
          placeholder="Или вставьте строки из CRM"
          value={paste}
          onChange={e => setPaste(e.target.value)}
        />
        <button disabled={!paste.trim()} onClick={() => void load()}>
          Разобрать список
        </button>
        {sheets.length > 1 && (
          <select
            aria-label="Лист"
            onChange={e => {
              try {
                choose(sheets[+e.target.value].rows);
              } catch {
                setRows([]);
                report("Проверьте размер листа");
              }
            }}
          >
            {sheets.map((s, i) => (
              <option key={i} value={i}>
                {s.name}
              </option>
            ))}
          </select>
        )}
      </fieldset>
      {!!rows.length && !finished && (
        <fieldset disabled={busy}>
          <h2>2. Проверьте столбцы</h2>
          <label>
            <input
              type="checkbox"
              checked={header}
              onChange={e => head(e.target.checked)}
            />{" "}
            Первая строка — заголовок
          </label>
          <div className="cols">
            {mapping.map((k, i) => (
              <label key={i}>
                {header ? rows[0][i] || `Столбец ${i + 1}` : `Столбец ${i + 1}`}
                <select
                  value={k}
                  onChange={e =>
                    map(mapping.map((f, j) => (i === j ? e.target.value : f)))
                  }
                >
                  <option value="">Пропустить</option>
                  {fields.map(f => (
                    <option key={f} value={f}>
                      {labels[f]}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <h2>
            3. {check.contacts.length} контактов · {check.duplicates} дублей ·{" "}
            {check.errors.length} ошибок
          </h2>
          <p>
            {check.issue ||
              (check.errors.length
                ? "Исправьте строки ниже. Показаны первые 10 ошибок."
                : "Предпросмотр исходных строк. Отказы сохраняются и блокируют отправку.")}
          </p>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Строка</th>
                  {mapping.map((_, i) => (
                    <th key={i}>{header ? rows[0][i] : i + 1}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {display.map(i => (
                  <tr key={i}>
                    <th>
                      {i + 1} {check.errors.find(e => e.row === i)?.reason}
                    </th>
                    {mapping.map((_, j) => (
                      <td key={j}>
                        <input
                          aria-label={`Строка ${i + 1}, столбец ${j + 1}`}
                          value={rows[i][j] || ""}
                          onChange={e => {
                            const data = rows.slice();
                            data[i] = [...rows[i]];
                            data[i][j] = e.target.value;
                            setRows(data);
                          }}
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button
            className="go"
            disabled={!!check.errors.length || !check.contacts.length}
            onClick={() => void submit()}
          >
            Сохранить в CRM
          </button>
        </fieldset>
      )}
      <p role="status">{message}</p>
      {finished && (
        <button className="go" onClick={() => done(batch)}>
          Выбрать сегмент →
        </button>
      )}
    </section>
  );
}
