export const labels = {
  first_name: "Имя",
  last_name: "Фамилия",
  phone: "Телефон",
  username: "Telegram username",
  telegram_id: "Telegram ID",
  company: "Компания",
  language: "Язык",
  service: "Услуга",
  source: "Источник",
  date: "Дата обращения",
  comment: "Комментарий",
  status: "Статус клиента",
  consent: "Согласие",
  consent_source: "Источник согласия",
  consent_date: "Дата согласия",
  tags: "Теги",
};
export type Field = keyof typeof labels;
export type Contact = Partial<Record<Field, string>>;
export const fields = Object.keys(labels) as Field[];
const aliases: Record<Field, string[]> = {
  first_name: ["name", "фио", "клиент", "ism", "имя клиента"],
  last_name: ["surname", "familiya"],
  phone: [
    "тел",
    "телефон клиента",
    "мобильный",
    "номер",
    "номер телефона",
    "telephone",
    "mobile",
    "telefon",
    "phone number",
  ],
  username: [
    "telegram",
    "телеграм",
    "ник",
    "tg username",
    "tg",
    "юзернейм",
    "telegram контакт",
  ],
  telegram_id: [
    "tg id",
    "telegram user id",
    "chat id",
    "user id",
    "telegram chat id",
    "id telegram",
  ],
  company: ["организация", "kompaniya"],
  language: ["язык клиента", "lang", "til"],
  service: ["интерес", "услуга клиента", "интересующая услуга", "xizmat"],
  source: ["источник заявки", "lead source", "manba"],
  date: [
    "lead date",
    "дата",
    "дата заявки",
    "дата последнего обращения",
    "last contact",
    "sana",
  ],
  comment: ["comments", "заметка", "примечание", "изоҳ", "izoh"],
  status: ["статус", "client status", "этап"],
  consent: [
    "статус согласия",
    "согласие на рассылку",
    "opt in",
    "consent status",
    "rozilik",
  ],
  consent_source: ["opt in source"],
  consent_date: ["дата получения согласия", "opt in date"],
  tags: ["метки", "tag"],
};
const key = (s: string) => s.toLowerCase().replace(/[^a-zа-яё0-9]/g, "");
export function infer(rows: string[][]) {
  const width = rows.reduce((n, r) => Math.max(n, r.length), 0);
  if (!width || width > 64 || rows.length > 20000)
    throw Error("До 20 000 строк и 64 столбцов");
  const mapping = Array.from(
    { length: width },
    (_, i) =>
      fields.find(f =>
        [f, labels[f], ...aliases[f]].some(
          n => key(n) === key(rows[0][i] || "")
        )
      ) || ""
  );
  const header = mapping.some(Boolean);
  if (!header)
    for (let i = 0; i < width; i++) {
      const s = rows[0][i]?.trim() || "";
      if (/^(@|(?:https?:\/\/)?t\.me\/)/i.test(s)) mapping[i] = "username";
      else if (/^(\+|998|\d{9}$)/.test(s)) mapping[i] = "phone";
      else if (/^\d+$/.test(s)) mapping[i] = "telegram_id";
      else if (width === 1) mapping[i] = "username";
    }
  return { mapping, header };
}
function dateValue(value: string) {
  const s = value.replace(
    /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/,
    (_, d, m, y) => `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`
  );
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(s) ||
    !Number.isFinite(Date.parse(s)) ||
    new Date(s).toISOString().slice(0, 10) !== s
  )
    throw Error("Проверьте дату: ДД.ММ.ГГГГ");
  return s;
}
export function normalize(raw: Contact): Contact {
  const p: Contact = {};
  for (const field of fields) {
    const v = raw[field]?.trim();
    if (!v) continue;
    if (
      v.length > (field === "comment" ? 1500 : 180) ||
      /[\x00-\x08\x0b-\x1f\u202a-\u202e]/.test(v)
    )
      throw Error(`Проверьте поле «${labels[field]}»`);
    p[field] = v;
  }
  if (p.phone) {
    let digits = p.phone.replace(/[\s()-]/g, "").replace(/^00/, "+");
    if (/^\d{9}$/.test(digits)) digits = "998" + digits;
    digits = digits.replace(/^\+/, "");
    if (
      !/^[1-9]\d{7,14}$/.test(digits) ||
      (digits.startsWith("998") && !/^998[1-9]\d{8}$/.test(digits))
    )
      throw Error("Проверьте телефон");
    p.phone = "+" + digits;
  }
  if (p.username) {
    const name = p.username
      .toLowerCase()
      .replace(/^(?:https?:\/\/)?(?:t\.me|telegram\.me)\//, "")
      .replace(/^@/, "")
      .replace(/\/$/, "");
    if (!/^[a-z][a-z0-9_]{3,30}[a-z0-9]$/.test(name))
      throw Error("Проверьте Telegram username");
    p.username = "@" + name;
  }
  if (
    p.telegram_id &&
    (!/^[1-9]\d{0,15}$/.test(p.telegram_id) || Number(p.telegram_id) >= 2 ** 52)
  )
    throw Error("Нужен личный Telegram ID");
  if (!p.phone && !p.username && !p.telegram_id)
    throw Error("Нужен телефон, username или ID");
  if (p.language) {
    const l = p.language.toLowerCase();
    p.language = /^(ru|рус|русский|russian)$/.test(l)
      ? "RU"
      : /^(uz|уз|узбекский|o[’ʻ‘\x27]?zbek(cha)?|uzbek)$/.test(l)
        ? "UZ"
        : "";
    if (!p.language) throw Error("Язык: RU или UZ");
  }
  if (p.date) p.date = dateValue(p.date);
  if (p.consent_date) {
    p.consent_date = dateValue(p.consent_date);
    if (Date.parse(p.consent_date) > Date.now() + 86400000)
      throw Error("Будущая дата согласия");
  }
  if (p.consent) {
    const c = p.consent.toLowerCase();
    if (
      /^(нет|0|false|no|denied|revoked|отозвано|отказ|отписан[аы]?|отписка|stop|unsubscribed|opt[- ]?out|yo[’ʻ‘\x27]?q)$/.test(
        c
      )
    )
      p.consent = "revoked";
    else if (
      /^(да|1|true|yes|granted|confirmed|подтверждено|ha|opt[- ]?in)$/.test(c)
    )
      p.consent = "granted";
    else if (/^(unknown|неизвестно|не подтверждено|pending)$/.test(c))
      p.consent = "unknown";
    else throw Error("Согласие: да, нет или неизвестно");
  }
  if (
    /^(отписан[аы]?|отписка|unsubscribed|do not contact|не писать)$/i.test(
      p.status || ""
    )
  )
    p.consent = "revoked";
  return p;
}
export const identities = (p: Contact) =>
  [
    p.telegram_id && `chat:${p.telegram_id}`,
    p.phone && `phone:${p.phone}`,
    p.username && `username:${p.username.slice(1)}`,
  ].filter((v): v is string => !!v);
export function mergeContact(a: Contact, b: Contact) {
  if (
    a.username &&
    a.username === b.username &&
    (b.phone || b.telegram_id) &&
    !(
      (a.phone && a.phone === b.phone) ||
      (a.telegram_id && a.telegram_id === b.telegram_id)
    )
  )
    throw Error("Для объединения недостаточно одного username");
  for (const field of ["telegram_id", "phone", "username"] as const)
    if (a[field] && b[field] && a[field] !== b[field])
      throw Error("Конфликт идентификаторов");
  const out = { ...a, ...b };
  if (a.source) out.source = a.source;
  if (a.date && a.date > (b.date || "")) out.date = a.date;
  if (a.tags || b.tags)
    out.tags = [
      ...new Set(
        [a.tags, b.tags]
          .join(",")
          .split(/[,;]/)
          .map(t => t.trim())
          .filter(Boolean)
      ),
    ].join(", ");
  if (
    a.consent === "revoked" ||
    !b.consent ||
    (b.consent === "unknown" && a.consent)
  ) {
    for (const f of ["consent", "consent_date", "consent_source"] as const)
      out[f] = a[f];
  } else if (b.consent) {
    out.consent_source = b.consent_source;
    out.consent_date = b.consent_date;
  }
  return normalize(out);
}
export function preview(rows: string[][], mapping: string[], header: boolean) {
  const errors: { row: number; reason: string }[] = [];
  const contacts: Contact[] = [],
    seen = new Map<string, number>();
  let duplicates = 0;
  const keys = mapping.filter(Boolean);
  if (keys.length !== new Set(keys).size)
    throw Error("Одно поле сопоставлено дважды");
  rows.forEach((row, i) => {
    if ((!i && header) || !row.some(v => v.trim())) return;
    try {
      const raw: Contact = {};
      mapping.forEach((k, j) => {
        if (k && fields.includes(k as Field)) raw[k as Field] = row[j];
      });
      if (
        mapping.length === 1 &&
        !header &&
        ["telegram_id", "username", "phone"].includes(mapping[0])
      ) {
        const v = row[0].trim();
        if (/^@|^(?:https?:\/\/)?t\.me\//i.test(v)) {
          delete raw.phone;
          delete raw.telegram_id;
          raw.username = v;
        } else if (/^\+/.test(v)) {
          delete raw.username;
          delete raw.telegram_id;
          raw.phone = v;
        }
      }
      const p = normalize(raw),
        ids = new Set(
          identities(p).flatMap(k => (seen.has(k) ? [seen.get(k)!] : []))
        );
      if (ids.size > 1) throw Error("Данные разных контактов");
      const [old] = ids,
        index = old ?? contacts.length;
      contacts[index] =
        old === undefined ? p : mergeContact(contacts[index], p);
      if (old !== undefined) duplicates++;
      identities(contacts[index]).forEach(k => seen.set(k, index));
    } catch (e) {
      errors.push({ row: i, reason: (e as Error).message });
    }
  });
  if (contacts.length > 10000)
    throw Error("До 10 000 разных контактов в одном импорте");
  return { contacts, duplicates, errors };
}
export function renderCopy(template: string, p: Contact) {
  if (
    /\{\{|\}\}/.test(
      template.replace(/{{(first_name|company|language|service)}}/g, "")
    )
  )
    throw Error("Неизвестная переменная");
  const text = template
    .trim()
    .replace(
      /{{(first_name|company|language|service)}}/g,
      (_, f: Field) => p[f] || ""
    )
    .replace(/ +([,.!])/g, "$1")
    .replace(/ {2,}/g, " ");
  if (!text) throw Error("Пустое сообщение");
  return (
    text +
    "\n\n" +
    (p.language === "UZ" ? "Obunani bekor qilish" : "Отписаться") +
    ": /stop"
  );
}
export function trackedLink(value: string, campaign: string) {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.password ||
    url.username ||
    !["gptbot.uz", "www.gptbot.uz"].includes(url.hostname) ||
    url.port
  )
    throw Error("Нужна HTTPS-ссылка GPTBot.uz");
  url.searchParams.set("utm_source", "telegram");
  url.searchParams.set("utm_medium", "messenger");
  url.searchParams.set("utm_campaign", campaign);
  return url.href;
}
