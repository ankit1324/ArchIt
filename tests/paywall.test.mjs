import assert from "node:assert/strict";
import test from "node:test";

import { parsePaywallFlag } from "../lib/paywall.ts";

test("exactly the string \"true\" turns the paywall on", () => {
  assert.equal(parsePaywallFlag("true"), true);
});

test("anything else keeps it off, so a typo can never charge users", () => {
  for (const value of [
    undefined,
    "",
    "false",
    "TRUE",
    "True",
    "1",
    "yes",
    "on",
    " true",
    "true ",
    "true\n",
    "enabled",
  ]) {
    assert.equal(parsePaywallFlag(value), false, JSON.stringify(value));
  }
});

test("PAYWALL_ENABLED is read from NEXT_PUBLIC_PAYWALL_ENABLED when the module loads", async () => {
  const saved = process.env.NEXT_PUBLIC_PAYWALL_ENABLED;
  try {
    // a query string makes each import a fresh module instance
    delete process.env.NEXT_PUBLIC_PAYWALL_ENABLED;
    assert.equal((await import("../lib/paywall.ts?unset")).PAYWALL_ENABLED, false);
    process.env.NEXT_PUBLIC_PAYWALL_ENABLED = "true";
    assert.equal((await import("../lib/paywall.ts?on")).PAYWALL_ENABLED, true);
    process.env.NEXT_PUBLIC_PAYWALL_ENABLED = "1";
    assert.equal((await import("../lib/paywall.ts?one")).PAYWALL_ENABLED, false);
  } finally {
    if (saved === undefined) delete process.env.NEXT_PUBLIC_PAYWALL_ENABLED;
    else process.env.NEXT_PUBLIC_PAYWALL_ENABLED = saved;
  }
});
