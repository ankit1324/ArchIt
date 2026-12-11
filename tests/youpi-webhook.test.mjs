import assert from "node:assert/strict";
import test from "node:test";

// The pure decision half of app/api/webhooks/youpi/route.ts. The route keeps the
// rate limit, signature header, size cap, strict UTF-8 and HMAC (covered by
// tests/youpi.test.mjs and tests/request-body.test.mjs); this is what a verified
// event means.
import { handleYoupiEvent, NON_RETRYABLE } from "../lib/youpi-webhook.ts";

const PAYMENT_ID = "c7942127-14e3-469a-9e4a-9359a16f903a";

/** A handler over in-memory fakes; `calls` records every side effect. */
function harness({
  record = null,
  recordThrows = null,
  closeError = null,
  closeThrows = null,
  rememberError = null,
} = {}) {
  const calls = { records: [], closes: [], remembers: [], reports: [], logs: [], seq: [] };
  const deps = {
    async recordPurchase(paymentId, userId, options) {
      calls.records.push({ paymentId, userId, options });
      calls.seq.push("record");
      if (recordThrows) throw recordThrows;
      return record;
    },
    async closeOrder(paymentId, status) {
      calls.closes.push({ paymentId, status });
      if (closeThrows) throw closeThrows;
      return { error: closeError };
    },
    async rememberPayment(paymentId, orderId) {
      calls.remembers.push({ paymentId, orderId });
      calls.seq.push("remember");
      return { error: rememberError };
    },
    report(kind, message, context) {
      calls.reports.push({ kind, message, context });
    },
    log(level, message) {
      calls.logs.push({ level, message });
    },
  };
  const handle = (event) => handleYoupiEvent(event, deps);
  return { handle, calls };
}

const event = (name, extra = {}) => ({ event: name, paymentId: PAYMENT_ID, method: "UPI", ...extra });

const nothingGranted = (calls) => assert.deepEqual(calls.records, []);

// --- paid events -------------------------------------------------------------

test("OBSERVED_SUCCESS and RECONCILED over UPI record the purchase without polling", async () => {
  for (const name of ["OBSERVED_SUCCESS", "RECONCILED"]) {
    const { handle, calls } = harness();
    assert.deepEqual(await handle(event(name)), { status: 200, body: { received: true } });
    assert.deepEqual(calls.records, [
      { paymentId: PAYMENT_ID, userId: null, options: { poll: false } },
    ]);
    assert.deepEqual(calls.closes, []);
  }
});

test("a paid event on any method but UPI is ignored: warned, nothing granted", async () => {
  for (const name of ["OBSERVED_SUCCESS", "RECONCILED"]) {
    for (const method of ["MANUAL_UPI", "COD", "CASH_COUNTER", "CARD_COUNTER", undefined, 7]) {
      const { handle, calls } = harness();
      assert.deepEqual(await handle(event(name, { method })), {
        status: 200,
        body: { received: true, outcome: "ignored" },
      });
      nothingGranted(calls);
      assert.equal(calls.logs.length, 1);
      assert.equal(calls.logs[0].level, "warn");
    }
  }
});

test("SUCCESS is a COD/counter order: ignored on every method, never granted", async () => {
  for (const method of ["COD", "CASH_COUNTER", "CARD_COUNTER", "UPI", undefined]) {
    const { handle, calls } = harness();
    assert.deepEqual(await handle(event("SUCCESS", { method })), {
      status: 200,
      body: { received: true, outcome: "ignored" },
    });
    nothingGranted(calls);
    assert.deepEqual(calls.closes, []);
    assert.match(calls.logs[0].message, /COD\/counter order, not a payment/);
  }
});

test("an unknown event, or none at all, is ignored", async () => {
  for (const e of [event("REFUNDED"), event("success"), event(""), { paymentId: PAYMENT_ID }, { event: 5 }]) {
    const { handle, calls } = harness();
    assert.deepEqual(await handle(e), { status: 200, body: { received: true, outcome: "ignored" } });
    nothingGranted(calls);
    assert.deepEqual(calls.closes, []);
  }
});

// --- MANUAL_REVIEW -----------------------------------------------------------

test("MANUAL_REVIEW is held: paged, answered 200 held, nothing granted or closed", async () => {
  const { handle, calls } = harness();
  assert.deepEqual(await handle(event("MANUAL_REVIEW")), {
    status: 200,
    body: { received: true, outcome: "held" },
  });
  nothingGranted(calls);
  assert.deepEqual(calls.closes, []);
  assert.deepEqual(
    calls.reports.map((r) => r.kind),
    ["payment_manual_review"],
  );
  assert.equal(calls.reports[0].context.paymentId, PAYMENT_ID);
});

// --- closing events ----------------------------------------------------------

test("FAILED, EXPIRED and CANCELLED close the order and answer 200 closed", async () => {
  const expected = { FAILED: "failed", EXPIRED: "expired", CANCELLED: "cancelled" };
  for (const [name, status] of Object.entries(expected)) {
    const { handle, calls } = harness();
    assert.deepEqual(await handle(event(name, { method: undefined })), {
      status: 200,
      body: { received: true, outcome: "closed" },
    });
    assert.deepEqual(calls.closes, [{ paymentId: PAYMENT_ID, status }]);
    nothingGranted(calls);
  }
});

test("a database error while closing answers 500 so YouPI retries", async () => {
  for (const opts of [{ closeError: { message: "db down" } }, { closeThrows: new Error("boom") }]) {
    const { handle, calls } = harness(opts);
    assert.deepEqual(await handle(event("CANCELLED")), {
      status: 500,
      body: { error: "could not close order" },
    });
    assert.equal(calls.closes.length, 1);
    assert.equal(calls.logs[0].level, "error");
    nothingGranted(calls);
  }
});

// --- paymentId ---------------------------------------------------------------

test("an event that needs a paymentId and has none is a 400", async () => {
  for (const name of ["OBSERVED_SUCCESS", "RECONCILED", "MANUAL_REVIEW", "FAILED", "EXPIRED", "CANCELLED"]) {
    for (const paymentId of [undefined, "", 42, null]) {
      const { handle, calls } = harness();
      assert.deepEqual(await handle({ event: name, method: "UPI", paymentId }), {
        status: 400,
        body: { error: "missing paymentId" },
      });
      nothingGranted(calls);
      assert.deepEqual(calls.closes, []);
      assert.deepEqual(calls.reports, []);
    }
  }
});

// --- recordPurchase outcomes: the existing retry / ack mapping ---------------

test("a failure retrying cannot change is acknowledged with 200, not retried", async () => {
  for (const status of [202, 400, 402, 409]) {
    const { handle } = harness({ record: { error: "nope", status } });
    assert.deepEqual(await handle(event("OBSERVED_SUCCESS")), {
      status: 200,
      body: { received: true, outcome: "nope" },
    });
  }
  assert.deepEqual([...NON_RETRYABLE].sort(), [202, 400, 402, 409]);
});

test("a failure that may clear up is passed through so the gateway retries", async () => {
  for (const status of [500, 502, 503]) {
    const { handle } = harness({ record: { error: "purchase service unavailable", status } });
    assert.deepEqual(await handle(event("OBSERVED_SUCCESS")), {
      status,
      body: { error: "purchase service unavailable" },
    });
  }
});

test("a gateway lookup that throws answers 500", async () => {
  const { handle } = harness({ recordThrows: new Error("gateway timeout") });
  assert.deepEqual(await handle(event("RECONCILED")), {
    status: 500,
    body: { error: "payment lookup failed" },
  });
});

// --- restarted payments: the order row follows the paid payment --------------

test("a paid UPI event links its order (restart suffix stripped) before recording", async () => {
  const { handle, calls } = harness();
  const res = await handle(event("OBSERVED_SUCCESS", { orderId: "listing_fee_abc_123-R2" }));
  assert.equal(res.status, 200);
  assert.deepEqual(calls.remembers, [{ paymentId: PAYMENT_ID, orderId: "listing_fee_abc_123" }]);
  assert.deepEqual(calls.seq, ["remember", "record"]);
});

test("linking the order fails: 500 so YouPI retries, nothing recorded yet", async () => {
  const { handle, calls } = harness({ rememberError: { message: "db down" } });
  const res = await handle(event("RECONCILED", { orderId: "builder_unlock_x_1" }));
  assert.equal(res.status, 500);
  nothingGranted(calls);
});

test("only a paid UPI event links an order: not COD, not SUCCESS, not closing or review events", async () => {
  for (const e of [
    event("OBSERVED_SUCCESS", { orderId: "o_1", method: "COD" }),
    event("SUCCESS", { orderId: "o_1" }),
    event("MANUAL_REVIEW", { orderId: "o_1" }),
    event("CANCELLED", { orderId: "o_1" }),
  ]) {
    const { handle, calls } = harness();
    await handle(e);
    assert.deepEqual(calls.remembers, [], `${e.event}/${e.method}`);
  }
});

test("a paid event without an orderId still records (nothing to link)", async () => {
  const { handle, calls } = harness();
  await handle(event("OBSERVED_SUCCESS"));
  assert.deepEqual(calls.remembers, []);
  assert.equal(calls.records.length, 1);
});
