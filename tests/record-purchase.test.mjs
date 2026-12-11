import assert from "node:assert/strict";
import test from "node:test";

import { baseOrderId, createPurchaseRecorder, SETTLE_ATTEMPTS } from "../lib/record-purchase.ts";

const PAYMENT_ID = "pay_1";
const ORDER_ID = "builder_unlock_abc_123";

function payment(overrides = {}) {
  return {
    orderId: ORDER_ID,
    status: "OBSERVED_SUCCESS",
    method: "UPI",
    amountPaise: "200000",
    currency: "INR",
    metadata: { purpose: "builder_unlock", userId: "user_a", ref: "" },
    ...overrides,
  };
}

/**
 * The payment_orders row create-order wrote for `payment()`. Derived from the
 * payment by default so a test that changes the payment keeps a matching row.
 */
function orderFor(p) {
  const meta = p.metadata ?? {};
  return {
    order_id: p.orderId,
    user_id: meta.userId ?? "user_a",
    purpose: meta.purpose ?? "builder_unlock",
    ref: meta.ref || null,
    amount: Number(p.amountPaise),
  };
}

/** A recorder wired to in-memory fakes; `calls` records every side effect. */
function harness({
  payments = [payment()],
  // the payment id the recorder is expected to ask the gateway for
  paymentId = PAYMENT_ID,
  insertError = null,
  grantError = null,
  listingError = null,
  markError = null,
  // (query) → the payment_orders row for that lookup; defaults to the order of `payments.at(-1)`
  orderFor: lookup = null,
  order = undefined,
  orderError = null,
  recorded = 0,
  recordedError = null,
} = {}) {
  const calls = {
    fetch: 0,
    inserts: [],
    grants: [],
    listingGrants: [],
    marked: [],
    reports: [],
    sleeps: 0,
    orderLookups: [],
    ledgerLookups: [],
  };
  const recorder = createPurchaseRecorder({
    async fetchPayment(id) {
      assert.equal(id, paymentId);
      const p = payments[Math.min(calls.fetch, payments.length - 1)];
      calls.fetch += 1;
      return p;
    },
    async loadOrder(q) {
      calls.orderLookups.push(q);
      if (orderError) return { data: null, error: orderError };
      if (lookup) return { data: lookup(q), error: null };
      return { data: order === undefined ? orderFor(payments.at(-1)) : order, error: null };
    },
    async markOrderRecorded(orderId) {
      calls.marked.push(orderId);
      if (markError instanceof Error) throw markError;
      return { error: markError };
    },
    async grantListingPaid(propertyId, userId) {
      calls.listingGrants.push({ propertyId, userId });
      return { error: listingError };
    },
    async countRecorded(id) {
      calls.ledgerLookups.push(id);
      if (recordedError) return { count: null, error: recordedError };
      return { count: recorded, error: null };
    },
    async insertPurchase(row) {
      calls.inserts.push(row);
      return { error: insertError };
    },
    async grantFeatured(propertyId, userId) {
      calls.grants.push({ propertyId, userId });
      return { error: grantError };
    },
    report(kind, message, context) {
      calls.reports.push({ kind, message, context });
    },
    async sleep() {
      calls.sleeps += 1;
    },
  });
  return { ...recorder, calls };
}

test("records a verified payment in the ledger", async () => {
  const { recordPurchase, calls } = harness();
  assert.equal(await recordPurchase(PAYMENT_ID, "user_a"), null);
  assert.deepEqual(calls.inserts, [
    {
      user_id: "user_a",
      purpose: "builder_unlock",
      ref: null,
      order_id: ORDER_ID,
      payment_id: PAYMENT_ID,
      amount: 200000,
    },
  ]);
  assert.equal(calls.grants.length, 0, "builder unlock has no side effect");
  assert.equal(calls.reports.length, 0);
});

test("webhook path: no session user, metadata supplies the payer", async () => {
  const { recordPurchase, calls } = harness();
  assert.equal(await recordPurchase(PAYMENT_ID, null, { poll: false }), null);
  assert.equal(calls.inserts[0].user_id, "user_a");
});

test("refuses (and pages) when the gateway hides metadata", async () => {
  const { recordPurchase, calls } = harness({ payments: [payment({ metadata: undefined })] });
  assert.deepEqual(await recordPurchase(PAYMENT_ID, "user_a"), {
    error: "payment metadata unavailable",
    status: 502,
  });
  assert.equal(calls.inserts.length, 0);
  assert.equal(calls.reports[0].kind, "payment_metadata_missing");
  assert.match(calls.reports[0].message, /YOUPI_MERCHANT_KEY/);
  assert.doesNotMatch(calls.reports[0].message, /WEBHOOK_SECRET/);
});

test("refuses a purpose outside the fee table", async () => {
  const { recordPurchase, calls } = harness({
    payments: [payment({ metadata: { purpose: "toString", userId: "user_a" } })],
  });
  assert.equal((await recordPurchase(PAYMENT_ID, "user_a"))?.status, 400);
  assert.equal(calls.inserts.length, 0);
});

test("refuses when metadata names no user and there is no session", async () => {
  const { recordPurchase } = harness({
    payments: [payment({ metadata: { purpose: "builder_unlock" } })],
  });
  assert.deepEqual(await recordPurchase(PAYMENT_ID, null), {
    error: "no user for purchase",
    status: 400,
  });
});

test("one user cannot confirm another user's order", async () => {
  const { recordPurchase, calls } = harness();
  assert.equal((await recordPurchase(PAYMENT_ID, "user_b"))?.status, 403);
  assert.equal(calls.inserts.length, 0);
});

test("wrong amount is not granted", async () => {
  const { recordPurchase, calls } = harness({ payments: [payment({ amountPaise: "100" })] });
  assert.equal((await recordPurchase(PAYMENT_ID, "user_a"))?.error, "payment amount mismatch");
  assert.equal(calls.inserts.length, 0);
});

test("polls a PROCESSING payment until it settles", async () => {
  const { recordPurchase, calls } = harness({
    payments: [payment({ status: "PROCESSING" }), payment()],
  });
  assert.equal(await recordPurchase(PAYMENT_ID, "user_a"), null);
  assert.equal(calls.fetch, 2);
  assert.equal(calls.sleeps, 1);
});

test("gives up polling after the settle window and defers with 202", async () => {
  const { recordPurchase, calls } = harness({ payments: [payment({ status: "PROCESSING" })] });
  assert.equal((await recordPurchase(PAYMENT_ID, "user_a"))?.status, 202);
  assert.equal(calls.fetch, SETTLE_ATTEMPTS);
  assert.equal(calls.inserts.length, 0);
});

test("poll: false reads the gateway exactly once", async () => {
  const { recordPurchase, calls } = harness({ payments: [payment({ status: "PROCESSING" })] });
  assert.equal((await recordPurchase(PAYMENT_ID, null, { poll: false }))?.status, 202);
  assert.equal(calls.fetch, 1);
  assert.equal(calls.sleeps, 0);
});

test("same payment twice is idempotent success and re-applies the entitlement", async () => {
  const { recordPurchase, calls } = harness({
    payments: [
      payment({
        orderId: "featured_property_x",
        amountPaise: "25000",
        metadata: { purpose: "featured_property", userId: "user_a", ref: "prop_1" },
      }),
    ],
    insertError: {
      code: "23505",
      message: 'duplicate key value violates unique constraint "purchases_payment_id_key"',
    },
  });
  assert.equal(await recordPurchase(PAYMENT_ID, "user_a"), null);
  assert.deepEqual(calls.grants, [{ propertyId: "prop_1", userId: "user_a" }]);
  assert.equal(calls.reports.length, 0);
});

test("a second distinct charge for an owned entitlement is paged as a duplicate charge", async () => {
  const { recordPurchase, calls } = harness({
    insertError: {
      code: "23505",
      message: 'duplicate key value violates unique constraint "purchases_one_time"',
    },
  });
  assert.deepEqual(await recordPurchase(PAYMENT_ID, "user_a"), {
    error: "already purchased",
    status: 409,
  });
  assert.equal(calls.reports.length, 1);
  assert.equal(calls.reports[0].kind, "duplicate_charge");
  assert.equal(calls.reports[0].context.paymentId, PAYMENT_ID);
  assert.match(calls.reports[0].message, /refund required/);
});

test("ledger outage surfaces as 503 so the webhook retries", async () => {
  const { recordPurchase } = harness({
    insertError: { code: "", message: "TypeError: fetch failed" },
  });
  assert.equal((await recordPurchase(PAYMENT_ID, "user_a"))?.status, 503);
});

test("other ledger errors are a 500", async () => {
  const { recordPurchase } = harness({
    insertError: { code: "23514", message: "violates check constraint" },
  });
  assert.equal((await recordPurchase(PAYMENT_ID, "user_a"))?.status, 500);
});

test("featured purchase flips the listing for the payer only", async () => {
  const { recordPurchase, calls } = harness({
    payments: [
      payment({
        amountPaise: "25000",
        metadata: { purpose: "featured_property", userId: "user_a", ref: "prop_9" },
      }),
    ],
  });
  assert.equal(await recordPurchase(PAYMENT_ID, "user_a"), null);
  assert.deepEqual(calls.grants, [{ propertyId: "prop_9", userId: "user_a" }]);
});

test("a failed featured flip still records the purchase but pages", async () => {
  const { recordPurchase, calls } = harness({
    payments: [
      payment({
        amountPaise: "25000",
        metadata: { purpose: "featured_property", userId: "user_a", ref: "prop_9" },
      }),
    ],
    grantError: { message: "timeout" },
  });
  assert.equal(await recordPurchase(PAYMENT_ID, "user_a"), null);
  assert.equal(calls.inserts.length, 1);
  assert.equal(calls.reports[0].kind, "entitlement_failed");
});

test("applyEntitlement reports success/failure for the reconciler", async () => {
  const ok = harness();
  assert.equal(await ok.applyEntitlement("featured_property", "u", "p"), true);
  assert.equal(await ok.applyEntitlement("contact_owner", "u", "p"), true);
  assert.equal(ok.calls.grants.length, 1);

  const bad = harness({ grantError: { message: "nope" } });
  assert.equal(await bad.applyEntitlement("featured_property", "u", "p"), false);
});

test("onRecorded fires once per new payment, not on a same-payment retry", async () => {
  const seen = [];
  const make = (insertError) =>
    createPurchaseRecorder({
      fetchPayment: async () => payment(),
      loadOrder: async () => ({ data: orderFor(payment()), error: null }),
      markOrderRecorded: async () => ({ error: null }),
      countRecorded: async () => ({ count: 0, error: null }),
      insertPurchase: async () => ({ error: insertError }),
      grantFeatured: async () => ({ error: null }),
      grantListingPaid: async () => ({ error: null }),
      report() {},
      onRecorded: (row) => {
        seen.push(row.payment_id);
      },
      sleep: async () => {},
    });
  assert.equal(await make(null).recordPurchase(PAYMENT_ID, "user_a"), null);
  assert.deepEqual(seen, [PAYMENT_ID]);

  const dup = { code: "23505", message: 'duplicate key value violates unique constraint "purchases_payment_id_key"' };
  assert.equal(await make(dup).recordPurchase(PAYMENT_ID, "user_a"), null);
  assert.deepEqual(seen, [PAYMENT_ID], "retry must not re-send the receipt");
});

test("a throwing onRecorded hook never fails the purchase", async () => {
  const recorder = createPurchaseRecorder({
    fetchPayment: async () => payment(),
    loadOrder: async () => ({ data: orderFor(payment()), error: null }),
    markOrderRecorded: async () => ({ error: null }),
    countRecorded: async () => ({ count: 0, error: null }),
    insertPurchase: async () => ({ error: null }),
    grantFeatured: async () => ({ error: null }),
    grantListingPaid: async () => ({ error: null }),
    report() {},
    onRecorded() {
      throw new Error("resend down");
    },
    sleep: async () => {},
  });
  assert.equal(await recorder.recordPurchase(PAYMENT_ID, "user_a"), null);
});

// --- the payment_orders row ties a paid payment to the order we opened ------

test("refuses a payment with no payment_orders row", async () => {
  const { recordPurchase, calls } = harness({ order: null });
  assert.deepEqual(await recordPurchase(PAYMENT_ID, "user_a"), {
    error: "no order for payment",
    status: 400,
  });
  assert.deepEqual(calls.orderLookups, [{ paymentId: PAYMENT_ID, orderId: ORDER_ID }]);
  assert.equal(calls.inserts.length, 0);
  assert.equal(calls.grants.length, 0);
  assert.deepEqual(
    calls.reports.map((r) => r.kind),
    ["payment_order_missing"],
  );
  assert.equal(calls.reports[0].context.paymentId, PAYMENT_ID);
});

test("an order-less payment already in the ledger is still an idempotent no-op", async () => {
  // recorded before payment_orders existed (20261022120000): a re-verify or a
  // redelivered webhook used to be a silent success and must stay one
  const { recordPurchase, calls } = harness({ order: null, recorded: 1 });
  assert.equal(await recordPurchase(PAYMENT_ID, "user_a"), null);
  assert.deepEqual(calls.ledgerLookups, [PAYMENT_ID]);
  assert.equal(calls.inserts.length, 0);
  assert.equal(calls.grants.length, 0);
  assert.equal(calls.reports.length, 0);
});

test("answers 503 when the ledger check for an order-less payment fails", async () => {
  const { recordPurchase, calls } = harness({
    order: null,
    recordedError: { message: "fetch failed" },
  });
  assert.deepEqual(await recordPurchase(PAYMENT_ID, "user_a"), {
    error: "purchase service unavailable",
    status: 503,
  });
  assert.equal(calls.inserts.length, 0);
  assert.equal(calls.reports.length, 0);
});

test("refuses when the order row disagrees with the payment", async () => {
  const good = orderFor(payment());
  const cases = {
    order_id: { ...good, order_id: "builder_unlock_other_999" },
    user_id: { ...good, user_id: "user_b" },
    purpose: { ...good, purpose: "template_unlock" },
    ref: { ...good, ref: "prop_1" },
    amount: { ...good, amount: 100 },
  };
  for (const [field, order] of Object.entries(cases)) {
    const { recordPurchase, calls } = harness({ order });
    assert.deepEqual(
      await recordPurchase(PAYMENT_ID, null, { poll: false }),
      { error: "payment does not match order", status: 400 },
      field,
    );
    assert.equal(calls.inserts.length, 0, field);
    assert.deepEqual(
      calls.reports.map((r) => r.kind),
      ["payment_order_mismatch"],
      field,
    );
    assert.equal(calls.reports[0].context.field, field);
  }
});

test("answers 503 when the order lookup fails", async () => {
  const { recordPurchase, calls } = harness({ orderError: { message: "TypeError: fetch failed" } });
  assert.deepEqual(await recordPurchase(PAYMENT_ID, "user_a"), {
    error: "purchase service unavailable",
    status: 503,
  });
  assert.equal(calls.inserts.length, 0);
  assert.equal(calls.reports.length, 0, "transient: the webhook retries, no page");
});

test("the ledger row carries the order id from payment_orders", async () => {
  const { recordPurchase, calls } = harness();
  assert.equal(await recordPurchase(PAYMENT_ID, "user_a"), null);
  assert.equal(calls.inserts[0].order_id, ORDER_ID);
  assert.deepEqual(calls.orderLookups, [{ paymentId: PAYMENT_ID, orderId: ORDER_ID }]);
});

// --- the paid rule: UPI money only ------------------------------------------

test("SUCCESS never grants, on a COD/counter or a UPI method alike", async () => {
  for (const method of ["COD", "CASH_COUNTER", "CARD_COUNTER", "UPI"]) {
    const { recordPurchase, calls } = harness({ payments: [payment({ status: "SUCCESS", method })] });
    assert.deepEqual(
      await recordPurchase(PAYMENT_ID, "user_a"),
      { error: "payment not completed", status: 402 },
      method,
    );
    assert.equal(calls.inserts.length, 0, method);
    assert.equal(calls.marked.length, 0, method);
  }
});

test("OBSERVED_SUCCESS or RECONCILED on a method other than UPI never grants", async () => {
  for (const status of ["OBSERVED_SUCCESS", "RECONCILED"]) {
    for (const method of ["MANUAL_UPI", "COD", undefined]) {
      const { recordPurchase, calls } = harness({ payments: [payment({ status, method })] });
      assert.equal((await recordPurchase(PAYMENT_ID, "user_a"))?.status, 402, `${status} ${method}`);
      assert.equal(calls.inserts.length, 0, `${status} ${method}`);
    }
  }
});

test("RECONCILED over UPI grants", async () => {
  const { recordPurchase, calls } = harness({ payments: [payment({ status: "RECONCILED" })] });
  assert.equal(await recordPurchase(PAYMENT_ID, "user_a"), null);
  assert.equal(calls.inserts.length, 1);
});

test("a RECONCILED payment after OBSERVED_SUCCESS is an idempotent no-op", async () => {
  // the same payment id, recorded on its first (OBSERVED_SUCCESS) sighting, is
  // seen again once the bank statement matches it
  const dup = {
    code: "23505",
    message: 'duplicate key value violates unique constraint "purchases_payment_id_key"',
  };
  const first = harness();
  assert.equal(await first.recordPurchase(PAYMENT_ID, null, { poll: false }), null);
  assert.equal(first.calls.inserts.length, 1);

  const later = harness({ payments: [payment({ status: "RECONCILED" })], insertError: dup });
  assert.equal(await later.recordPurchase(PAYMENT_ID, null, { poll: false }), null);
  assert.equal(later.calls.reports.length, 0, "not a duplicate charge");
});

test("MANUAL_REVIEW is held: 202, paged once, nothing recorded", async () => {
  const { recordPurchase, calls } = harness({ payments: [payment({ status: "MANUAL_REVIEW" })] });
  assert.deepEqual(await recordPurchase(PAYMENT_ID, null, { poll: false }), {
    error: "payment under review",
    status: 202,
  });
  assert.equal(calls.inserts.length, 0);
  assert.equal(calls.marked.length, 0);
  assert.deepEqual(
    calls.reports.map((r) => r.kind),
    ["payment_manual_review"],
  );
  assert.equal(calls.reports[0].context.paymentId, PAYMENT_ID);
  assert.equal(calls.fetch, 1, "MANUAL_REVIEW is not a pending status to poll");
});

// --- restarted payments: new payment id, same order, optional -R<n> ---------

test("baseOrderId strips only a trailing -R<n>", () => {
  assert.equal(baseOrderId("builder_unlock_abc_123-R1"), "builder_unlock_abc_123");
  assert.equal(baseOrderId("builder_unlock_abc_123-R12"), "builder_unlock_abc_123");
  assert.equal(baseOrderId("builder_unlock_abc_123"), "builder_unlock_abc_123");
  assert.equal(baseOrderId("order-R1-x"), "order-R1-x");
});

test("a restarted payment is found by the stripped order id and recorded under its own id", async () => {
  const RESTARTED = "pay_restarted";
  const stored = orderFor(payment()); // payment_orders has the bare id (and the ORIGINAL payment id)
  const { recordPurchase, calls } = harness({
    paymentId: RESTARTED,
    payments: [payment({ orderId: `${ORDER_ID}-R1` })],
    // by payment id: nothing (a new payment); by order id: the row
    orderFor: (q) => (q.orderId === ORDER_ID ? stored : null),
  });
  assert.equal(await recordPurchase(RESTARTED, "user_a"), null);
  assert.deepEqual(calls.orderLookups, [{ paymentId: RESTARTED, orderId: ORDER_ID }]);
  assert.equal(calls.inserts.length, 1);
  assert.equal(calls.inserts[0].payment_id, RESTARTED, "the ledger keeps the paid payment's id");
  assert.equal(calls.inserts[0].order_id, ORDER_ID, "and the order's bare id");
  assert.deepEqual(calls.marked, [ORDER_ID]);
  assert.equal(calls.reports.length, 0);
});

test("a restarted payment that disagrees with its order is still refused", async () => {
  const stored = orderFor(payment());
  const cases = {
    user_id: payment({ orderId: `${ORDER_ID}-R1`, metadata: { purpose: "builder_unlock", userId: "user_b", ref: "" } }),
    amount: payment({ orderId: `${ORDER_ID}-R1`, amountPaise: "100" }),
    order_id: payment({ orderId: "builder_unlock_other_999-R1" }),
  };
  for (const [field, restarted] of Object.entries(cases)) {
    const { recordPurchase, calls } = harness({
      payments: [restarted],
      // the order row only answers to ORDER_ID, as in the database
      orderFor: (q) => (q.orderId === ORDER_ID ? stored : null),
    });
    const result = await recordPurchase(PAYMENT_ID, null, { poll: false });
    assert.equal(calls.inserts.length, 0, field);
    assert.equal(result?.status, 400, field);
  }
});

// --- markOrderRecorded -------------------------------------------------------

test("a new ledger row marks its order recorded", async () => {
  const { recordPurchase, calls } = harness();
  assert.equal(await recordPurchase(PAYMENT_ID, "user_a"), null);
  assert.deepEqual(calls.marked, [ORDER_ID]);
});

test("a same-payment retry marks the order recorded too", async () => {
  const { recordPurchase, calls } = harness({
    insertError: {
      code: "23505",
      message: 'duplicate key value violates unique constraint "purchases_payment_id_key"',
    },
  });
  assert.equal(await recordPurchase(PAYMENT_ID, "user_a"), null);
  assert.deepEqual(calls.marked, [ORDER_ID]);
});

test("a duplicate charge does not mark the order recorded", async () => {
  const { recordPurchase, calls } = harness({
    insertError: {
      code: "23505",
      message: 'duplicate key value violates unique constraint "purchases_one_time"',
    },
  });
  assert.equal((await recordPurchase(PAYMENT_ID, "user_a"))?.status, 409);
  assert.deepEqual(calls.marked, []);
});

test("a failing markOrderRecorded never fails the purchase", async () => {
  for (const markError of [{ message: "db down" }, new Error("boom")]) {
    const { recordPurchase, calls } = harness({ markError });
    assert.equal(await recordPurchase(PAYMENT_ID, "user_a"), null);
    assert.equal(calls.inserts.length, 1);
    assert.equal(calls.reports.length, 0);
  }
});

// --- listing_fee -------------------------------------------------------------

const listingFee = (overrides = {}) =>
  payment({
    orderId: "listing_fee_abc_123",
    amountPaise: "5000",
    metadata: { purpose: "listing_fee", userId: "user_a", ref: "prop_7" },
    ...overrides,
  });

test("a listing fee marks the payer's own listing paid, and nothing else", async () => {
  const { recordPurchase, calls } = harness({ payments: [listingFee()] });
  assert.equal(await recordPurchase(PAYMENT_ID, "user_a"), null);
  assert.deepEqual(calls.listingGrants, [{ propertyId: "prop_7", userId: "user_a" }]);
  assert.deepEqual(calls.grants, [], "not a featured boost");
  assert.equal(calls.inserts[0].purpose, "listing_fee");
  assert.equal(calls.inserts[0].ref, "prop_7");
});

test("a same-payment retry re-applies the listing-paid flip", async () => {
  const { recordPurchase, calls } = harness({
    payments: [listingFee()],
    insertError: {
      code: "23505",
      message: 'duplicate key value violates unique constraint "purchases_payment_id_key"',
    },
  });
  assert.equal(await recordPurchase(PAYMENT_ID, "user_a"), null);
  assert.deepEqual(calls.listingGrants, [{ propertyId: "prop_7", userId: "user_a" }]);
});

test("a failed listing-paid flip still records the purchase but pages", async () => {
  const { recordPurchase, calls } = harness({
    payments: [listingFee()],
    listingError: { message: "timeout" },
  });
  assert.equal(await recordPurchase(PAYMENT_ID, "user_a"), null);
  assert.equal(calls.inserts.length, 1);
  assert.equal(calls.reports[0].kind, "entitlement_failed");
  assert.match(calls.reports[0].message, /Listing-fee/);
});

test("a second listing fee for the same listing is paged as a duplicate charge", async () => {
  const { recordPurchase, calls } = harness({
    payments: [listingFee()],
    insertError: {
      code: "23505",
      message: 'duplicate key value violates unique constraint "purchases_listing_ref"',
    },
  });
  assert.equal((await recordPurchase(PAYMENT_ID, "user_a"))?.status, 409);
  assert.equal(calls.reports[0].kind, "duplicate_charge");
  assert.deepEqual(calls.listingGrants, []);
});

test("applyEntitlement handles listing_fee for the reconciler", async () => {
  const ok = harness();
  assert.equal(await ok.applyEntitlement("listing_fee", "u", "p"), true);
  assert.deepEqual(ok.calls.listingGrants, [{ propertyId: "p", userId: "u" }]);
  assert.equal(await ok.applyEntitlement("listing_fee", "u", null), true, "no ref: nothing to flip");
  assert.equal(ok.calls.listingGrants.length, 1);

  const bad = harness({ listingError: { message: "nope" } });
  assert.equal(await bad.applyEntitlement("listing_fee", "u", "p"), false);
});
