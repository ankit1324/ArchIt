import { reportIncident } from "@/lib/alert";
import { db } from "@/lib/db";
import { recordPurchase } from "@/lib/purchases";
import { checkRateLimit, ipKey, rateLimitedResponse } from "@/lib/rate-limit";
import { readBodyCapped } from "@/lib/request";
import { verifyWebhookSignature, type YoupiWebhookEvent } from "@/lib/youpi";
import { handleYoupiEvent } from "@/lib/youpi-webhook";

/**
 * A gateway event is a few hundred bytes. Anything past this is not ours,
 * and is refused before it is buffered in full or hashed.
 */
const MAX_WEBHOOK_BYTES = 64 * 1024;

/**
 * Strict UTF-8, BOM kept: decoding is then lossless, so the string handed to
 * verifyWebhookSignature re-encodes to exactly the bytes the gateway signed.
 */
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * YouPI-PG merchant webhook. Configure the gateway's merchant webhook URL to
 * point here; it signs every delivery with HMAC-SHA256(webhookSecret, body)
 * in `X-Gateway-Signature`.
 *
 * Only OBSERVED_SUCCESS / RECONCILED on method UPI grant anything, and even then
 * the payment is re-fetched from the gateway before the ledger is touched — the
 * body is a hint, not proof. What each event does lives in lib/youpi-webhook.ts.
 */
export async function POST(request: Request) {
  // Unauthenticated endpoint: throttle per source before doing HMAC work.
  if (!(await checkRateLimit(ipKey(request, "webhook"), 120, 60_000))) {
    return rateLimitedResponse();
  }

  const signature = request.headers.get("x-gateway-signature");
  if (!signature) {
    return Response.json({ error: "missing signature" }, { status: 400 });
  }

  const secret = process.env.YOUPI_WEBHOOK_SECRET;
  if (!secret) {
    console.error("YOUPI_WEBHOOK_SECRET unset");
    return Response.json({ error: "webhook not configured" }, { status: 500 });
  }

  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_WEBHOOK_BYTES) {
    return Response.json({ error: "body too large" }, { status: 413 });
  }
  let raw: Uint8Array | null;
  try {
    raw = await readBodyCapped(request, MAX_WEBHOOK_BYTES);
  } catch {
    return Response.json({ error: "invalid body" }, { status: 400 });
  }
  if (!raw) return Response.json({ error: "body too large" }, { status: 413 });
  let body: string;
  try {
    body = utf8.decode(raw);
  } catch {
    // not UTF-8, so not a gateway event; a lossy decode would also break the HMAC
    return Response.json({ error: "invalid body" }, { status: 400 });
  }
  if (!verifyWebhookSignature(body, signature, secret)) {
    return Response.json({ error: "invalid signature" }, { status: 400 });
  }

  let event: YoupiWebhookEvent;
  try {
    event = JSON.parse(body) as YoupiWebhookEvent;
  } catch {
    return Response.json({ error: "invalid body" }, { status: 400 });
  }
  if (!event || typeof event !== "object") {
    return Response.json({ error: "invalid body" }, { status: 400 });
  }

  const result = await handleYoupiEvent(event, {
    recordPurchase,
    // only `open` rows: a late payment on an already closed order must still
    // be recorded, and a recorded or refunded order must not be reopened
    closeOrder: (paymentId, status) =>
      db
        .from("payment_orders")
        .update({ status })
        .eq("payment_id", paymentId)
        .eq("status", "open"),
    // a restarted payment takes over its order row, so the reconciler sweeps
    // the payment that was actually paid; recorded / refund rows are left alone
    rememberPayment: (paymentId, orderId) =>
      db
        .from("payment_orders")
        .update({ payment_id: paymentId, status: "open" })
        .eq("order_id", orderId)
        .neq("payment_id", paymentId)
        .in("status", ["open", "failed", "expired", "cancelled"]),
    report: reportIncident,
    log: (level, message) => (level === "error" ? console.error(message) : console.warn(message)),
  });
  return Response.json(result.body, { status: result.status });
}
