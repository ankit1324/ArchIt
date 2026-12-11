"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { payFee } from "@/lib/checkout";
import { feeLabel } from "@/lib/fees";

/**
 * Pay button for a listing still awaiting its listing fee. payFee resolves true
 * only after the server verified the payment (or when there is nothing left to
 * pay); the page is then re-read so the row stops showing the button. The
 * server, not this component, decides whether the listing counts as paid.
 */
export default function PayListingFee({ id, className }: { id: string; className: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const pay = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (await payFee("listing_fee", `Listing fee — ${feeLabel("listing_fee")}`, id)) {
        router.refresh();
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" onClick={pay} disabled={busy} className={className}>
      {busy ? "Opening checkout…" : `Pay ${feeLabel("listing_fee")} to list`}
    </button>
  );
}
