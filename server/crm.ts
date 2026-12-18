import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { adminProcedure as ownerOnly, router } from "./_core/trpc";
import { audience, digest, saveContacts } from "./crmStore";
import { manualEnabled, type Snapshot } from "./crmDelivery";
import { fields, renderCopy, trackedLink } from "../shared/crm";
import { getPool } from "./connection";
import { getBotSettings } from "./db";
import { senderFingerprint } from "./senderIdentity";
import { DeliveryService, transaction } from "./delivery/service";
import { decryptSecret, encryptSecret } from "./security/secrets";
import { requirePhotoMetadata } from "./media";

const uuid = z.string().uuid();
const draft = z.object({
  name: z.string().trim().min(1).max(100),
  text: z.string().trim().min(1).max(4000),
  photo: uuid.optional(),
  link: z.string().max(512).optional(),
  button: z.string().trim().min(1).max(48).optional(),
});
const plan = draft.extend({
  ids: z.array(uuid).min(1).max(10000),
  request: uuid,
  test: z.boolean(),
  segment: z.string().max(500),
});
const bad = (message: string) =>
  new TRPCError({ code: "PRECONDITION_FAILED", message });
async function state(owner: number) {
  const bot = await getBotSettings(owner);
  const stopped = Boolean(
    (
      await getPool().query("SELECT 1 FROM crm_stops WHERE owner_id=$1", [
        owner,
      ])
    ).rowCount
  );
  return {
    connected: !!bot?.isValid,
    stopped,
    live: manualEnabled() && !stopped,
    ownerTest: !!process.env.CRM_OWNER_CHAT_ID,
  };
}
async function review(owner: number, input: z.infer<typeof plan>) {
  const [contacts, flags] = await Promise.all([
    audience(owner, input.ids),
    state(owner),
  ]);
  if (contacts.length !== input.ids.length || contacts.some(c => c.reason))
    throw bad("Состав или разрешения изменились. Обновите сегмент.");
  if (
    !input.test &&
    contacts.some(c => c.telegram_id === process.env.CRM_OWNER_CHAT_ID)
  )
    throw bad("Тестовый аккаунт не включается в рассылку");
  if (
    input.test &&
    (contacts.length !== 1 ||
      contacts[0].telegram_id !== process.env.CRM_OWNER_CHAT_ID)
  )
    throw bad("Тест возможен только на настроенный ID владельца с подпиской");
  const fingerprint = flags.connected
    ? await senderFingerprint(owner, "bot")
    : null;
  const file = input.photo
    ? await requirePhotoMetadata(owner, input.photo)
    : null;
  const messages = contacts.map(c => {
    let text: string, url: string | undefined;
    try {
      url = input.link ? trackedLink(input.link, input.request) : undefined;
      text = renderCopy(
        input.text + (url && !input.button ? "\n" + url : ""),
        c
      );
    } catch {
      throw bad("Проверьте переменные и HTTPS-ссылку на GPTBot.uz");
    }
    if ((!url && input.button) || text.length > (file ? 1024 : 4096))
      throw bad("Проверьте кнопку или длину текста с подстановками");
    const snapshot: Snapshot = {
      text,
      stamp: c.stamp,
      profileHash: digest(owner, [
        c.id,
        c.telegram_id,
        c.first_name,
        c.company,
        c.service,
        c.language,
      ]),
      button: input.button && url ? { text: input.button, url } : undefined,
      photo: file ? { id: file.id, sha: file.sha256 } : undefined,
    };
    return { snapshot, id: c.id, recipient: `chat:${c.telegram_id}` };
  });
  const hash = digest(owner, [input, fingerprint, messages]);
  const copyHash = digest(owner, [
    input.text,
    input.link,
    input.button,
    file?.sha256,
    fingerprint,
  ]);
  return { messages, hash, flags, fingerprint, copyHash };
}
export const crmRouter = router({
  importPart: ownerOnly
    .input(
      z.object({
        batch: uuid,
        part: z.number().int().min(0).max(99),
        rows: z
          .array(z.partialRecord(z.enum(fields), z.string().max(1500)))
          .min(1)
          .max(250),
      })
    )
    .mutation(({ ctx, input }) =>
      saveContacts(ctx.user.id, input.batch, input.part, input.rows)
    ),
  contacts: ownerOnly
    .input(z.object({ after: uuid.optional() }))
    .query(async ({ ctx, input }) => {
      const o = ctx.user.id;
      const data = await getPool().query(
        "SELECT id FROM crm_contacts WHERE owner_id=$1 AND ($2::uuid IS NULL OR id>$2) ORDER BY id LIMIT 251",
        [o, input.after ?? null]
      );
      const ids: string[] = data.rows.slice(0, 250).map(r => r.id);
      const people = ids.length ? await audience(o, ids) : [];
      return {
        people: people.map(({ stamp, ...p }) => ({
          ...p,
          ownerTest:
            !!p.telegram_id && p.telegram_id === process.env.CRM_OWNER_CHAT_ID,
        })),
        next: data.rows.length > 250 ? ids[249] : null,
      };
    }),
  status: ownerOnly.query(({ ctx }) => state(ctx.user.id)),
  saveTemplate: ownerOnly
    .input(draft.extend({ id: uuid }))
    .mutation(async ({ ctx, input }) => {
      const o = ctx.user.id;
      await getPool().query(
        "INSERT INTO crm_templates(owner_id,id,body) VALUES($1,$2,$3) ON CONFLICT(owner_id,id) DO UPDATE SET body=excluded.body",
        [
          o,
          input.id,
          encryptSecret(JSON.stringify(input), `template:${o}:${input.id}`),
        ]
      );
      return true;
    }),
  templates: ownerOnly.query(async ({ ctx }) => {
    const o = ctx.user.id;
    const data = await getPool().query(
      "SELECT id,body FROM crm_templates WHERE owner_id=$1 ORDER BY id",
      [o]
    );
    return data.rows.map(
      r =>
        JSON.parse(decryptSecret(r.body, `template:${o}:${r.id}`)) as z.infer<
          typeof draft
        > & { id: string }
    );
  }),
  preview: ownerOnly.input(plan).mutation(async ({ ctx, input }) => {
    const { messages, hash, flags } = await review(ctx.user.id, input);
    return {
      hash,
      flags,
      count: messages.length,
      sample: messages[0].snapshot.text,
      button: messages[0].snapshot.button,
    };
  }),
  confirm: ownerOnly
    .input(
      plan.extend({ hash: z.string().length(64), confirmed: z.literal(true) })
    )
    .mutation(async ({ ctx, input }) => {
      const { hash, confirmed, ...data } = input,
        owner = ctx.user.id;
      const {
        messages,
        flags,
        fingerprint,
        hash: current,
        copyHash,
      } = await review(owner, data);
      if (hash !== current || !flags.live || !fingerprint)
        throw bad("Запуск закрыт или предварительный просмотр устарел");
      const db = getPool();
      return transaction(db, async tx => {
        await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
          `crm:${owner}`,
        ]);
        const prior = await tx.query(
          "SELECT digest,broadcast_id FROM crm_runs WHERE owner_id=$1 AND request_id=$2",
          [owner, data.request]
        );
        if (prior.rowCount) {
          if (prior.rows[0].digest !== hash)
            throw bad("Запуск уже подтверждён для другого снимка");
          return Number(prior.rows[0].broadcast_id);
        }
        if (
          (await tx.query("SELECT 1 FROM crm_stops WHERE owner_id=$1", [owner]))
            .rowCount
        )
          throw bad("Аварийный стоп");
        if (!data.test) {
          const test = await tx.query(
            `SELECT 1 FROM crm_runs r JOIN delivery_campaigns c ON c.owner_id=r.owner_id AND c.broadcast_id=r.broadcast_id AND c.kind='bot'
          JOIN deliveries d ON d.campaign_id=c.id AND d.state='accepted' AND d.recipient=$3
          WHERE r.owner_id=$1 AND r.approved=$2 AND r.is_test AND NOT c.is_dry_run AND d.updated_at>now()-interval '24 hours' LIMIT 1`,
            [owner, copyHash, `chat:${process.env.CRM_OWNER_CHAT_ID}`]
          );
          if (!test.rowCount)
            throw bad(
              "Сначала получите принятый Telegram тест этого текста на аккаунт владельца (24 часа)"
            );
        }
        const recipients = messages.map(m => m.recipient);
        // A new browser tab may issue a new UUID for the same work. Reject an
        // overlapping live audience, even with a different campaign label.
        const busy = await tx.query(
          `SELECT 1 FROM deliveries d JOIN delivery_campaigns c ON c.id=d.campaign_id
          WHERE c.owner_id=$1 AND c.kind='bot' AND NOT c.is_dry_run AND d.recipient=ANY($2::text[])
          AND d.state IN ('pending','inflight','unknown') LIMIT 1`,
          [owner, recipients]
        );
        if (busy.rowCount)
          throw bad(
            "Есть активная отправка или неизвестный исход. Проверьте аналитику."
          );
        const result = await tx.query(
          `INSERT INTO broadcasts("userId",name,message,"parseMode","delaySeconds","isDryRun","totalRecipients") VALUES($1,$2,$3,'None',2,false,$4) RETURNING id`,
          [
            owner,
            (data.test ? "Тест · " : "") + data.name,
            data.text,
            recipients.length,
          ]
        );
        const id = Number(result.rows[0].id);
        await tx.query(
          `INSERT INTO campaign_snapshots(owner_id,kind,broadcast_id,request_key,recipients,sender_fingerprint) VALUES($1,'bot',$2,$3,$4,$5)`,
          [
            owner,
            id,
            `crm:${data.request}`,
            JSON.stringify(recipients),
            fingerprint,
          ]
        );
        await tx.query(
          "INSERT INTO crm_runs(owner_id,broadcast_id,request_id,digest,approved,is_test) VALUES($1,$2,$3,$4,$5,$6)",
          [owner, id, data.request, hash, copyHash, data.test]
        );
        const snapshots = messages.map(m =>
          encryptSecret(
            JSON.stringify(m.snapshot),
            `message:${owner}:${id}:${m.recipient}`
          )
        );
        await tx.query(
          `INSERT INTO crm_messages(owner_id,broadcast_id,contact_id,recipient,snapshot) SELECT $1,$2,* FROM unnest($3::uuid[],$4::text[],$5::text[])`,
          [owner, id, messages.map(m => m.id), recipients, snapshots]
        );
        await new DeliveryService(db).enqueueCampaign(
          {
            ownerId: owner,
            kind: "bot",
            broadcastId: id,
            recipients,
            message: data.text,
            parseMode: "None",
            delaySeconds: 2,
            isDryRun: false,
            senderFingerprint: fingerprint,
            expiresAt: new Date(Date.now() + 86400000),
          },
          tx
        );
        await tx.query(
          "INSERT INTO audit_events(owner_id,action,target) VALUES($1,'crm.confirm',$2)",
          [owner, `bot:${id}`]
        );
        return id;
      });
    }),
  stop: ownerOnly.mutation(({ ctx }) =>
    transaction(getPool(), async tx => {
      const o = ctx.user.id;
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
        `crm:${o}`,
      ]);
      await tx.query(
        "INSERT INTO crm_stops(owner_id) VALUES($1) ON CONFLICT DO NOTHING",
        [o]
      );
      await tx.query(
        "INSERT INTO audit_events(owner_id,action,target) VALUES($1,'crm.stop','outbound')",
        [o]
      );
      return true;
    })
  ),
  control: ownerOnly
    .input(
      z.object({
        id: z.number().int().positive(),
        action: z.enum(["pause", "resume", "cancel"]),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const owner = ctx.user.id;
      await transaction(getPool(), async tx => {
        const changed = await tx.query(
          `UPDATE crm_runs r SET paused=$3,stopped=$4 WHERE owner_id=$1 AND broadcast_id=$2 AND (NOT stopped OR $4)
        AND EXISTS(SELECT 1 FROM delivery_campaigns c WHERE c.owner_id=r.owner_id AND c.broadcast_id=r.broadcast_id AND c.kind='bot' AND c.status IN ('queued','running','stopping'))`,
          [owner, input.id, input.action === "pause", input.action === "cancel"]
        );
        if (!changed.rowCount) throw bad("Кампания недоступна");
        await tx.query(
          "INSERT INTO audit_events(owner_id,action,target) VALUES($1,$2,$3)",
          [owner, `crm.${input.action}`, `bot:${input.id}`]
        );
      });
      if (input.action === "cancel")
        await new DeliveryService(getPool()).cancelCampaign(
          owner,
          "bot",
          input.id
        );
      return true;
    }),
  reports: ownerOnly.query(async ({ ctx }) => {
    const data = await getPool().query(
      `SELECT b.id,b.name,r.paused,r.stopped,r.is_test,c.status,
      count(*)::int total,count(*) FILTER(WHERE d.state='accepted')::int accepted,count(*) FILTER(WHERE d.state='failed')::int failed,
      count(*) FILTER(WHERE d.state='suppressed')::int skipped,count(*) FILTER(WHERE d.state='unknown')::int unknown,
      count(*) FILTER(WHERE d.state='inflight')::int inflight,count(*) FILTER(WHERE d.state='pending')::int pending,
      count(*) FILTER(WHERE d.state IN ('cancelled','expired'))::int cancelled,
      count(*) FILTER(WHERE EXISTS(SELECT 1 FROM audit_events a WHERE a.owner_id=c.owner_id AND a.action='pilot.reply' AND a.target=d.id::text))::int replies
      FROM crm_runs r JOIN broadcasts b ON b.id=r.broadcast_id AND b."userId"=r.owner_id
      JOIN delivery_campaigns c ON c.owner_id=r.owner_id AND c.kind='bot' AND c.broadcast_id=r.broadcast_id JOIN deliveries d ON d.campaign_id=c.id
      WHERE r.owner_id=$1 GROUP BY b.id,c.id,r.paused,r.stopped,r.is_test ORDER BY b.id DESC`,
      [ctx.user.id]
    );
    return data.rows.map(r => ({
      ...r,
      phase:
        r.status === "stopping"
          ? "Останавливается"
          : r.unknown
            ? "Неизвестный исход — проверить"
            : r.stopped
              ? "Отменена"
              : r.paused
                ? "На паузе"
                : r.status === "queued"
                  ? "В очереди"
                  : r.status === "running"
                    ? "Выполняется"
                    : r.status === "completed"
                      ? "Завершена"
                      : r.status === "expired"
                        ? "Истёк срок"
                        : "Проверить ошибку",
      id: Number(r.id),
      name: String(r.name),
    }));
  }),
});
