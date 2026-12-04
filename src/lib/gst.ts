/**
 * Merchant-approved GST presentation. Display only: it never changes the amount
 * charged or anything sent to a gateway.
 *
 * ⚠ Stays null until the merchant's CA confirms IN WRITING that every catalogue
 * price already includes GST at this one rate. While null, no tax figure is shown.
 *
 * shortcut: one inclusive rate for the whole catalogue; per-service rates,
 * exclusive pricing or a CGST/SGST/IGST split need order data from the server.
 */
export const GST: { readonly ratePercent: number } | null = null

/** Splits a tax-inclusive rupee total, in paise, so the two parts always add back to it. */
export function splitInclusiveGst(total: number, ratePercent: number) {
  const totalPaise = Math.round(total * 100)
  const taxablePaise = Math.round((totalPaise * 100) / (100 + ratePercent))
  return { taxable: taxablePaise / 100, gst: (totalPaise - taxablePaise) / 100 }
}
