import "server-only";
import { reportIncident } from "./alert";
import { db } from "./db";
import { afterResponse, notifyPurchaseRecorded } from "./notify";
import { createPurchaseRecorder, type PaymentOrder } from "./record-purchase";
import { retryTransientDb } from "./retry";
import { fetchPayment } from "./youpi";

// re-exported so callers have one import site for the purchase contract
export {
  checkPayment,
  isFeePurpose,
  isSamePaymentConflict,
} from "./payment-validation";
export type {
  FetchedPayment,
  PurchaseFailure,
} from "./payment-validation";

/**
 * The live wiring of lib/record-purchase.ts: YouPI for the payment, Supabase
 * for the ledger and the featured / listing-paid flags, Sentry/webhook for incidents, email
 * (after the response) for the receipt and the lister's heads-up. The
 * logic itself (and its tests) lives in record-purchase.ts.
 */
export const { recordPurchase, applyEntitlement } = createPurchaseRecorder({
  fetchPayment,
  loadOrder: async ({ paymentId, orderId }) => {
    const columns = "order_id, user_id, purpose, ref, amount";
    const byPayment = await retryTransientDb(() =>
      db
        .from("payment_orders")
        .select(columns)
        .eq("payment_id", paymentId)
        .maybeSingle<PaymentOrder>(),
    );
    if (byPayment.error || byPayment.data) return byPayment;
    // A restarted checkout has a new payment id on the same order: fall back
    // to the order id (restart suffix already stripped by the recorder).
    return retryTransientDb(() =>
      db
        .from("payment_orders")
        .select(columns)
        .eq("order_id", orderId)
        .maybeSingle<PaymentOrder>(),
    );
  },
  // never overwrite refund_due / refunded: a re-verify of a refunded payment
  // must not erase the admin's record of it
  markOrderRecorded: (orderId) =>
    db
      .from("payment_orders")
      .update({ status: "recorded" })
      .eq("order_id", orderId)
      .in("status", ["open", "failed", "expired", "cancelled"]),
  countRecorded: (paymentId) =>
    retryTransientDb(() =>
      db
        .from("purchases")
        .select("*", { count: "exact", head: true })
        .eq("payment_id", paymentId),
    ),
  insertPurchase: (row) => retryTransientDb(() => db.from("purchases").insert(row)),
  grantFeatured: (propertyId, userId) =>
    db.from("properties").update({ featured: true }).eq("id", propertyId).eq("user_id", userId),
  grantListingPaid: (propertyId, userId) =>
    db.from("properties").update({ listing_paid: true }).eq("id", propertyId).eq("user_id", userId),
  report: reportIncident,
  onRecorded: (row) => afterResponse(() => notifyPurchaseRecorded(row)),
});
