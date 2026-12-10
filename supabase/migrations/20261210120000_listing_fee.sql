-- ₹50 listing fee. Additive: one new column, two re-created CHECKs and one
-- partial unique index. No DML.

-- ---------------------------------------------------------------------------
-- 1. properties.listing_paid
--
--    Set true by the listing_fee purchase (lib/record-purchase.ts, scoped to
--    the owner). POST /api/properties always writes it explicitly:
--    !PAYWALL_ENABLED, so a listing made while payments are off is free for
--    good and one made while they are on starts unpaid. Never taken from a
--    request body. With the paywall on, admin approve refuses a listing where
--    it is false.
--
--    DEFAULT true, not false: every existing row is grandfathered by the
--    default itself (no UPDATE, no table rewrite), and a listing inserted by
--    the previous app version between this migration and the deploy (which
--    does not know the column) is free too, as it should be while payments
--    are off. Apply this migration before deploying the code that reads it.
-- ---------------------------------------------------------------------------
ALTER TABLE properties ADD COLUMN IF NOT EXISTS listing_paid boolean NOT NULL DEFAULT true;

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
--    the new set on every write at once. Validating old rows is best-effort,
--    as in 20261028120100: payment_orders_purpose_chk may have been left NOT
--    VALID there because of historical rows, and those must not abort this
--    migration. They are reported instead.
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
    BEGIN
      ALTER TABLE purchases VALIDATE CONSTRAINT purchases_purpose_chk;
    EXCEPTION WHEN check_violation THEN
      RAISE WARNING 'purchases_purpose_chk left NOT VALID: historical rows violate it. Find them with: SELECT * FROM purchases WHERE purpose NOT IN (''contact_owner'', ''featured_property'', ''builder_unlock'', ''template_unlock'', ''listing_fee'', ''add_property'');';
    END;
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
    BEGIN
      ALTER TABLE payment_orders VALIDATE CONSTRAINT payment_orders_purpose_chk;
    EXCEPTION WHEN check_violation THEN
      RAISE WARNING 'payment_orders_purpose_chk left NOT VALID: historical rows violate it. Find them with: SELECT * FROM payment_orders WHERE purpose NOT IN (''contact_owner'', ''featured_property'', ''builder_unlock'', ''template_unlock'', ''listing_fee'');';
    END;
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
