import { LEGAL, SITE } from '@/lib/site'

const LINK = 'rounded-sm underline underline-offset-2 hover:text-text'

/** Who the shopper is buying from. Display only: nothing here reaches a payment request. */
export function SellerDetails() {
  return (
    <section
      aria-labelledby="seller-details-title"
      className="rounded-2xl border border-border-drawer bg-surface-drawer-panel p-5 text-[13px] leading-relaxed break-words text-text-muted"
    >
      <h3 id="seller-details-title" className="text-[17px] font-bold text-text">
        Seller information
      </h3>
      <p className="mt-3 font-semibold text-text">{SITE.legalName}</p>
      {LEGAL.gstin && <p>GSTIN: {LEGAL.gstin}</p>}
      <p className="mt-2">GST principal place of business: {SITE.address.single}</p>
      <p className="mt-2">
        Customer support:{' '}
        <a href={`mailto:${SITE.email}`} className={LINK}>
          {SITE.email}
        </a>{' '}
        ·{' '}
        <a href={`tel:${SITE.phone}`} className={LINK}>
          {SITE.phone}
        </a>
      </p>
    </section>
  )
}
