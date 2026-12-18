import { createHmac, randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { getPool } from "./connection";
import { transaction } from "./delivery/service";
import { encryptSecret, decryptSecret } from "./security/secrets";
import {
  normalize,
  identities,
  mergeContact,
  type Contact,
} from "../shared/crm";

export function digest(owner: number, data: unknown) {
  if (!process.env.ENCRYPTION_KEY) throw Error("CRM_KEY_REQUIRED");
  return createHmac("sha256", process.env.ENCRYPTION_KEY)
    .update(JSON.stringify(["crm-v1", owner, data]))
    .digest("hex");
}
const conflict = (message: string) =>
  new TRPCError({ code: "CONFLICT", message });
type Stored = {
  id: string;
  profile: string;
  keys: string[];
  batches: string[];
};
type Report = { created: number; updated: number; revoked: number };
const profile = (owner: number, r: Stored): Contact =>
  JSON.parse(decryptSecret(r.profile, `crm:${owner}:${r.id}`));
export async function saveContacts(
  owner: number,
  batch: string,
  part: number,
  contacts: Contact[]
): Promise<Report> {
  const rows = contacts.map(c => {
    try {
      return normalize(c);
    } catch {
      throw conflict("Проверьте поля и идентификаторы");
    }
  });
  const hash = digest(owner, rows);
  return transaction(getPool(), async tx => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
      `crm:${owner}`,
    ]);
    const prior = await tx.query(
      "SELECT digest,report FROM crm_batches WHERE owner_id=$1 AND batch=$2 AND part=$3",
      [owner, batch, part]
    );
    if (prior.rowCount) {
      if (prior.rows[0].digest !== hash)
        throw conflict("Часть файла изменилась. Начните новый импорт");
      return prior.rows[0].report;
    }
    const keys = (p: Contact) => identities(p).map(k => digest(owner, k));
    const existing = await tx.query<Stored>(
      "SELECT id,profile,keys,batches FROM crm_contacts WHERE owner_id=$1 AND keys && $2::text[] FOR UPDATE",
      [owner, rows.flatMap(keys)]
    );
    const index = new Map<string, Stored>(),
      changed = new Map<string, Stored>();
    for (const r of existing.rows) for (const k of r.keys) index.set(k, r);
    const report = { created: 0, updated: 0, revoked: 0 },
      suppress = new Set<string>();
    for (const [i, p] of rows.entries()) {
      const matches = new Set(
        keys(p).flatMap(k => (index.has(k) ? [index.get(k)!] : []))
      );
      const [old] = matches;
      const id = old?.id ?? randomUUID();
      let next = p;
      if (old) {
        const prev = profile(owner, old);
        // A mutable handle alone must not attach another person's ID or phone.
        const shared =
          (p.telegram_id && p.telegram_id === prev.telegram_id) ||
          (p.phone && p.phone === prev.phone);
        if (matches.size > 1 || ((p.telegram_id || p.phone) && !shared))
          throw conflict(
            `Конфликт контакта №${i + 1} в части ${part + 1}. Проверьте ID и телефон.`
          );
        try {
          next = mergeContact(prev, p);
        } catch {
          throw conflict(
            `Разные идентификаторы: №${i + 1} в части ${part + 1}`
          );
        }
        report.updated++;
      } else report.created++;
      if (next.consent === "revoked") {
        report.revoked++;
        for (const k of identities(next)) suppress.add(k);
      }
      const item = {
        id,
        keys: keys(next),
        batches: [...new Set([...(old?.batches || []), batch])],
        profile: encryptSecret(JSON.stringify(next), `crm:${owner}:${id}`),
      };
      for (const k of item.keys) index.set(k, item);
      changed.set(id, item);
    }
    await tx.query(
      `INSERT INTO crm_contacts(owner_id,id,keys,batches,profile)
      SELECT $1,id,keys,batches,profile FROM jsonb_to_recordset($2::jsonb) AS t(id uuid,keys text[],batches uuid[],profile text)
      ON CONFLICT(owner_id,id) DO UPDATE SET keys=excluded.keys,batches=excluded.batches,profile=excluded.profile,updated_at=now()`,
      [owner, JSON.stringify([...changed.values()])]
    );
    // Imported consent never writes an allow. Explicit withdrawals survive old clients and rollbacks.
    if (suppress.size) {
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
        `tg-sender:${owner}:bot`,
      ]);
      await tx.query(
        `INSERT INTO contact_permissions(owner_id,kind,recipient,allowed,source,suppressed_at)
        SELECT $1,'bot',recipient,false,'crm:withdrawal',now() FROM unnest($2::text[]) recipient
        ON CONFLICT(owner_id,kind,recipient) DO UPDATE SET allowed=false,source='crm:withdrawal',suppressed_at=coalesce(contact_permissions.suppressed_at,now()),updated_at=now()`,
        [owner, [...suppress]]
      );
    }
    await tx.query(
      "INSERT INTO crm_batches(owner_id,batch,part,digest,report) VALUES($1,$2,$3,$4,$5)",
      [owner, batch, part, hash, report]
    );
    await tx.query(
      "INSERT INTO audit_events(owner_id,action,target) VALUES($1,'crm.import',$2)",
      [owner, `${batch}:${part}`]
    );
    return report;
  });
}

export async function audience(owner: number, ids?: string[]) {
  const db = getPool();
  const rows = await db.query<Stored>(
    "SELECT id,profile,keys,batches FROM crm_contacts WHERE owner_id=$1 AND ($2::uuid[] IS NULL OR id=ANY($2)) ORDER BY id LIMIT 10001",
    [owner, ids ?? null]
  );
  if (rows.rows.length > 10000)
    throw conflict("Выберите базу до 10 000 контактов");
  const profiles = rows.rows.map(r => ({
    ...profile(owner, r),
    id: r.id,
    batches: r.batches,
  }));
  const keys = profiles.flatMap(identities);
  const permissions = await db.query(
    `SELECT recipient,bool_or(NOT allowed OR suppressed_at IS NOT NULL) blocked,
    bool_or(kind='bot' AND allowed AND source='telegram:/subscribe:direct' AND suppressed_at IS NULL) direct,
    max(updated_at::text) FILTER(WHERE kind='bot') stamp FROM contact_permissions WHERE owner_id=$1 AND recipient=ANY($2::text[]) GROUP BY recipient`,
    [owner, keys]
  );
  const allowed = new Map(permissions.rows.map(r => [r.recipient, r]));
  const history = await db.query(
    `SELECT d.recipient,array_agg(DISTINCT c.broadcast_id) campaigns,
    bool_or(a.target IS NOT NULL) replied FROM deliveries d JOIN delivery_campaigns c ON c.id=d.campaign_id
    LEFT JOIN audit_events a ON a.owner_id=c.owner_id AND a.action='pilot.reply' AND a.target=d.id::text
    WHERE c.owner_id=$1 AND c.kind='bot' AND NOT c.is_dry_run AND d.state='accepted' AND d.recipient=ANY($2::text[]) GROUP BY d.recipient`,
    [owner, keys]
  );
  const events = new Map(history.rows.map(r => [r.recipient, r]));
  const exclusions = await db.query(
    `SELECT DISTINCT d.recipient FROM delivery_campaigns c JOIN deliveries d ON d.campaign_id=c.id
    WHERE c.owner_id=$1 AND c.kind='bot' AND NOT c.is_dry_run AND d.state='unknown' AND d.recipient=ANY($2::text[])`,
    [owner, keys]
  );
  const uncertain = new Set(exclusions.rows.map(r => r.recipient));
  return profiles.map(p => {
    const chat = `chat:${p.telegram_id}`,
      perm = allowed.get(chat),
      h = events.get(chat);
    const blocked =
      p.consent === "revoked" ||
      identities(p).some(k => allowed.get(k)?.blocked);
    const reason = blocked
      ? "Отказ или запрет"
      : uncertain.has(chat)
        ? "Исход неизвестен — не повторять"
        : !p.telegram_id
          ? "Нет личного Telegram ID"
          : !perm?.direct
            ? "Нет прямой подписки"
            : "";
    return {
      ...p,
      reason,
      stamp: String(perm?.stamp || ""),
      campaigns: (h?.campaigns ?? []).map(String) as string[],
      replied: Boolean(h?.replied),
    };
  });
}
