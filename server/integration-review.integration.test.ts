import { createHash, createHmac, randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import type { Server } from "node:http";
import express from "express";
import { Pool } from "pg";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { closePool, databasePoolConfig, getPool } from "./connection";
import * as db from "./db";
import * as identity from "./senderIdentity";
import { createCampaign } from "./campaigns";
import { pilotDigest, pilotTransport } from "./delivery/pilot";
import { manualTransport } from "./crmDelivery";
import { audience } from "./crmStore";
import { runWorkerOnce } from "./delivery/worker";
import { campaignPreview } from "../shared/campaignPreview";
import { dashboard } from "./dashboard";
import { appRouter } from "./routers";
import { tickAutomations } from "./automation";
import { registerTelegramWebhook } from "./telegramWebhook";
import { telegramTransport } from "./telegramTransport";
import { setContactPermission } from "./delivery";

const url = process.env.TEST_DATABASE_URL;
describe.skipIf(!url)("adversarial integration review regression", () => {
  const schema = `review_test_${randomUUID().replaceAll("-", "")}`;
  const ownerId = 85001;
  const tokenA = `12345678:synthetic_${"A".repeat(25)}`;
  const tokenB = `87654321:synthetic_${"B".repeat(25)}`;
  const webhookKey = "synthetic-webhook-hmac-key-32-characters";
  let admin: Pool, pool: Pool, server: Server, origin: string;
  let owner: ReturnType<typeof appRouter.createCaller>;
  beforeAll(async () => {
    admin = new Pool(
      databasePoolConfig({
        ...process.env,
        DATABASE_URL: url,
        DATABASE_SSL: "disable",
      })
    );
    await admin.query(`CREATE SCHEMA "${schema}"`);
    const isolated = new URL(url!);
    isolated.searchParams.set("options", `-c search_path=${schema}`);
    vi.stubEnv("DATABASE_URL", isolated.toString());
    vi.stubEnv("DATABASE_SSL", "disable");
    vi.stubEnv("ENCRYPTION_KEY", Buffer.alloc(32, 29).toString("base64"));
    vi.stubEnv("LIVE_SEND_ENABLED", "true"); // Only synthetic transports / enqueue; no worker dispatch.
    vi.stubEnv("TELEGRAM_WEBHOOK_SECRET", webhookKey);
    vi.stubEnv("APP_ORIGIN", "http://127.0.0.1:3037");
    pool = getPool();
    await pool.query(
      "CREATE TABLE app_migrations(name text PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())"
    );
    await pool.query(
      (await readFile("drizzle/0000_massive_chamber.sql", "utf8")).replaceAll(
        '"public".',
        `"${schema}".`
      )
    );
    for (const file of (await readdir("migrations"))
      .filter(name => name.endsWith(".sql"))
      .sort())
      await pool.query(await readFile(`migrations/${file}`, "utf8"));
    owner = appRouter.createCaller({
      user: {
        id: ownerId,
        openId: `owner-${ownerId}`,
        name: "Synthetic owner",
        role: "admin",
        email: null,
        loginMethod: "password",
        createdAt: new Date(),
        updatedAt: new Date(),
        lastSignedIn: new Date(),
      },
      req: {
        headers: { origin: "http://127.0.0.1:3037" },
        ip: "127.0.0.1",
      } as any,
      res: {} as any,
    });
    const app = express();
    app.use(express.json());
    registerTelegramWebhook(app);
    server = await new Promise<Server>(resolve => {
      const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
    });
    origin = `http://127.0.0.1:${(server.address() as any).port}`;
  }, 30000);
  beforeEach(async () => {
    vi.restoreAllMocks();
    await pool.query(
      "TRUNCATE crm_runs,crm_contacts,crm_batches,crm_stops,crm_messages"
    );
    await pool.query(
      "TRUNCATE delivery_worker_heartbeats,delivery_resolutions,delivery_attempts,deliveries,delivery_campaigns,contact_delivery_controls,sender_controls,contact_permissions,telegram_subscription_cursors,automation_events,automation_rules,campaign_snapshots,audit_events,broadcasts,recipient_lists,bot_settings RESTART IDENTITY CASCADE"
    );
    await db.upsertBotSettings(ownerId, {
      botToken: tokenA,
      botUsername: "this_test_bot",
      botName: "Synthetic bot A",
      isValid: true,
    });
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    if (server)
      await new Promise<void>(resolve => server.close(() => resolve()));
    await closePool();
    if (admin) {
      await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await admin.end();
    }
    vi.unstubAllEnvs();
  });
  async function subscribe(
    text: string,
    eventDate: number,
    updateId = 1,
    replyTo?: number
  ) {
    const secret = createHmac("sha256", webhookKey)
      .update(`${ownerId}:${tokenA}`)
      .digest("hex");
    return fetch(`${origin}/api/telegram/${ownerId}/updates`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Telegram-Bot-Api-Secret-Token": secret,
      },
      body: JSON.stringify({
        update_id: updateId,
        message: {
          date: eventDate,
          text,
          chat: { id: 101, type: "private" },
          from: { id: 101, is_bot: false },
          ...(replyTo ? { reply_to_message: { message_id: replyTo } } : {}),
        },
      }),
    });
  }

  it("CRM: import never grants access; withdrawal survives repeated imports and encrypted profiles are owner scoped", async () => {
    const data = {
      batch: randomUUID(),
      part: 0,
      rows: [
        { telegram_id: "101", first_name: "SyntheticOnly", consent: "granted" },
      ],
    };
    const [a, b] = await Promise.all([
      owner.crm.importPart(data),
      owner.crm.importPart(data),
    ]);
    expect(a).toEqual(b);
    expect(a.created).toBe(1);
    expect((await owner.crm.contacts({})).people[0].reason).toBeTruthy();
    expect(await audience(ownerId + 1)).toEqual([]);
    expect(
      JSON.stringify((await pool.query("SELECT * FROM crm_contacts")).rows)
    ).not.toContain("SyntheticOnly");
    await subscribe("/subscribe", Math.floor(Date.now() / 1000) - 10);
    expect((await audience(ownerId))[0].reason).toBe("");
    await owner.crm.importPart({
      ...data,
      batch: randomUUID(),
      rows: [{ telegram_id: "101", consent: "revoked" }],
    });
    await owner.crm.importPart({ ...data, batch: randomUUID() });
    expect((await audience(ownerId))[0].consent).toBe("revoked");
    expect((await audience(ownerId))[0].reason).toBeTruthy();
  });
  it("CRM: a disconnected bot still receives opt-outs, never new opt-ins", async () => {
    const now = Math.floor(Date.now() / 1000) - 10;
    await subscribe("/subscribe", now);
    await owner.bot.disconnect();
    expect(await owner.bot.check()).toEqual({ connected: false });
    expect((await subscribe("/stop", now + 1, 2)).status).toBe(200);
    await subscribe("/subscribe", now + 2, 3);
    expect(
      (
        await pool.query(
          "SELECT allowed FROM contact_permissions WHERE owner_id=$1",
          [ownerId]
        )
      ).rows
    ).toEqual([{ allowed: false }]);
  });
  it("CRM: stores 10000 synthetic contacts in chunks without granting permissions", async () => {
    const batch = randomUUID();
    let count = 0;
    for (let n = 0; n < 40; n++) {
      const rows = Array.from({ length: 250 }, (_, i) => ({
        telegram_id: String(2000 + 250 * n + i),
        language: "UZ",
        service: "Mock",
      }));
      count += (await owner.crm.importPart({ batch, part: n, rows })).created;
    }
    expect(count).toBe(10000);
    const first = await owner.crm.contacts({});
    expect(first.people.length).toBe(250);
    expect(first.next).toBeTruthy();
    expect(first.people.every(p => p.reason)).toBe(true);
    expect(
      (
        await pool.query(
          "SELECT count(*)::int n FROM contact_permissions WHERE owner_id=$1",
          [ownerId]
        )
      ).rows[0].n
    ).toBe(0);
  }, 90000);
  it("CRM: mock self-test gates launch; worker restart, pause, consent and unknown receipts", async () => {
    vi.stubEnv("CRM_OWNER_CHAT_ID", "101");
    vi.stubEnv("CRM_MANUAL_SEND_ENABLED", "true");
    try {
      await owner.crm.importPart({
        batch: randomUUID(),
        part: 0,
        rows: [
          { telegram_id: "101", first_name: "SyntheticOnly" },
          { telegram_id: "102" },
        ],
      });
      await subscribe("/subscribe", Math.floor(Date.now() / 1000) - 10);
      await pool.query(
        `INSERT INTO contact_permissions(owner_id,kind,recipient,allowed,source) VALUES($1,'bot','chat:102',true,'telegram:/subscribe:direct')`,
        [ownerId]
      );
      const people = await audience(ownerId);
      const prep = async (test: boolean) => {
        const draft = {
          ids: people
            .filter(p => p.telegram_id === (test ? "101" : "102"))
            .map(p => p.id),
          test,
          name: "Mock",
          text: "Hi {{first_name}}!",
          segment: "test",
          request: randomUUID(),
        };
        const p = await owner.crm.preview(draft);
        return { ...draft, hash: p.hash, confirmed: true as const };
      };
      await expect(owner.crm.confirm(await prep(false))).rejects.toThrow();
      const launch = await prep(true),
        id = await owner.crm.confirm(launch);
      expect(await owner.crm.confirm(launch)).toBe(id);
      const send = vi.fn(async () => ({ messageId: "123" }));
      const run = () =>
        runWorkerOnce({
          pool,
          lane: "manual",
          transport: manualTransport(pool, { send }),
          liveSendEnabled: true,
        });
      await owner.crm.control({ id, action: "pause" });
      expect((await run()).worked).toBe(false);
      await owner.crm.control({ id, action: "resume" });
      expect((await run()).worked).toBe(true);
      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.stringContaining("SyntheticOnly"),
        })
      );
      expect((await run()).worked).toBe(false);
      const next = await owner.crm.confirm(await prep(false));
      await expect(owner.crm.confirm(await prep(false))).rejects.toThrow();
      await owner.crm.control({ id: next, action: "cancel" });
      const real = await owner.crm.confirm(await prep(false));
      await pool.query("UPDATE sender_controls SET next_send_at=now()");
      send.mockRejectedValueOnce(Error("ambiguous"));
      await run();
      await run();
      expect(
        (await owner.crm.reports()).find(r => r.id === real)
      ).toMatchObject({ unknown: 1, accepted: 0 });
      await expect(prep(false)).rejects.toThrow();
      await owner.crm.confirm(await prep(true));
      await owner.crm.stop();
      await pool.query("UPDATE sender_controls SET next_send_at=now()");
      expect((await run()).worked).toBe(false);
      expect(send).toHaveBeenCalledTimes(2);
      await subscribe("/stop", Math.floor(Date.now() / 1000), 2);
      expect(
        (await audience(ownerId)).find(p => p.telegram_id === "101")?.reason
      ).toBeTruthy();
    } finally {
      vi.stubEnv("CRM_MANUAL_SEND_ENABLED", "false");
      vi.stubEnv("CRM_OWNER_CHAT_ID", undefined);
    }
  });
  it("never authorizes a delayed subscribe older than a newer manual opt-out", async () => {
    await setContactPermission({
      ownerId,
      kind: "bot",
      recipient: "101",
      allowed: false,
      source: "newer-manual-optout",
    });
    expect(
      (await subscribe("/subscribe", Math.floor(Date.now() / 1000) - 120))
        .status
    ).toBe(200);
    expect(
      (
        await pool.query(
          "SELECT allowed,suppressed_at FROM contact_permissions WHERE owner_id=$1",
          [ownerId]
        )
      ).rows[0]
    ).toMatchObject({ allowed: false, suppressed_at: expect.any(Date) });
  });

  it("accepts a genuinely newer explicit subscribe after an older opt-out", async () => {
    await setContactPermission({
      ownerId,
      kind: "bot",
      recipient: "101",
      allowed: false,
      source: "older-manual-optout",
    });
    await pool.query(
      "UPDATE contact_permissions SET suppressed_at=now()-interval '5 minutes',updated_at=now()-interval '5 minutes' WHERE owner_id=$1",
      [ownerId]
    );
    expect(
      (await subscribe("/subscribe", Math.floor(Date.now() / 1000) - 10)).status
    ).toBe(200);
    expect(
      (
        await pool.query(
          "SELECT allowed,suppressed_at FROM contact_permissions WHERE owner_id=$1",
          [ownerId]
        )
      ).rows[0]
    ).toMatchObject({ allowed: true, suppressed_at: null });
  });

  it("ignores a subscribe command explicitly addressed to a different bot", async () => {
    expect(
      (await subscribe("/subscribe@another_bot", Math.floor(Date.now() / 1000)))
        .status
    ).toBe(200);
    expect(
      (
        await pool.query(
          "SELECT * FROM contact_permissions WHERE owner_id=$1",
          [ownerId]
        )
      ).rowCount
    ).toBe(0);
  });

  it("rejects a changed approved sender before making any Telegram request", async () => {
    await db.upsertBotSettings(ownerId, {
      botToken: tokenB,
      botUsername: "other_test_bot",
      isValid: true,
    });
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("Network forbidden in test"));
    await expect(
      telegramTransport.send({
        ownerId,
        kind: "bot",
        recipient: "chat:101",
        message: "Synthetic",
        parseMode: null,
        deliveryId: "1",
        randomId: "1",
        signal: new AbortController().signal,
        senderFingerprint: createHash("sha256").update(tokenA).digest("hex"),
      })
    ).rejects.toMatchObject({
      category: "auth",
      code: "APPROVED_SENDER_CHANGED",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("links a single synthetic campaign, delivery, reply marker and delayed opt-out", async () => {
    const now = Math.floor(Date.now() / 1000);
    expect((await subscribe("/subscribe", now - 10)).status).toBe(200);
    const list = await db.createRecipientList({
      userId: ownerId,
      name: "QA",
      chatIds: '["101"]',
      totalCount: 1,
      fileType: "json",
    });
    const preview = campaignPreview({
      service: "telegram",
      locale: "ru",
      stage: "intro",
      variant: "a",
      permission: "documented_marketing",
      suppressed: false,
      frequencyClear: true,
      previous: "none",
    })!;
    const input = {
      name: "Synthetic pilot",
      recipientListId: list.id,
      message: preview.text,
      parseMode: "None" as const,
      delaySeconds: 1,
      approved: true,
      isDryRun: false,
      requestKey: "single-pilot-test",
    };
    await expect(
      owner.broadcast.create({ ...input, approved: false })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const campaign = await owner.broadcast.create(input);
    await owner.broadcast.launch({ id: campaign.id });
    await owner.broadcast.launch({ id: campaign.id });
    const { rows } = await pool.query(
      "SELECT c.id,c.broadcast_id,c.snapshot_hash,c.sender_fingerprint,d.id AS delivery,p.updated_at::text AS stamp FROM delivery_campaigns c JOIN deliveries d ON c.id=d.campaign_id CROSS JOIN contact_permissions p"
    );
    expect(rows).toHaveLength(1);
    const [row] = rows;
    const start = new Date(Date.now() - 1000).toISOString(),
      end = new Date(Date.now() + 300000).toISOString();
    vi.stubEnv("TG_PILOT_FROM_UTC", start);
    vi.stubEnv("TG_PILOT_UNTIL_UTC", end);
    vi.stubEnv(
      "TG_PILOT_SHA256",
      pilotDigest([
        String(ownerId),
        String(row.id),
        String(row.broadcast_id),
        String(row.delivery),
        "chat:101",
        row.sender_fingerprint,
        row.snapshot_hash,
        preview.text,
        row.stamp,
        start,
        end,
      ])
    );
    const send = vi.fn(async () => ({ messageId: "42" }));
    await runWorkerOnce({
      pool,
      transport: pilotTransport(pool, { send }),
      liveSendEnabled: true,
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ message: preview.text })
    );
    expect((await dashboard(ownerId)).repliedDeliveries).toBe(0);
    for (const id of [41, 42, 42])
      expect((await subscribe("private QA reply", now, 3, id)).status).toBe(
        200
      );
    expect((await dashboard(ownerId)).repliedDeliveries).toBe(1);
    expect((await dashboard(ownerId + 1)).repliedDeliveries).toBe(0);
    expect(
      (await subscribe("Iltimos, menga boshqa yozmang.", now - 1, 2, 42)).status
    ).toBe(200);
    expect(
      (await pool.query("SELECT allowed FROM contact_permissions")).rows
    ).toEqual([{ allowed: false }]);
    expect(
      JSON.stringify((await pool.query("SELECT * FROM audit_events")).rows)
    ).not.toContain("private QA reply");
    vi.stubEnv("TG_PILOT_SHA256", "");
  });

  it("blocks live automation even with live flag, and rejects a changed sender on an explicit approval", async () => {
    const list = await db.createRecipientList({
      userId: ownerId,
      name: "Synthetic",
      chatIds: '["101"]',
      totalCount: 1,
      fileType: "json",
    });
    const request = {
      name: "Approved sender A",
      transport: "bot" as const,
      listId: list.id,
      message: "Synthetic",
      parseMode: "None" as const,
      trigger: "schedule" as const,
      intervalMinutes: 5,
      approved: true as const,
      isDryRun: false,
      requestKey: "sender-race",
    };
    await expect(owner.automation.create(request)).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    const rule = await owner.automation.create({ ...request, isDryRun: true });
    await pool.query(
      "UPDATE automation_rules SET is_dry_run=false WHERE id=$1",
      [rule.id]
    );
    await pool.query(
      "INSERT INTO automation_events(rule_id,owner_id,event_key) VALUES($1,$2,$3)",
      [rule.id, ownerId, "synthetic:race"]
    );
    const approved = await identity.senderFingerprint(ownerId, "bot");
    const fingerprint = vi
      .spyOn(identity, "senderFingerprint")
      .mockResolvedValue(createHash("sha256").update(tokenB).digest("hex"));
    await tickAutomations();
    const event = (
      await pool.query(
        "SELECT status FROM automation_events WHERE rule_id=$1",
        [rule.id]
      )
    ).rows[0];
    expect(event.status).toBe("blocked");
    expect(fingerprint).not.toHaveBeenCalled();
    await expect(
      createCampaign(
        ownerId,
        "bot",
        { ...request, delaySeconds: 1, recipientListId: list.id },
        ["101"],
        approved
      )
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(fingerprint).toHaveBeenCalledOnce();
    expect(
      (await pool.query("SELECT * FROM delivery_campaigns")).rowCount
    ).toBe(0);
  });

  it("does not carry the previous bot subscription permission into a replacement bot", async () => {
    await setContactPermission({
      ownerId,
      kind: "bot",
      recipient: "101",
      allowed: true,
      source: "bot-A-optin",
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          result: {
            id: 87654321,
            first_name: "Synthetic B",
            username: "other_test_bot",
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    await owner.bot.validate({ token: tokenB });
    expect(
      (
        await pool.query(
          "SELECT allowed FROM contact_permissions WHERE owner_id=$1",
          [ownerId]
        )
      ).rows[0].allowed
    ).toBe(false);
  });

  it("does not declare a worker ready when its fresh heartbeat records a failed work loop", async () => {
    await pool.query(
      "INSERT INTO delivery_worker_heartbeats(worker_id,live_send_enabled,last_error,last_success_at) VALUES('synthetic-failed-worker',true,'WORKER_TICK_FAILED',now())"
    );
    expect(await owner.operations.status()).toMatchObject({
      database: true,
      ready: false,
    });
    await pool.query("UPDATE delivery_worker_heartbeats SET last_error=NULL");
    expect(await owner.operations.status()).toMatchObject({
      database: true,
      ready: true,
    });
    await pool.query(
      "UPDATE delivery_worker_heartbeats SET last_success_at=now()-interval '2 minutes'"
    );
    expect(await owner.operations.status()).toMatchObject({
      database: true,
      ready: false,
    });
  });
});
