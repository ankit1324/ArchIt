import { paiseToRupees } from "./youpi-signature.ts";

/**
 * Thin server-side client for a self-hosted YouPI-PG gateway
 * (https://github.com/youpi-pg/YouPI-PG). Two calls, no SDK dependency:
 *
 *   POST /api/v1/payments        — open a checkout session for a fixed amount
 *   GET  /api/v1/payments/:id    — read status + our metadata back
 *
 * Two separate secrets, neither of which reaches the browser (the client only
 * receives a `checkoutUrl` to embed):
 *   - YOUPI_MERCHANT_KEY, sent as `X-Merchant-Key`: authorises payment creation
 *     and unlocks the private view of GET /payments/:id (the only view that
 *     returns `metadata`). The gateway checks it against the merchant's API key
 *     hash, which stops matching the webhook secret once the key is rotated.
 *   - YOUPI_WEBHOOK_SECRET: only the HMAC key for incoming webhooks
 *     (lib/youpi-signature.ts). Never sent as a header.
 *
 * fetch and env are injected so this file has no "server-only" import and can
 * be unit-tested with a stubbed fetch; lib/youpi.ts wires the real ones.
 */

export const YOUPI_TERMINAL = [
  "OBSERVED_SUCCESS",
  "RECONCILED",
  "SUCCESS",
  "FAILED",
  "EXPIRED",
  "CANCELLED",
] as const;

export interface YoupiPayment {
  paymentId: string;
  orderId: string;
  /** Rupees, "50.00" */
  amount: string;
  /** Paise as a string, "5000" */
  amountPaise: string;
  currency: string;
  /**
   * INITIATED | ACTIVE | QUEUED | PROCESSING | OBSERVED_SUCCESS | RECONCILED |
   * MANUAL_REVIEW | SUCCESS (a COD/counter order, not money) | FAILED | EXPIRED |
   * CANCELLED. Only OBSERVED_SUCCESS/RECONCILED on method UPI is paid.
   */
  status: string;
  /** UPI | MANUAL_UPI | COD | CASH_COUNTER | CARD_COUNTER */
  method?: string;
  checkoutUrl?: string;
  completedAt?: string | null;
  /** Only present when the request carried a valid X-Merchant-Key. */
  metadata?: Record<string, unknown>;
}

export interface YoupiWebhookEvent {
  /** OBSERVED_SUCCESS | RECONCILED | MANUAL_REVIEW | SUCCESS | FAILED | EXPIRED | CANCELLED | … */
  event: string;
  paymentId: string;
  orderId: string;
  amount?: string;
  amountPaise?: number | string;
  currency?: string;
  /** UPI | MANUAL_UPI | COD | CASH_COUNTER | CARD_COUNTER */
  method?: string;
  utr?: string;
  completedAt?: string;
  metadata?: Record<string, unknown>;
}

export class YoupiError extends Error {
  // explicit fields, not parameter properties: Node's type stripping can't
  // erase those, and tests load this file directly
  readonly status: number;
  readonly body?: unknown;

  constructor(message: string, status: number, body?: unknown) {
    super(message);
    this.name = "YoupiError";
    this.status = status;
    this.body = body;
  }
}

/** Per-call ceiling on gateway round-trips; a hung gateway must not hang us. */
export const YOUPI_TIMEOUT_MS = 8_000;

export function isTimeout(e: unknown): boolean {
  return (
    e instanceof Error &&
    (e.name === "TimeoutError" || e.name === "AbortError")
  );
}

async function parse<T>(res: Response, what: string): Promise<T> {
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!res.ok) {
    const fromBody =
      body && typeof body === "object" && "error" in body
        ? String((body as { error: unknown }).error)
        : null;
    throw new YoupiError(fromBody || `${what} failed (${res.status})`, res.status, body);
  }
  return body as T;
}

export interface YoupiClientDeps {
  fetch(url: string, init: RequestInit): Promise<Response>;
  /** Reads YOUPI_API_URL, YOUPI_MERCHANT_KEY and YOUPI_MERCHANT_ID. */
  env(name: string): string | undefined;
  /** Defaults to YOUPI_TIMEOUT_MS. */
  timeoutMs?: number;
}

export function createYoupiClient(deps: YoupiClientDeps) {
  const timeoutMs = deps.timeoutMs ?? YOUPI_TIMEOUT_MS;

  function requireEnv(name: string): string {
    const v = deps.env(name);
    if (!v) throw new Error(`${name} unset`);
    return v.replace(/\/+$/, "");
  }

  /** Payment API base, e.g. https://pay.example.com (no trailing slash). */
  function youpiApiUrl(): string {
    return requireEnv("YOUPI_API_URL");
  }

  function merchantHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      // Proves we own the merchant: required for payment creation and gates the
      // private GET view (metadata). Its own key, not the webhook secret.
      "X-Merchant-Key": requireEnv("YOUPI_MERCHANT_KEY"),
    };
    const merchantId = deps.env("YOUPI_MERCHANT_ID");
    if (merchantId) headers["X-Merchant-Id"] = merchantId;
    return headers;
  }

  /** fetch with a timeout; TimeoutError/AbortError surface as YoupiError 504. */
  async function gatewayFetch(url: string, init: RequestInit): Promise<Response> {
    try {
      return await deps.fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      if (isTimeout(e)) throw new YoupiError("gateway timeout", 504);
      throw e;
    }
  }

  /**
   * Open a payment session. `metadata` round-trips untouched and is how
   * verify-payment / the webhook learn purpose, userId and ref — the gateway is
   * the source of truth for that, never the browser.
   */
  async function createPayment(input: {
    orderId: string;
    amountPaise: number;
    description: string;
    metadata: Record<string, string>;
    returnUrl?: string;
  }): Promise<YoupiPayment> {
    const res = await gatewayFetch(`${youpiApiUrl()}/api/v1/payments`, {
      method: "POST",
      headers: { ...merchantHeaders(), "Idempotency-Key": input.orderId },
      body: JSON.stringify({
        orderId: input.orderId,
        amount: paiseToRupees(input.amountPaise),
        currency: "INR",
        description: input.description,
        metadata: input.metadata,
        ...(input.returnUrl ? { returnUrl: input.returnUrl } : {}),
      }),
      cache: "no-store",
    });
    return parse<YoupiPayment>(res, "create payment");
  }

  /** Read a payment back with the merchant key so `metadata` is included. */
  async function fetchPayment(paymentId: string): Promise<YoupiPayment> {
    const res = await gatewayFetch(
      `${youpiApiUrl()}/api/v1/payments/${encodeURIComponent(paymentId)}`,
      { headers: merchantHeaders(), cache: "no-store" },
    );
    return parse<YoupiPayment>(res, "fetch payment");
  }

  return { youpiApiUrl, createPayment, fetchPayment };
}
