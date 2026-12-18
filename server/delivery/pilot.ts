import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { DeliveryError, type DeliveryTransport } from "./types";

// Approval is supplied out of band by the owner. Never accept it from the UI,
// a contact list, the message, an imported permission or a webhook payload.
export function pilotWindow(env = process.env, now = Date.now()) {
  const until = Date.parse(env.TG_PILOT_UNTIL_UTC ?? "");
  const start = Date.parse(env.TG_PILOT_FROM_UTC ?? "");
  const digest = env.TG_PILOT_SHA256 ?? "";
  return (
    env.LIVE_SEND_ENABLED === "true" &&
    /^[a-f0-9]{64}$/.test(digest) &&
    Number.isFinite(until) &&
    new Date(until).toISOString() === env.TG_PILOT_UNTIL_UTC &&
    Number.isFinite(start) &&
    new Date(start).toISOString() === env.TG_PILOT_FROM_UTC &&
    start <= now &&
    until > now &&
    until - start <= 60 * 60 * 1000
  );
}

export function pilotDigest(fields: readonly string[]) {
  return createHash("sha256")
    .update(JSON.stringify(["bot-pilot-v1", ...fields]))
    .digest("hex");
}

// One private bot chat, one immutable delivery per approval. Fail closed even
// for previously queued work. The queue holds the sender lock during this read.
export function pilotTransport(
  pool: Pool,
  transport: DeliveryTransport
): DeliveryTransport {
  return {
    async send(request) {
      const denied = () =>
        new DeliveryError("restricted", "PILOT_REVIEW_REQUIRED");
      if (
        !pilotWindow() ||
        request.kind !== "bot" ||
        !/^chat:[1-9]\d{0,18}$/.test(request.recipient) ||
        !request.senderFingerprint ||
        request.photoId ||
        request.photoSha256 ||
        ![null, "None"].includes(request.parseMode) ||
        !/\/stop\s*$/iu.test(request.message)
      )
        throw denied();
      const result = await pool.query(
        `SELECT c.id,c.broadcast_id,c.snapshot_hash,p.updated_at::text AS permission_at
        FROM delivery_campaigns c JOIN deliveries d ON d.campaign_id=c.id
        JOIN contact_permissions p ON p.owner_id=c.owner_id AND p.kind='bot' AND p.recipient=d.recipient
        JOIN campaign_snapshots a ON a.owner_id=c.owner_id AND a.kind=c.kind AND a.broadcast_id=c.broadcast_id
        WHERE d.id=$1 AND d.state='inflight' AND d.recipient=$2 AND c.owner_id=$3 AND c.kind='bot'
          AND c.sender_fingerprint=$4 AND c.message=$5 AND c.cancel_requested_at IS NULL AND NOT c.is_dry_run
          AND (c.expires_at IS NULL OR c.expires_at>now()) AND a.request_key NOT LIKE 'automation:%'
          AND p.allowed AND p.suppressed_at IS NULL AND p.source='telegram:/subscribe:direct'
          AND NOT EXISTS(SELECT 1 FROM deliveries other WHERE other.campaign_id=c.id AND other.id<>d.id)
          AND NOT EXISTS(SELECT 1 FROM contact_permissions blocked WHERE blocked.owner_id=c.owner_id
            AND blocked.recipient=d.recipient AND (NOT blocked.allowed OR blocked.suppressed_at IS NOT NULL))
          AND NOT EXISTS(SELECT 1 FROM delivery_attempts prior WHERE prior.delivery_id=d.id AND prior.id<>d.attempt_id)`,
        [
          request.deliveryId,
          request.recipient,
          request.ownerId,
          request.senderFingerprint,
          request.message,
        ]
      );
      if (result.rowCount !== 1) throw denied();
      const row = result.rows[0];
      const sha = pilotDigest([
        String(request.ownerId),
        String(row.id),
        String(row.broadcast_id),
        request.deliveryId,
        request.recipient,
        request.senderFingerprint,
        row.snapshot_hash,
        request.message,
        row.permission_at,
        process.env.TG_PILOT_FROM_UTC!,
        process.env.TG_PILOT_UNTIL_UTC!,
      ]);
      if (
        request.signal.aborted ||
        !pilotWindow() ||
        sha !== process.env.TG_PILOT_SHA256
      )
        throw denied();
      const receipt = await transport.send(request);
      if (
        request.signal.aborted ||
        !receipt.messageId ||
        !/^[1-9]\d{0,19}$/.test(receipt.messageId)
      )
        throw new Error("PILOT_RESULT_UNKNOWN");
      return receipt;
    },
  };
}
