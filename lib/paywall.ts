/**
 * Whether the env value turns the paywall on. Exactly "true" does; anything
 * else (unset, "1", "TRUE", " true") is off, so a typo can never charge users.
 */
export function parsePaywallFlag(value: string | undefined): boolean {
  return value === "true";
}

/**
 * Master switch for every paid feature. Pure constant, safe in client and
 * server code alike.
 *
 * false → everything is free: builder, premium templates and owner contacts
 * are unlocked for every signed-in user, featuring is hidden, listing a
 * property costs nothing, and no checkout session is ever opened. The ledger,
 * fees and checkout code stay in place and past purchases are untouched.
 *
 * Set by NEXT_PUBLIC_PAYWALL_ENABLED=true (default off). The NEXT_PUBLIC_
 * prefix makes Next inline the value at build time, so server and client always
 * agree; changing it in Vercel takes effect on the next deployment, not before.
 * Turn it on only once the YouPI gateway is deployed and YOUPI_* is set.
 *
 * The property access must stay a literal `process.env.NEXT_PUBLIC_…` so the
 * bundler can inline it for the browser.
 */
export const PAYWALL_ENABLED = parsePaywallFlag(process.env.NEXT_PUBLIC_PAYWALL_ENABLED);
