import type { Metadata } from "next";
import Link from "next/link";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import { FEES } from "@/lib/fees";
import { PAYWALL_ENABLED } from "@/lib/paywall";
import {
  BUSINESS,
  filled,
  hasSupportEmail,
  legalEntityName,
} from "@/lib/business";

export const metadata: Metadata = {
  title: "Terms & Conditions",
  description: "The terms that govern your use of ArchIt.",
};

// Shared shape of the three legal pages: a sticky index of the policies beside
// a ~68ch reading column. Restyle only; the policy wording below is unchanged.
const EYEBROW =
  "flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.14em] text-ink-soft";
const LINK =
  "rounded-[2px] text-accent underline underline-offset-4 hover:text-accent-deep focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-accent";
const LEGAL_DOCS: Array<{ href: string; label: string }> = [
  { href: "/privacy", label: "Privacy Policy" },
  { href: "/terms", label: "Terms & Conditions" },
  { href: "/refunds", label: "Refunds & Cancellation" },
  { href: "/contact", label: "Contact" },
];

function LegalNav({ current }: { current: string }) {
  return (
    <nav aria-label="Legal documents" className="hidden self-start lg:sticky lg:top-8 lg:block">
      <p className={EYEBROW}>Policies</p>
      <ul className="mt-4 border-t border-line text-[14px]">
        {LEGAL_DOCS.map((d) => (
          <li key={d.href} className="border-b border-line">
            <Link
              href={d.href}
              prefetch={false}
              aria-current={d.href === current ? "page" : undefined}
              className="group flex min-h-11 items-center justify-between gap-3 py-2 text-ink-soft transition-colors hover:text-ink focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-accent aria-[current=page]:font-semibold aria-[current=page]:text-ink"
            >
              {d.label}
              <span aria-hidden="true" className="text-accent opacity-0 transition-opacity group-hover:opacity-100 group-aria-[current=page]:opacity-100">
                &rarr;
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

// Every business detail comes from lib/business.ts. Until a value is filled
// in there, the sentence that needs it is omitted or reworded neutrally, so the
// page never shows a raw "[PLACEHOLDER]".
const address = filled(BUSINESS.address);
const gstin = filled(BUSINESS.gstin);
const jurisdictionCity = filled(BUSINESS.jurisdictionCity);

function SupportEmail() {
  return (
    <a
      href={`mailto:${BUSINESS.supportEmail}`}
      className={`font-semibold ${LINK}`}
    >
      {BUSINESS.supportEmail}
    </a>
  );
}

function ContactPage() {
  return (
    <a href="/contact" className={LINK}>
      Contact page
    </a>
  );
}

export default function TermsPage() {
  return (
    <div className="flex min-h-full flex-col bg-paper text-ink">
      <Navbar />
      <main id="main-content" className="mx-auto w-full max-w-[1400px] px-[clamp(20px,5.5vw,84px)] pb-20 md:pb-28">
        <header className="border-b border-line pt-12 pb-10 md:pt-20 md:pb-14">
          <p className={EYEBROW}>
            <span aria-hidden="true" className="size-1.5 rounded-full bg-accent" /> Legal
          </p>
        <h1 className="mt-5 max-w-[16ch] font-display text-[clamp(40px,5.6vw,72px)] leading-[1.05] font-normal tracking-[-0.035em] text-ink">
          Terms &amp; Conditions
        </h1>
        <p className="mt-6 text-[11px] font-bold uppercase tracking-[0.14em] text-ink-soft tabular-nums">
          Last updated: {BUSINESS.lastUpdated}
        </p>
        </header>

        <div className="grid gap-10 pt-10 md:pt-14 lg:grid-cols-[200px_minmax(0,68ch)] lg:gap-[clamp(48px,7vw,112px)]">
          <LegalNav current="/terms" />
        <article className="max-w-[68ch] space-y-8 text-[15px] leading-[1.8] text-ink-soft md:text-[16px] [&>p:first-child]:text-[17px] [&>p:first-child]:leading-[1.7] [&>p:first-child]:text-ink [&>section]:border-t [&>section]:border-line [&>section]:pt-8">
          <p>
            These Terms &amp; Conditions (&ldquo;Terms&rdquo;) form a legally
            binding agreement between you and{" "}
            <strong className="font-semibold text-ink">{legalEntityName}</strong>{" "}
            (&ldquo;ArchIt&rdquo;, &ldquo;we&rdquo;, &ldquo;us&rdquo;)
            {address && (
              <>
                , a company/entity registered in India with its registered
                office at <strong className="font-semibold text-ink">{address}</strong>
              </>
            )}
            {gstin && (
              <>
                {" "}
                (GSTIN: <strong className="font-semibold text-ink">{gstin}</strong>)
              </>
            )}
            , governing your access to and use of ArchIt&rsquo;s 3D map,
            property listing, and house-design/builder services
            (collectively, the &ldquo;Services&rdquo;). By creating an
            account or using the Services, you agree to these Terms.
          </p>

          <section>
            <h2 className="font-display text-[24px] leading-tight font-normal tracking-[-0.015em] text-ink md:text-[27px]">1. Eligibility</h2>
            <p className="mt-3">
              You must be at least 18 years old and capable of entering into
              a binding contract under the Indian Contract Act, 1872 to use
              the Services. By using the Services, you represent that you
              meet these requirements.
            </p>
          </section>

          <section>
            <h2 className="font-display text-[24px] leading-tight font-normal tracking-[-0.015em] text-ink md:text-[27px]">
              2. Accounts &amp; Authentication
            </h2>
            <p className="mt-3">
              Account creation and sign-in are handled by our authentication
              partner, Clerk. You are responsible for maintaining the
              confidentiality of your login credentials and for all activity
              under your account. Notify us immediately{" "}
              {hasSupportEmail ? (
                <>
                  at <SupportEmail />
                </>
              ) : (
                <>
                  through our <ContactPage />
                </>
              )}{" "}
              if you suspect unauthorized use.
            </p>
          </section>

          <section>
            <h2 className="font-display text-[24px] leading-tight font-normal tracking-[-0.015em] text-ink md:text-[27px]">
              3. User-Generated Content
            </h2>
            <p className="mt-3">
              You are solely responsible for the accuracy, legality, and
              appropriateness of property listings, photos, descriptions,
              contact details, and house designs you submit (&ldquo;User
              Content&rdquo;). By submitting User Content, you grant ArchIt a
              non-exclusive, worldwide, royalty-free license to host,
              display, and distribute it on the platform for the purpose of
              operating the Services. You must not post content that is
              false, fraudulent, infringing, unlawful, or that you do not
              have the right to share. We may remove User Content that
              violates these Terms without prior notice.
            </p>
          </section>

          <section>
            <h2 className="font-display text-[24px] leading-tight font-normal tracking-[-0.015em] text-ink md:text-[27px]">
              4. Paid Features &amp; Payments
            </h2>
            <p className="mt-3">
              ArchIt offers the following one-time, paid features, paid by
              UPI through our self-hosted payment gateway:
            </p>
            {!PAYWALL_ENABLED && (
              <p className="mt-3">
                These features are currently free for every signed-in user,
                and no payment is taken while that is the case.
              </p>
            )}
            <ul className="mt-4 list-disc space-y-2.5 pl-5 marker:text-accent">
              <li>
                <strong className="font-semibold text-ink">Listing Fee</strong> — ₹
                {FEES.listing_fee / 100} per listing, payable before the
                listing can be approved to appear on the map. Paying the fee
                does not guarantee approval; every listing is reviewed under
                these Terms.
              </li>
              <li>
                <strong className="font-semibold text-ink">Contact Unlock</strong> — ₹
                {FEES.contact_owner / 100} to reveal a listing owner&rsquo;s
                contact details.
              </li>
              <li>
                <strong className="font-semibold text-ink">Featured Listing</strong> — ₹
                {FEES.featured_property / 100} to boost and highlight a
                single listing on the map for a limited period.
              </li>
              <li>
                <strong className="font-semibold text-ink">Builder Unlock</strong> — ₹
                {FEES.builder_unlock / 100} one-time, per-account access to
                the full house-design/builder suite.
              </li>
              <li>
                <strong className="font-semibold text-ink">Template Unlock</strong> — ₹
                {FEES.template_unlock / 100} one-time, per template, for each
                premium floor-plan layout in the builder. Indian house layouts
                are free. Template unlocks are sold separately from the
                Builder Unlock.
              </li>
            </ul>
            <p className="mt-3">
              All prices are quoted in Indian Rupees (INR) and are inclusive
              of applicable taxes unless stated otherwise. Payments are made
              directly from your UPI app to our account; we never store your
              card, UPI PIN, or bank details. See our{" "}
              <a href="/refunds" className={LINK}>
                Refund &amp; Cancellation Policy
              </a>{" "}
              for eligibility for refunds.
            </p>
          </section>

          <section>
            <h2 className="font-display text-[24px] leading-tight font-normal tracking-[-0.015em] text-ink md:text-[27px]">
              5. Acceptable Use
            </h2>
            <p className="mt-3">You agree not to:</p>
            <ul className="mt-4 list-disc space-y-2.5 pl-5 marker:text-accent">
              <li>
                Post listings for properties you do not own, represent, or
                have authority to list;
              </li>
              <li>
                Scrape, reverse-engineer, or resell data from the Services;
              </li>
              <li>
                Attempt to bypass paywalls, payment flows, or access
                controls;
              </li>
              <li>
                Upload malicious code or interfere with the operation of the
                Services; or
              </li>
              <li>
                Use the Services for any unlawful purpose or in violation of
                any applicable law.
              </li>
            </ul>
          </section>

          <section>
            <h2 className="font-display text-[24px] leading-tight font-normal tracking-[-0.015em] text-ink md:text-[27px]">
              6. Intellectual Property
            </h2>
            <p className="mt-3">
              The ArchIt name, logo, software, map rendering, and design
              tools are the property of{" "}
              <strong className="font-semibold text-ink">{legalEntityName}</strong> and
              are protected by applicable intellectual property laws. Except
              for your own User Content, nothing in these Terms grants you
              any right to use our trademarks, branding, or proprietary
              technology.
            </p>
          </section>

          <section>
            <h2 className="font-display text-[24px] leading-tight font-normal tracking-[-0.015em] text-ink md:text-[27px]">
              7. Third-Party Services
            </h2>
            <p className="mt-3">
              The Services rely on third-party providers, including Clerk
              (authentication), UPI (payments), Supabase (data
              storage), and map/tile providers. We are not responsible for
              outages, errors, or issues arising from these third-party
              services, though we will make reasonable efforts to address
              their impact on the Services.
            </p>
          </section>

          <section>
            <h2 className="font-display text-[24px] leading-tight font-normal tracking-[-0.015em] text-ink md:text-[27px]">
              8. Disclaimers &amp; Limitation of Liability
            </h2>
            <p className="mt-3">
              ArchIt is a discovery and design platform only — we do not
              verify, endorse, or guarantee the accuracy of any listing,
              price, ownership claim, or house design submitted by users.
              Any transaction, negotiation, or agreement between a buyer and
              a listing owner is strictly between those parties. To the
              maximum extent permitted by law, ArchIt and its affiliates
              shall not be liable for any indirect, incidental, or
              consequential damages arising from your use of the Services.
            </p>
          </section>

          <section>
            <h2 className="font-display text-[24px] leading-tight font-normal tracking-[-0.015em] text-ink md:text-[27px]">
              9. Suspension &amp; Termination
            </h2>
            <p className="mt-3">
              We may suspend or terminate your account if you violate these
              Terms, engage in fraudulent activity, or misuse the Services.
              You may stop using the Services and request account deletion
              at any time by contacting{" "}
              {hasSupportEmail ? (
                <SupportEmail />
              ) : (
                <>
                  us through our <ContactPage />
                </>
              )}
              .
            </p>
          </section>

          <section>
            <h2 className="font-display text-[24px] leading-tight font-normal tracking-[-0.015em] text-ink md:text-[27px]">
              10. Governing Law &amp; Jurisdiction
            </h2>
            <p className="mt-3">
              These Terms are governed by the laws of India. Any disputes
              arising out of or relating to these Terms or the Services
              shall be subject to the exclusive jurisdiction of the courts
              {jurisdictionCity ? (
                <>
                  {" "}
                  at <strong className="font-semibold text-ink">{jurisdictionCity}</strong>,
                  India
                </>
              ) : (
                <> of India</>
              )}
              .
            </p>
          </section>

          <section>
            <h2 className="font-display text-[24px] leading-tight font-normal tracking-[-0.015em] text-ink md:text-[27px]">
              11. Changes to These Terms
            </h2>
            <p className="mt-3">
              We may revise these Terms from time to time. Material changes
              will be reflected by an updated &ldquo;Last updated&rdquo;
              date on this page. Continued use of the Services after
              changes take effect constitutes acceptance of the revised
              Terms.
            </p>
          </section>

          <section>
            <h2 className="font-display text-[24px] leading-tight font-normal tracking-[-0.015em] text-ink md:text-[27px]">12. Contact Us</h2>
            <p className="mt-3">
              Questions about these Terms can be directed to{" "}
              {hasSupportEmail ? (
                <>
                  <SupportEmail /> or via our <ContactPage />
                </>
              ) : (
                <>
                  us via our <ContactPage />
                </>
              )}
              .
            </p>
          </section>
        </article>
        </div>
      </main>
      <Footer />
    </div>
  );
}
