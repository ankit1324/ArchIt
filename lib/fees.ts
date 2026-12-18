// Platform fees in paise. Server routes are the source of truth for amounts —
// the client never sends an amount, only a purpose.
export type FeePurpose =
  | "contact_owner"      // ₹50 — unlock owner contact details
  | "featured_property"  // ₹250 — one-time boost per listing, highlights it on the map
  | "builder_unlock"     // ₹2000 — one-time per user, full builder suite
  | "template_unlock"    // ₹99 — one-time per template, ref = template key
  | "listing_fee";       // ₹50 — one-time per listing, ref = property id

export const FEES: Record<FeePurpose, number> = {
  contact_owner: 5000,      // ₹50
  featured_property: 25000, // ₹250
  builder_unlock: 200000,   // ₹2000
  template_unlock: 9900,    // ₹99 per template (office + other categories)
  listing_fee: 5000,        // ₹50 per listing, needed before an admin can approve it
};

export function feeLabel(purpose: FeePurpose): string {
  return `₹${FEES[purpose] / 100}`;
}
