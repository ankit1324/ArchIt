-- ₹50 listing fee. Additive: one new column, two re-created CHECKs and one
-- partial unique index. The only DML is the backfill below.

-- ---------------------------------------------------------------------------
-- 1. properties.listing_paid
--
--    Set true by the listing_fee purchase (lib/record-purchase.ts, scoped to
--    the owner) and by POST /api/properties while the paywall is off. Never
--    taken from a request body. With the paywall on, admin approve refuses a
--    listing where it is false.
--
--    Every row that exists today is grandfathered (backfill true): those
--    listings were made while listing was free. The backfill runs only when
--    the column is first added, so replaying this migration after new unpaid
--    listings exist does not mark them paid.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'properties' AND column_name = 'listing_paid'
  ) THEN
    ALTER TABLE properties ADD COLUMN listing_paid boolean NOT NULL DEFAULT false;
    UPDATE properties SET listing_paid = true;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 2. 'listing_fee' joins both purpose CHECKs.
--
--    purchases keeps 'add_property': the retired ₹100 listing fee still has two
--    settled July 2026 rows, which are financial records and stay as they are.
--    payment_orders never carried it. The new fee gets its own name rather than
--    reusing 'add_property', so those two rows are not reinterpreted.
--
--    Each constraint is replaced only when its current definition lacks
--    'listing_fee', so replaying the migration is a no-op. NOT VALID enforces
--    the new set on every write at once; the new set is a superset of the old
--    one, so validating existing rows cannot fail.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'purchases_purpose_chk'
      AND pg_get_constraintdef(oid) LIKE '%listing_fee%'
  ) THEN
    ALTER TABLE purchases DROP CONSTRAINT IF EXISTS purchases_purpose_chk;
    ALTER TABLE purchases
      ADD CONSTRAINT purchases_purpose_chk CHECK (
        purpose IN (
          'contact_owner', 'featured_property', 'builder_unlock',
          'template_unlock', 'listing_fee',
          'add_property' -- retired, historical rows only
        )
      ) NOT VALID;
    ALTER TABLE purchases VALIDATE CONSTRAINT purchases_purpose_chk;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'payment_orders_purpose_chk'
      AND pg_get_constraintdef(oid) LIKE '%listing_fee%'
  ) THEN
    ALTER TABLE payment_orders DROP CONSTRAINT IF EXISTS payment_orders_purpose_chk;
    ALTER TABLE payment_orders
      ADD CONSTRAINT payment_orders_purpose_chk CHECK (
        purpose IN (
          'contact_owner', 'featured_property', 'builder_unlock',
          'template_unlock', 'listing_fee'
        )
      ) NOT VALID;
    ALTER TABLE payment_orders VALIDATE CONSTRAINT payment_orders_purpose_chk;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 3. One listing fee per (user, listing).
--
--    Like purchases_featured_ref: lets lib/payment-validation.ts tell "same
--    payment retried" (payment_id conflict) from "second distinct charge for a
--    listing already paid for" (this index, refund owed). A NULL ref is already
--    refused by purchases_ref_matches_purpose_chk, which requires a ref for
--    every purpose except builder_unlock and add_property.
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS purchases_listing_ref
  ON purchases (user_id, purpose, ref) WHERE purpose = 'listing_fee';
