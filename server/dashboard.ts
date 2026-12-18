import { getPool } from "./connection";
import { getBroadcasts } from "./db";
import { getProgress } from "./delivery";
import type { Pool } from "pg";

// Current delivery states, not attempts. Never include a rehearsal or an
// unrelated owner. Suppression can also mean missing permission, not opt-out.
export async function queueTotals(pool: Pool, ownerId: number) {
  const { rows } = await pool.query(
    `SELECT count(*) FILTER (WHERE d.state='pending')::int AS pending,
       count(*) FILTER (WHERE d.state='inflight')::int AS inflight,
       count(*) FILTER (WHERE d.state='unknown')::int AS unknown,
       count(*) FILTER (WHERE d.state='suppressed')::int AS suppressed,
       count(*) FILTER (WHERE d.state='failed')::int AS failed,
       count(*) FILTER (WHERE d.state='accepted')::int AS accepted,
       count(*) FILTER (WHERE d.state IN ('accepted','failed','unknown'))::int AS attempted
     FROM delivery_campaigns c JOIN deliveries d ON d.campaign_id=c.id
     WHERE c.owner_id=$1 AND NOT c.is_dry_run`,
    [ownerId]
  );
  return rows[0] as Record<
    | "pending"
    | "inflight"
    | "unknown"
    | "suppressed"
    | "failed"
    | "accepted"
    | "attempted",
    number
  >;
}

export async function dashboard(ownerId: number) {
  const row = await queueTotals(getPool(), ownerId);
  const inbox = await getPool().query(
    "SELECT count(*)::int AS replies FROM audit_events WHERE owner_id=$1 AND action='pilot.reply'",
    [ownerId]
  );
  const total = await getPool().query(
    'SELECT (SELECT count(*) FROM broadcasts WHERE "userId"=$1)+(SELECT count(*) FROM mtproto_broadcasts WHERE "userId"=$1) AS count',
    [ownerId]
  );
  const recentBroadcasts = await Promise.all(
    (await getBroadcasts(ownerId)).slice(0, 5).map(async item => {
      const progress = await getProgress(ownerId, "bot", item.id);
      return {
        ...item,
        status: progress?.status ?? item.status,
        sentCount: progress?.accepted ?? item.sentCount,
        failedCount: progress?.failed ?? item.failedCount,
      };
    })
  );
  return {
    deliveryStates: row,
    repliedDeliveries: Number(inbox.rows[0].replies),
    totalBroadcasts: Number(total.rows[0].count),
    totalMessagesSent: Number(row.accepted),
    overallSuccessRate: row.attempted
      ? Math.round((row.accepted / row.attempted) * 1000) / 10
      : 0,
    recentBroadcasts,
  };
}
