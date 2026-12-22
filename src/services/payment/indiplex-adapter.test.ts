import { afterEach, describe, expect, it, vi } from 'vitest'

import { canOpenUpiApps, createIndiplexPayment, fetchIndiplexAvailability, fetchIndiplexOrderStatus } from './indiplex-adapter'

vi.mock('@/lib/supabase', () => ({ getGuestToken: () => '11111111-1111-4111-8111-111111111111' }))

const REF = 'IPX0UNITTEST0123456789ABCDE'.slice(0, 11) + '0123456789ABCDEF'
const LINK = `upi://pay?pa=mock@mockbank&pn=Mock&mc=1520&tr=${REF}&am=499.00&cu=INR`
const HANDOFF = { orderRef: REF, accessToken: 't', amount: 499, payeeName: 'Mock', upiLink: LINK, expiresInSeconds: 600, testMode: true }

const answer = (body: unknown, status = 200) =>
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })))

afterEach(() => vi.unstubAllGlobals())

describe('indiplex adapter', () => {
  it('accepts a link that matches the order and amount', async () => {
    answer(HANDOFF)
    expect(await createIndiplexPayment({ serviceSlugs: ['a'], contact: {} })).toEqual({ ok: true, data: HANDOFF })
  })

  it.each([
    ['another scheme', 'https://evil.example/pay'],
    ['another amount', LINK.replace('499.00', '1.00')],
    ['a second amount', `${LINK}&am=1.00`],
    ['another order', LINK.replace(REF, 'IPX0')],
  ])('refuses a link with %s', async (_name, upiLink) => {
    answer({ ...HANDOFF, upiLink })
    expect((await createIndiplexPayment({ serviceSlugs: ['a'], contact: {} })).ok).toBe(false)
  })

  it('offers nothing unless the server says so', async () => {
    answer({ available: 'yes' })
    expect(await fetchIndiplexAvailability()).toEqual({ available: false, testMode: true, desktopQr: false })
    answer({ available: true, testMode: false })
    expect(await fetchIndiplexAvailability()).toEqual({ available: true, testMode: false, desktopQr: false })
  })

  it('a pending order stays checking', async () => {
    answer({ status: 'pending_payment', amountInr: 499, settled: false })
    expect(await fetchIndiplexOrderStatus(REF, 't')).toMatchObject({ state: 'checking', settled: false, testMode: true })
  })

  it('knows which devices can open a UPI app', () => {
    expect(canOpenUpiApps('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)')).toBe(true)
    expect(canOpenUpiApps('Mozilla/5.0 (Windows NT 10.0; Win64)')).toBe(false)
  })
})
