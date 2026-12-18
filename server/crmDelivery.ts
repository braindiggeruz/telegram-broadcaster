import type { Pool } from "pg";
import { DeliveryError, type DeliveryTransport } from "./delivery/types";
import { decryptSecret } from "./security/secrets";
import { getPhotoBytes } from "./media";
import { audience, digest } from "./crmStore";

export const manualEnabled = () =>
  process.env.LIVE_SEND_ENABLED === "true" &&
  process.env.CRM_MANUAL_SEND_ENABLED === "true" &&
  !process.env.TG_PILOT_SHA256;
export type Snapshot = {
  text: string;
  stamp: string;
  profileHash: string;
  button?: { text: string; url: string };
  photo?: { id: string; sha: string };
};
export function manualTransport(
  db: Pool,
  transport: DeliveryTransport
): DeliveryTransport {
  return {
    async send(req) {
      const deny = () => new DeliveryError("restricted", "CRM_REVIEW_REQUIRED");
      if (
        !manualEnabled() ||
        req.kind !== "bot" ||
        req.parseMode ||
        !req.senderFingerprint ||
        !/^chat:[1-9]\d{0,15}$/.test(req.recipient)
      )
        throw deny();
      const read = async () => {
        const r = await db.query(
          `SELECT m.contact_id,m.snapshot,c.broadcast_id,r.is_test FROM deliveries d
        JOIN delivery_campaigns c ON c.id=d.campaign_id
        JOIN crm_runs r ON r.broadcast_id=c.broadcast_id AND r.owner_id=c.owner_id
        JOIN crm_messages m ON m.broadcast_id=c.broadcast_id AND m.owner_id=c.owner_id AND m.recipient=d.recipient
        JOIN campaign_snapshots a ON a.owner_id=c.owner_id AND a.kind=c.kind AND a.broadcast_id=c.broadcast_id
        WHERE d.id=$1 AND c.owner_id=$2 AND d.recipient=$3 AND c.sender_fingerprint=$4 AND a.sender_fingerprint=$4
        AND a.request_key='crm:'||r.request_id::text AND c.kind='bot' AND d.state='inflight' AND NOT c.is_dry_run
        AND c.cancel_requested_at IS NULL AND c.status='running' AND c.expires_at>now() AND NOT r.stopped AND NOT r.paused
        AND NOT EXISTS(SELECT 1 FROM crm_stops s WHERE s.owner_id=c.owner_id)`,
          [req.deliveryId, req.ownerId, req.recipient, req.senderFingerprint]
        );
        if (r.rowCount !== 1 || !manualEnabled() || req.signal.aborted)
          throw deny();
        const row = r.rows[0];
        if (
          row.is_test &&
          req.recipient !== `chat:${process.env.CRM_OWNER_CHAT_ID}`
        )
          throw deny();
        return row;
      };
      const row = await read();
      const snap: Snapshot = JSON.parse(
        decryptSecret(
          row.snapshot,
          `message:${req.ownerId}:${row.broadcast_id}:${req.recipient}`
        )
      );
      if (!snap.text.endsWith("/stop")) throw deny();
      const media = snap.photo
        ? await getPhotoBytes(req.ownerId, snap.photo.id)
        : null;
      if (media && media.attachment.sha256 !== snap.photo?.sha) throw deny();
      const check = async () => {
        const [person] = await audience(req.ownerId, [row.contact_id]);
        if (
          !person ||
          person.reason ||
          person.stamp !== snap.stamp ||
          `chat:${person.telegram_id}` !== req.recipient ||
          digest(req.ownerId, [
            person.id,
            person.telegram_id,
            person.first_name,
            person.company,
            person.service,
            person.language,
          ]) !== snap.profileHash
        )
          throw new DeliveryError("suppressed", "CRM_APPROVAL_CHANGED");
        if ((await read()).snapshot !== row.snapshot) throw deny();
      };
      await check();
      const receipt = await transport.send({
        ...req,
        message: snap.text,
        crm: {
          check,
          button: snap.button,
          photo: media
            ? { bytes: media.bytes, mime: media.attachment.mimeType }
            : undefined,
        },
      });
      if (
        req.signal.aborted ||
        !receipt.messageId ||
        !/^\d{1,20}$/.test(receipt.messageId) ||
        Number(receipt.messageId) < 1
      )
        throw Error("CRM_RESULT_UNKNOWN");
      return receipt;
    },
  };
}
