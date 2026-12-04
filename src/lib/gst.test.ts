import { describe, expect, it } from 'vitest'

import { GST, splitInclusiveGst } from './gst'

describe('GST presentation', () => {
  it('splits an inclusive total (illustrative rate)', () => {
    expect(splitInclusiveGst(999, 18)).toEqual({ taxable: 846.61, gst: 152.39 })
  })

  it('never changes the total, for any whole-rupee amount', () => {
    for (let total = 1; total <= 5000; total += 1) {
      const { taxable, gst } = splitInclusiveGst(total, 18)
      expect(Math.round((taxable + gst) * 100)).toBe(total * 100)
    }
  })

  // Remove only together with the written CA confirmation.
  it('shows no tax figures until a rate is approved', () => {
    expect(GST).toBeNull()
  })
})
