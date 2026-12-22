import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createCallbackServer } from '../../../relay/callback.mjs'
import type { ApiRequest, ApiResponse } from '../../_lib/http.js'
import type { IndiplexOrder } from '../../_lib/indiplex-db.js'
import {
  installIndiplexEnv,
  intentReply,
  paidReply,
  setProductionEnv,
} from '../../_lib/indiplex-test-fixture.js'
import { SIGNED_IN_COOKIE, SIGNED_IN_USER } from '../../_lib/session-test-fixture.js'

/** The three routes end to end against an in-memory store and a fake relay. */

const db = vi.hoisted(() => ({
  orders: new Map<string, Record<string, unknown>>(),
  rpc: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  rpcError: null as { code: string } | null,
  unresolved: null as string | null,
  attachOk: true,
  limited: false,
  verified: false,
}))

vi.mock('../../_lib/auth-store.js', async () => ({
  findSessionUser: async () => ({
    ...(await import('../../_lib/session-test-fixture.js')).SIGNED_IN_USER,
    email_verified_at: db.verified ? '2026-12-01T00:00:00Z' : null,
  }),
  rateLimitHit: async () => !db.limited,
}))

vi.mock('../../_lib/db.js', () => ({
  getServiceClient: () => ({
    from: () => ({
      select: () => ({
        in: (_c: string, slugs: string[]) => ({
          eq: async () => ({ data: slugs.filter((s) => s === 'seo-audit').map((slug) => ({ slug })), error: null }),
        }),
      }),
    }),
    rpc: async (fn: string, args: Record<string, unknown>) => {
      db.rpc.push({ fn, args })
      if (db.rpcError) return { data: null, error: db.rpcError }
      const totalInr = fn === 'create_indiplex_test_order' ? 1 : 499
      db.orders.set(args['p_order_ref'] as string, {
        reference: args['p_order_ref'],
        status: 'pending_payment',
        totalInr,
        accessToken: 'access-token',
        createdAt: '2026-12-22T00:00:00Z',
        environment: args['p_gateway_environment'] ?? 'production',
        gatewayOrderId: null,
      })
      return { data: [{ total_inr: totalInr, access_token: 'access-token' }], error: null }
    },
  }),
}))

vi.mock('../../_lib/indiplex-db.js', () => ({
  findIndiplexOrder: async (ref: string) => (db.orders.get(ref) as unknown as IndiplexOrder) ?? null,
  findUnresolvedIndiplexOrder: async () => (db.unresolved ? db.orders.get(db.unresolved) : null),
  findPendingIndiplexRefs: async () =>
    [...db.orders.values()].filter((o) => o['status'] === 'pending_payment').map((o) => o['reference']),
  attachIndiplexOrder: async (ref: string, id: string) => {
    if (db.attachOk) db.orders.get(ref)!['gatewayOrderId'] = id
    return db.attachOk
  },
  settleIndiplexRow: async (ref: string, target: string) => {
    const order = db.orders.get(ref)
    if (!order || order['status'] !== 'pending_payment') return null
    order['status'] = target === 'succeeded' ? 'paid' : target
    return 'id'
  },
}))

const handler = (await import('./[action].js')).default

installIndiplexEnv()

/** The fake relay: what the next replies should be. */
const relay = { calls: [] as string[], intent: {} as Record<string, unknown>, down: false, txnStatus: 'PENDING', code: 200 }

beforeEach(() => {
  db.orders.clear()
  Object.assign(db, { rpc: [], rpcError: null, unresolved: null, attachOk: true, limited: false, verified: false })
  Object.assign(relay, { calls: [], intent: {}, down: false, txnStatus: 'PENDING', code: 200 })
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname
    relay.calls.push(path)
    if (relay.down) throw new Error('down')
    const body = JSON.parse(String(init.body)) as Record<string, unknown>
    const json = path.endsWith('regupiintent')
      ? intentReply(body, relay.intent)
      : paidReply(body['orderId'] as string, '499.00', { txnStatus: relay.txnStatus })
    return new Response(JSON.stringify(json), { status: relay.code })
  })
})
afterEach(() => vi.unstubAllGlobals())

async function call(action: string, req: Partial<ApiRequest> = {}) {
  const out = { code: 0, body: {} as Record<string, unknown>, html: '' }
  const res: ApiResponse = {
    status(c) { out.code = c; return res },
    setHeader() { return res },
    json(b) { out.body = b as Record<string, unknown> },
    send(b) { out.html = b },
    end() {},
  }
  await handler({ method: 'GET', headers: {}, ...req, query: { action, ...req.query } }, res)
  return out
}

const HEADERS = {
  cookie: SIGNED_IN_COOKIE,
  origin: 'https://authenticmedia.fun',
  host: 'authenticmedia.fun',
  'content-type': 'application/json',
}
const BODY = {
  serviceSlugs: ['seo-audit'],
  guestToken: '11111111-1111-4111-8111-111111111111',
  contact: { email: 'test@example.com' },
  amount: 1,
}
const post = (body: Record<string, unknown> = BODY, headers: Record<string, string> = HEADERS) =>
  call('create', { method: 'POST', headers, body })

const only = () => [...db.orders.values()][0]!
const status = (ref: string, t = 'access-token') => call('status', { query: { ref, t } })

describe('availability', () => {
  it('is on in the mock setup, with desktop QR off until enabled', async () => {
    expect((await call('create')).body).toEqual({ available: true, testMode: true, desktopQr: false })
    process.env['INDIPLEX_DESKTOP_QR_ENABLED'] = 'true'
    expect((await call('create')).body).toMatchObject({ desktopQr: true })
  })

  it.each([
    ['the checkout flag is off', { INDIPLEX_CHECKOUT_ENABLED: 'false' }],
    ['the gateway flag is off', { INDIPLEX_ENABLED: 'false' }],
    ['the configuration is broken', { INDIPLEX_RELAY_TOKEN: '' }],
    ['mock mode meets the Production deployment', { VERCEL_ENV: 'production' }],
  ])('is off, and create is a 404 that touches nothing, when %s', async (_name, env) => {
    Object.assign(process.env, env)
    expect((await call('create')).body).toMatchObject({ available: false, desktopQr: false })
    expect((await post()).code).toBe(404)
    expect(db.rpc).toHaveLength(0)
    expect(relay.calls).toHaveLength(0)
  })

  it('live stays closed until a launch flag, or a VERIFIED allowlisted tester', async () => {
    setProductionEnv()
    const open = async () => (await call('create', { headers: HEADERS })).body['available']
    expect(await open()).toBe(false)
    process.env['INDIPLEX_LIVE_PRIVATE_TEST_ENABLED'] = 'true'
    process.env['INDIPLEX_LIVE_TESTER_USER_IDS'] = SIGNED_IN_USER.id
    expect(await open()).toBe(false) // the fixture account is unverified
    process.env['INDIPLEX_PRODUCTION_LAUNCH_ENABLED'] = 'true'
    expect(await open()).toBe(true)
  })

  it('an unknown action is a 404', async () => {
    for (const action of ['callback', 'constructor', '']) expect((await call(action)).code).toBe(404)
  })
})

describe('private Re 1 test', () => {
  const asTester = () => {
    setProductionEnv()
    db.verified = true
    process.env['INDIPLEX_LIVE_PRIVATE_TEST_ENABLED'] = 'true'
    process.env['INDIPLEX_LIVE_TESTER_USER_IDS'] = SIGNED_IN_USER.id
  }
  const open = () => call('test', { headers: HEADERS })
  const start = (headers: Record<string, string> = HEADERS) => call('test', { method: 'POST', headers, body: { amount: 499 } })

  it.each([
    ['the tester flag is off', { INDIPLEX_LIVE_PRIVATE_TEST_ENABLED: 'false' }],
    ['the account is not allowlisted', { INDIPLEX_LIVE_TESTER_USER_IDS: '' }],
    ['the checkout flag is off', { INDIPLEX_CHECKOUT_ENABLED: 'false' }],
    ['mock mode is configured', { INDIPLEX_ENV: 'uat', VERCEL_ENV: 'preview' }],
  ])('is a 404 that touches nothing, even after public launch, when %s', async (_name, env) => {
    asTester()
    process.env['INDIPLEX_PRODUCTION_LAUNCH_ENABLED'] = 'true'
    Object.assign(process.env, env)
    expect(await open()).toMatchObject({ code: 404, html: '' })
    expect((await start()).code).toBe(404)
    expect(db.rpc).toHaveLength(0)
    expect(relay.calls).toHaveLength(0)
  })

  it('shows the tester a page, then creates a Re 1 intent from no client input', async () => {
    asTester()
    expect((await open()).html).toContain('Create Re 1 payment')
    const out = await start()
    expect(out.body).toMatchObject({ amount: 1 })
    expect(out.body['upiLink']).toContain('am=1.00')
    expect(db.rpc).toEqual([
      { fn: 'create_indiplex_test_order', args: { p_order_ref: out.body['orderRef'], p_app_user_id: SIGNED_IN_USER.id } },
    ])
  })

  it('refuses a cross-site POST', async () => {
    asTester()
    expect((await start({ ...HEADERS, origin: 'https://evil.example' })).code).toBe(403)
    expect(db.rpc).toHaveLength(0)
  })
})

describe('create', () => {
  it('prices on the server, stores the order, registers once and returns the link', async () => {
    const out = await post()
    const ref = out.body['orderRef'] as string
    expect(out.code).toBe(200)
    expect(out.body).toMatchObject({
      amount: 499,
      accessToken: 'access-token',
      payeeName: 'MOCK PAYEE PRIVATE LIMITED',
      expiresInSeconds: 600,
      testMode: true,
    })
    expect(out.body['upiLink']).toContain(`tr=${ref}&am=499.00`)
    expect(db.rpc[0]?.args).not.toHaveProperty('amount')
    expect(only()).toMatchObject({ status: 'pending_payment', gatewayOrderId: ref })
    expect(relay.calls).toEqual(['/api/v1/seller/regupiintent'])
  })

  it.each([
    ['a cross-site origin', BODY, { ...HEADERS, origin: 'https://evil.example' }, 403],
    ['no session', BODY, { ...HEADERS, cookie: '' }, 401],
    ['no contact', { ...BODY, contact: {} }, HEADERS, 400],
    ['a bad guest token', { ...BODY, guestToken: 'x' }, HEADERS, 400],
    ['an unknown service', { ...BODY, serviceSlugs: ['seo-audit', 'nope'] }, HEADERS, 400],
  ])('refuses %s before creating anything', async (_name, body, headers, code) => {
    expect((await post(body, headers)).code).toBe(code)
    expect(db.rpc).toHaveLength(0)
    expect(relay.calls).toHaveLength(0)
  })

  it('is rate limited', async () => {
    db.limited = true
    expect((await post()).code).toBe(429)
    expect(db.rpc).toHaveLength(0)
  })

  it('does not contact Indiplex when the database refuses the order', async () => {
    db.rpcError = { code: 'IG409' }
    expect((await post()).body).toEqual({ error: 'payment_unresolved' })
    expect(relay.calls).toHaveLength(0)
  })

  it.each([
    ['the relay is down', () => (relay.down = true)],
    ['the amount comes back different', () => (relay.intent = { amount: '1.00' })],
    ['the gateway id cannot be stored', () => (db.attachOk = false)],
  ])('marks the order failed and returns no link when %s', async (_name, arrange) => {
    arrange()
    const out = await post()
    expect(out.code).toBe(502)
    expect(out.body).not.toHaveProperty('upiLink')
    expect(only()['status']).toBe('failed')
    expect(relay.calls).toHaveLength(1) // never re-sent
  })

  it('live: an earlier unpaid order blocks a second charge; a paid one does not', async () => {
    await post()
    db.unresolved = only()['reference'] as string
    setProductionEnv()
    process.env['INDIPLEX_PRODUCTION_LAUNCH_ENABLED'] = 'true'
    only()['environment'] = 'production'
    expect((await post()).code).toBe(409)
    relay.txnStatus = 'SUCCESS'
    expect((await post()).code).toBe(200)
  })
})

describe('status', () => {
  it('registration is not payment: pending until txnStatus says SUCCESS', async () => {
    const ref = (await post()).body['orderRef'] as string
    expect((await status(ref)).body).toMatchObject({ status: 'pending_payment', settled: false, amountInr: 499, testMode: true })
    relay.txnStatus = 'SUCCESS'
    expect((await status(ref)).body).toMatchObject({ status: 'paid', settled: true })
  })

  it('reports the stored status when verification is impossible, and keeps working with checkout off', async () => {
    const ref = (await post()).body['orderRef'] as string
    relay.down = true
    expect((await status(ref)).body).toMatchObject({ status: 'pending_payment', settled: false })
    relay.down = false
    relay.txnStatus = 'SUCCESS'
    process.env['INDIPLEX_CHECKOUT_ENABLED'] = 'false'
    process.env['INDIPLEX_ENABLED'] = 'false'
    expect((await status(ref)).body).toMatchObject({ status: 'paid' })
  })

  it('a duplicate check inside the window reports the stored status without querying', async () => {
    const ref = (await post()).body['orderRef'] as string
    relay.calls.length = 0
    relay.txnStatus = 'SUCCESS'
    db.limited = true
    expect((await status(ref)).body).toMatchObject({ status: 'pending_payment', settled: false })
    expect(relay.calls).toHaveLength(0)
  })

  it('one 404 for a wrong token or an unknown order, without querying', async () => {
    const ref = (await post()).body['orderRef'] as string
    relay.calls.length = 0
    expect((await status(ref, 'wrong')).code).toBe(404)
    expect((await status('IPX-nope')).code).toBe(404)
    expect(relay.calls).toHaveLength(0)
  })
})

describe('reconcile', () => {
  const sweep = (auth = `Bearer ${process.env['INDIPLEX_CRON_SECRET']}`) =>
    call('reconcile', { method: 'POST', headers: { authorization: auth } })

  it('needs its own secret', async () => {
    expect((await sweep('Bearer wrong')).code).toBe(404)
    process.env['INDIPLEX_CRON_SECRET'] = ''
    expect((await sweep('Bearer ')).code).toBe(404)
  })

  it('settles a payment nobody is watching', async () => {
    await post()
    relay.txnStatus = 'SUCCESS'
    expect((await sweep()).body).toMatchObject({ enabled: true, scanned: 1, outcomes: { paid: 1 } })
    expect(only()['status']).toBe('paid')
  })

  it('stops on HTTP 429 and can be disabled', async () => {
    for (let i = 0; i < 8; i += 1) await post()
    relay.code = 429
    relay.calls.length = 0
    expect((await sweep()).body).toMatchObject({ scanned: 5 })
    expect(relay.calls).toHaveLength(5)
    process.env['INDIPLEX_RECONCILE_DISABLED'] = 'true'
    expect((await sweep()).body).toEqual({ enabled: false })
  })
})

describe('callback notification, receiver to settlement', () => {
  const realFetch = globalThis.fetch

  /** POSTs to relay/callback.mjs, whose app requests land on the real handler. */
  async function notify(payload: Record<string, unknown>): Promise<number> {
    const server = createCallbackServer({
      accessToken: 'mock_access_token',
      cronSecret: process.env['INDIPLEX_CRON_SECRET']!,
      appUrl: 'https://app.invalid',
      fetchImpl: async (url, init) => {
        const out = await call('reconcile', {
          method: 'POST',
          headers: { authorization: (init.headers as Record<string, string>)['Authorization'] },
          query: { ref: new URL(url).searchParams.get('ref')! },
        })
        return Response.json(out.body, { status: out.code })
      },
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as { port: number }
    try {
      const res = await realFetch(`http://127.0.0.1:${port}/callback/indiplex`, {
        method: 'POST',
        body: JSON.stringify(payload),
      })
      return res.status
    } finally {
      server.close()
    }
  }

  it('a claimed success settles nothing until the status API confirms it', async () => {
    const ref = (await post()).body['orderRef'] as string
    await post() // a second pending order the notification does not name
    relay.calls.length = 0
    const claim = { anyField: ref, txnStatus: 'SUCCESS', amount: '499.00' }

    expect(await notify(claim)).toBe(200)
    expect(db.orders.get(ref)!['status']).toBe('pending_payment')

    relay.txnStatus = 'SUCCESS'
    expect(await notify(claim)).toBe(200)
    expect([...db.orders.values()].map((o) => o['status'])).toEqual(['paid', 'pending_payment'])
    expect(relay.calls).toEqual(['/api/v1/seller/upiintentstatus', '/api/v1/seller/upiintentstatus'])
  })
})
