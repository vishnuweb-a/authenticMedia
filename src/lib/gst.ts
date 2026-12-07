/**
 * GST presentation. Display only: it never changes the amount charged or
 * anything sent to a gateway. Set to null to hide every GST figure and claim.
 *
 * ⚠ Do not release to production until the merchant's CA confirms IN WRITING
 * that every catalogue price already includes GST at this one rate.
 *
 * shortcut: one inclusive rate for the whole catalogue; per-service rates,
 * exclusive pricing or a CGST/SGST/IGST split need order data from the server.
 */
export const GST: { readonly ratePercent: number } | null = { ratePercent: 18 }

/** Splits a tax-inclusive rupee amount, in paise, so the two parts always add back to it. */
export function splitInclusiveGst(total: number, ratePercent: number) {
  const totalPaise = Math.round(total * 100)
  const taxablePaise = Math.round((totalPaise * 100) / (100 + ratePercent))
  return { taxable: taxablePaise / 100, gst: (totalPaise - taxablePaise) / 100 }
}

/** Rounds each line, then adds the lines, so the summary always matches them. */
export function gstBreakdown(prices: readonly number[], ratePercent: number) {
  let taxable = 0
  let gst = 0
  for (const price of prices) {
    const line = splitInclusiveGst(price, ratePercent)
    taxable += Math.round(line.taxable * 100)
    gst += Math.round(line.gst * 100)
  }
  return { taxable: taxable / 100, gst: gst / 100, total: (taxable + gst) / 100 }
}
