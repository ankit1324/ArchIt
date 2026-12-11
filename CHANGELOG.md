# Changelog

All notable changes to this project are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

`main` is squash-merged from 0.1.0 onward, so entries map to one squashed commit
each. Some history predating the branch ruleset came in as merge commits.

## [Unreleased]

### Added

- **₹50 listing fee** (`listing_fee`). With the paywall on, a new listing is
  paid for after it is saved, and an admin cannot approve it until it is
  (`properties.listing_paid`, migration `20261210120000`). Existing listings,
  and listings made while payments are off, stay free. The dashboard has a
  Pay button for an unpaid listing; `/admin` marks it Unpaid.
- `NEXT_PUBLIC_PAYWALL_ENABLED` switches every paid feature on (exactly
  `"true"`) without a code change; it takes effect on the next deployment.
- `YOUPI_MERCHANT_KEY`: the merchant API key sent as `X-Merchant-Key`.
  `YOUPI_WEBHOOK_SECRET` now only verifies webhook signatures.

### Fixed

- **Payments follow YouPI-PG's current protocol.** A purchase is granted only
  when the gateway reports `OBSERVED_SUCCESS` or `RECONCILED` for a UPI
  payment. `SUCCESS` (now a COD or counter order with no money received),
  `MANUAL_REVIEW` (paged for a person) and other methods never grant.
  Before this, a paid UPI buyer would have got nothing.
- A payment restarted inside the YouPI checkout (new payment id, same order)
  is found by its order and recorded; the order row follows the paid payment
  so the reconciler can still recover it.
- The webhook closes FAILED / EXPIRED / CANCELLED orders right away instead of
  waiting for the daily reconcile.
- `POST /api/ai-photos` needs the builder unlock while the paywall is on.

- **Explicit Postgres grants** for every table and `rate_limit_hit()`
  (`20261028120000`), ahead of Supabase ending automatic grants on new `public`
  tables on 2026-10-30. `tests/migrations.test.mjs` fails any future table
  without RLS or its `service_role` grant, and any grant or policy for
  `anon`/`authenticated`.
- `npm run check:templates` runs the paid-template geometry checks, now also
  in CI. Tests for cron auth, entitlements, the YouPI client and upload
  cleanup (seams in `lib/entitlements-core.ts`, `lib/youpi-client.ts`,
  `lib/storage-cleanup.ts`).
- Loading and error states for the signed-in app, admin, showcase and
  property pages, and a mobile menu in the shared header.

### Changed

- **One visual language across the suite.** Every page now uses the landing
  page's palette (paper, forest ink, terracotta), Fraunces display type over
  Manrope, and its logo. Tokens live in `app/globals.css`; the older token
  names remain as aliases. The 3D builder's chrome follows, with its font
  self-hosted (no Google Fonts left, so the CSP no longer allows them).
- Content pages scroll the document instead of an inner container; `/find`
  and the designer lock it with `.app-shell`.
- The reconciler sweeps batches until its 30s budget runs out instead of 40
  orders a day, and pages `reconcile_backlog` when open orders pile up.
- `.nvmrc` pins Node 22.23.2; ESLint skips `.claude/` worktrees and the
  generated MapLibre worker (lint went from 5 minutes to 4 seconds).
- **Payments moved from Razorpay to a self-hosted
  [YouPI-PG](https://github.com/youpi-pg/YouPI-PG) UPI gateway.** The browser
  embeds the gateway's `youpi.js` iframe checkout; `/api/create-order` opens a
  session with purpose/userId/ref in gateway metadata, `/api/verify-payment`
  re-reads the payment with the merchant key before recording it, and the
  webhook moved to `/api/webhooks/youpi` (HMAC-SHA256 over the raw body). The
  `razorpay` dependency and `RAZORPAY_*` env vars are gone; see `.env.example`
  for the `YOUPI_*` replacements.
- **Paywall re-enabled.** Every `[PAYWALL DISABLED]` block from the "make
  everything free" period is restored: ₹50 contact unlock, ₹250 featured boost
  (no longer trusted from the request body), ₹2000 builder unlock, ₹99 per
  premium template. Builder and template unlocks remain separate purchases.

### Fixed

- A payment is only recorded when it matches the `payment_orders` row
  create-order wrote (order id, user, purpose, ref, amount). The old order
  check compared the gateway's order id with itself. create-order no longer
  opens a checkout it could not log.
- Owner-contact unlocks can no longer be bought for listings that aren't live.
- "Try again" on the error pages crashed: Next 16.4 passes `retry`, not
  `unstable_retry`.
- Editing a listing during a database blip no longer detaches its design or
  resets its view; the edit fails with a 500 instead.
- NUL characters in contact messages and reports return 400, not 500.
- Admin: photo checkboxes in the listing editor have accessible names; design
  unpublishes are audited against the design and still appear in the author's
  history.
- "Contact owner" button never appeared for buyers — it was gated on the very
  field the server strips before payment. The detail route now returns a
  `hasOwner` flag instead.
- Dashboard badge said "Paid" while the FAQ said free; it now shows the fee.
- Terms omitted the ₹99 template unlock and linked to a `/refunds` page that
  did not exist. Both fixed; refunds policy added to the footer and sitemap.

### Security

- Uploaded originals are re-encoded without EXIF, so photo GPS and device
  data no longer reach the public bucket.
- The YouPI webhook rejects bodies over 64 KiB before computing the HMAC.
- Rate-limit keys use the platform's client IP (`x-vercel-forwarded-for`,
  `x-real-ip`, then the last `X-Forwarded-For` hop) instead of the
  client-controlled first hop. Design writes are rate-limited, and the daily
  keepalive prunes `rate_limits` rows older than 24 hours.

## [0.1.0] - 2026-08-13

First tagged release. Everything below already exists in `main`; this entry
describes the state of the app at the point it was given a version, not a batch
of new work.

### Added

- **Find** (`/find`) — 3D map property search on MapLibre GL 5 with OpenFreeMap
  tiles (no map vendor key). Listings render as extruded buildings; filters for
  type, price, beds, and area. Panels layer above the carousel and controls.
- **Designer** (`/designer`) — browser house builder: real house geometry,
  stacked floors, roofs, materials, image-based lighting, exterior presets, and
  a template picker. Ships as a standalone Three.js page in `public/builder/`
  and is embedded as an iframe.
- **Landing page** (`/`) — marketing page with mobile-responsive nav and demo
  reels for the suite, autoplayed muted and looping.
- **Property listings** — upload with multiple photos, Supabase Storage
  `photos` bucket, per-listing owner, and a `featured` flag.
- **Payments** via Razorpay, with the fee table server-side in `lib/fees.ts`:
  contact owner unlock, featured listing boost, one-time builder unlock, and
  per-template unlock. Clients send a purpose, never an amount.
- **Purchases ledger** — every payment is persisted, and entitlements
  (including `builder_unlock` and whether a listing is featured) are derived
  from the ledger rather than trusted from the client. Webhook handling for
  Razorpay events.
- **Template catalog** — server-side, with a per-template paywall and a
  checkout bridge from the builder.
- **Auth** via Clerk; middleware in `proxy.ts`.
- **Privacy and terms pages**, a site footer, and route-level error boundaries.
- **Keepalive cron** (`/api/keepalive`) that keeps the Supabase project warm,
  running daily and authorized by `CRON_SECRET`.
- **Database migrations** in `supabase/migrations/` — properties, designs and
  design metadata, purchases with hardening and indexes, `properties.featured`,
  `user_id` columns for listings and designs, and photo storage rules.
- **Tests** on `node --test`, no test framework: payment validation, checkout
  unlock, and purchase write retry.
- **CI** (`.github/workflows/ci.yml`) — type check, lint, tests, and a
  production build on every pull request and on pushes to `main`, with Node
  pinned by `.nvmrc`, least-privilege permissions, and stale runs cancelled.
- **Branch protection** for `main`, checked in as
  `.github/rulesets/main-protection.json`, plus `.github/CODEOWNERS` covering
  money paths, migrations, and CI.
- **Project docs** — README describing the real surfaces, stack, environment,
  and design decisions; MIT license; `.env.example` covering all nine
  variables.

### Security

- Row Level Security enabled with zero policies on every table, so the anon and
  publishable keys can read nothing. All data access goes through server routes
  holding the secret key, which stamp `user_id` from the Clerk session and never
  from the request body.
- Property ownership enforced server-side, and data behind the paywalls is
  withheld until the ledger says otherwise.
- Content Security Policy and `Permissions-Policy` response headers.
- Payment capture is verified server-side before entitlements are granted, with
  double-charge detection and a guard against a failed verify being treated as
  success.
- Image validation on listing uploads.

### Fixed

- `lib/db.ts` constructs the Supabase client lazily behind a `Proxy`. A
  module-scope client threw `supabaseUrl is required` during `next build`, which
  evaluates every route module to collect page data.
- The `designs.user_id` migration is replay-safe.
- Keepalive bypasses Vercel deployment protection, which was silently failing
  the cron.
- Cleared the react-hooks and `next/link` lint errors that were blocking CI.

[Unreleased]: https://github.com/ankit1324/ArchIt/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/ankit1324/ArchIt/releases/tag/v0.1.0
