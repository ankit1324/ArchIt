import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { FEES, feeLabel } from "../lib/fees.ts";

// The ₹50 listing fee. The routes and lib/db.ts are "server-only" (they pull in
// Supabase and Clerk), so the rules about who may write `listing_paid` are
// checked against the source, the same way tests/me.test.mjs checks lib/me.ts.
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/** The text of `function name(...) { ... }` up to the next top-level closing brace. */
function functionBody(src, name) {
  const start = src.indexOf(`function ${name}`);
  assert.notEqual(start, -1, `${name} exists`);
  const end = src.indexOf("\n}\n", start);
  return src.slice(start, end);
}

test("the listing fee is ₹50, priced on the server", () => {
  assert.equal(FEES.listing_fee, 5000);
  assert.equal(feeLabel("listing_fee"), "₹50");
  // every other price is unchanged
  assert.equal(FEES.contact_owner, 5000);
  assert.equal(FEES.featured_property, 25000);
  assert.equal(FEES.builder_unlock, 200000);
  assert.equal(FEES.template_unlock, 9900);
});

test("a new listing starts unpaid when the paywall is on, paid when it is off", () => {
  const src = strip(read("app/api/properties/route.ts"));
  assert.match(src, /listing_paid: !PAYWALL_ENABLED/);
  // never read from the request body
  assert.doesNotMatch(src, /\bl\.listing_?[pP]aid|body\.listing/);
  assert.equal(src.match(/listing_paid/g).length, 1, "set in exactly one place");
});

test("an edit by the lister never writes listing_paid", () => {
  assert.doesNotMatch(strip(read("app/api/properties/[id]/route.ts")), /listing_paid|listingPaid/);
});

test("an admin edit never writes listing_paid either", () => {
  const src = strip(read("app/api/admin/listings/[id]/route.ts"));
  // only read, for the approve gate
  assert.match(src, /\.select\("listing_paid"\)/);
  for (const update of src.match(/\.update\([\s\S]*?\)\s*\.eq/g) ?? []) {
    assert.doesNotMatch(update, /listing_paid/);
  }
});

test("listingToRow cannot carry listing_paid; only the lister's own rows expose it", () => {
  const src = strip(read("lib/db.ts"));
  const toRow = functionBody(src, "listingToRow");
  assert.doesNotMatch(toRow.slice(toRow.indexOf("return {")), /listing_paid/, "not in the row it builds");
  assert.match(src, /"id" \| "user_id" \| "status" \| "listing_paid"/, "excluded from the row type");
  assert.doesNotMatch(functionBody(src, "rowToListing"), /listingPaid|listing_paid/);
  const viewer = functionBody(src, "listingForViewer");
  assert.match(viewer, /if \(mine\) listing\.listingPaid = r\.listing_paid === true/);
  // the public column list never includes it
  const publicColumns = src.match(/export const PUBLIC_COLUMNS =\s*"([^"]+)"/)[1];
  assert.ok(!publicColumns.split(",").map((c) => c.trim()).includes("listing_paid"));
});

test("admin approve is gated by the pure rule, on approve only", () => {
  const src = strip(read("app/api/admin/listings/[id]/route.ts"));
  assert.match(src, /if \(approved && PAYWALL_ENABLED\)/);
  assert.match(src, /approvalBlockedReason\(\{/);
  assert.match(src, /status: 409/);
});

test("create-order reads listing_paid so the rule can refuse a paid listing", () => {
  assert.match(read("app/api/create-order/route.ts"), /\.select\("user_id, owner, status, listing_paid"\)/);
});

test("the webhook route keeps its guards and delegates the event to the handler", () => {
  const src = strip(read("app/api/webhooks/youpi/route.ts"));
  for (const guard of [
    "checkRateLimit(",
    'request.headers.get("x-gateway-signature")',
    "MAX_WEBHOOK_BYTES",
    'new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })',
    "verifyWebhookSignature(body, signature, secret)",
    "JSON.parse(body)",
  ]) {
    assert.ok(src.includes(guard), guard);
  }
  assert.ok(src.indexOf("verifyWebhookSignature(body") < src.indexOf("handleYoupiEvent("));
  // the order is only ever closed while it is still open
  assert.match(src, /\.eq\("payment_id", paymentId\)\s*\.eq\("status", "open"\)/);
});

test("the AI photo request needs the builder unlock while the paywall is on", () => {
  const src = strip(read("app/api/ai-photos/route.ts"));
  const post = src.slice(src.indexOf("export async function POST"));
  assert.match(post, /builderUnlockError\(userId\)/);
  assert.ok(post.indexOf("builderUnlockError") < post.indexOf("readBodyCapped"), "before any work");
});

test("lib/purchases.ts scopes the order and listing writes", () => {
  const src = strip(read("lib/purchases.ts"));
  // the listing flag only ever flips on the payer's own listing
  assert.match(
    src,
    /update\(\{ listing_paid: true \}\)\.eq\("id", propertyId\)\.eq\("user_id", userId\)/,
  );
  // markOrderRecorded never overwrites refund_due / refunded
  assert.match(src, /update\(\{ status: "recorded" \}\)[\s\S]*?\.in\("status", \["open", "failed", "expired", "cancelled"\]\)/);
  // the order lookup falls back to order_id and never filters on status, so a
  // payment on a closed order is still found and recorded
  const load = src.slice(src.indexOf("loadOrder:"), src.indexOf("markOrderRecorded:"));
  assert.ok(load.includes('.eq("payment_id", paymentId)'));
  assert.ok(load.includes('.eq("order_id", orderId)'));
  assert.ok(!load.includes('"status"'), "loadOrder must not filter on status");
});

test("the webhook route links a restarted payment only to an unsettled order", () => {
  const src = strip(read("app/api/webhooks/youpi/route.ts"));
  const remember = src.slice(src.indexOf("rememberPayment:"), src.indexOf("report: reportIncident"));
  assert.ok(remember.includes('update({ payment_id: paymentId, status: "open" })'));
  assert.ok(remember.includes('.eq("order_id", orderId)'));
  assert.ok(remember.includes('.neq("payment_id", paymentId)'));
  assert.ok(remember.includes('.in("status", ["open", "failed", "expired", "cancelled"])'));
});
