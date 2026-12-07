import { describe, expect, it } from 'vitest'

import { ALL_SERVICES } from '@/features/services/data/catalogue.data'
import { formatInrPaise } from './format'
import { GST, gstBreakdown, splitInclusiveGst } from './gst'

// price, taxable value, GST at 18%
const CATALOGUE = [
  [149, 126.27, 22.73],
  [349, 295.76, 53.24],
  [499, 422.88, 76.12],
  [650, 550.85, 99.15],
  [799, 677.12, 121.88],
  [849, 719.49, 129.51],
  [899, 761.86, 137.14],
  [999, 846.61, 152.39],
] as const

describe('GST presentation', () => {
  it('is configured at 18%', () => {
    expect(GST).toEqual({ ratePercent: 18 })
  })

  it.each(CATALOGUE)('extracts inclusive GST from %d', (price, taxable, gst) => {
    expect(splitInclusiveGst(price, 18)).toEqual({ taxable, gst })
  })

  it('covers every price in the catalogue', () => {
    const listed = new Set<number>(CATALOGUE.map(([price]) => price))
    expect(ALL_SERVICES.filter((s) => !listed.has(s.price))).toEqual([])
  })

  it('splits all 17 catalogue services so the parts add back to the price', () => {
    expect(ALL_SERVICES).toHaveLength(17)
    for (const { price } of ALL_SERVICES) {
      const { taxable, gst } = splitInclusiveGst(price, 18)
      expect(Math.round(taxable * 100) + Math.round(gst * 100)).toBe(price * 100)
    }
  })

  it('never changes the total, for any amount in paise', () => {
    for (let paise = 1; paise <= 200_000; paise += 1) {
      const { taxable, gst } = splitInclusiveGst(paise / 100, 18)
      expect(Math.round(taxable * 100) + Math.round(gst * 100)).toBe(paise)
    }
  })

  it('sums a multi-service cart', () => {
    expect(gstBreakdown([149, 999], 18)).toEqual({ taxable: 972.88, gst: 175.12, total: 1148 })
  })

  it('rounds per line, not on the aggregate', () => {
    // Aggregate rounding of 698 would give 591.53.
    expect(gstBreakdown([349, 349], 18)).toEqual({ taxable: 591.52, gst: 106.48, total: 698 })
  })

  it('handles decimals and an empty cart', () => {
    expect(gstBreakdown([0.1, 0.2], 18).total).toBe(0.3)
    expect(gstBreakdown([], 18)).toEqual({ taxable: 0, gst: 0, total: 0 })
  })

  it('formats in Indian currency with two decimals', () => {
    expect(formatInrPaise(123456.5)).toBe('₹1,23,456.50')
  })
})
