/**
 * AI photo requests: what a user may ask for, and what they get to see back.
 * Pure (no database, no "server-only") so tests cover it directly; the routes
 * under app/api/ai-photos and app/api/admin/ai-photos do the I/O.
 */

export const AI_PHOTOS_BUCKET = "ai-photos";
/** A user may have this many requests waiting at once. */
export const MAX_PENDING_REQUESTS = 3;
/** ...and may ask this many times in a day. */
export const MAX_REQUESTS_PER_DAY = 5;
/** Largest result an admin may attach. */
// Vercel refuses request bodies over 4.5 MB before our code runs: stay under it
export const MAX_RESULT_BYTES = 4 * 1024 * 1024;

/** Other angles of the house sent along with the view to paint. */
export const MAX_EXTRA_VIEWS = 2;

/** The pictures an admin works from, by the name the picture route knows them. */
export type AiPhotoSource = "input" | "extra1" | "extra2" | "map";
const SOURCES: readonly AiPhotoSource[] = ["input", "extra1", "extra2", "map"];
export const isAiPhotoSource = (v: unknown): v is AiPhotoSource => SOURCES.includes(v as AiPhotoSource);

type SourcePaths = Pick<AiPhotoRow, "input_path" | "extra_paths" | "map_path">;

/** Where one of a request's source pictures is stored, or null if it has none. */
export function sourcePath(row: SourcePaths, which: AiPhotoSource): string | null {
  if (which === "input") return row.input_path || null;
  if (which === "map") return row.map_path || null;
  return row.extra_paths?.[which === "extra1" ? 0 : 1] || null;
}

/** A request's source pictures in the order an image tool should be given them. */
export function sourcePictures(row: SourcePaths): { which: AiPhotoSource; label: string; file: string }[] {
  const named: [AiPhotoSource, string, string][] = [
    ["input", "1. Paint this view", "1-paint-this-view"],
    ["extra1", "2. Same house, another angle", "2-other-angle"],
    ["extra2", "3. Same house, another angle", "3-other-angle"],
    ["map", "Satellite view of the pinned spot", "satellite"],
  ];
  return named.filter(([which]) => sourcePath(row, which)).map(([which, label, file]) => ({ which, label, file }));
}

export type AiPhotoStatus = "pending" | "done" | "rejected";

export interface AiPhotoRow {
  id: string;
  user_id: string;
  design_name: string;
  place: string | null;
  prompt: string;
  /** the view to paint */
  input_path: string;
  /** the same house from other angles (at most MAX_EXTRA_VIEWS); null on rows from before the column */
  extra_paths: string[] | null;
  /** satellite picture of the pinned spot, when the design has a pin */
  map_path: string | null;
  result_path: string | null;
  status: AiPhotoStatus;
  admin_note: string | null;
  created_at: string;
  completed_at: string | null;
}

/** What the requester sees: never the prompt, storage paths or anyone's id. */
export interface AiPhotoItem {
  id: string;
  status: AiPhotoStatus;
  designName: string;
  createdAt: string;
  completedAt: string | null;
  /** why it was turned down; only on a rejected request */
  note: string | null;
  /** same-origin URL of the finished photo; only on a done request */
  image: string | null;
}

/**
 * Same-origin URL of a request's finished photo, versioned by the stored
 * object: a replaced photo gets a new URL, so no browser or React re-render
 * keeps showing the old one.
 */
export function resultImageUrl(id: string, resultPath: string | null): string | null {
  if (!resultPath) return null;
  const v = /-([0-9a-f]{12})\.[a-z]+$/.exec(resultPath)?.[1];
  return `/api/ai-photos/${id}/image${v ? `?v=${v}` : ""}`;
}

export function toAiPhotoItem(row: Pick<AiPhotoRow, "id" | "status" | "design_name" | "created_at" | "completed_at" | "admin_note" | "result_path">): AiPhotoItem {
  const done = row.status === "done" && Boolean(row.result_path);
  return {
    id: row.id,
    status: row.status,
    designName: row.design_name,
    createdAt: row.created_at,
    completedAt: row.completed_at,
    note: row.status === "rejected" ? row.admin_note : null,
    image: done ? resultImageUrl(row.id, row.result_path) : null,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isRequestId = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

/** A design name as stored with the request: plain text, one line, 80 chars. */
export function cleanDesignName(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80).trim();
}

/** The admin's reason for turning a request down, shown to the requester. */
export function cleanNote(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 300).trim();
}

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const MIME: Record<string, string> = { jpg: "image/jpeg", png: "image/png", webp: "image/webp" };
export const extForMime = (mime: string): string | undefined => EXT[mime];
/** Content type from a stored object name (we only ever write the three above). */
export function mimeForPath(path: string): string {
  return MIME[path.slice(path.lastIndexOf(".") + 1).toLowerCase()] ?? "application/octet-stream";
}

/** Trust the bytes, not a label: JPEG, PNG or WebP, else null. */
export function sniffImage(buf: Uint8Array): "image/jpeg" | "image/png" | "image/webp" | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "image/png";
  const ascii = (from: number, to: number) => String.fromCharCode(...buf.subarray(from, to));
  if (buf.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  return null;
}
