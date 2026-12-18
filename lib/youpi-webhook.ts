import { isPaid, type PurchaseFailure } from "./payment-validation.ts";
import { baseOrderId } from "./record-purchase.ts";

/**
 * What to do with one verified YouPI webhook event, with every side effect
 * injected (same pattern as lib/record-purchase.ts). The route owns everything
 * up to and including JSON parsing (rate limit, signature, size cap, strict
 * UTF-8, HMAC); this file decides what a parsed event means. Its only runtime
 * import is the import-free payment-validation module, so `node --test` loads
 * it directly.
 *
 * | event                                  | action                              | response     |
 * | OBSERVED_SUCCESS / RECONCILED, UPI     | recordPurchase (re-fetches payment) | ack or retry |
 * | OBSERVED_SUCCESS / RECONCILED, other   | warn, nothing granted               | 200 ignored  |
 * | MANUAL_REVIEW                          | page, nothing granted               | 200 held     |
 * | FAILED / EXPIRED / CANCELLED           | close the order if still open       | 200 closed   |
 * | SUCCESS (any method), anything else    | warn, nothing granted               | 200 ignored  |
 *
 * The event body is only a hint: a grant always goes through recordPurchase,
 * which re-reads the payment from the gateway.
 */

/**
 * Failures that retrying the same delivery cannot change: the payment is
 * not paid / wrong amount / already owned / still pending or held (the gateway
 * will send a fresh event when it settles). Acknowledge with 200 so the
 * gateway stops redelivering; only genuine 5xx (our DB, our config, their
 * API) stays non-2xx to trigger a retry.
 */
export const NON_RETRYABLE = new Set([202, 400, 402, 409]);

/** payment_orders statuses a gateway failure event closes an order with. */
const CLOSING_EVENTS = {
  FAILED: "failed",
  EXPIRED: "expired",
  CANCELLED: "cancelled",
} as const;

export type ClosedOrderStatus = (typeof CLOSING_EVENTS)[keyof typeof CLOSING_EVENTS];

/** The fields of a parsed webhook body this handler reads. */
export interface WebhookEventInput {
  event?: unknown;
  paymentId?: unknown;
  orderId?: unknown;
  method?: unknown;
}

export interface WebhookDeps {
  /** lib/purchases.ts recordPurchase. Throws when the gateway lookup fails. */
  recordPurchase(
    paymentId: string,
    fallbackUserId: null,
    options: { poll: false },
  ): Promise<PurchaseFailure | null>;
  /**
   * Close the still-`open` payment_orders row of this payment. Rows in any
   * other state are left alone, so a late payment on a closed order is still
   * recorded (recordPurchase does not look at order status).
   */
  closeOrder(
    paymentId: string,
    status: ClosedOrderStatus,
  ): PromiseLike<{ error: { message: string } | null }>;
  /**
   * Point our order at the payment this signed event is about, before anything
   * is recorded: payment_orders.payment_id = paymentId and status 'open',
   * for the row whose order_id is `orderId` (restart suffix already stripped),
   * only when it holds a different payment and is not recorded or owed back.
   * A restarted checkout opens a new payment on the same order; without this
   * the reconciler would only ever re-read the original (cancelled) payment, so
   * a paid restart whose recording failed here would be lost for good. It
   * grants nothing: recordPurchase and the reconciler still verify the payment
   * with the gateway.
   */
  rememberPayment(
    paymentId: string,
    orderId: string,
  ): PromiseLike<{ error: { message: string } | null }>;
  report(
    kind: "payment_manual_review",
    message: string,
    context: Record<string, unknown>,
  ): void | Promise<void>;
  log(level: "warn" | "error", message: string): void;
}

export interface WebhookResponse {
  status: number;
  body: Record<string, unknown>;
}

const ok = (outcome?: string): WebhookResponse => ({
  status: 200,
  body: outcome ? { received: true, outcome } : { received: true },
});

export async function handleYoupiEvent(
  input: WebhookEventInput,
  deps: WebhookDeps,
): Promise<WebhookResponse> {
  const name = typeof input.event === "string" ? input.event : "";
  const method = typeof input.method === "string" ? input.method : undefined;
  const closing =
    name === "FAILED" || name === "EXPIRED" || name === "CANCELLED"
      ? CLOSING_EVENTS[name]
      : null;
  const paidEvent = name === "OBSERVED_SUCCESS" || name === "RECONCILED";

  // SUCCESS is a COD / counter order in current YouPI, and anything else is an
  // event we have no action for: neither can ever grant.
  if (!paidEvent && !closing && name !== "MANUAL_REVIEW") {
    deps.log(
      "warn",
      name === "SUCCESS"
        ? `YouPI webhook: SUCCESS is a COD/counter order, not a payment — ignored (payment ${String(input.paymentId)}, method ${method ?? "unknown"})`
        : `YouPI webhook: unhandled event "${name}" — ignored`,
    );
    return ok("ignored");
  }

  if (typeof input.paymentId !== "string" || !input.paymentId) {
    return { status: 400, body: { error: "missing paymentId" } };
  }
  const paymentId = input.paymentId;

  if (name === "MANUAL_REVIEW") {
    // Held for a person. Never granted from here: if the reviewer approves it,
    // the gateway sends the paid event.
    await deps.report(
      "payment_manual_review",
      `Payment ${paymentId} is in MANUAL_REVIEW — check it in the YouPI admin`,
      { paymentId, method },
    );
    return ok("held");
  }

  if (closing) {
    try {
      const { error } = await deps.closeOrder(paymentId, closing);
      if (error) {
        // 500 so YouPI redelivers: the order would otherwise sit open until the
        // reconciler gets to it
        deps.log("error", `YouPI webhook: could not close order for payment ${paymentId}: ${error.message}`);
        return { status: 500, body: { error: "could not close order" } };
      }
    } catch (e) {
      deps.log(
        "error",
        `YouPI webhook: closing order for payment ${paymentId} threw: ${e instanceof Error ? e.message : e}`,
      );
      return { status: 500, body: { error: "could not close order" } };
    }
    return ok("closed");
  }

  // OBSERVED_SUCCESS / RECONCILED: only a UPI payment is money.
  if (!isPaid({ status: name, method })) {
    deps.log(
      "warn",
      `YouPI webhook: ${name} on payment ${paymentId} via ${method ?? "unknown method"}, not UPI — nothing granted`,
    );
    return ok("ignored");
  }

  const orderId = typeof input.orderId === "string" ? baseOrderId(input.orderId) : "";
  if (orderId) {
    try {
      const { error } = await deps.rememberPayment(paymentId, orderId);
      if (error) {
        // 500 so YouPI redelivers: recording would most likely fail on the same
        // database anyway, and the order must know this payment first
        deps.log("error", `YouPI webhook: could not link payment ${paymentId} to order ${orderId}: ${error.message}`);
        return { status: 500, body: { error: "could not link payment" } };
      }
    } catch (e) {
      deps.log(
        "error",
        `YouPI webhook: linking payment ${paymentId} to order ${orderId} threw: ${e instanceof Error ? e.message : e}`,
      );
      return { status: 500, body: { error: "could not link payment" } };
    }
  }

  try {
    // poll: false — the gateway only fires this after it has settled, so there
    // is nothing to wait for here.
    const failure = await deps.recordPurchase(paymentId, null, { poll: false });
    if (failure) {
      if (NON_RETRYABLE.has(failure.status)) {
        // recordPurchase already logged the specifics (incl. DUPLICATE CHARGE)
        deps.log(
          "warn",
          `YouPI webhook: payment ${paymentId} not recorded (${failure.status} ${failure.error}) — acknowledged, no retry`,
        );
        return ok(failure.error);
      }
      deps.log(
        "error",
        `YouPI webhook: payment ${paymentId} failed (${failure.status} ${failure.error}) — asking gateway to retry`,
      );
      return { status: failure.status, body: { error: failure.error } };
    }
  } catch (error) {
    deps.log(
      "error",
      `YouPI webhook payment lookup failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return { status: 500, body: { error: "payment lookup failed" } };
  }

  return ok();
}
