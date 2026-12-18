import type { FeePurpose } from "./fees";

/**
 * Pure payment-validation decisions. This module deliberately has NO runtime
 * imports — the FeePurpose import above is type-only and erased — so the money
 * logic can be unit-tested directly under `node --test` without standing up
 * the YouPI gateway, Supabase or "server-only". lib/purchases.ts owns the I/O.
 */

/** The ledger's idempotency key — a conflict here is the same money twice. */
export const PAYMENT_ID_CONSTRAINT = "purchases_payment_id_key";

/**
 * Valid fee purposes, mirroring FeePurpose in ./fees. Duplicated as a runtime
 * value (rather than importing FEES) to keep this module import-free. `satisfies`
 * only rejects unknown entries; the exhaustiveness check below also fails the
 * build when FeePurpose gains a member that is missing here — a purpose left out
 * would take a successful payment and then refuse to record it.
 */
export const FEE_PURPOSES = [
  "contact_owner",
  "featured_property",
  "builder_unlock",
  "template_unlock",
  "listing_fee",
] as const satisfies readonly FeePurpose[];

type UnlistedPurpose = Exclude<FeePurpose, (typeof FEE_PURPOSES)[number]>;
const allPurposesListed: [UnlistedPurpose] extends [never] ? true : UnlistedPurpose = true;
void allPurposesListed;

export function isFeePurpose(value: string): value is FeePurpose {
  // A plain array lookup, not `key in FEES`: purpose arrives from gateway
  // metadata, and `"toString" in FEES` would otherwise be true.
  return (FEE_PURPOSES as readonly string[]).includes(value);
}

/**
 * YouPI session states that mean "still live, keep waiting" rather than
 * "not paid". The webhook (or a later verify call) settles them.
 */
export const PENDING_STATUSES = ["INITIATED", "ACTIVE", "QUEUED", "PROCESSING"] as const;

/**
 * Statuses that mean the money arrived over UPI: OBSERVED_SUCCESS (the observer
 * saw the bank alert) and RECONCILED (matched to a bank statement). Never
 * SUCCESS: in current YouPI-PG that is a COD or counter order placed, with no
 * money received. Same crediting rule Cuewell runs live.
 */
export const PAID_STATUSES = ["OBSERVED_SUCCESS", "RECONCILED"] as const;

/** The only payment method Archit opens, so the only one that can grant. */
export const PAID_METHOD = "UPI";

/** A payment held for a person to check; neither paid nor failed. */
export const MANUAL_REVIEW_STATUS = "MANUAL_REVIEW";

/** Minimal shape of a fetched YouPI payment that we actually gate on. */
export interface FetchedPayment {
  orderId?: string | null;
  status?: string;
  /** UPI | MANUAL_UPI | COD | CASH_COUNTER | CARD_COUNTER */
  method?: string;
  /** Paise; the gateway returns it as a string. */
  amountPaise?: string | number;
  currency?: string;
}

/**
 * Did real UPI money arrive? Both halves are required: a paid status on
 * another method (or SUCCESS on any method) is not a UPI payment.
 */
export function isPaid(p: { status?: string; method?: string }): boolean {
  return (
    (PAID_STATUSES as readonly string[]).includes(p.status ?? "") &&
    p.method === PAID_METHOD
  );
}

export type PurchaseFailure = { error: string; status: number };

/**
 * Does this payment actually match what was ordered? Returns null when good.
 *
 * Our order record only proves what we asked for, never what was paid —
 * without this a session that was opened but never completed (or completed for
 * a different amount) would buy a permanent entitlement.
 */
export function checkPayment(
  payment: FetchedPayment,
  expected: {
    orderId: string;
    purpose: FeePurpose;
    paymentId: string;
    /** FEES[purpose], passed in so this module stays import-free */
    expectedAmount: number;
  },
): PurchaseFailure | null {
  const { orderId, purpose, paymentId, expectedAmount } = expected;

  if (payment.orderId !== orderId) {
    console.error(
      `Payment ${paymentId} belongs to order ${payment.orderId}, not ${orderId}`,
    );
    return { error: "payment does not match order", status: 400 };
  }
  if (!isPaid(payment)) {
    // A live session mid-verification is not a failure: the webhook will finish
    // it. 202 keeps the client from showing a scary "could not be confirmed"
    // alert (and from paying a second time) for money that is about to settle.
    // FAILED / EXPIRED / CANCELLED really are not paid.
    if ((PENDING_STATUSES as readonly string[]).includes(payment.status ?? "")) {
      console.warn(
        `Payment ${paymentId} still ${payment.status} — deferring ${purpose} to the webhook`,
      );
      return { error: "payment processing", status: 202 };
    }
    // Held for a person to check in the YouPI admin. Never granted here, but a
    // 202 so the browser says "being confirmed" instead of "failed".
    if (payment.status === MANUAL_REVIEW_STATUS) {
      console.warn(`Payment ${paymentId} is under manual review — not granting ${purpose}`);
      return { error: "payment under review", status: 202 };
    }
    if (
      payment.status === "SUCCESS" ||
      (PAID_STATUSES as readonly string[]).includes(payment.status ?? "")
    ) {
      // Archit only ever opens UPI payments, so a COD/counter order or a
      // paid status on another method is never legitimate. Loud on purpose.
      console.error(
        `Payment ${paymentId} is "${payment.status}" via ${payment.method ?? "unknown method"}, ` +
          `not a UPI payment — not granting ${purpose}`,
      );
      return { error: "payment not completed", status: 402 };
    }
    console.error(
      `Payment ${paymentId} is "${payment.status}", not paid — not granting ${purpose}`,
    );
    return { error: "payment not completed", status: 402 };
  }
  if (Number(payment.amountPaise) !== expectedAmount) {
    console.error(
      `Payment ${paymentId} amount ${payment.amountPaise} != expected ${expectedAmount} for ${purpose}`,
    );
    return { error: "payment amount mismatch", status: 400 };
  }
  if (payment.currency !== "INR") {
    console.error(`Payment ${paymentId} currency ${payment.currency} != INR`);
    return { error: "payment currency mismatch", status: 400 };
  }
  return null;
}

/**
 * Given a 23505 unique violation, was it our idempotency key (the same payment
 * arriving twice, which is fine) or an entitlement index (a second, distinct
 * payment for something already owned, which is money owed back)?
 *
 * Wrong in either direction costs money: too loose and duplicate charges vanish
 * silently, too strict and a normal verify/webhook race 500s.
 */
export function isSamePaymentConflict(error: {
  message: string;
  details?: string | null;
}): boolean {
  return `${error.message} ${error.details ?? ""}`.includes(
    PAYMENT_ID_CONSTRAINT,
  );
}
