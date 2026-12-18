"use client";

import { useEffect, useRef } from "react";
import { payFee } from "@/lib/checkout";
import { PAYWALL_ENABLED } from "@/lib/paywall";
import type { DesignMeta, DesignStateV3 } from "@/lib/types";
import type { Neighbor } from "@/lib/design";

interface DesignerOverlayProps {
  /**
   * Which opening this is. The iframe (and the builder's WebGL context) stays
   * mounted across opens; bumping this re-sends archit:init with the current
   * props, so the builder starts over on the new design without a reload.
   */
  session: number;
  /** keep the builder loaded but out of sight (e.g. behind the setup questions) */
  hidden?: boolean;
  plot: { w: number; d: number };
  neighbors: Neighbor[];
  /** floors to pre-create in the builder; new designs only */
  floors?: number;
  /** units a new design starts in (saved designs keep their own); new designs only */
  unit?: "m" | "ft";
  /** the owner's budget in rupees, shown against the builder's cost estimate */
  budget?: number;
  /** label of the spot pinned on the map ("Sector 8, Chandigarh"); sets the scene of an AI photo */
  place?: string;
  /** [lng, lat] of that pin, when the design has one: the AI photo request gets a satellite picture of it */
  pin?: [number, number];
  /** the design's name, so an admin knows which AI photo request is which */
  designName?: string;
  facing?: DesignMeta["facing"];
  /** present when reopening a saved design */
  existingDesign?: DesignStateV3;
  /**
   * Persist the design. `snapshot` is a small WebP/JPEG Blob from the builder
   * (a data-URL string only from a stale, cached builder). The result is relayed
   * back to the builder as `archit:saved`, which is when it shows "Saved".
   */
  onSave: (
    design: DesignStateV3,
    snapshot: Blob | string,
  ) => Promise<SaveResult | void> | SaveResult | void;
  onClose: () => void;
}

export interface SaveResult {
  ok: boolean;
  error?: string;
}

type BuilderMessage =
  | { type: "archit:ready" }
  | {
      type: "archit:save";
      payload: { design: DesignStateV3; snapshot: Blob | string };
    }
  | { type: "archit:close"; dirty: boolean }
  | { type: "archit:buy-template"; payload: { key: string; name: string } }
  | {
      type: "archit:ai-request";
      payload: { image: string; extras?: string[]; time: string; floors: number; style: Record<string, string> };
    }
  | { type: "archit:ai-list" };

function sendInit(
  frame: HTMLIFrameElement | null,
  p: Pick<DesignerOverlayProps, "plot" | "neighbors" | "floors" | "unit" | "budget" | "facing" | "existingDesign">,
) {
  frame?.contentWindow?.postMessage(
    {
      type: "archit:init",
      payload: {
        plot: p.plot,
        neighbors: p.neighbors,
        floors: p.floors,
        unit: p.unit,
        budget: p.budget,
        facing: p.facing,
        design: p.existingDesign,
      },
    },
    location.origin,
  );
}

export default function DesignerOverlay({
  session,
  hidden = false,
  plot,
  neighbors,
  floors,
  unit,
  budget,
  place,
  pin,
  designName,
  facing,
  existingDesign,
  onSave,
  onClose,
}: DesignerOverlayProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const buyingRef = useRef(false);
  const readyRef = useRef(false); // the builder has said archit:ready
  const requestingRef = useRef(false); // an AI photo request is on its way
  const propsRef = useRef({
    plot,
    neighbors,
    floors,
    unit,
    budget,
    place,
    pin,
    designName,
    facing,
    existingDesign,
    onSave,
    onClose,
  });
  // Refreshed after every commit, not during render: the message listener below
  // mounts once and reads propsRef at event time, which is always post-commit.
  useEffect(() => {
    propsRef.current = {
      plot,
      neighbors,
      floors,
      unit,
      budget,
      place,
      pin,
      designName,
      facing,
      existingDesign,
      onSave,
      onClose,
    };
  });

  // Opening another design: hand it to the already-loaded builder. Before the
  // first archit:ready there is nothing to tell yet; that handshake sends it.
  useEffect(() => {
    if (readyRef.current) sendInit(iframeRef.current, propsRef.current);
  }, [session]);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const frame = iframeRef.current;
      if (
        e.origin !== location.origin ||
        !frame ||
        e.source !== frame.contentWindow
      )
        return;
      const m = e.data as BuilderMessage;
      const p = propsRef.current;
      if (m.type === "archit:ready") {
        // handshake, not iframe onLoad — the module script boots async
        readyRef.current = true;
        sendInit(frame, p);
      } else if (m.type === "archit:save") {
        // Reply only after the save settles — the builder keeps "dirty" and
        // shows "Saving…" until it hears back.
        void Promise.resolve()
          .then(() => p.onSave(m.payload.design, m.payload.snapshot))
          .then(
            (r): SaveResult => r ?? { ok: true },
            (err): SaveResult => ({
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            }),
          )
          .then((payload) => {
            frame.contentWindow?.postMessage(
              { type: "archit:saved", payload },
              location.origin,
            );
          });
      } else if (m.type === "archit:close") {
        if (!m.dirty || window.confirm("Discard unsaved changes?")) p.onClose();
      } else if (m.type === "archit:buy-template") {
        // Paid template (₹99): run checkout in the parent, then tell the builder
        // so it marks the key owned and loads geometry from the server (which
        // does its own ledger check — the message is a hint, not a grant).
        const { key, name } = m.payload;
        if (buyingRef.current) return; // ignore double-clicks mid-checkout
        buyingRef.current = true;
        // Paywall off: nothing to buy (the server serves every template), so
        // never open a checkout — a stale "locked" card just loads the layout.
        void (PAYWALL_ENABLED
          ? payFee("template_unlock", `Template — ${name}`, key)
          : Promise.resolve(true))
          .then((paid) => {
            if (!paid) return;
            frame.contentWindow?.postMessage(
              { type: "archit:template-purchased", payload: { key } },
              location.origin,
            );
          })
          .finally(() => {
            buyingRef.current = false;
          });
      } else if (m.type === "archit:ai-request") {
        // The builder sends its own 3D pictures and exterior choices; the place,
        // pin, facing and name come from the design's details here. Nothing is
        // generated: the server files a request for an admin and validates all
        // of this — the page is a relay, not a gate.
        if (requestingRef.current) {
          frame.contentWindow?.postMessage(
            { type: "archit:ai-requested", payload: { ok: false, error: "Still sending your last request. It will appear under Your AI photos." } },
            location.origin,
          );
          return;
        }
        requestingRef.current = true;
        type Reply = { ok: boolean; error?: string };
        void fetch("/api/ai-photos", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...m.payload, facing: p.facing, place: p.place, pin: p.pin, designName: p.designName }),
        })
          .then(
            async (r): Promise<Reply> => {
              if (r.ok) return { ok: true };
              const j = (await r.json().catch(() => null)) as { message?: string } | null;
              return { ok: false, error: j?.message || "Could not send your request. Try again." };
            },
            (): Reply => ({ ok: false, error: "No connection. Try again." }),
          )
          .then((payload) => {
            frame.contentWindow?.postMessage({ type: "archit:ai-requested", payload }, location.origin);
          })
          .finally(() => {
            requestingRef.current = false;
          });
      } else if (m.type === "archit:ai-list") {
        // "Your AI photos" in the builder's dialog: what was asked for, and
        // the finished ones (served same-origin by /api/ai-photos/[id]/image).
        // A failed load says so: the builder must not show "none yet" then.
        void fetch("/api/ai-photos")
          .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
          .then(
            (j: { items?: unknown }) => ({ items: Array.isArray(j.items) ? j.items : [], error: false }),
            () => ({ items: [], error: true }),
          )
          .then((payload) => {
            frame.contentWindow?.postMessage({ type: "archit:ai-photos", payload }, location.origin);
          });
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  return (
    <div
      className={`fixed inset-0 z-50 bg-paper ${hidden ? "invisible pointer-events-none" : ""}`}
      aria-hidden={hidden || undefined}
    >
      <iframe
        ref={iframeRef}
        src="/builder/builder.html?embed=1"
        title="ArchIt home designer"
        className="h-full w-full border-0"
      />
    </div>
  );
}
