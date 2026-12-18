import {
  FACADE_COLOURS,
  FACADE_MATERIALS,
  ROOF_COLOURS,
  ROOF_STYLES,
  sanitizePlace,
  type RenderBrief,
  type RenderFacing,
  type RenderTime,
} from "./prompt.ts";
import { MAX_EXTRA_VIEWS, sniffImage } from "../ai-photos.ts";
import { parsePin, type Pin } from "../ai-photos-map.ts";

/**
 * Largest picture accepted from the builder, decoded. Its own shots are
 * ~30-400 KB. The route caps the whole body at about this much too, so the
 * view to paint and the extra angles have to fit in it together.
 */
export const MAX_IMAGE_BYTES = 3 * 1024 * 1024;

type ImageMime = "image/jpeg" | "image/png" | "image/webp";
export interface RenderPicture {
  /** base64 without the data: prefix */
  imageBase64: string;
  mime: ImageMime;
}

export interface RenderRequest extends RenderBrief, RenderPicture {
  /** the same house from other angles, for reference */
  extras: RenderPicture[];
  /** where the design is pinned on the map, when it is */
  pin?: Pin;
}

type Parsed = { ok: true; value: RenderRequest } | { ok: false; error: string };

const pick = (table: Record<string, string>, value: unknown, fallback: string) =>
  typeof value === "string" && Object.hasOwn(table, value) ? value : fallback;

type PictureResult = { ok: true; value: RenderPicture } | { ok: false; error: string };

function parsePicture(value: unknown): PictureResult {
  if (typeof value !== "string") return { ok: false, error: "image required" };
  const m = /^data:image\/(?:jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!m) return { ok: false, error: "image must be a JPEG, PNG or WebP data URL" };
  // 4 base64 chars carry 3 bytes: refuse before decoding something enormous
  if (m[1].length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4) return { ok: false, error: "image too large" };
  const buf = Buffer.from(m[1], "base64");
  if (buf.length > MAX_IMAGE_BYTES) return { ok: false, error: "image too large" };
  const mime = sniffImage(buf);   // trust the bytes, not the label on the data URL
  if (!mime) return { ok: false, error: "image must be a JPEG, PNG or WebP" };
  return { ok: true, value: { imageBase64: buf.toString("base64"), mime } };
}

/**
 * Validate what the designer page posts. Style keys are matched against the
 * known catalog and fall back to the builder's defaults, so nothing the client
 * sends reaches the prompt as free text except the place label, which
 * sanitizePlace() strips down.
 */
export function parseRenderRequest(body: unknown): Parsed {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "invalid request" };
  const b = body as Record<string, unknown>;

  const main = parsePicture(b.image);
  if (!main.ok) return main;
  // Extra angles are optional (an older builder sends none), but what is sent
  // must be a real picture: the admin opens every one of them.
  const extras: RenderPicture[] = [];
  if (b.extras !== undefined) {
    if (!Array.isArray(b.extras) || b.extras.length > MAX_EXTRA_VIEWS) return { ok: false, error: "too many pictures" };
    let total = Buffer.byteLength(main.value.imageBase64, "base64");
    for (const item of b.extras) {
      const extra = parsePicture(item);
      if (!extra.ok) return extra;
      total += Buffer.byteLength(extra.value.imageBase64, "base64");
      if (total > MAX_IMAGE_BYTES) return { ok: false, error: "image too large" };
      extras.push(extra.value);
    }
  }

  const s = (b.style && typeof b.style === "object" ? b.style : {}) as Record<string, unknown>;
  const floors = Math.min(3, Math.max(1, Math.round(Number(b.floors)) || 1));
  const facing = ["N", "E", "S", "W"].includes(b.facing as string) ? (b.facing as RenderFacing) : undefined;
  const time: RenderTime = b.time === "evening" ? "evening" : "day";

  return {
    ok: true,
    value: {
      ...main.value,
      extras,
      pin: parsePin(b.pin),
      style: {
        facade: pick(FACADE_COLOURS, s.facade, "white"),
        facadeMat: pick(FACADE_MATERIALS, s.facadeMat, "paint"),
        roofStyle: pick(ROOF_STYLES, s.roofStyle, "flat"),
        roofCol: pick(ROOF_COLOURS, s.roofCol, "light"),
      },
      floors,
      facing,
      place: sanitizePlace(b.place) || undefined,
      time,
    },
  };
}
