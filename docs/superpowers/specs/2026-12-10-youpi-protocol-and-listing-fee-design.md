# YouPI current protocol + ₹50 listing fee — design

Date: 2026-12-10. Branch `feat/youpi-protocol-listing-fee`, off `main` (8fc1e68).

## Why

Archit's paid features were wired to YouPI-PG in #39/#59 and left off
(`PAYWALL_ENABLED = false`). Since then YouPI-PG changed its protocol. On
today's `main`, turning the paywall on would break two ways:

- **Paid UPI buyers get nothing.** Archit grants only on `SUCCESS`. Current
  YouPI marks a paid UPI payment `OBSERVED_SUCCESS` (observer saw the bank
  alert) or `RECONCILED` (bank statement matched).
- **Free unlocks.** In current YouPI, `SUCCESS` means a COD or counter order,
  with no money received. Archit would grant on it.

Also: listing a property should cost ₹50 (owner's decision, 2026-12-10).

## Goals

1. Grant only on `OBSERVED_SUCCESS` or `RECONCILED` with `method === "UPI"`,
   the same rule Cuewell Cloud runs live (`CREDITING_EVENTS`). Never on
   `SUCCESS`, `MANUAL_REVIEW`, or any other method.
2. Restarted payments still unlock (new paymentId, same orderId, optional
   `-R<n>` suffix).
3. A separate merchant API key, `YOUPI_MERCHANT_KEY`, sent as `X-Merchant-Key`.
4. The webhook closes FAILED / EXPIRED / CANCELLED orders immediately and
   holds MANUAL_REVIEW for a person.
5. The paywall becomes an env toggle, `NEXT_PUBLIC_PAYWALL_ENABLED`, default off.
6. New paid purpose `listing_fee`, ₹50 per listing.
7. Prices otherwise unchanged: builder ₹2000, contact ₹50, featured ₹250,
   template ₹99.

## Non-goals / anti-goals

- No deploys, no secrets, no new dependencies.
- No changes to HMAC verification, the body cap, rate limits, server-side
  prices, ledger idempotency (`purchases.payment_id` unique), order matching,
  or the reconcile job's structure. Reviewed and fine.
- Anti-goal: any path that unlocks without a verified UPI payment while the
  paywall is on.

## Facts checked in YouPI-PG source (github.com/youpi-pg/YouPI-PG, main)

- `packages/common/src/enums.js`: statuses `OBSERVED_SUCCESS`, `RECONCILED`,
  `MANUAL_REVIEW`, `SUCCESS` (= "COD or counter order placed"), `FAILED`,
  `EXPIRED`, `CANCELLED`; methods `UPI`, `MANUAL_UPI`, `COD`,
  `CASH_COUNTER`, `CARD_COUNTER`.
- `GET /api/v1/payments/:id` returns `status` (public outcome), `method`,
  `amountPaise`, `currency`, `orderId`; with a valid `X-Merchant-Key` it also
  returns `metadata` and `internalStatus`.
- Webhook payload carries `event`, `paymentId`, `orderId`, `amountPaise`,
  `currency`, `method`, `utr`, `metadata`.
- `auth-guard.js isPaymentOwner` and payment creation check `X-Merchant-Key`
  with `merchantRepo.verifyApiKey` against `api_key_hash`. That hash defaults
  to hash(webhookSecret), but "rotate API key" sets a separate `mk_live_…`
  key, after which the webhook secret no longer works. Creation without a
  key is now refused (401 `MISSING_MERCHANT_KEY`).
- "End and restart" (`checkout.routes.js`) creates a new session with a new
  id, the same orderId with any `-R\d+` stripped, and copied metadata.
- The enum comment says OBSERVED_SUCCESS is "not a bank-statement
  confirmation" and RECONCILED is "reserved for a future statement-import
  match". Waiting for RECONCILED would mean nothing ever unlocks, so Archit
  follows Cuewell: grant on OBSERVED_SUCCESS; a wrong match is refunded by
  an admin.

## Approaches considered

- **A. Patch the existing seams (chosen).** All payment logic already lives
  in pure, injected modules (`payment-validation`, `record-purchase`,
  `create-order`, `reconcile`) with tests. Change the rules there; extract
  the webhook's decision logic into a testable `lib/youpi-webhook.ts`.
- B. Port Cuewell's design (one SQL function per payment). Rewrites working,
  reviewed code for no gain; Archit's TS-side checks are already idempotent
  through the unique `payment_id`.
- C. Wait for RECONCILED only. Never unlocks today (see above).

## Design

### Payment status rule (`lib/payment-validation.ts`)

- `PAID_STATUSES = ["OBSERVED_SUCCESS", "RECONCILED"]`; `PAID_METHOD = "UPI"`.
- `isPaid(p)` = status in PAID_STATUSES and `p.method === "UPI"`.
- `checkPayment` order: orderId match → paid? → amount → INR.
  - pending (`INITIATED|QUEUED|ACTIVE|PROCESSING`) → 202 "payment processing".
  - `MANUAL_REVIEW` → 202 "payment under review" (held; never granted).
  - paid status with another method, or `SUCCESS` with any method →
    402 "payment not completed", logged as an error (Archit only ever opens
    UPI payments, so this is never legitimate).
  - `FAILED|EXPIRED|CANCELLED` → 402.
- `FetchedPayment` / `GatewayPayment` gain `method?: string`.

### Recording (`lib/record-purchase.ts`)

- `loadOrder(paymentId)` becomes `loadOrder({ paymentId, orderId })`: find
  `payment_orders` by `payment_id`; if none, by `order_id` = gateway
  `orderId` with `/-R\d+$/` stripped. The order-vs-payment comparison uses
  the stripped orderId. The ledger row keeps the new paymentId (stays
  idempotent per payment); entitlement unique indexes still stop a second
  grant if both the original and the restart get paid (paged as
  duplicate_charge, as today).
- New dep `markOrderRecorded(orderId)`: best-effort set
  `payment_orders.status = 'recorded'` after a new ledger row (or a
  same-payment retry). A failure is logged, never fails the purchase.
- `MANUAL_REVIEW` result: new incident kind `payment_manual_review`, reported
  once per call so an admin checks it in the YouPI admin.
- `applyEntitlement` also handles `listing_fee` (below).

### Webhook (`app/api/webhooks/youpi/route.ts` + new `lib/youpi-webhook.ts`)

Route keeps the rate limit, signature header check, size cap, strict UTF-8
and HMAC exactly as they are, then calls a pure handler with injected deps:

| event | action | response |
|---|---|---|
| `OBSERVED_SUCCESS`, `RECONCILED` with `method === "UPI"` | `recordPurchase(paymentId, null, { poll: false })`; existing retry/ack mapping (`NON_RETRYABLE`) | as today |
| `OBSERVED_SUCCESS`, `RECONCILED`, other method | warn, no grant | 200 `ignored` |
| `MANUAL_REVIEW` | report `payment_manual_review`, no grant | 200 `held` |
| `FAILED`, `EXPIRED`, `CANCELLED` | `closeOrder(paymentId, status)`: update `payment_orders` set status to failed/expired/cancelled where `payment_id = paymentId and status = 'open'`; DB error → 500 so YouPI retries | 200 `closed` |
| `SUCCESS` (any method) | warn "COD/counter order, not a payment", no grant | 200 `ignored` |
| anything else | warn | 200 `ignored` |

Closing only touches `open` rows, so a late payment on a closed order is
still recorded (recordPurchase does not check order status) and then marked
`recorded`.

### Browser (`lib/checkout.ts`)

`verify-payment` gets the paymentId from youpi.js's success callback
(`r.payment_id`) when present, else the one create-order returned, so a
buyer who restarted inside the checkout is verified against the payment
they actually paid. `checkoutFee` returns the full outcome, including
`pending` (verify answered 202), so the find page never tells a buyer whose
payment is still being confirmed to pay again (added after agy review).

### Reconciler (`lib/reconcile.ts`, `app/api/cron/reconcile/route.ts`)

- `fetchPaymentStatus` returns `{ status, method }`.
- Paid (`isPaid`) → recordPurchase as today.
- `MANUAL_REVIEW` or pending → leave open (counts as stillPending); the
  existing 24 h backlog alert pages if it lingers.
- `SUCCESS`, or a paid status with a non-UPI method → close as `failed` and
  report `reconcile_failed` once ("non-UPI payment on a UPI order").
- Repair step: besides featured flips, re-apply `listing_paid` for
  `listing_fee` purchases whose listing lacks it.
- Restarted payments: a signed paid webhook first points the order row at
  its payment (`payment_id = new id`, status `open`, only when the row is not
  recorded or owed back), then records. If recording fails, the sweep reads
  the paid payment, not the cancelled original. (Added after Codex review.)
- Remaining limit: a restarted payment whose webhook never arrives at all,
  and whose verify-payment never ran, is invisible to us. YouPI's webhook
  outbox is durable and retried, so this is accepted.

### Merchant key (`lib/youpi-client.ts`)

`X-Merchant-Key` = `YOUPI_MERCHANT_KEY` (required; "unset" error like the
others). `YOUPI_WEBHOOK_SECRET` is used only for the HMAC. `.env.example`
gets the new name with an empty value. The `payment_metadata_missing`
incident text points at `YOUPI_MERCHANT_KEY`.

### Paywall toggle (`lib/paywall.ts`)

`PAYWALL_ENABLED = process.env.NEXT_PUBLIC_PAYWALL_ENABLED === "true"`.
Exactly `"true"` turns it on; anything else is off. `NEXT_PUBLIC_` is
inlined at build time, so server and client always agree; changing it in
Vercel takes effect on the next deployment (a redeploy, not a code change).
`.env.example` documents it.

### ₹50 listing fee

- `lib/fees.ts`: `listing_fee: 5000` ("List a property"). Not the retired
  `add_property` name: two historical July rows carry it and stay as they
  are.
- Add `listing_fee` everywhere purposes are enumerated: `FEE_PURPOSES`,
  `ORDER_DESCRIPTIONS`, email labels, pricing page, terms, refunds, README,
  SuiteDashboard badge ("₹50 to list · ₹50 contact" when on).
- Migration `supabase/migrations/20261210120000_listing_fee.sql` (additive):
  - `properties.listing_paid boolean not null default true`: existing rows
    are grandfathered by the default (no UPDATE), and a listing inserted by
    the previous app version between migration and deploy stays free. The
    app always writes the value explicitly. Apply the migration before
    deploying the code (the code selects the column).
  - `purchases_purpose_chk` and `payment_orders_purpose_chk`: re-create
    with `listing_fee` added (keep `add_property` on purchases); validation
    of old rows is best-effort (warning, not abort), as in 20261028120100.
  - `CREATE UNIQUE INDEX purchases_listing_ref ON purchases (user_id, purpose, ref) WHERE purpose = 'listing_fee'`.
  - `purchases_ref_matches_purpose_chk` already requires a ref for it.
- `POST /api/properties`: insert `listing_paid: !PAYWALL_ENABLED` (listings
  made while payments are off are free forever). Never taken from the body;
  `PUT` never changes it.
- `lib/purchase-rules.ts` `listing_fee`: ref required; property must exist
  and belong to the payer; refused if `listingPaid` is already true.
  `refIsProperty` includes it; the create-order lookup selects
  `listing_paid`.
- `applyEntitlement("listing_fee", userId, ref)`: set `listing_paid = true`
  where `id = ref and user_id = userId` (idempotent), same failure reporting
  as featured.
- Admin approve (`app/api/admin/listings/[id]/route.ts`): with the paywall
  on, approving a listing with `listing_paid = false` → 409 "listing fee
  not paid"; reject still works. The rule lives in a pure function in
  `lib/moderation.ts` with tests. Admin queue shows an "Unpaid" badge.
- Find page (`FindClient.tsx`): after creating a listing with the paywall
  on and `listingPaid` false, run `payFee("listing_fee", …, id)` first,
  then the optional featured fee. Cancel keeps the listing (pending,
  unpaid) and says "Pay ₹50 from your dashboard to send it for review."
- Dashboard (`MyStuff.tsx` / `listing-status.ts`): an unpaid listing shows
  "Awaiting ₹50 listing fee" and a Pay button. `listingPaid` is returned
  only on the lister's own rows.

### Free-unlock audit

With the paywall on, check every route that reads an entitlement
(`hasPurchase`, `PAYWALL_ENABLED` branches in `api/purchases`,
`api/templates`, `api/templates/[key]`, `api/properties/[id]`, designer
page, `PropertyDetailPanel`) for a path that unlocks without a ledger row.
Admin grants in `/admin` are deliberate and stay.

## Tests (node --test, existing seams)

Update every fixture from `SUCCESS` to `OBSERVED_SUCCESS` + `method: "UPI"`.
New cases at minimum:

- `SUCCESS` + `COD` (status and event) never grants; nor `SUCCESS` + `UPI`.
- `OBSERVED_SUCCESS` + `MANUAL_UPI` / `COD` never grants.
- `RECONCILED` + `UPI` grants; a later `RECONCILED` after `OBSERVED_SUCCESS`
  is an idempotent no-op.
- `MANUAL_REVIEW` held (202, incident, no ledger row).
- Restarted payment: no row by paymentId, found by stripped orderId,
  recorded under the new paymentId; mismatched fields still refused.
- Webhook handler table above, incl. close DB error → 500.
- Merchant key header uses `YOUPI_MERCHANT_KEY`, not the webhook secret.
- Paywall env parse ("true" only).
- `listing_fee` rules, entitlement flip, admin-approve gate, reconciler
  repair, migration test for the new constraint/index/column.

## Left to the builder

Exact copy text, badge styling, and how the reconciler repair step is
generalised, within the patterns already in the code.

## Go-live (owner's steps, after merge)

Archit merchant on upi.chaudharyankit.in; set `YOUPI_API_URL`,
`NEXT_PUBLIC_YOUPI_PORTAL_URL`, `YOUPI_MERCHANT_ID`, `YOUPI_MERCHANT_KEY`,
`YOUPI_WEBHOOK_SECRET` on Vercel; webhook URL
`https://archit.chaudharyankit.in/api/webhooks/youpi`; apply the migration;
live ₹1 test; then `NEXT_PUBLIC_PAYWALL_ENABLED=true` and redeploy.
