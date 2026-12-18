/**
 * A satellite picture of the spot a design is pinned to, for the admin who
 * makes its AI photo: the real road, neighbours and greenery around the plot.
 *
 * Stitched from the same Esri World Imagery tiles the /find map shows. The
 * tile maths is pure (tested directly); only fetchMapPicture touches the
 * network, and its fetch is passed in.
 */
import sharpUntyped from "sharp";
import type SharpTypes from "../node_modules/sharp/lib/index";

const sharp = sharpUntyped as typeof SharpTypes;

const TILE_BASE = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile";
const TILE = 256;
/** ~0.5 m a pixel in India: a house is clearly a house, and the street is in view. */
export const MAP_ZOOM = 18;
/** Side of the finished picture, in pixels (about 300 m across). */
export const MAP_SIZE = 640;
/** Largest tile accepted; real ones are 10-40 KB. */
const MAX_TILE_BYTES = 512 * 1024;

export type Pin = [lng: number, lat: number];

/** A real spot on the map: finite, in range, inside Web Mercator, and not the "no location" [0, 0]. */
export function parsePin(value: unknown): Pin | undefined {
  if (!Array.isArray(value) || value.length !== 2) return undefined;
  const [lng, lat] = value as unknown[];
  if (typeof lng !== "number" || typeof lat !== "number") return undefined;
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return undefined;
  if (lng < -180 || lng > 180 || lat < -85 || lat > 85) return undefined;
  if (lng === 0 && lat === 0) return undefined;
  // six decimals is about 10 cm: plenty, and it keeps the stored brief tidy
  return [Math.round(lng * 1e6) / 1e6, Math.round(lat * 1e6) / 1e6];
}

export interface MapPlan {
  /** tiles to fetch, each with where its top-left corner lands in the picture */
  tiles: { url: string; left: number; top: number }[];
  size: number;
}

/** Which tiles cover a `size`-pixel square centred on the pin, and where each one goes. */
export function planMapPicture(pin: Pin, zoom = MAP_ZOOM, size = MAP_SIZE): MapPlan {
  const n = 2 ** zoom;
  const [lng, lat] = pin;
  const rad = (lat * Math.PI) / 180;
  // the pin in world pixels at this zoom
  const px = ((lng + 180) / 360) * n * TILE;
  const py = ((1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2) * n * TILE;
  const x0 = Math.round(px - size / 2), y0 = Math.round(py - size / 2);
  const tiles: MapPlan["tiles"] = [];
  for (let ty = Math.floor(y0 / TILE); ty * TILE < y0 + size; ty++) {
    if (ty < 0 || ty >= n) continue;                        // off the top or bottom of the world
    for (let tx = Math.floor(x0 / TILE); tx * TILE < x0 + size; tx++) {
      const wrapped = ((tx % n) + n) % n;                   // the map wraps east-west
      tiles.push({ url: `${TILE_BASE}/${zoom}/${ty}/${wrapped}`, left: tx * TILE - x0, top: ty * TILE - y0 });
    }
  }
  return { tiles, size };
}

/**
 * Fetch and stitch the picture. Null on any failure: the map picture is a
 * help for the admin, never a reason to refuse someone's request.
 */
export async function fetchMapPicture(
  pin: Pin,
  deps: { fetch: typeof fetch; timeoutMs: number },
): Promise<Buffer | null> {
  const plan = planMapPicture(pin);
  try {
    const signal = AbortSignal.timeout(deps.timeoutMs);
    const parts = await Promise.all(
      plan.tiles.map(async (t) => {
        const res = await deps.fetch(t.url, { signal });
        if (!res.ok) throw new Error(`tile ${res.status}`);
        const buf = Buffer.from(await res.arrayBuffer());
        if (!buf.length || buf.length > MAX_TILE_BYTES) throw new Error("tile size");
        // decode each tile ourselves: only pixels go into the stored picture
        const tile = await sharp(buf).resize(TILE, TILE, { fit: "fill" }).png().toBuffer();
        return { tile, left: t.left, top: t.top };
      }),
    );
    // tiles overhang the square on every side: paint them on a canvas big
    // enough to hold them whole, then cut the square out
    const pad = TILE;
    const canvas = await sharp({
      create: { width: plan.size + pad * 2, height: plan.size + pad * 2, channels: 3, background: "#d9d6cc" },
    })
      .composite(parts.map((p) => ({ input: p.tile, left: p.left + pad, top: p.top + pad })))
      .png()
      .toBuffer();
    return await sharp(canvas)
      .extract({ left: pad, top: pad, width: plan.size, height: plan.size })
      .jpeg({ quality: 88, mozjpeg: true })
      .toBuffer();
  } catch (err) {
    console.error("ai-photos: map picture failed:", err instanceof Error ? err.message : err);
    return null;
  }
}
